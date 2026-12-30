import type { ClientBase } from "pg";
import { buildAccount, type Account } from "../accounts/account";
import { loadAccountRows, withAccountsDb } from "../accounts/store";
import type { ModelClient } from "../ask/loop";
import {
  GmailFailure,
  getMessage,
  getProfile,
  listHistory,
  listMessages,
  refreshAccessToken,
  type GmailError,
} from "./client";
import {
  acquireLease,
  findOwner,
  listLinks,
  recordRun,
  releaseLease,
  type GmailLink,
  type GmailLinkError,
  type GmailOwner,
} from "./link";
import type { ContactGroup } from "../group-names";
import { groupsOn, groupsReady, readSwitches } from "../groups";
import { classify, findTargets, loggedMembers, touchSummary, writeTouch } from "./log";
import { mailboxFor, oauthClientFor, type GmailMailbox } from "./owner";
import { SUMMARY_MODEL, summarizeEmail } from "./summarize";

// The hourly job: reads one pipeline's mailbox and writes `email` touches into that pipeline only.
// It never sends, never changes the mailbox, and logs counts and error codes only.

const BUDGET_MS = 45_000; // one budget for the whole job, all links together
const MIN_LINK_START_MS = 10_000; // less than this left: no new link starts
const MAX_MESSAGES = 200;
const MAX_LIST_PAGES = 50;
const MAX_LISTED = 5_000; // ids listed per time window; more and the window is halved
const LAST_OK_MARGIN_S = 300; // the history fallback re-reads a little before the last good run
const DEFAULT_LOOKBACK_DAYS = 90;
const HISTORY_FALLBACK_DAYS = 2;
const CALL_MS = 8_000;
const MIN_CALL_MS = 1_000;
const CLAUDE_CLIENT_TIMEOUT_MS = 10_000;
const DAY_S = 86_400;

// account.ts refuses only /opus|fable/ for quantcloud, so the haiku summary model is always allowed.
const SUMMARY_MODEL_FOR_JOB = SUMMARY_MODEL;

// A run holds the link's lease on the accounts row, so two runs never sync the same mailbox at once.
// Longer than the route's 60 s, so it cannot lapse while a run is alive.
const LEASE_MS = 120_000;

export type SyncCounts = {
  pipelineKey: string;
  scanned: number;
  logged: number;
  skipped: number;
  stoppedEarly: boolean;
  error?: GmailError;
};
/** Another run holds this link's lease: nothing was read or saved. */
export type SyncBusy = { pipelineKey: string; skipped: "busy" };
export type SyncReport = SyncCounts | SyncBusy;

export type SyncDeps = {
  gmail: {
    refreshAccessToken: typeof refreshAccessToken;
    getProfile: typeof getProfile;
    listHistory: typeof listHistory;
    listMessages: typeof listMessages;
    getMessage: typeof getMessage;
  };
  store: {
    recordRun: typeof recordRun;
    acquireLease: typeof acquireLease;
    releaseLease: typeof releaseLease;
    withAccountsDb: typeof withAccountsDb;
  };
  log: { findTargets: typeof findTargets; loggedMembers: typeof loggedMembers; writeTouch: typeof writeTouch };
  account: Pick<Account, "withDb" | "anthropic">;
  owner: GmailOwner;
  link: GmailLink;
  mailbox: GmailMailbox;
  oauthClient: { id: string; secret: string };
  summarize: typeof summarizeEmail;
};

const codeOf = (err: unknown): GmailError => (err instanceof GmailFailure ? err.code : "failed");
const linkError = (code: GmailError): GmailLinkError => (code === "not_found" ? "failed" : code);

function zero(pipelineKey: string): SyncCounts {
  return { pipelineKey, scanned: 0, logged: 0, skipped: 0, stoppedEarly: false };
}

async function safeRecord(
  deps: Pick<SyncDeps, "store" | "owner">,
  pipelineKey: string,
  r: Parameters<typeof recordRun>[3],
): Promise<void> {
  try {
    await deps.store.withAccountsDb((db) => deps.store.recordRun(db, deps.owner, pipelineKey, r));
  } catch (err) {
    console.error("monsoon: gmail run record failed", err instanceof Error ? err.name : "error");
  }
}

/**
 * lookbackDays (manual `gmail sync --days N`) rewinds the time watermark to now - N days, never
 * forward; the run, and every later one, then goes on from there until drained.
 */
type SyncOpts = { lookbackDays?: number; now: () => number; deadline?: number };

/** Syncs ONE link: its mailbox, into its own pipeline only. */
export async function runSync(deps: SyncDeps, opts: SyncOpts): Promise<SyncReport> {
  const { store, owner } = deps;
  const key = deps.link.pipelineKey;
  // The mailbox must be this pipeline's own, and the link must have been connected for that address;
  // anything else is a wiring bug and writes nothing.
  if (deps.mailbox.pipelineKey !== key || deps.link.mailbox !== deps.mailbox.address) {
    await safeRecord(deps, key, { ok: false, error: "failed" });
    return { ...zero(key), error: "failed" };
  }
  let leased: boolean;
  try {
    leased = await store.withAccountsDb((db) => store.acquireLease(db, owner, key, LEASE_MS));
  } catch (err) {
    console.error("monsoon: gmail lease failed", err instanceof Error ? err.name : "error");
    return { ...zero(key), stoppedEarly: true, error: "failed" };
  }
  if (!leased) return { pipelineKey: key, skipped: "busy" };
  try {
    return await syncLeased(deps, opts);
  } finally {
    try {
      await store.withAccountsDb((db) => store.releaseLease(db, owner, key));
    } catch (err) {
      // It lapses on its own after LEASE_MS.
      console.error("monsoon: gmail lease release failed", err instanceof Error ? err.name : "error");
    }
  }
}

/** The run itself, called only while holding the link's lease; it records the run before returning. */
async function syncLeased(deps: SyncDeps, opts: SyncOpts): Promise<SyncReport> {
  const { gmail, log, account, link, mailbox } = deps;
  const key = link.pipelineKey;
  const now = opts.now;
  const start = now();
  const deadline = opts.deadline ?? start + BUDGET_MS;
  const left = () => deadline - now();
  const callMs = () => Math.max(MIN_CALL_MS, Math.min(CALL_MS, left()));
  const report = zero(key);
  // A rewind only ever moves the watermark back; overlap is safe because the insert is guarded.
  let syncAfter = link.syncAfter;
  if (opts.lookbackDays !== undefined) {
    const target = new Date(start - opts.lookbackDays * DAY_S * 1000);
    if (!syncAfter || syncAfter > target) syncAfter = target;
  }
  // Mail Gmail received before the link was connected is backfill: it gives way to a hand-logged touch.
  const setAtMs = link.setAt.getTime();

  let token: string;
  try {
    token = await gmail.refreshAccessToken(link.refreshToken, deps.oauthClient, callMs());
  } catch (err) {
    const code = codeOf(err);
    await safeRecord(deps, key, { ok: false, error: linkError(code) });
    return { ...report, error: code };
  }

  // Read before any listing, so the history id saved at the end covers everything listed after it.
  let profile: { emailAddress: string; historyId: string };
  try {
    profile = await gmail.getProfile(token, callMs());
  } catch (err) {
    const code = codeOf(err);
    await safeRecord(deps, key, { ok: false, error: linkError(code) });
    return { ...report, stoppedEarly: true, error: code };
  }
  // The token must belong to this pipeline's mailbox, or nothing is read.
  if (profile.emailAddress.trim().toLowerCase() !== mailbox.address.toLowerCase()) {
    await safeRecord(deps, key, { ok: false, error: "failed" });
    return { ...report, error: "failed" };
  }

  /** History mode: new ids oldest first, or null to switch to time mode (too many, or history expired). */
  async function historyIds(historyId: string): Promise<string[] | null> {
    try {
      const ids: string[] = [];
      let pageToken: string | undefined;
      for (let page = 0; ; page++) {
        const r = await gmail.listHistory(token, historyId, pageToken, callMs());
        for (const id of r.messageIds) if (!ids.includes(id)) ids.push(id);
        if (ids.length > MAX_MESSAGES) return null;
        pageToken = r.nextPageToken;
        if (!pageToken) return ids;
        if (page + 1 >= MAX_LIST_PAGES || left() <= 0) return null;
      }
    } catch (err) {
      if (codeOf(err) !== "not_found") throw err;
      return null;
    }
  }

  /**
   * Time mode: every id received after `afterS`, oldest first. Gmail lists newest first, so the whole
   * window is listed; when it holds more than MAX_LISTED ids the window is halved with `before:`.
   * `complete` is false when listing could not finish (out of time).
   */
  async function timeIds(afterS: number): Promise<{ ids: string[]; complete: boolean; beforeS: number | null }> {
    let beforeS: number | null = null;
    for (;;) {
      const q = beforeS === null ? `after:${afterS}` : `after:${afterS} before:${beforeS}`;
      const newestFirst: string[] = [];
      const seen = new Set<string>();
      let pageToken: string | undefined;
      let overflow = false;
      do {
        if (left() <= 0) return { ids: [], complete: false, beforeS };
        const r = await gmail.listMessages(token, q, pageToken, callMs());
        for (const id of r.ids) if (!seen.has(id)) (seen.add(id), newestFirst.push(id));
        pageToken = r.nextPageToken;
        if (pageToken && newestFirst.length >= MAX_LISTED) overflow = true;
      } while (pageToken && !overflow);
      if (!overflow) return { ids: newestFirst.reverse(), complete: true, beforeS };
      const upper: number = beforeS ?? Math.floor(now() / 1000) + 1;
      const mid = afterS + Math.floor((upper - afterS) / 2);
      if (mid <= afterS + 1) return { ids: [], complete: false, beforeS }; // thousands in one second: give up this run
      beforeS = mid;
    }
  }

  let claude: ModelClient | null | undefined;
  const claudeClient = (): ModelClient | null => {
    if (claude === undefined) {
      try {
        claude = account.anthropic({ timeout: CLAUDE_CLIENT_TIMEOUT_MS, action: "email_summary" }).messages as unknown as ModelClient;
      } catch {
        claude = null; // no Claude key: touches are written without a summary line
      }
    }
    return claude;
  };

  type Save = { historyId?: string; syncAfter?: Date | null };

  /** Reads and logs; returns what to save: a history id when caught up, else the time watermark. */
  async function work(db: ClientBase): Promise<Save> {
    // The email-log switches, read once per run (not per message). On a CRM below schema v3 there
    // are none, and every member is logged as before.
    const logGroups: ContactGroup[] | undefined = (await groupsReady(db)) ? groupsOn(await readSwitches(db), "email_log") : undefined;
    const startS = Math.floor(start / 1000);
    // Where the history fallback starts: a little before the last good run, or two days back.
    const fallbackS = link.lastOkAt
      ? Math.floor(link.lastOkAt.getTime() / 1000) - LAST_OK_MARGIN_S
      : startS - HISTORY_FALLBACK_DAYS * DAY_S;
    // A watermark that makes the next run list after exactly `s` (it lists after watermark - 1 s).
    const pinAt = (s: number): Save => ({ syncAfter: new Date((s + 1) * 1000) });

    let afterS: number | null = null;
    let ids: string[] = [];
    // after: is second-granular: one second of overlap, and the guarded insert skips repeats.
    if (syncAfter) afterS = Math.floor(syncAfter.getTime() / 1000) - 1;
    else if (link.historyId) {
      const fromHistory = await historyIds(link.historyId);
      if (fromHistory) ids = fromHistory;
      else afterS = fallbackS;
    } else afterS = startS - DEFAULT_LOOKBACK_DAYS * DAY_S;

    let complete = true;
    let beforeS: number | null = null;
    if (afterS !== null) ({ ids, complete, beforeS } = await timeIds(afterS));

    let done = 0;
    let lastInternal = 0;
    let minInternal = 0;
    for (const id of ids.slice(0, MAX_MESSAGES)) {
      if (now() >= deadline) break;
      await handle(db, id, logGroups, (internalDate) => {
        if (internalDate <= 0) return;
        lastInternal = internalDate;
        if (minInternal === 0 || internalDate < minInternal) minInternal = internalDate;
      });
      done++;
    }
    const caughtUp = complete && done === ids.length;
    report.stoppedEarly = !caughtUp;
    // Every ok save moves the cursor somewhere safe: never an empty save that only bumps last_ok_at.
    if (afterS === null) {
      // History mode: ids come in history order, not strictly by date, so the watermark is the oldest
      // handled message less the margin; nothing handled pins the fallback's own start.
      if (caughtUp) return { historyId: profile.historyId };
      return minInternal > 0
        ? { syncAfter: new Date(minInternal - LAST_OK_MARGIN_S * 1000) }
        : pinAt(fallbackS);
    }
    if (caughtUp) {
      if (beforeS !== null) return { syncAfter: new Date(beforeS * 1000) }; // the rest of the window is next
      return { historyId: profile.historyId, syncAfter: null };
    }
    return lastInternal > 0 ? { syncAfter: new Date(lastInternal) } : pinAt(afterS);
  }

  /** One message: classify, match, summarize, write. Calls seen(internalDate) once it has the metadata. */
  async function handle(db: ClientBase, id: string, logGroups: ContactGroup[] | undefined, seen: (internalDate: number) => void): Promise<void> {
    let meta;
    try {
      meta = await gmail.getMessage(token, id, "metadata", callMs());
    } catch (err) {
      if (codeOf(err) !== "not_found") throw err;
      report.scanned++;
      report.skipped++; // deleted since it was listed
      return;
    }
    report.scanned++;
    seen(meta.internalDate);
    // classify skips drafts, spam, trash and a forged From of the mailbox.
    const c = classify(meta, mailbox);
    const targets = c ? await (logGroups ? log.findTargets(db, c.external, logGroups) : log.findTargets(db, c.external)) : [];
    // A rerun over mail already logged for every target makes no full fetch and no summary call.
    const done = c && targets.length > 0 ? await log.loggedMembers(db, targets.map((t) => t.memberId), meta.id) : new Set<string>();
    const pending = targets.filter((t) => !done.has(t.memberId));
    if (!c || pending.length === 0) {
      report.skipped++;
      return;
    }
    let full;
    try {
      full = await gmail.getMessage(token, id, "full", callMs());
    } catch (err) {
      if (codeOf(err) !== "not_found") throw err;
      report.skipped++;
      return;
    }
    const client = claudeClient();
    const line = client
      ? await deps.summarize(client, SUMMARY_MODEL_FOR_JOB, { subject: full.headers.subject, text: full.text }, callMs())
      : null;
    const summary = touchSummary({
      mailbox: mailbox.address,
      direction: c.direction,
      subject: meta.headers.subject,
      line,
      threadId: meta.threadId,
      messageId: meta.id,
    });
    const parsed = new Date(meta.headers.date);
    const at = Number.isNaN(parsed.getTime()) ? new Date(now()) : parsed;
    const backfill = (meta.internalDate || at.getTime()) < setAtMs;
    let wrote = 0;
    for (const t of pending) {
      if (await log.writeTouch(db, t, { at, direction: c.direction, summary, messageId: meta.id, backfill })) wrote++;
    }
    report.logged += wrote;
    if (wrote === 0) report.skipped++;
  }

  let save: Save;
  try {
    // One pipeline connection for the whole run; only this link's own pipeline.
    save = await account.withDb(key, (db) => work(db));
  } catch (err) {
    const code = codeOf(err);
    await safeRecord(deps, key, { ok: false, error: linkError(code) });
    return { ...report, stoppedEarly: true, error: code };
  }
  await safeRecord(deps, key, { ok: true, ...save });
  return report;
}

export type SyncOwnerEnv = {
  withAccountsDb: typeof withAccountsDb;
  findOwner: typeof findOwner;
  listLinks: typeof listLinks;
  loadAccountRows: typeof loadAccountRows;
  buildAccount: typeof buildAccount;
  recordRun: typeof recordRun;
  acquireLease: typeof acquireLease;
  releaseLease: typeof releaseLease;
  runSync: typeof runSync;
  oauthClientFor: typeof oauthClientFor;
};

const REAL_ENV: SyncOwnerEnv = {
  withAccountsDb,
  findOwner,
  listLinks,
  loadAccountRows,
  buildAccount,
  recordRun,
  acquireLease,
  releaseLease,
  runSync,
  oauthClientFor,
};

/**
 * Syncs every connected mailbox of the one Gmail owner (quantcloud / VF), each into its own
 * pipeline. Used by the cron route and the admin `gmail sync` command.
 */
export async function syncForOwner(
  opts: { lookbackDays?: number; now?: () => number },
  env: SyncOwnerEnv = REAL_ENV,
): Promise<SyncReport[] | { skipped: "not_connected" }> {
  const now = opts.now ?? Date.now;
  const deadline = now() + BUDGET_MS;
  const found = await env.withAccountsDb(async (db) => {
    const owner = await env.findOwner(db);
    return owner ? { owner, links: await env.listLinks(db, owner) } : null;
  });
  if (!found || found.links.length === 0) return { skipped: "not_connected" };
  const { owner, links } = found;
  const rows = await env.loadAccountRows(owner.customerId, owner.personId);
  if (!rows) return { skipped: "not_connected" };
  const account = env.buildAccount(rows);
  const store = {
    recordRun: env.recordRun,
    acquireLease: env.acquireLease,
    releaseLease: env.releaseLease,
    withAccountsDb: env.withAccountsDb,
  };

  const reports: SyncReport[] = [];
  for (const link of links) {
    const key = link.pipelineKey;
    if (deadline - now() < MIN_LINK_START_MS) {
      reports.push({ ...zero(key), stoppedEarly: true });
      continue;
    }
    const mailbox = mailboxFor(key);
    const oauthClient = mailbox ? env.oauthClientFor(mailbox) : null;
    if (!mailbox || !oauthClient) {
      await safeRecord({ store, owner }, key, { ok: false, error: "failed" });
      reports.push({ ...zero(key), error: "failed" });
      continue;
    }
    reports.push(
      await env.runSync(
        {
          gmail: { refreshAccessToken, getProfile, listHistory, listMessages, getMessage },
          store,
          log: { findTargets, loggedMembers, writeTouch },
          account,
          owner,
          link,
          mailbox,
          oauthClient,
          summarize: summarizeEmail,
        },
        { ...(opts.lookbackDays !== undefined ? { lookbackDays: opts.lookbackDays } : {}), now, deadline },
      ),
    );
  }
  return reports;
}
