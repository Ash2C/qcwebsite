import { describe, expect, it, vi } from "vitest";
import type { Account } from "../accounts/account";
import { GmailFailure, type GmailMessage } from "./client";
import type { GmailLink, GmailOwner } from "./link";
import type { GmailMailbox } from "./owner";
import { runSync, syncForOwner, type SyncDeps, type SyncOwnerEnv } from "./sync";

const owner: GmailOwner = { customerId: "c1", personId: "p1" };
const mailbox: GmailMailbox = { pipelineKey: "zeroone", address: "vincent@01.co", internalDomains: ["01.co"] };
const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);
const DAY_S = 86_400;

function link(over: Partial<GmailLink> = {}): GmailLink {
  return {
    pipelineKey: "zeroone",
    refreshToken: "rt",
    mailbox: "vincent@01.co",
    historyId: null,
    syncAfter: null,
    lastRunAt: null,
    lastOkAt: null,
    lastError: null,
    // Connected long before the fake mailbox's mail, so that mail is not backfill.
    setAt: new Date(T0 - 365 * DAY_S * 1000),
    ...over,
  };
}

type Headers = GmailMessage["headers"];
function message(id: string, h: Partial<Headers>, text = "", labelIds: string[] = ["INBOX"]): GmailMessage {
  return {
    id,
    threadId: `t-${id}`,
    headers: { from: "", to: "", cc: "", date: "Mon, 30 Nov 2026 09:00:00 +0000", subject: `S ${id}`, "message-id": "", ...h },
    text,
    labelIds,
    internalDate: 0,
  };
}

const external = (id: string) => message(id, { from: "Jane <jane@acme.com>", to: "vincent@01.co" }, `body ${id}`);
const internal = (id: string) => message(id, { from: "pk@01.co", to: "vincent@01.co" });

type Opts = {
  messages?: Record<string, GmailMessage>;
  listIds?: string[];
  historyIds?: string[];
  historyThrows?: GmailFailure;
  refreshThrows?: GmailFailure;
  /** False: another run holds the lease. */
  lease?: boolean;
  targets?: (emails: string[]) => { memberId: string; personEmail: string }[];
  summary?: string | null;
  /** Message ids whose touch already exists for every target. */
  logged?: string[];
  /** The address the token's Gmail profile reports. */
  profileEmail?: string;
  connected?: string[];
  onGetMessage?: (id: string, format: string) => void;
  /** Oldest first; each id gets an internalDate one minute after the previous one. */
  order?: string[];
  /** The CRM's schema version as the fake db answers it (default 2: no groups). */
  schemaVersion?: number;
  /** group_settings rows the fake db answers on v3. */
  groupSettings?: { contact_group: string; process: string; enabled: boolean }[];
  /** Overrides the one-minute spacing: internalDate for the id at position i. */
  timeOf?: (i: number) => number;
};

// Messages in the fake mailbox start a day before T0, one per minute.
const FIRST_MS = T0 - 86_400_000;

function harness(o: Opts = {}) {
  const messages = o.messages ?? {};
  const order = o.order ?? o.listIds ?? Object.keys(messages);
  const times = new Map(order.map((id, i) => [id, o.timeOf ? o.timeOf(i) : FIRST_MS + i * 60_000]));
  const sql: string[] = [];
  const db = {
    query: vi.fn(async (text: string) => {
      sql.push(text);
      if (/schema_migrations/.test(text)) return { rows: [{ v: o.schemaVersion ?? 2 }], rowCount: 1 };
      if (/group_settings/.test(text)) return { rows: o.groupSettings ?? [], rowCount: (o.groupSettings ?? []).length };
      return { rows: [], rowCount: 1 };
    }),
  };
  const connected = o.connected ?? ["zeroone", "traxo"];
  const withDb = vi.fn(async (key: string, fn: (db: unknown) => Promise<unknown>) => {
    if (!connected.includes(key)) throw new Error("not connected");
    return fn(db);
  });
  const account = {
    withDb,
    anthropic: vi.fn(() => ({ messages: { create: vi.fn() } })),
    pipelines: connected.map((k) => ({ key: k, label: k, defaultRole: "x", connected: true })),
  } as unknown as Account;

  const gmail = {
    refreshAccessToken: vi.fn(async () => {
      if (o.refreshThrows) throw o.refreshThrows;
      return "access";
    }),
    getProfile: vi.fn(async () => ({ emailAddress: o.profileEmail ?? "Vincent@01.co", historyId: "900" })),
    listHistory: vi.fn(async () => {
      if (o.historyThrows) throw o.historyThrows;
      return { messageIds: o.historyIds ?? [], historyId: "900" };
    }),
    // Gmail lists newest first, 100 a page, honouring after:/before: (epoch seconds).
    listMessages: vi.fn(async (_t: string, q: string, pageToken?: string, _ms?: number) => {
      const after = Number(/after:(\d+)/.exec(q)?.[1] ?? 0);
      const before = Number(/before:(\d+)/.exec(q)?.[1] ?? Infinity);
      const all = [...(o.listIds ?? order)]
        .filter((id) => {
          const s = Math.floor((times.get(id) ?? 0) / 1000);
          return s > after && s < before;
        })
        .reverse();
      const offset = Number(pageToken ?? 0);
      const ids = all.slice(offset, offset + 100);
      const next = offset + 100 < all.length ? String(offset + 100) : undefined;
      return { ids, threadIdsById: Object.fromEntries(ids.map((i) => [i, `t-${i}`])), ...(next ? { nextPageToken: next } : {}) };
    }),
    getMessage: vi.fn(async (_t: string, id: string, format: "metadata" | "full") => {
      o.onGetMessage?.(id, format);
      const m = { ...(messages[id] ?? internal(id)), internalDate: times.get(id) ?? 0 };
      return format === "full" ? m : { ...m, text: "" };
    }),
  };
  // The order of lease, Gmail and record calls, to check the lease brackets the run.
  const events: string[] = [];
  gmail.refreshAccessToken.mockImplementation(async () => {
    events.push("refresh");
    if (o.refreshThrows) throw o.refreshThrows;
    return "access";
  });
  const store = {
    acquireLease: vi.fn(async (_db: unknown, _o: GmailOwner, _k: string, _ms: number) => {
      events.push("acquire");
      return o.lease ?? true;
    }),
    releaseLease: vi.fn(async (_db: unknown, _o: GmailOwner, _k: string) => {
      events.push("release");
    }),
    recordRun: vi.fn(async (_db: unknown, _o: GmailOwner, _k: string, _r: Record<string, unknown>) => {
      events.push("record");
    }),
    withAccountsDb: vi.fn(async (fn: (db: unknown) => Promise<unknown>) => fn({ accounts: true })),
  };
  const log = {
    findTargets: vi.fn(async (_db: unknown, emails: string[], _groups?: string[]) =>
      o.targets ? o.targets(emails) : emails.includes("jane@acme.com") ? [{ memberId: "mem-jane", personEmail: "jane@acme.com" }] : [],
    ),
    loggedMembers: vi.fn(async (_db: unknown, memberIds: string[], messageId: string) =>
      new Set(o.logged?.includes(messageId) ? memberIds : []),
    ),
    writeTouch: vi.fn(async () => true),
  };
  const summarize = vi.fn(async (_c: unknown, _m: string, _e: unknown, _ms: number) => (o.summary === undefined ? "A short line" : o.summary));
  const deps = (l: GmailLink = link(), mb: GmailMailbox = mailbox): SyncDeps =>
    ({
      gmail,
      store,
      log,
      account,
      owner,
      link: l,
      mailbox: mb,
      oauthClient: { id: "cid", secret: "csec" },
      summarize,
    }) as unknown as SyncDeps;
  return { deps, gmail, store, log, summarize, withDb, db, sql, account, events };
}

const fixedNow = () => T0;

describe("runSync", () => {
  it("passes the email-log groups to findTargets once per run on v3, and nothing on v2", async () => {
    const off = ["relationship", "intel", "audience"].flatMap((g) => [
      { contact_group: g, process: "email_log", enabled: g === "relationship" },
    ]);
    const v3 = harness({ messages: { a: external("a"), b: external("b") }, historyIds: ["a", "b"], schemaVersion: 3, groupSettings: off });
    await runSync(v3.deps(link({ historyId: "500" })), { now: fixedNow });
    expect(v3.log.findTargets.mock.calls.map((c) => c[2])).toEqual([["relationship"], ["relationship"]]);
    expect(v3.sql.filter((q) => /FROM group_settings/.test(q))).toHaveLength(1);
    const v2 = harness({ messages: { a: external("a") }, historyIds: ["a"] });
    await runSync(v2.deps(link({ historyId: "500" })), { now: fixedNow });
    expect(v2.log.findTargets.mock.calls[0]).toHaveLength(2);
  });

  it("logs the contact message, skips the all-internal one, writes with backfill false on the hourly run", async () => {
    const h = harness({ messages: { a: external("a"), b: internal("b") }, historyIds: ["a", "b"] });
    const r = await runSync(h.deps(link({ historyId: "500" })), { now: fixedNow });
    expect(r).toMatchObject({ pipelineKey: "zeroone", scanned: 2, logged: 1, skipped: 1, stoppedEarly: false });
    expect(h.log.writeTouch).toHaveBeenCalledTimes(1);
    const [, target, args] = h.log.writeTouch.mock.calls[0] as unknown as [unknown, unknown, Record<string, unknown>];
    expect(target).toEqual({ memberId: "mem-jane", personEmail: "jane@acme.com" });
    expect(args).toMatchObject({ direction: "in", messageId: "a", backfill: false });
    expect(String(args.summary)).toMatch(/^Email in: S a - A short line \(gmail:.*\) \[gm:a\]$/);
    expect(args.at).toEqual(new Date("2026-11-30T09:00:00Z"));
    // Full fetch only for the message that has a target.
    expect(h.gmail.getMessage.mock.calls.filter((c) => c[2] === "full").map((c) => c[1])).toEqual(["a"]);
    expect(h.store.recordRun).toHaveBeenCalledWith({ accounts: true }, owner, "zeroone", { ok: true, historyId: "900" });
  });

  it("makes one Claude client for the whole run, labelled as email summaries for the usage log", async () => {
    const h = harness({ messages: { a: external("a"), b: external("b") }, historyIds: ["a", "b"] });
    await runSync(h.deps(link({ historyId: "500" })), { now: fixedNow });
    expect(h.summarize).toHaveBeenCalledTimes(2);
    expect(vi.mocked(h.account.anthropic).mock.calls).toEqual([[{ timeout: expect.any(Number), action: "email_summary" }]]);
  });

  it("a lookback rewinds to now minus lookbackDays and lists with an after: query, skipping history", async () => {
    const h = harness({ messages: { a: external("a") } });
    await runSync(h.deps(link({ historyId: "500" })), { now: fixedNow, lookbackDays: 30 });
    expect(h.gmail.listHistory).not.toHaveBeenCalled();
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${T0 / 1000 - 30 * DAY_S - 1}`);
    // Mail received after the link was connected is not backfill, lookback or not.
    expect((h.log.writeTouch.mock.calls[0] as unknown as [unknown, unknown, { backfill: boolean }])[2].backfill).toBe(false);
  });

  it("backfill is per message: mail received before set_at gets the same-day guard, mail after it does not", async () => {
    const h = harness({ messages: { a: external("a"), b: external("b") } });
    // a at FIRST_MS, b one minute later; connected between them.
    await runSync(h.deps(link({ setAt: new Date(FIRST_MS + 30_000) })), { now: fixedNow });
    const calls = h.log.writeTouch.mock.calls as unknown as [unknown, unknown, { messageId: string; backfill: boolean }][];
    expect(calls.map((c) => [c[2].messageId, c[2].backfill])).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });

  it("first run with no history id looks back 90 days, not as backfill", async () => {
    const h = harness({ messages: { a: external("a") } });
    await runSync(h.deps(), { now: fixedNow });
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${T0 / 1000 - 90 * DAY_S}`);
    expect((h.log.writeTouch.mock.calls[0] as unknown as [unknown, unknown, { backfill: boolean }])[2].backfill).toBe(false);
  });

  it("a zeroone link never opens any pipeline database but zeroone, even with traxo connected", async () => {
    const h = harness({
      messages: { a: external("a"), b: internal("b"), c: external("c") },
      historyIds: ["a", "b", "c"],
      connected: ["zeroone", "traxo"],
    });
    await runSync(h.deps(link({ historyId: "500" })), { now: fixedNow });
    expect(h.withDb).toHaveBeenCalled();
    for (const call of h.withDb.mock.calls) expect(call[0]).toBe("zeroone");
    // One pipeline connection for the whole run.
    expect(h.withDb).toHaveBeenCalledTimes(1);
  });

  it("history expired (not_found) falls back to an after: query from last_ok_at and completes", async () => {
    const lastOk = new Date(T0 - 30 * 3_600_000);
    const h = harness({ messages: { a: external("a") }, historyThrows: new GmailFailure("not_found") });
    const r = await runSync(h.deps(link({ historyId: "500", lastOkAt: lastOk })), { now: fixedNow });
    expect(h.gmail.listMessages).toHaveBeenCalledTimes(1);
    // Five minutes before the last good run, for mail that arrived while it ran.
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${Math.floor(lastOk.getTime() / 1000) - 300}`);
    expect(r).toMatchObject({ logged: 1, stoppedEarly: false });
    expect(r).not.toHaveProperty("error");
    expect(h.store.recordRun).toHaveBeenCalledWith(expect.anything(), owner, "zeroone", {
      ok: true,
      historyId: "900",
      syncAfter: null,
    });
  });

  it("history expired with no last_ok_at falls back to two days", async () => {
    const h = harness({ historyThrows: new GmailFailure("not_found") });
    await runSync(h.deps(link({ historyId: "500" })), { now: fixedNow });
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${T0 / 1000 - 2 * DAY_S}`);
  });

  it("250 ids in time mode: the oldest 200, then a watermark; the next run does the rest and saves the history id", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `m${String(i).padStart(3, "0")}`);
    const h = harness({ listIds: ids });
    const r = await runSync(h.deps(), { now: fixedNow });
    const fetched = h.gmail.getMessage.mock.calls.map((c) => c[1]);
    expect(fetched).toHaveLength(200);
    expect(fetched[0]).toBe("m000");
    expect(fetched[199]).toBe("m199");
    expect(r).toMatchObject({ scanned: 200, stoppedEarly: true });
    expect(h.store.recordRun).toHaveBeenCalledTimes(1);
    const mark = new Date(FIRST_MS + 199 * 60_000); // the 200th message's internalDate
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: mark });

    // Second run: the link now carries the watermark (and still no history id).
    h.gmail.getMessage.mockClear();
    h.store.recordRun.mockClear();
    const r2 = await runSync(h.deps(link({ syncAfter: mark, lastOkAt: new Date(T0) })), { now: fixedNow });
    expect(h.gmail.listMessages.mock.calls.at(-1)?.[1]).toBe(`after:${Math.floor(mark.getTime() / 1000) - 1}`);
    const fetched2 = h.gmail.getMessage.mock.calls.map((c) => c[1]);
    // One second of overlap: the boundary message is seen again (the guarded insert skips it).
    expect(fetched2[0]).toBe("m199");
    expect(fetched2.slice(1)).toEqual(ids.slice(200));
    expect(r2).toMatchObject({ scanned: 51, stoppedEarly: false });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, historyId: "900", syncAfter: null });
  });

  it("a watermark wins over a history id; history is not read", async () => {
    const mark = new Date(FIRST_MS + 10 * 60_000);
    const h = harness({ listIds: ["a", "b"] });
    await runSync(h.deps(link({ historyId: "500", syncAfter: mark })), { now: fixedNow });
    expect(h.gmail.listHistory).not.toHaveBeenCalled();
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${Math.floor(mark.getTime() / 1000) - 1}`);
  });

  it("a manual lookback rewinds a newer watermark to now minus lookbackDays and saves that run's cursor", async () => {
    const h = harness({ listIds: ["a"] });
    await runSync(h.deps(link({ historyId: "500", syncAfter: new Date(T0 - 3_600_000) })), { now: fixedNow, lookbackDays: 7 });
    expect(h.gmail.listHistory).not.toHaveBeenCalled();
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${T0 / 1000 - 7 * DAY_S - 1}`);
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, historyId: "900", syncAfter: null });
  });

  it("a manual lookback never moves an older watermark forward", async () => {
    const mark = new Date(T0 - 30 * DAY_S * 1000);
    const h = harness({ listIds: ["a", "b"] });
    await runSync(h.deps(link({ syncAfter: mark })), { now: fixedNow, lookbackDays: 2 });
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${mark.getTime() / 1000 - 1}`);
  });

  it("a 7-day run, then --days 90 rewinds and later runs carry on until drained, then history mode", async () => {
    // 300 messages spread over the last 89 days, oldest first.
    const ids = Array.from({ length: 300 }, (_, i) => `r${String(i).padStart(3, "0")}`);
    const step = Math.floor((89 * DAY_S * 1000) / 300);
    const timeOf = (i: number) => T0 - 89 * DAY_S * 1000 + i * step;
    const h = harness({ listIds: ids, timeOf });

    // gmail sync --days 7 on a fresh link: only the last week, drained, history id saved.
    const r1 = await runSync(h.deps(), { now: fixedNow, lookbackDays: 7 });
    const week = ids.filter((_, i) => timeOf(i) > T0 - 7 * DAY_S * 1000);
    expect(week.length).toBeGreaterThan(0);
    expect(r1).toMatchObject({ scanned: week.length, stoppedEarly: false });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, historyId: "900", syncAfter: null });

    // gmail sync --days 90: rewinds past the history id, takes the oldest 200, saves a watermark.
    h.gmail.getMessage.mockClear();
    h.store.recordRun.mockClear();
    const r2 = await runSync(h.deps(link({ historyId: "900", lastOkAt: new Date(T0) })), { now: fixedNow, lookbackDays: 90 });
    expect(h.gmail.listMessages.mock.calls.at(-1)?.[1]).toBe(`after:${T0 / 1000 - 90 * DAY_S - 1}`);
    expect(r2).toMatchObject({ scanned: 200, stoppedEarly: true });
    const mark = new Date(timeOf(199));
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: mark });

    // The next run (cron or a plain gmail sync) goes on from the watermark and drains it.
    h.gmail.getMessage.mockClear();
    h.gmail.listHistory.mockClear();
    h.store.recordRun.mockClear();
    const r3 = await runSync(h.deps(link({ historyId: "900", syncAfter: mark, lastOkAt: new Date(T0) })), { now: fixedNow });
    expect(h.gmail.listHistory).not.toHaveBeenCalled();
    expect(r3).toMatchObject({ scanned: 101, stoppedEarly: false }); // the boundary message again, then the rest
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, historyId: "900", syncAfter: null });
  });

  it("refuses a link whose stored mailbox is not the configured address: nothing read or written", async () => {
    const h = harness({ messages: { a: external("a") } });
    const r = await runSync(h.deps(link({ mailbox: "someone@else.com" })), { now: fixedNow });
    expect(r).toMatchObject({ error: "failed", scanned: 0, logged: 0 });
    expect(h.gmail.refreshAccessToken).not.toHaveBeenCalled();
    expect(h.withDb).not.toHaveBeenCalled();
    expect(h.store.recordRun).toHaveBeenCalledWith(expect.anything(), owner, "zeroone", { ok: false, error: "failed" });
  });

  it("refuses a token whose Gmail profile is another address: nothing listed or written", async () => {
    const h = harness({ messages: { a: external("a") }, profileEmail: "other@01.co" });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(r).toMatchObject({ error: "failed", scanned: 0, logged: 0 });
    expect(h.gmail.listMessages).not.toHaveBeenCalled();
    expect(h.gmail.listHistory).not.toHaveBeenCalled();
    expect(h.gmail.getMessage).not.toHaveBeenCalled();
    expect(h.withDb).not.toHaveBeenCalled();
    expect(h.store.recordRun).toHaveBeenCalledWith(expect.anything(), owner, "zeroone", { ok: false, error: "failed" });
    expect(h.events).toEqual(["acquire", "refresh", "record", "release"]);
  });

  it("a rerun over a message already logged for every target makes no full fetch and no summary call", async () => {
    const h = harness({ messages: { a: external("a") }, logged: ["a"] });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(h.log.loggedMembers).toHaveBeenCalledWith(expect.anything(), ["mem-jane"], "a");
    expect(h.summarize).not.toHaveBeenCalled();
    expect(h.gmail.getMessage.mock.calls.filter((c) => c[2] === "full")).toHaveLength(0);
    expect(h.log.writeTouch).not.toHaveBeenCalled();
    expect(r).toMatchObject({ scanned: 1, logged: 0, skipped: 1 });
  });

  it("only the targets still missing the touch are written", async () => {
    const h = harness({
      messages: { a: external("a") },
      targets: () => [
        { memberId: "mem-jane", personEmail: "jane@acme.com" },
        { memberId: "mem-org", personEmail: "jane@acme.com" },
      ],
    });
    h.log.loggedMembers.mockImplementationOnce(async () => new Set(["mem-jane"]));
    await runSync(h.deps(), { now: fixedNow });
    expect(h.summarize).toHaveBeenCalledTimes(1);
    expect(h.log.writeTouch.mock.calls.map((c) => (c as unknown as [unknown, { memberId: string }])[1].memberId)).toEqual(["mem-org"]);
  });

  it("history overflow then a time listing that runs out of time pins the window start; the next run lists from it again", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `h${String(i).padStart(3, "0")}`);
    const lastOk = new Date(FIRST_MS - 3_600_000);
    const fallbackS = Math.floor(lastOk.getTime() / 1000) - 300;
    let t = T0;
    const h = harness({ listIds: ids, historyIds: ids });
    h.gmail.listMessages.mockImplementationOnce(async () => {
      t = T0 + 45_000; // the listing eats the budget
      return { ids: ids.slice(-100).reverse(), threadIdsById: {}, nextPageToken: "100" };
    });
    const r = await runSync(h.deps(link({ historyId: "500", lastOkAt: lastOk })), { now: () => t });
    expect(h.gmail.getMessage).not.toHaveBeenCalled();
    expect(r).toMatchObject({ scanned: 0, stoppedEarly: true });
    const save = h.store.recordRun.mock.calls[0][3] as { ok: boolean; syncAfter: Date; historyId?: string };
    expect(save).toEqual({ ok: true, syncAfter: new Date((fallbackS + 1) * 1000) });

    // Next run (last_ok_at has moved on): it lists from the original start, not the new last_ok_at.
    h.gmail.listMessages.mockClear();
    t = T0 + 3_600_000;
    await runSync(h.deps(link({ historyId: "500", lastOkAt: new Date(T0), syncAfter: save.syncAfter })), { now: () => t });
    expect(h.gmail.listHistory).toHaveBeenCalledTimes(1);
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${fallbackS}`);
  });

  it("history mode with nothing handled pins the fallback start", async () => {
    let t = T0;
    const h = harness({ listIds: ["a"], historyIds: ["a"] });
    h.gmail.listHistory.mockImplementationOnce(async () => {
      t = T0 + 45_000;
      return { messageIds: ["a"], historyId: "900" };
    });
    await runSync(h.deps(link({ historyId: "500" })), { now: () => t });
    expect(h.gmail.getMessage).not.toHaveBeenCalled();
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: new Date((T0 / 1000 - 2 * DAY_S + 1) * 1000) });
  });

  it("never records an ok run with nothing to save", async () => {
    let t = T0;
    const h = harness({ listIds: ["a"] });
    h.gmail.listMessages.mockImplementationOnce(async () => {
      t = T0 + 45_000;
      return { ids: ["a"], threadIdsById: {}, nextPageToken: "1" };
    });
    await runSync(h.deps(), { now: () => t });
    const save = h.store.recordRun.mock.calls[0][3] as Record<string, unknown>;
    expect(save.historyId !== undefined || save.syncAfter instanceof Date).toBe(true);
  });

  it("history listing more than 200 new ids switches to time mode", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `h${String(i).padStart(3, "0")}`);
    const lastOk = new Date(FIRST_MS - 3_600_000);
    const h = harness({ listIds: ids, historyIds: ids });
    const r = await runSync(h.deps(link({ historyId: "500", lastOkAt: lastOk })), { now: fixedNow });
    expect(h.gmail.listHistory).toHaveBeenCalledTimes(1);
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${Math.floor(lastOk.getTime() / 1000) - 300}`);
    expect(h.gmail.getMessage.mock.calls.map((c) => c[1])).toEqual(ids.slice(0, 200));
    expect(r).toMatchObject({ scanned: 200, stoppedEarly: true });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: new Date(FIRST_MS + 199 * 60_000) });
  });

  it("history mode stopped by the clock saves a watermark instead of the history id", async () => {
    let t = T0;
    const h = harness({ listIds: ["a", "b", "c"], historyIds: ["a", "b", "c"], onGetMessage: (id) => {
      if (id === "a") t = T0 + 45_000;
    } });
    await runSync(h.deps(link({ historyId: "500" })), { now: () => t });
    // The oldest handled message less the five-minute margin.
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: new Date(FIRST_MS - 300_000) });
  });

  it("more than 5,000 listed ids: the window is halved with before: and its end becomes the watermark", async () => {
    const ids = Array.from({ length: 6000 }, (_, i) => `x${i}`);
    // Ids one minute apart from FIRST_MS run past T0; list from just before the first.
    const h = harness({ listIds: ids });
    const startS = Math.floor(FIRST_MS / 1000) - 1;
    const r = await runSync(h.deps(link({ syncAfter: new Date(startS * 1000 + 1000) })), { now: fixedNow, deadline: T0 + 45_000 });
    const queries = h.gmail.listMessages.mock.calls.map((c) => c[1]);
    expect(queries.some((q) => /before:\d+/.test(q))).toBe(true);
    expect(h.gmail.getMessage.mock.calls[0][1]).toBe("x0");
    expect(r).toMatchObject({ scanned: 200, stoppedEarly: true });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: new Date(FIRST_MS + 199 * 60_000) });
  });

  it("a window halved by before: that finishes saves the window end as the watermark, not the history id", async () => {
    const ids = Array.from({ length: 5100 }, (_, i) => `y${i}`);
    // 100 old messages, then 5,000 in the last hour: halving leaves only the old 100 in the window.
    const h = harness({
      listIds: ids,
      timeOf: (i) => (i < 100 ? FIRST_MS + i * 60_000 : T0 - 3_600_000 + i * 10),
    });
    const startS = Math.floor(FIRST_MS / 1000) - 1;
    const r = await runSync(h.deps(link({ syncAfter: new Date((startS + 1) * 1000) })), { now: fixedNow });
    const last = h.gmail.listMessages.mock.calls.at(-1)?.[1] ?? "";
    const before = Number(/before:(\d+)/.exec(last)?.[1]);
    expect(before).toBeGreaterThan(startS);
    expect(r).toMatchObject({ scanned: 100, stoppedEarly: false });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: new Date(before * 1000) });
  });

  it("stops when 45 s have passed after the third message", async () => {
    let t = T0;
    const h = harness({
      listIds: ["a", "b", "c", "d", "e"],
      onGetMessage: (id) => {
        if (id === "c") t = T0 + 45_000;
      },
    });
    const r = await runSync(h.deps(), { now: () => t });
    expect(h.gmail.getMessage.mock.calls.map((c) => c[1])).toEqual(["a", "b", "c"]);
    expect(r).toMatchObject({ scanned: 3, stoppedEarly: true });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true, syncAfter: new Date(FIRST_MS + 2 * 60_000) });
  });

  it("token rejected on refresh: no Gmail list calls, records token_rejected", async () => {
    const h = harness({ refreshThrows: new GmailFailure("token_rejected") });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(h.gmail.listMessages).not.toHaveBeenCalled();
    expect(h.gmail.listHistory).not.toHaveBeenCalled();
    expect(h.gmail.getProfile).not.toHaveBeenCalled();
    expect(h.withDb).not.toHaveBeenCalled();
    expect(r).toMatchObject({ error: "token_rejected", scanned: 0 });
    expect(h.store.recordRun).toHaveBeenCalledWith(expect.anything(), owner, "zeroone", { ok: false, error: "token_rejected" });
  });

  it("summarizer returning null still writes the touch, with no summary line", async () => {
    const h = harness({ messages: { a: external("a") }, summary: null });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(r).toMatchObject({ logged: 1 });
    const args = (h.log.writeTouch.mock.calls[0] as unknown as [unknown, unknown, { summary: string }])[2];
    expect(args.summary).toMatch(/^Email in: S a \(gmail:.*\) \[gm:a\]$/);
  });

  it("uses the summary model and the account's Claude client", async () => {
    const h = harness({ messages: { a: external("a") } });
    await runSync(h.deps(), { now: fixedNow });
    expect(h.summarize.mock.calls[0][1]).toBe("claude-haiku-5-5");
    expect((h.summarize.mock.calls[0] as unknown[])[2]).toEqual({ subject: "S a", text: "body a" });
  });

  it("skips Gmail drafts: an unsent draft is never logged", async () => {
    const draft = message("d", { from: "vincent@01.co", to: "jane@acme.com" }, "draft body", ["DRAFT"]);
    const h = harness({ messages: { d: draft } });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(h.log.findTargets).not.toHaveBeenCalled();
    expect(h.log.writeTouch).not.toHaveBeenCalled();
    expect(r).toMatchObject({ scanned: 1, logged: 0, skipped: 1 });
  });

  it("another run holds the lease: reports busy, reads nothing, records nothing, releases nothing", async () => {
    const h = harness({ messages: { a: external("a") }, lease: false });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(r).toEqual({ pipelineKey: "zeroone", skipped: "busy" });
    expect(h.gmail.refreshAccessToken).not.toHaveBeenCalled();
    expect(h.gmail.getMessage).not.toHaveBeenCalled();
    expect(h.withDb).not.toHaveBeenCalled();
    expect(h.store.recordRun).not.toHaveBeenCalled();
    expect(h.store.releaseLease).not.toHaveBeenCalled();
  });

  it("takes a 120 s lease on this link before any Gmail call, records while holding it, then releases", async () => {
    const h = harness({ messages: { a: external("a") } });
    await runSync(h.deps(), { now: fixedNow });
    expect(h.store.acquireLease.mock.calls[0].slice(1)).toEqual([owner, "zeroone", 120_000]);
    expect(h.store.releaseLease.mock.calls[0].slice(1)).toEqual([owner, "zeroone"]);
    expect(h.events).toEqual(["acquire", "refresh", "record", "release"]);
    expect(h.sql.some((q) => /advisory/i.test(q))).toBe(false);
  });

  it("releases the lease after a token rejection too", async () => {
    const h = harness({ refreshThrows: new GmailFailure("token_rejected") });
    await runSync(h.deps(), { now: fixedNow });
    expect(h.events).toEqual(["acquire", "refresh", "record", "release"]);
  });

  it("a Gmail failure mid-run stops, records the code, saves no history id", async () => {
    const h = harness({ listIds: ["a", "b"] });
    h.gmail.getMessage.mockImplementationOnce(async () => {
      throw new GmailFailure("busy");
    });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(r).toMatchObject({ error: "busy", stoppedEarly: true });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: false, error: "busy" });
    expect(h.events.at(-1)).toBe("release");
  });

  it("a deleted message (not_found) is skipped and the run goes on", async () => {
    const h = harness({ messages: { b: external("b") }, listIds: ["a", "b"] });
    h.gmail.getMessage.mockImplementationOnce(async () => {
      throw new GmailFailure("not_found");
    });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(r).toMatchObject({ scanned: 2, logged: 1, skipped: 1, stoppedEarly: false });
  });

  it("logs nothing but counts and codes", async () => {
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    for (const s of spies) s.mockImplementation(() => undefined);
    const h = harness({ messages: { a: external("a") }, historyThrows: new GmailFailure("not_found") });
    await runSync(h.deps(link({ historyId: "1" })), { now: fixedNow });
    const printed = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    for (const s of spies) s.mockRestore();
    for (const secret of ["jane@acme.com", "vincent@01.co", "S a", "body a", "access", "rt", "csec", "A short line"]) {
      expect(printed).not.toContain(secret);
    }
  });
});

describe("syncForOwner", () => {
  function env(o: { owner?: GmailOwner | null; links?: GmailLink[]; times?: number[] } = {}) {
    const recordRun = vi.fn(async () => undefined);
    const runSyncFn = vi.fn(async (deps: SyncDeps) => ({
      pipelineKey: deps.link.pipelineKey,
      scanned: 0,
      logged: 0,
      skipped: 0,
      stoppedEarly: false,
    }));
    const account = { withDb: vi.fn(), anthropic: vi.fn() } as unknown as Account;
    const e: SyncOwnerEnv = {
      withAccountsDb: (async (fn: (db: unknown) => Promise<unknown>) => fn({})) as SyncOwnerEnv["withAccountsDb"],
      findOwner: vi.fn(async () => (o.owner === undefined ? owner : o.owner)),
      listLinks: vi.fn(async () => o.links ?? [link()]),
      loadAccountRows: vi.fn(async () => ({}) as never),
      buildAccount: vi.fn(() => account),
      recordRun,
      acquireLease: vi.fn(async () => true),
      releaseLease: vi.fn(async () => undefined),
      runSync: runSyncFn as unknown as SyncOwnerEnv["runSync"],
      oauthClientFor: vi.fn(() => ({ id: "cid", secret: "csec" })),
    };
    return { e, recordRun, runSyncFn };
  }

  it("no owner or no links: not_connected", async () => {
    expect(await syncForOwner({ now: fixedNow }, env({ owner: null }).e)).toEqual({ skipped: "not_connected" });
    expect(await syncForOwner({ now: fixedNow }, env({ links: [] }).e)).toEqual({ skipped: "not_connected" });
  });

  it("runs each link with its own mailbox", async () => {
    const { e, runSyncFn } = env();
    const r = await syncForOwner({ now: fixedNow }, e);
    expect(r).toEqual([{ pipelineKey: "zeroone", scanned: 0, logged: 0, skipped: 0, stoppedEarly: false }]);
    const deps = runSyncFn.mock.calls[0][0];
    expect(deps.mailbox.address).toBe("vincent@01.co");
    expect(deps.link.pipelineKey).toBe("zeroone");
  });

  it("a link with no configured mailbox is never synced and is recorded as failed", async () => {
    const { e, runSyncFn, recordRun } = env({ links: [link({ pipelineKey: "nomailbox" })] });
    const r = await syncForOwner({ now: fixedNow }, e);
    expect(runSyncFn).not.toHaveBeenCalled();
    expect(recordRun).toHaveBeenCalledWith(expect.anything(), owner, "nomailbox", { ok: false, error: "failed" });
    expect(r).toEqual([{ pipelineKey: "nomailbox", scanned: 0, logged: 0, skipped: 0, stoppedEarly: false, error: "failed" }]);
  });

  it("a link with no OAuth client is never synced and is recorded as failed", async () => {
    const { e, runSyncFn, recordRun } = env();
    (e.oauthClientFor as ReturnType<typeof vi.fn>).mockReturnValue(null);
    await syncForOwner({ now: fixedNow }, e);
    expect(runSyncFn).not.toHaveBeenCalled();
    expect(recordRun).toHaveBeenCalledWith(expect.anything(), owner, "zeroone", { ok: false, error: "failed" });
  });

  it("links share one 45 s budget: no new link starts with under 10 s left", async () => {
    let t = T0;
    const { e, runSyncFn } = env({ links: [link(), link()] });
    runSyncFn.mockImplementationOnce(async (deps: SyncDeps) => {
      t = T0 + 36_000;
      return { pipelineKey: deps.link.pipelineKey, scanned: 0, logged: 0, skipped: 0, stoppedEarly: false };
    });
    const r = await syncForOwner({ now: () => t }, e);
    expect(runSyncFn).toHaveBeenCalledTimes(1);
    expect((runSyncFn.mock.calls[0] as unknown as [SyncDeps, { deadline: number }])[1].deadline).toBe(T0 + 45_000);
    expect(r).toHaveLength(2);
    expect((r as unknown[])[1]).toMatchObject({ pipelineKey: "zeroone", scanned: 0, stoppedEarly: true });
  });
});
