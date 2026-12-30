import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const matchDirection = vi.fn();
vi.mock("@/lib/monsoon/rain/plan", () => ({ matchDirection: (...args: unknown[]) => matchDirection(...args) }));
const todosReady = vi.fn();
const listTodos = vi.fn();
vi.mock("@/lib/monsoon/todos", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/todos")>()),
  todosReady: (...args: unknown[]) => todosReady(...args),
  listTodos: (...args: unknown[]) => listTodos(...args),
}));
vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { POST } from "./route";

const FAKE_CLAUDE = { fake: "claude" };
const FAKE_DB = { query: vi.fn() };
const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DONE = "33333333-3333-4333-8333-333333333333";
const MINE = { id: ID, title: "triage: LP fit, introducer, or remove", mine: true, status: "open" };
const THEIRS = { id: OTHER, title: "Call Bob", mine: false, status: "open" };
const RESULT = { matches: [{ todoId: ID, direction: "Drop if not an allocator" }], say: "One triage To Do." };
const NOTHING = { matches: [], say: "I could not tell which To Dos you mean." };
let account: ReturnType<typeof fakeAccount>;

function req(body: unknown, raw?: string): Request {
  return new Request("http://localhost/api/monsoon/rain/direct", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
}
const valid = (over: Record<string, unknown> = {}) => ({
  estate: "main",
  today: "2026-12-28",
  text: " drop anyone who isn't an allocator ",
  ids: [ID],
  ...over,
});
const manyIds = (n: number) => Array.from({ length: n }, (_, i) => `${i}`.padStart(36, "0"));

beforeEach(() => {
  vi.setSystemTime("2026-12-28T12:00:00Z"); // the day the requests say it is
  matchDirection.mockReset().mockResolvedValue(RESULT);
  todosReady.mockReset().mockResolvedValue(true);
  listTodos.mockReset().mockResolvedValue({ open: [MINE, THEIRS], done: [{ id: DONE, mine: true, status: "done" }] });
  FAKE_DB.query.mockReset();
  account = fakeAccount({ claude: FAKE_CLAUDE, model: "claude-test-1", db: FAKE_DB });
  signInAs(account);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("POST /api/monsoon/rain/direct", () => {
  it("labels its call for the usage log", async () => {
    const anthropic = vi.spyOn(account, "anthropic");
    expect((await POST(req(valid()))).status).toBe(200);
    expect(anthropic.mock.calls).toEqual([[{ timeout: 45_000, action: "rain_direct" }]]);
  });

  it("answers 401 signed out and does not call the model", async () => {
    signOut();
    expect((await POST(req(valid()))).status).toBe(401);
    expect(matchDirection).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed JSON", null, "{nope"],
    ["a body that is not an object", [1], undefined],
    ["no text", valid({ text: undefined }), undefined],
    ["blank text", valid({ text: "   " }), undefined],
    ["1001 characters", valid({ text: "x".repeat(1001) }), undefined],
    ["no ids", valid({ ids: undefined }), undefined],
    ["0 ids", valid({ ids: [] }), undefined],
    ["201 ids", valid({ ids: manyIds(201) }), undefined],
    ["a non-string id", valid({ ids: [5] }), undefined],
    ["an unknown estate", valid({ estate: "nope" }), undefined],
  ])("400 on %s", async (_n, body, raw) => {
    expect((await POST(req(body, raw))).status).toBe(400);
    expect(listTodos).not.toHaveBeenCalled();
    expect(matchDirection).not.toHaveBeenCalled();
  });

  it("413 on an over-size body, before the CRM is read", async () => {
    const res = await POST(req(valid({ text: "x".repeat(20_000) })));
    expect(res.status).toBe(413);
    expect(listTodos).not.toHaveBeenCalled();
    expect(matchDirection).not.toHaveBeenCalled();
  });

  it("accepts 1000 characters and 200 ids", async () => {
    const res = await POST(req(valid({ text: "é".repeat(1000), ids: [...manyIds(199), ID] })));
    expect(res.status).toBe(200);
  });

  it("200 with the matches, one AI use, and only the list read", async () => {
    const res = await POST(req(valid()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(RESULT);
    expect(matchDirection).toHaveBeenCalledWith(FAKE_CLAUDE, "claude-test-1", "drop anyone who isn't an allocator", [MINE], "2026-12-28");
    expect(listTodos).toHaveBeenCalledTimes(1);
    expect(FAKE_DB.query).not.toHaveBeenCalled();
    expect(vi.mocked(account.beginAi).mock.calls).toEqual([["ask"]]);
    expect(vi.mocked(account.record).mock.calls).toEqual([["ask", "main"]]);
    expect(account.noteClaude).toHaveBeenCalledWith();
  });

  it("ignores ids that are not open or not the viewer's", async () => {
    await POST(req(valid({ ids: [ID, OTHER, DONE, "nope"] })));
    expect(matchDirection.mock.calls[0][3]).toEqual([MINE]);
  });

  it("answers no matches, with no AI use, when nothing is left", async () => {
    const res = await POST(req(valid({ ids: [OTHER, DONE] })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(NOTHING);
    expect(account.beginAi).not.toHaveBeenCalled();
    expect(matchDirection).not.toHaveBeenCalled();
  });

  it("409 while the CRM has no to-dos yet", async () => {
    todosReady.mockResolvedValue(false);
    const res = await POST(req(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "To do is being set up for this CRM." });
    expect(matchDirection).not.toHaveBeenCalled();
  });

  it("does not hold the CRM connection during the Claude call", async () => {
    let open = false;
    vi.spyOn(account, "withDb").mockImplementation(async (_key, fn) => {
      open = true;
      try {
        return await fn(FAKE_DB as never);
      } finally {
        open = false;
      }
    });
    matchDirection.mockImplementation(async () => {
      expect(open).toBe(false);
      return RESULT;
    });
    expect((await POST(req(valid()))).status).toBe(200);
  });

  it("gives the Claude failure response and logs no content", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = Object.assign(new Error("Your credit balance is too low for Anna"), { status: 400 });
    matchDirection.mockRejectedValue(failure);
    const res = await POST(req(valid()));
    expect(account.noteClaude).toHaveBeenCalledWith(failure);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "claude_no_credit" });
    expect(account.record).not.toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Anna");
  });

  it("502 when the model's reply cannot be used", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    matchDirection.mockRejectedValue(new Error("rain direction output was not JSON"));
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not read that direction. Try again." });
  });

  it("502 naming the CRM when it cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(account, "withDb").mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.1"));
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not reach the Main CRM" });
    expect(matchDirection).not.toHaveBeenCalled();
  });
});
