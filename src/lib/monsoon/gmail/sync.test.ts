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
    lastRunAt: null,
    lastOkAt: null,
    lastError: null,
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
  lock?: boolean;
  targets?: (emails: string[]) => { memberId: string; personEmail: string }[];
  summary?: string | null;
  connected?: string[];
  onGetMessage?: (id: string, format: string) => void;
};

function harness(o: Opts = {}) {
  const messages = o.messages ?? {};
  const sql: string[] = [];
  const db = {
    query: vi.fn(async (text: string) => {
      sql.push(text);
      if (text.includes("pg_try_advisory_lock")) return { rows: [{ ok: o.lock ?? true }], rowCount: 1 };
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
    getProfile: vi.fn(async () => ({ emailAddress: "vincent@01.co", historyId: "900" })),
    listHistory: vi.fn(async () => {
      if (o.historyThrows) throw o.historyThrows;
      return { messageIds: o.historyIds ?? [], historyId: "900" };
    }),
    // Gmail lists newest first.
    listMessages: vi.fn(async (_t: string, _q: string, _p?: string, _ms?: number) => {
      const ids = [...(o.listIds ?? Object.keys(messages))].reverse();
      return { ids, threadIdsById: Object.fromEntries(ids.map((i) => [i, `t-${i}`])) };
    }),
    getMessage: vi.fn(async (_t: string, id: string, format: "metadata" | "full") => {
      o.onGetMessage?.(id, format);
      const m = messages[id] ?? internal(id);
      return format === "full" ? m : { ...m, text: "" };
    }),
  };
  const store = {
    recordRun: vi.fn(async (_db: unknown, _o: GmailOwner, _k: string, _r: Record<string, unknown>) => undefined),
    withAccountsDb: vi.fn(async (fn: (db: unknown) => Promise<unknown>) => fn({ accounts: true })),
  };
  const log = {
    findTargets: vi.fn(async (_db: unknown, emails: string[]) =>
      o.targets ? o.targets(emails) : emails.includes("jane@acme.com") ? [{ memberId: "mem-jane", personEmail: "jane@acme.com" }] : [],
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
  return { deps, gmail, store, log, summarize, withDb, db, sql, account };
}

const fixedNow = () => T0;

describe("runSync", () => {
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

  it("passes backfill true when a lookback is given and lists with an after: query", async () => {
    const h = harness({ messages: { a: external("a") } });
    await runSync(h.deps(link({ historyId: "500" })), { now: fixedNow, lookbackDays: 30 });
    expect(h.gmail.listHistory).not.toHaveBeenCalled();
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${T0 / 1000 - 30 * DAY_S}`);
    expect((h.log.writeTouch.mock.calls[0] as unknown as [unknown, unknown, { backfill: boolean }])[2].backfill).toBe(true);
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
    const lastOk = new Date(T0 - 5 * 3_600_000);
    const h = harness({ messages: { a: external("a") }, historyThrows: new GmailFailure("not_found") });
    const r = await runSync(h.deps(link({ historyId: "500", lastOkAt: lastOk })), { now: fixedNow });
    expect(h.gmail.listMessages).toHaveBeenCalledTimes(1);
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${Math.floor(lastOk.getTime() / 1000)}`);
    expect(r).toMatchObject({ logged: 1, stoppedEarly: false });
    expect(r).not.toHaveProperty("error");
    expect(h.store.recordRun).toHaveBeenCalledWith(expect.anything(), owner, "zeroone", { ok: true, historyId: "900" });
  });

  it("history expired with no last_ok_at falls back to two days", async () => {
    const h = harness({ historyThrows: new GmailFailure("not_found") });
    await runSync(h.deps(link({ historyId: "500" })), { now: fixedNow });
    expect(h.gmail.listMessages.mock.calls[0][1]).toBe(`after:${T0 / 1000 - 2 * DAY_S}`);
  });

  it("250 ids: fetches only the 200 oldest, stops early, saves no history id", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `m${String(i).padStart(3, "0")}`);
    const h = harness({ listIds: ids });
    const r = await runSync(h.deps(), { now: fixedNow });
    const fetched = h.gmail.getMessage.mock.calls.map((c) => c[1]);
    expect(fetched).toHaveLength(200);
    expect(fetched[0]).toBe("m000");
    expect(fetched[199]).toBe("m199");
    expect(r).toMatchObject({ scanned: 200, stoppedEarly: true });
    expect(h.store.recordRun).toHaveBeenCalledTimes(1);
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true });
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
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: true });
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

  it("another run holds the lock: reports busy, fetches nothing, saves nothing", async () => {
    const h = harness({ messages: { a: external("a") }, lock: false });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(r).toEqual({ pipelineKey: "zeroone", skipped: "busy" });
    expect(h.gmail.getMessage).not.toHaveBeenCalled();
    expect(h.store.recordRun).not.toHaveBeenCalled();
    expect(h.sql.some((s) => s.includes("pg_advisory_unlock"))).toBe(false);
  });

  it("takes the lock before any write and releases it afterwards", async () => {
    const h = harness({ messages: { a: external("a") } });
    await runSync(h.deps(), { now: fixedNow });
    expect(h.sql[0]).toContain("pg_try_advisory_lock");
    expect(h.sql[h.sql.length - 1]).toContain("pg_advisory_unlock");
  });

  it("a Gmail failure mid-run stops, records the code, saves no history id", async () => {
    const h = harness({ listIds: ["a", "b"] });
    h.gmail.getMessage.mockImplementationOnce(async () => {
      throw new GmailFailure("busy");
    });
    const r = await runSync(h.deps(), { now: fixedNow });
    expect(r).toMatchObject({ error: "busy", stoppedEarly: true });
    expect(h.store.recordRun.mock.calls[0][3]).toEqual({ ok: false, error: "busy" });
    expect(h.sql[h.sql.length - 1]).toContain("pg_advisory_unlock");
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
    const { e, runSyncFn, recordRun } = env({ links: [link({ pipelineKey: "traxo" })] });
    const r = await syncForOwner({ now: fixedNow }, e);
    expect(runSyncFn).not.toHaveBeenCalled();
    expect(recordRun).toHaveBeenCalledWith(expect.anything(), owner, "traxo", { ok: false, error: "failed" });
    expect(r).toEqual([{ pipelineKey: "traxo", scanned: 0, logged: 0, skipped: 0, stoppedEarly: false, error: "failed" }]);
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
