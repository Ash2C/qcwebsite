import { createHash } from "node:crypto";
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
import { findOwner, listLinks, recordRun, type GmailLink, type GmailLinkError, type GmailOwner } from "./link";
import { classify, findTargets, touchSummary, writeTouch } from "./log";
import { mailboxFor, oauthClientFor, type GmailMailbox } from "./owner";
import { SUMMARY_MODEL, summarizeEmail } from "./summarize";

// The hourly job: reads one pipeline's mailbox and writes `email` touches into that pipeline only.
// It never sends, never changes the mailbox, and logs counts and error codes only.

const BUDGET_MS = 45_000; // one budget for the whole job, all links together
const MIN_LINK_START_MS = 10_000; // less than this left: no new link starts
const MAX_MESSAGES = 200;
const MAX_LIST_PAGES = 50;
const DEFAULT_LOOKBACK_DAYS = 90;
const HISTORY_FALLBACK_DAYS = 2;
const CALL_MS = 8_000;
const MIN_CALL_MS = 1_000;
const CLAUDE_CLIENT_TIMEOUT_MS = 10_000;
const DAY_S = 86_400;

// account.ts refuses only /opus|fable/ for quantcloud, so the haiku summary model is always allowed.
const SUMMARY_MODEL_FOR_JOB = SUMMARY_MODEL;

// One session lock per pipeline database, so two runs never write the same mailbox at once.
const LOCK_KEY = createHash("sha256").update("gmail-sync").digest().readBigInt64BE(0).toString();

export type SyncCounts = {
  pipelineKey: string;
  scanned: number;
  logged: number;
  skipped: number;
  stoppedEarly: boolean;
  error?: GmailError;
};
/** Another run holds this pipeline's lock: nothing was read or saved. */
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
  store: { recordRun: typeof recordRun; withAccountsDb: typeof withAccountsDb };
  log: { findTargets: typeof findTargets; writeTouch: typeof writeTouch };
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

/** Syncs ONE link: its mailbox, into its own pipeline only. */
export async function runSync(
  deps: SyncDeps,
  opts: { lookbackDays?: number; now: () => number; deadline?: number },
): Promise<SyncReport> {
  const { gmail, log, account, link, mailbox } = deps;
  const key = link.pipelineKey;
  const now = opts.now;
  const start = now();
  const deadline = opts.deadline ?? start + BUDGET_MS;
  const left = () => deadline - now();
  const callMs = () => Math.max(MIN_CALL_MS, Math.min(CALL_MS, left()));
  const backfill = opts.lookbackDays !== undefined;
  const report = zero(key);

  // The mailbox must be this pipeline's own; anything else is a wiring bug and writes nothing.
  if (mailbox.pipelineKey !== key) {
    await safeRecord(deps, key, { ok: false, error: "failed" });
    return { ...report, error: "failed" };
  }

  let token: string;
  try {
    token = await gmail.refreshAccessToken(link.refreshToken, deps.oauthClient, callMs());
  } catch (err) {
    const code = codeOf(err);
    await safeRecord(deps, key, { ok: false, error: linkError(code) });
    return { ...report, error: code };
  }

  /** Message ids to read, oldest first. Sets stoppedEarly when the list could not be completed. */
  async function idsToRead(): Promise<string[]> {
    let afterS: number;
    if (link.historyId && !backfill) {
      try {
        const ids: string[] = [];
        let pageToken: string | undefined;
        for (let page = 0; ; page++) {
          const r = await gmail.listHistory(token, link.historyId, pageToken, callMs());
          for (const id of r.messageIds) if (!ids.includes(id)) ids.push(id);
          pageToken = r.nextPageToken;
          if (!pageToken) return ids;
          if (ids.length > MAX_MESSAGES || page + 1 >= MAX_LIST_PAGES || left() <= 0) {
            report.stoppedEarly = true;
            return ids;
          }
        }
      } catch (err) {
        if (codeOf(err) !== "not_found") throw err;
        // History too old: re-read from the last good run (or two days), guarded inserts skip repeats.
        afterS = link.lastOkAt
          ? Math.floor(link.lastOkAt.getTime() / 1000)
          : Math.floor(start / 1000) - HISTORY_FALLBACK_DAYS * DAY_S;
      }
    } else {
      afterS = Math.floor(start / 1000) - (opts.lookbackDays ?? DEFAULT_LOOKBACK_DAYS) * DAY_S;
    }
    const newestFirst: string[] = [];
    const seen = new Set<string>();
    let pageToken: string | undefined;
    for (let page = 0; ; page++) {
      const r = await gmail.listMessages(token, `after:${afterS}`, pageToken, callMs());
      for (const id of r.ids) if (!seen.has(id)) (seen.add(id), newestFirst.push(id));
      pageToken = r.nextPageToken;
      if (!pageToken) break;
      if (page + 1 >= MAX_LIST_PAGES || left() <= 0) {
        report.stoppedEarly = true;
        break;
      }
    }
    return newestFirst.reverse();
  }

  let claude: ModelClient | null | undefined;
  const claudeClient = (): ModelClient | null => {
    if (claude === undefined) {
      try {
        claude = account.anthropic({ timeout: CLAUDE_CLIENT_TIMEOUT_MS }).messages as unknown as ModelClient;
      } catch {
        claude = null; // no Claude key: touches are written without a summary line
      }
    }
    return claude;
  };

  /** Reads and logs; returns the history id to save when the whole batch finished. */
  async function work(db: ClientBase): Promise<string | null> {
    const profile = await gmail.getProfile(token, callMs());
    const ids = await idsToRead();
    if (ids.length > MAX_MESSAGES) report.stoppedEarly = true;
    for (const id of ids.slice(0, MAX_MESSAGES)) {
      if (now() >= deadline) {
        report.stoppedEarly = true;
        break;
      }
      let meta;
      try {
        meta = await gmail.getMessage(token, id, "metadata", callMs());
      } catch (err) {
        if (codeOf(err) !== "not_found") throw err;
        report.scanned++;
        report.skipped++; // deleted since it was listed
        continue;
      }
      report.scanned++;
      // An unsent draft is not engagement: it must never become an "Email out" touch.
      const c = meta.labelIds.includes("DRAFT") ? null : classify(meta, mailbox);
      const targets = c ? await log.findTargets(db, c.external) : [];
      if (!c || targets.length === 0) {
        report.skipped++;
        continue;
      }
      let full;
      try {
        full = await gmail.getMessage(token, id, "full", callMs());
      } catch (err) {
        if (codeOf(err) !== "not_found") throw err;
        report.skipped++;
        continue;
      }
      const client = claudeClient();
      const line = client
        ? await deps.summarize(client, SUMMARY_MODEL_FOR_JOB, { subject: full.headers.subject, text: full.text }, callMs())
        : null;
      const summary = touchSummary({
        direction: c.direction,
        subject: meta.headers.subject,
        line,
        threadId: meta.threadId,
        messageId: meta.id,
      });
      const parsed = new Date(meta.headers.date);
      const at = Number.isNaN(parsed.getTime()) ? new Date(now()) : parsed;
      let wrote = 0;
      for (const t of targets) {
        if (await log.writeTouch(db, t, { at, direction: c.direction, summary, messageId: meta.id, backfill })) wrote++;
      }
      report.logged += wrote;
      if (wrote === 0) report.skipped++;
    }
    return report.stoppedEarly ? null : profile.historyId;
  }

  let outcome: { busy: true } | { historyId: string | null };
  try {
    outcome = await account.withDb(key, async (db) => {
      const got = await db.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS ok", [LOCK_KEY]);
      if (!got.rows[0]?.ok) return { busy: true as const };
      try {
        return { historyId: await work(db) };
      } finally {
        try {
          await db.query("SELECT pg_advisory_unlock($1::bigint)", [LOCK_KEY]);
        } catch {
          // the connection is closed right after; closing releases a session lock too
        }
      }
    });
  } catch (err) {
    const code = codeOf(err);
    await safeRecord(deps, key, { ok: false, error: linkError(code) });
    return { ...report, stoppedEarly: true, error: code };
  }

  if ("busy" in outcome) return { pipelineKey: key, skipped: "busy" };
  // Progress is saved only for a finished batch; otherwise the next run repeats it (guarded inserts).
  await safeRecord(deps, key, outcome.historyId ? { ok: true, historyId: outcome.historyId } : { ok: true });
  return report;
}

export type SyncOwnerEnv = {
  withAccountsDb: typeof withAccountsDb;
  findOwner: typeof findOwner;
  listLinks: typeof listLinks;
  loadAccountRows: typeof loadAccountRows;
  buildAccount: typeof buildAccount;
  recordRun: typeof recordRun;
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
  const store = { recordRun: env.recordRun, withAccountsDb: env.withAccountsDb };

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
          log: { findTargets, writeTouch },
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
