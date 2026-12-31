import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadHelpSubject = vi.fn();
const helpWithTodo = vi.fn();
vi.mock("@/lib/monsoon/todo-help", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/todo-help")>()),
  loadHelpSubject: (...args: unknown[]) => loadHelpSubject(...args),
  helpWithTodo: (...args: unknown[]) => helpWithTodo(...args),
}));
const gatherContext = vi.fn();
const loadWriterPage = vi.fn();
vi.mock("@/lib/monsoon/accounts/profile", () => ({ loadWriterPage: (...a: unknown[]) => loadWriterPage(...a) }));
vi.mock("@/lib/monsoon/todo-help-context", () => ({ gatherContext: (...args: unknown[]) => gatherContext(...args) }));
const todosReady = vi.fn();
vi.mock("@/lib/monsoon/todos", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/todos")>()),
  todosReady: (...args: unknown[]) => todosReady(...args),
}));
vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { POST } from "./route";

const FAKE_CLAUDE = { fake: "claude" };
const FAKE_DB = { fake: "db" };
const ID = "11111111-1111-4111-8111-111111111111";
const SUBJECT = { todo: { title: "Send Anna the Q1 deck", dueDate: null }, user: "Vincent" };
const HELP = { kind: "none", reason: "Only you can do this." };
const FOUND = { summary: "Praveen at Starshot asked for a call.", lookups: [], candidates: [] };
let account: ReturnType<typeof fakeAccount>;

function req(body: unknown, raw?: string): Request {
  return new Request("http://localhost/api/monsoon/todos/help", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
}
const WRITER = { about: "Partner at Acme.", voice: { general: null, styles: { email: "Ask, never push." }, learned: {}, checks: [] } };
const valid = (over: Record<string, unknown> = {}) => ({ estate: "main", id: ID, ...over });

beforeEach(() => {
  loadHelpSubject.mockReset().mockResolvedValue(SUBJECT);
  helpWithTodo.mockReset().mockResolvedValue(HELP);
  loadWriterPage.mockReset().mockResolvedValue(WRITER);
  todosReady.mockReset().mockResolvedValue(true);
  gatherContext.mockReset().mockResolvedValue(FOUND);
  account = fakeAccount({ claude: FAKE_CLAUDE, model: "claude-test-1", db: FAKE_DB });
  signInAs(account);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/monsoon/todos/help", () => {
  it("answers 401 when requireAccount refuses and does not call the model", async () => {
    signOut();
    const res = await POST(req(valid()));
    expect(res.status).toBe(401);
    expect(helpWithTodo).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed JSON", null, "{nope"],
    ["a body that is not an object", [1], undefined],
    ["a missing id", { estate: "main" }, undefined],
    ["a non-string id", valid({ id: 5 }), undefined],
    ["an unknown channel", valid({ channel: "sms" }), undefined],
    ["an unknown estate", valid({ estate: "nope" }), undefined],
  ])("400 on %s", async (_n, body, raw) => {
    expect((await POST(req(body, raw))).status).toBe(400);
    expect(loadHelpSubject).not.toHaveBeenCalled();
    expect(helpWithTodo).not.toHaveBeenCalled();
  });

  it("409 while the CRM has no to-dos yet", async () => {
    todosReady.mockResolvedValue(false);
    const res = await POST(req(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "To do is being set up for this CRM." });
    expect(helpWithTodo).not.toHaveBeenCalled();
  });

  it("404 when the to-do is gone or not open, with no AI use", async () => {
    loadHelpSubject.mockResolvedValue(null);
    const res = await POST(req(valid()));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "That to-do is no longer there." });
    expect(account.beginAi).not.toHaveBeenCalled();
    expect(helpWithTodo).not.toHaveBeenCalled();
  });

  it("labels the search and the draft as to-do help for the usage log", async () => {
    const anthropic = vi.spyOn(account, "anthropic");
    expect((await POST(req(valid()))).status).toBe(200);
    expect(anthropic.mock.calls).toEqual([[{ timeout: 20_000, action: "todo_help" }], [{ timeout: 25_000, action: "todo_help" }]]);
  });

  it("200 with the answer, one AI use counted as ask", async () => {
    const res = await POST(req(valid()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(HELP);
    expect(loadHelpSubject).toHaveBeenCalledWith(
      FAKE_DB,
      { ownerKey: "VF", appOwnerKeys: ["VF"], solo: true },
      ID,
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      "Vincent",
    );
    // The draft is given what the CRM search found.
    expect(helpWithTodo).toHaveBeenCalledWith(FAKE_CLAUDE, "claude-test-1", { ...SUBJECT, found: FOUND }, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), null, WRITER);
    expect(loadWriterPage.mock.calls[0][1]).toBe("main");
    expect(gatherContext).toHaveBeenCalledTimes(1);
    expect(gatherContext.mock.calls[0][0]).toMatchObject({ db: FAKE_DB, model: "claude-test-1", estate: "main", customerId: account.customer.id });
    expect(gatherContext.mock.calls[0][1]).toEqual(SUBJECT);
    expect(vi.mocked(account.beginAi).mock.calls).toEqual([["ask"]]);
    expect(vi.mocked(account.record).mock.calls).toEqual([["ask", "main"]]);
    expect(account.noteClaude).toHaveBeenCalledWith();
  });

  it("writes nothing when how the user writes cannot be read", async () => {
    loadWriterPage.mockResolvedValue(null);
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not read how you write. Try again." });
    expect(helpWithTodo).not.toHaveBeenCalled();
  });

  it("passes the asked-for channel through", async () => {
    await POST(req(valid({ channel: "whatsapp" })));
    expect(helpWithTodo.mock.calls[0][4]).toBe("whatsapp");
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
    helpWithTodo.mockImplementation(async () => {
      expect(open).toBe(false);
      return HELP;
    });
    expect((await POST(req(valid()))).status).toBe(200);
  });

  it("502 and nothing recorded when the model's reply cannot be used", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    helpWithTodo.mockRejectedValue(new Error("todo help output was not JSON: Send Anna the Q1 deck"));
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not help with this to-do. Try again." });
    expect(account.record).not.toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Anna");
  });

  it("409 claude_no_credit when the account is out of credit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    helpWithTodo.mockRejectedValue(Object.assign(new Error("Your credit balance is too low"), { status: 400 }));
    const res = await POST(req(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "claude_no_credit" });
  });

  it("a Claude failure during the search is reported as a Claude failure, not as an unreachable CRM", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    gatherContext.mockRejectedValue(Object.assign(new Error("Your credit balance is too low"), { status: 400 }));
    const res = await POST(req(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "claude_no_credit" });
    expect(helpWithTodo).not.toHaveBeenCalled();
    expect(account.record).not.toHaveBeenCalled();
  });

  it("the search runs with the CRM open and counts as the same one AI use", async () => {
    let open = false;
    vi.spyOn(account, "withDb").mockImplementation(async (_key, fn) => {
      open = true;
      try {
        return await fn(FAKE_DB as never);
      } finally {
        open = false;
      }
    });
    gatherContext.mockImplementation(async () => {
      expect(open).toBe(true);
      return FOUND;
    });
    expect((await POST(req(valid()))).status).toBe(200);
    expect(vi.mocked(account.beginAi).mock.calls).toEqual([["ask"]]);
  });

  it("502 naming the CRM when it cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(account, "withDb").mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.1"));
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not reach the Main CRM" });
    expect(helpWithTodo).not.toHaveBeenCalled();
  });
});
