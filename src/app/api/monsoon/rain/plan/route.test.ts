import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const planTodos = vi.fn();
vi.mock("@/lib/monsoon/rain/plan", () => ({ planTodos: (...args: unknown[]) => planTodos(...args) }));
const todosReady = vi.fn();
const listTodos = vi.fn();
vi.mock("@/lib/monsoon/todos", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/todos")>()),
  todosReady: (...args: unknown[]) => todosReady(...args),
  listTodos: (...args: unknown[]) => listTodos(...args),
}));
vi.mock("@/lib/monsoon/accounts/store", () => ({ withAccountsDb: vi.fn(async (fn: (db: unknown) => unknown) => fn("accounts db")) }));
vi.mock("@/lib/monsoon/drive/link", () => ({ loadDriveLink: vi.fn() }));
vi.mock("@/lib/monsoon/accounts/profile", () => ({ loadAskContext: vi.fn(), loadWriterPage: vi.fn() }));
vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import { loadAskContext, loadWriterPage } from "@/lib/monsoon/accounts/profile";
import { withAccountsDb } from "@/lib/monsoon/accounts/store";
import { signSession } from "@/lib/monsoon/auth";
import { loadDriveLink } from "@/lib/monsoon/drive/link";
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { DRIVE_FOLDER, fakeDrive } from "@/lib/monsoon/testing/drive";
import { POST } from "./route";

const FAKE_CLAUDE = { fake: "claude" };
const FAKE_DB = { fake: "db" };
const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DONE = "33333333-3333-4333-8333-333333333333";
const MINE = { id: ID, title: "Send Anna the Q1 deck", mine: true, status: "open" };
const THEIRS = { id: OTHER, title: "Call Bob", mine: false, status: "open" };
const PLANS = [{ todoId: ID, kind: "message", plan: "Draft the email", needsFile: true }];
let account: ReturnType<typeof fakeAccount>;

function req(body: unknown, raw?: string): Request {
  return new Request("http://localhost/api/monsoon/rain/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? JSON.stringify(body),
  });
}
const WRITER = { about: "Partner at Acme.", voice: { general: null, styles: { email: "Ask, never push." }, learned: {}, checks: [] } };
const valid = (over: Record<string, unknown> = {}) => ({ estate: "main", today: "2026-12-28", ids: [ID], ...over });
const manyIds = (n: number) => Array.from({ length: n }, (_, i) => `id-${i}`);

beforeEach(() => {
  vi.setSystemTime("2026-12-28T12:00:00Z"); // the day the requests say it is
  planTodos.mockReset().mockResolvedValue(PLANS);
  vi.mocked(loadWriterPage).mockReset().mockResolvedValue(WRITER);
  todosReady.mockReset().mockResolvedValue(true);
  listTodos.mockReset().mockResolvedValue({ open: [MINE, THEIRS], done: [{ id: DONE, mine: true, status: "done" }] });
  account = fakeAccount({ claude: FAKE_CLAUDE, model: "claude-test-1", db: FAKE_DB });
  signInAs(account);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("POST /api/monsoon/rain/plan", () => {
  it("labels its call for the usage log", async () => {
    const anthropic = vi.spyOn(account, "anthropic");
    expect((await POST(req(valid()))).status).toBe(200);
    expect(anthropic.mock.calls).toEqual([[{ timeout: 45_000, action: "rain_plan" }]]);
  });

  it("reads how the user writes in this CRM, and plans without it when it cannot be read", async () => {
    await POST(req(valid()));
    expect(vi.mocked(loadWriterPage).mock.calls[0][1]).toBe("main");
    vi.mocked(loadWriterPage).mockResolvedValue(null);
    expect((await POST(req(valid()))).status).toBe(200);
    expect(planTodos.mock.calls[1][5]).toBeNull();
  });

  it("answers 401 signed out and does not call the model", async () => {
    signOut();
    expect((await POST(req(valid()))).status).toBe(401);
    expect(planTodos).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed JSON", null, "{nope"],
    ["a body that is not an object", [1], undefined],
    ["no ids", valid({ ids: undefined }), undefined],
    ["0 ids", valid({ ids: [] }), undefined],
    ["26 ids", valid({ ids: manyIds(26) }), undefined],
    ["a non-string id", valid({ ids: [5] }), undefined],
    ["an unknown estate", valid({ estate: "nope" }), undefined],
  ])("400 on %s", async (_n, body, raw) => {
    expect((await POST(req(body, raw))).status).toBe(400);
    expect(listTodos).not.toHaveBeenCalled();
    expect(planTodos).not.toHaveBeenCalled();
  });

  it("accepts 25 ids", async () => {
    expect((await POST(req(valid({ ids: [...manyIds(24), ID] })))).status).toBe(200);
  });

  it("200 with the plans, one AI use", async () => {
    const res = await POST(req(valid()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ plans: PLANS });
    expect(listTodos.mock.calls[0].slice(0, 3)).toEqual([FAKE_DB, { ownerKey: "VF", appOwnerKeys: ["VF"], solo: true }, "2026-12-28"]);
    expect(planTodos).toHaveBeenCalledWith(FAKE_CLAUDE, "claude-test-1", [MINE], "2026-12-28", undefined, WRITER);
    expect(vi.mocked(account.beginAi).mock.calls).toEqual([["ask"]]);
    expect(vi.mocked(account.record).mock.calls).toEqual([["ask", "main"]]);
    expect(account.noteClaude).toHaveBeenCalledWith();
  });

  it("ignores ids that are not open or not the viewer's", async () => {
    await POST(req(valid({ ids: [ID, OTHER, DONE, "nope"] })));
    expect(planTodos.mock.calls[0][2]).toEqual([MINE]);
  });

  it("answers no plans, with no AI use, when nothing is left", async () => {
    const res = await POST(req(valid({ ids: [OTHER, DONE] })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ plans: [] });
    expect(account.beginAi).not.toHaveBeenCalled();
    expect(planTodos).not.toHaveBeenCalled();
  });

  it("409 while the CRM has no to-dos yet", async () => {
    todosReady.mockResolvedValue(false);
    const res = await POST(req(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "To do is being set up for this CRM." });
    expect(planTodos).not.toHaveBeenCalled();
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
    planTodos.mockImplementation(async () => {
      expect(open).toBe(false);
      return PLANS;
    });
    expect((await POST(req(valid()))).status).toBe(200);
  });

  it("gives the Claude failure response and logs no content", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    planTodos.mockRejectedValue(Object.assign(new Error("Your credit balance is too low for Anna"), { status: 400 }));
    const res = await POST(req(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "claude_no_credit" });
    expect(account.record).not.toHaveBeenCalled();
    expect(JSON.stringify(logged.mock.calls)).not.toContain("Anna");
  });

  it("502 when the model's reply cannot be used", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    planTodos.mockRejectedValue(new Error("rain plan output was not JSON"));
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not plan these to-dos. Try again." });
  });

  it("502 naming the CRM when it cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(account, "withDb").mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.1"));
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not reach the Main CRM" });
    expect(planTodos).not.toHaveBeenCalled();
  });
});

describe("with files in Ready to send", () => {
  const WHO = { customerId: "00000000-0000-4000-8000-000000000001", personId: "00000000-0000-4000-8000-000000000002" };
  const LINK = { ...WHO, pipelineKey: "main", refreshToken: "1//0gDRIVE", accountEmail: "a@b.co", monsoonFolderId: "monsoon", sendFolderId: "send", setAt: new Date() };
  const contact = (name: string, company: string) => ({ memberKind: "person", name, company, aboutName: null });
  const JOE = { ...MINE, title: "Send Joe the deck", contact: contact("Joe Marlowe", "Marlowe Capital") };
  const SARA = { ...MINE, id: OTHER, title: "Send Sara the deck", contact: contact("Sara Haddad", "Falcon Group") };
  const query = vi.fn();
  let drive: ReturnType<typeof fakeDrive>;
  let logged: ReturnType<typeof vi.spyOn>;
  const signed = (body: unknown) => {
    const r = req(body);
    r.headers.set("cookie", `monsoon_session=${signSession({ ...WHO, sessionNo: 7 })}`);
    return r;
  };
  const plan = async () => {
    const res = await POST(signed(valid({ ids: [ID, OTHER] })));
    return { status: res.status, body: await res.json() };
  };
  const offered = () => Object.fromEntries([...((planTodos.mock.calls[0][4] ?? []) as Map<string, { id: string }[]>)].map(([id, files]) => [id, files.map((f) => f.id)]));
  const asNow = async () => {
    expect(await plan()).toEqual({ status: 200, body: { plans: PLANS } });
    expect(planTodos.mock.calls[0][4]).toBeUndefined();
  };

  beforeEach(() => {
    vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
    vi.stubEnv("MONSOON_GOOGLE_CLIENT_ID", "1234-fake.apps.googleusercontent.com");
    vi.stubEnv("MONSOON_GOOGLE_CLIENT_SECRET", "FAKE-client-secret-000000");
    vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", "https://quantcloud.com/api/monsoon/drive/callback");
    vi.stubEnv("MONSOON_PICKER_KEY", "FAKE-picker-key");
    vi.mocked(withAccountsDb).mockClear();
    vi.mocked(loadDriveLink).mockReset().mockResolvedValue({ current: true, link: LINK });
    vi.mocked(loadAskContext).mockReset().mockResolvedValue({ page: { work: { company: "Traxo Capital" } }, ownerNames: {} } as never);
    listTodos.mockResolvedValue({ open: [JOE, SARA], done: [] });
    query.mockReset().mockImplementation(async (sql: string) => ({ rows: /FROM orgs/.test(sql) ? ["Joe Marlowe", "Marlowe Capital", "Sara Haddad", "Falcon Group", "Traxo Capital"].map((name) => ({ name })) : [] }));
    account = fakeAccount({ claude: FAKE_CLAUDE, model: "claude-test-1", db: { query } });
    signInAs(account);
    drive = fakeDrive([
      { id: "send", name: "Ready to send", parent: "monsoon", mimeType: DRIVE_FOLDER },
      { id: "general", name: "Traxo Capital Introduction.pdf", parent: "send" },
      { id: "falcon", name: "Traxo_Capital_Introduction_Falcon.pdf", parent: "send" },
      { id: "elsewhere", name: "Notes.pdf", parent: "monsoon" },
    ]);
    vi.stubGlobal("fetch", vi.fn(async (u: string | URL | Request, i?: RequestInit) =>
      String(u).startsWith("https://oauth2.googleapis.com/token") ? new Response(JSON.stringify({ access_token: "ya29.DRIVE" })) : drive.fetchFn(u, i),
    ));
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/ya29|1\/\/0g|SECRET|\.pdf|FAKE|Falcon|Marlowe/);
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("offers each To Do the files that carry nobody else's name, and reads the CRM's names once", async () => {
    await plan();
    expect(offered()).toEqual({ [ID]: ["general"], [OTHER]: ["general", "falcon"] });
    expect(query.mock.calls.filter(([sql]) => /FROM orgs/.test(sql))).toHaveLength(1);
    expect(drive.calls("POST")).toBe(0);
    expect(vi.mocked(loadDriveLink).mock.calls).toEqual([["accounts db", { ...WHO, sessionNo: 7 }, "main"]]);
  });

  it("goes by the person a To Do is about", async () => {
    const about = (memberKind: string, name: string) => ({ ...JOE, contact: { memberKind, name, company: null, aboutName: "Lee Wong" } });
    listTodos.mockResolvedValue({ open: [about("company", "Falcon Group"), { ...about("person", "Sara Haddad Falcon"), id: OTHER }], done: [] });
    await plan();
    expect(offered()).toEqual({ [ID]: ["general", "falcon"], [OTHER]: ["general"] });
  });

  it("asks no database and no Google while Drive is off", async () => {
    vi.stubEnv("MONSOON_PICKER_KEY", "");
    await asNow();
    expect(withAccountsDb).not.toHaveBeenCalled();
    expect(loadAskContext).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it.each<[string, () => void]>([
    ["there is no connection", () => vi.mocked(loadDriveLink).mockResolvedValue({ current: true, link: null })],
    ["the folder was never made", () => vi.mocked(loadDriveLink).mockResolvedValue({ current: true, link: { ...LINK, sendFolderId: null } })],
    ["the accounts database fails", () => vi.mocked(loadDriveLink).mockRejectedValue(new Error("SECRET"))],
    ["Google fails", () => vi.mocked(fetch).mockRejectedValue(new Error("SECRET"))],
    ["the connection has ended", () => vi.mocked(fetch).mockImplementation(async () => new Response('{"error":"invalid_grant"}', { status: 400 }))],
    ["the folder is empty", () => void drive.items.splice(1)],
    ["the CRM's names cannot be read", () => query.mockRejectedValue(new Error("SECRET"))],
  ])("plans as before when %s", async (_n, change) => {
    change();
    await asNow();
  });

  it("does not wait for a slow Drive for more than 5 seconds", async () => {
    vi.useRealTimers(); // the fixed day is not a clock that runs
    vi.useFakeTimers();
    vi.mocked(fetch).mockReturnValue(new Promise(() => {}));
    const done = asNow();
    await vi.advanceTimersByTimeAsync(5000);
    await done;
  });

  it("401 when the database says the session is not the current one, with no AI use", async () => {
    vi.mocked(loadDriveLink).mockResolvedValue({ current: false, link: null });
    expect((await plan()).status).toBe(401);
    expect(planTodos).not.toHaveBeenCalled();
    expect(account.beginAi).not.toHaveBeenCalled();
  });
});
