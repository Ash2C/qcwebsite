import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runAsk = vi.fn();
vi.mock("@/lib/monsoon/ask/loop", () => ({ runAsk: (...a: unknown[]) => runAsk(...a) }));
const getProfile = vi.fn();
vi.mock("@/lib/monsoon/contacts", () => ({ getProfile: (...a: unknown[]) => getProfile(...a) }));
const findOwner = vi.fn();
const loadLink = vi.fn();
vi.mock("@/lib/monsoon/gmail/link", () => ({
  findOwner: (...a: unknown[]) => findOwner(...a),
  loadLink: (...a: unknown[]) => loadLink(...a),
}));
const accountsDb = { accounts: true };
const withAccountsDb = vi.fn(async (fn: (db: unknown) => Promise<unknown>) => fn(accountsDb));
vi.mock("@/lib/monsoon/accounts/store", () => ({ withAccountsDb: (fn: (db: unknown) => Promise<unknown>) => withAccountsDb(fn) }));
vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import type { Account } from "@/lib/monsoon/accounts/account";
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { POST } from "./route";

const fakeDb = { fake: true };
const fakeMessages = { create: vi.fn() };
const RESULT = { answer: "Hi.", refs: [], proposals: [] };
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const PIPELINES = [
  { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", connected: true },
  { key: "zeroone", label: "Zero One", defaultRole: "investor", connected: true },
];
let account: Account;
let withDb: MockInstance<Account["withDb"]>;
let anthropic: MockInstance<Account["anthropic"]>;

function post(body: unknown, authenticated = true): Request {
  if (!authenticated) signOut();
  return new Request("http://localhost/api/monsoon/ask", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";
const user = (content: string) => ({ role: "user", content });
const valid = (over: Record<string, unknown> = {}) => ({
  estate: "traxo",
  today: "2026-11-13",
  messages: [user("hello")],
  ...over,
});

beforeEach(() => {
  runAsk.mockReset().mockResolvedValue(RESULT);
  getProfile.mockReset();
  account = fakeAccount({
    customer: { id: CUSTOMER },
    person: { name: "Ann Lee", ownerKey: "AL" },
    pipelines: PIPELINES,
    db: fakeDb,
    claude: { messages: fakeMessages },
    model: "claude-sonnet-5-5",
  });
  withDb = vi.spyOn(account, "withDb");
  anthropic = vi.spyOn(account, "anthropic");
  signInAs(account);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-13T10:00:00Z"));
  vi.stubEnv("MONSOON_PASSCODE", "correct-horse-battery-staple");
  vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// 31 turns of 2,000 characters would also trip the count cap; use 30 turns of 2,001 to hit the total cap.
const longAssistant = { role: "assistant", content: "y".repeat(30_000) };

describe("POST /api/monsoon/ask", () => {
  it("answers 401 without a session and runs nothing", async () => {
    const res = await POST(post(valid(), false));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(runAsk).not.toHaveBeenCalled();
    expect(withDb).not.toHaveBeenCalled();
  });

  const cases: [string, unknown][] = [
    ["malformed JSON", "{nope"],
    ["a non-object body", []],
    ["an estate that is not one of the account's pipelines", valid({ estate: "acme" })],
    ["a missing estate", { messages: [user("hi")] }],
    ["messages not an array", valid({ messages: "hi" })],
    ["empty messages", valid({ messages: [] })],
    ["31 messages", valid({ messages: Array.from({ length: 31 }, () => user("x")) })],
    ["over 60,000 characters", valid({ messages: [longAssistant, longAssistant, longAssistant, user("x")] })],
    ["an entry of the wrong shape", valid({ messages: [{ role: "user" }, user("x")] })],
    ["an unknown role", valid({ messages: [{ role: "system", content: "x" }, user("x")] })],
    ["a last entry that is not a user turn", valid({ messages: [user("x"), { role: "assistant", content: "y" }] })],
    ["a first entry that is an assistant turn", valid({ messages: [{ role: "assistant", content: "hi" }, user("x")] })],
    ["refs that push the total over 60,000", valid({ messages: [user("a"), { role: "assistant", content: "y".repeat(59_990), refs: [{ memberId: M1, name: "n".repeat(200), company: "c".repeat(200), kind: "person" }] }, user("x")] })],
    ["a blank user turn", valid({ messages: [user("   ")] })],
    ["a user turn over 2,000 characters", valid({ messages: [user("x".repeat(2001))] })],
  ];
  it.each(cases)("answers 400 for %s", async (_name, body) => {
    const res = await POST(post(body));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(runAsk).not.toHaveBeenCalled();
  });

  it("accepts 30 messages and a 2,000 character user turn", async () => {
    const msgs = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" }));
    msgs[29] = user("x".repeat(2000));
    msgs[28] = { role: "assistant", content: "y" };
    expect((await POST(post(valid({ messages: msgs })))).status).toBe(200);
  });

  it("uses the server's UTC date when today is out of range or malformed", async () => {
    for (const today of ["2026-11-20", "2026-11-11", "nonsense", "2026-02-31", 5, undefined]) {
      runAsk.mockClear();
      await POST(post(valid({ today })));
      expect(runAsk.mock.calls[0][0].today).toBe("2026-11-13");
    }
    for (const today of ["2026-11-12", "2026-11-13", "2026-11-14"]) {
      runAsk.mockClear();
      await POST(post(valid({ today })));
      expect(runAsk.mock.calls[0][0].today).toBe(today);
    }
  });

  it("calls runAsk once with estate, label, date and messages, dropping malformed refs", async () => {
    const good = { memberId: M1, name: "Jane", company: "Acme", kind: "person" };
    const co = { memberId: M2, name: "Northwind", company: null, kind: "company" };
    const res = await POST(
      post(
        valid({
          messages: [
            user("who?"),
            {
              role: "assistant",
              content: "Jane.",
              refs: [
                good,
                { memberId: 1, name: "x" },
                "junk",
                { ...good, kind: "robot" },
                { ...good, memberId: "m1" },
                { ...good, name: "n".repeat(201) },
                { ...good, company: "c".repeat(201) },
                co,
                ...Array.from({ length: 40 }, () => good),
              ],
            },
            { role: "assistant", content: "No refs", refs: "nope" },
            user("move her"),
          ],
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(RESULT);
    expect(runAsk).toHaveBeenCalledTimes(1);
    const [deps, messages] = runAsk.mock.calls[0];
    expect(deps).toMatchObject({
      db: fakeDb,
      customerId: CUSTOMER,
      estate: "traxo",
      estateLabel: "Traxo",
      defaultRole: "lp_prospect",
      person: { name: "Ann Lee", ownerKey: "AL" },
      model: "claude-sonnet-5-5",
      today: "2026-11-13",
      client: fakeMessages,
    });
    expect(withDb.mock.calls[0][0]).toBe("traxo");
    expect(typeof deps.now()).toBe("number");
    expect(deps.startedAt).toBe(new Date("2026-11-13T10:00:00Z").getTime());
    expect(messages).toEqual([
      user("who?"),
      { role: "assistant", content: "Jane.", refs: [good, co, ...Array.from({ length: 28 }, () => good)] },
      { role: "assistant", content: "No refs", refs: [] },
      user("move her"),
    ]);
    expect(anthropic).toHaveBeenCalledWith({ timeout: 20_000 });
    expect(account.record).toHaveBeenCalledTimes(1);
    expect(account.record).toHaveBeenCalledWith("ask", "traxo");
  });

  it("keeps a UUID-shaped personId on a ref and drops a malformed one, keeping the ref", async () => {
    const P = "33333333-3333-4333-8333-333333333333";
    const jane = { memberId: M1, name: "Jane", company: "Northwind", kind: "company" };
    await POST(
      post(
        valid({
          messages: [
            user("who?"),
            { role: "assistant", content: "Jane.", refs: [{ ...jane, personId: P }, { ...jane, personId: "nope" }, { ...jane, personId: 7 }, jane] },
            user("note her"),
          ],
        }),
      ),
    );
    const messages = runAsk.mock.calls[0][1];
    expect(messages[1].refs).toEqual([{ ...jane, personId: P }, jane, jane, jane]);
    expect(messages[1].refs[1]).not.toHaveProperty("personId");
  });

  it("keeps a UUID-shaped orgId on a ref and drops a malformed one, keeping the ref", async () => {
    const O = "44444444-4444-4444-8444-444444444444";
    const nw = { memberId: M1, name: "Northwind", company: null, kind: "company" };
    await POST(
      post(
        valid({
          messages: [
            user("who?"),
            { role: "assistant", content: "Northwind.", refs: [{ ...nw, orgId: O }, { ...nw, orgId: "nope" }, { ...nw, orgId: 7 }, nw] },
            user("set its website"),
          ],
        }),
      ),
    );
    const messages = runAsk.mock.calls[0][1];
    expect(messages[1].refs).toEqual([{ ...nw, orgId: O }, nw, nw, nw]);
    expect(messages[1].refs[1]).not.toHaveProperty("orgId");
  });

  it("counts a ref's org id toward the 60,000 character cap", async () => {
    const O = "44444444-4444-4444-8444-444444444444";
    const ref = (orgId?: string) => ({ memberId: M1, name: "n", company: null, kind: "company", ...(orgId ? { orgId } : {}) });
    const turn = (r: unknown) => valid({ messages: [user("a"), { role: "assistant", content: "y".repeat(59_961), refs: [r] }, user("x")] });
    expect((await POST(post(turn(ref())))).status).toBe(200);
    expect((await POST(post(turn(ref(O))))).status).toBe(400);
  });

  it("counts a ref's person id toward the 60,000 character cap", async () => {
    const P = "33333333-3333-4333-8333-333333333333";
    const ref = (personId?: string) => ({ memberId: M1, name: "n", company: null, kind: "company", ...(personId ? { personId } : {}) });
    // 2 user chars + 59,961 content + ref text (36 + 1) = 60,000: at the cap without a person id, over it with one
    const turn = (r: unknown) => valid({ messages: [user("a"), { role: "assistant", content: "y".repeat(59_961), refs: [r] }, user("x")] });
    expect((await POST(post(turn(ref())))).status).toBe(200);
    expect((await POST(post(turn(ref(P))))).status).toBe(400);
  });

  it("answers 503 claude_busy when Claude is overloaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    runAsk.mockRejectedValue(Object.assign(new Error("secret"), { name: "APIError", status: 529 }));
    const res = await POST(post(valid()));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "claude_busy" });
    expect(account.record).not.toHaveBeenCalled();
  });

  it("answers 409 claude_key_rejected when Claude refuses the key", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    runAsk.mockRejectedValue(Object.assign(new Error("secret"), { name: "APIError", status: 401 }));
    const res = await POST(post(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "claude_key_rejected" });
  });

  it("answers 502 and logs only the error name and status when the loop throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const err = Object.assign(new Error("secret question text postgres://u:pw@h"), { name: "APIError", status: 422 });
    runAsk.mockRejectedValue(err);
    const res = await POST(post(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not get an answer" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual(["monsoon: ask failed", "APIError", 422]);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("secret");
    expect(account.record).not.toHaveBeenCalled();
  });

  it("answers 502 when the database cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    withDb.mockRejectedValue(new Error("postgres://u:pw@h"));
    expect((await POST(post(valid()))).status).toBe(502);
    expect(account.record).not.toHaveBeenCalled();
  });

  it("ignores a customer id in the body: the proposals are bound to the signed-in customer", async () => {
    await POST(post(valid({ customer: "c0000000-0000-4000-8000-00000000000b", customerId: "c0000000-0000-4000-8000-00000000000b" })));
    expect(runAsk.mock.calls[0][0].customerId).toBe(CUSTOMER);
  });

  it("answers 409 claude_key_missing without a Claude key and records nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    signInAs(fakeAccount({ pipelines: PIPELINES, db: fakeDb }));
    const res = await POST(post(valid()));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "claude_key_missing" });
    expect(runAsk).not.toHaveBeenCalled();
  });

  describe("viewing: the contact open on the user's screen", () => {
    const PROFILE = {
      kind: "person",
      personId: M1,
      orgId: M2,
      name: "Jane Tan",
      company: "Acme Capital",
      member: { memberId: "33333333-3333-4333-8333-333333333333" },
    };
    const viewingOf = () => runAsk.mock.calls[0][0].viewing;

    it("reads the contact from the customer's database and hands runAsk its name, company and ids", async () => {
      getProfile.mockResolvedValue(PROFILE);
      const res = await POST(post(valid({ viewing: { personId: M1, name: "Mallory", company: "Evil" } })));
      expect(res.status).toBe(200);
      expect(getProfile).toHaveBeenCalledWith(fakeDb, { personId: M1 }, "2026-11-13", { timeoutMs: 3000 });
      expect(viewingOf()).toEqual({
        kind: "person",
        name: "Jane Tan",
        company: "Acme Capital",
        personId: M1,
        orgId: M2,
        memberId: "33333333-3333-4333-8333-333333333333",
      });
    });

    it("uses the first of person, company, member id and ignores the others", async () => {
      getProfile.mockResolvedValue({ ...PROFILE, kind: "company", personId: null, member: null, company: null, name: "Acme Capital" });
      await POST(post(valid({ viewing: { orgId: M2, memberId: M1 } })));
      expect(getProfile).toHaveBeenCalledWith(fakeDb, { orgId: M2 }, "2026-11-13", { timeoutMs: 3000 });
      expect(viewingOf()).toEqual({ kind: "company", name: "Acme Capital", company: null, personId: null, orgId: M2, memberId: null });
    });

    it("answers as usual with no viewing when the contact is not found", async () => {
      getProfile.mockResolvedValue(null);
      const res = await POST(post(valid({ viewing: { personId: M1 } })));
      expect(res.status).toBe(200);
      expect(viewingOf()).toBeUndefined();
    });

    it("answers as usual when the lookup fails", async () => {
      getProfile.mockRejectedValue(new Error("statement timeout"));
      const res = await POST(post(valid({ viewing: { personId: M1 } })));
      expect(res.status).toBe(200);
      expect(viewingOf()).toBeUndefined();
    });

    it.each([[{ personId: "not-a-uuid" }], ["x"], [{ name: "Mallory" }], [null], [[M1]], [undefined]])(
      "drops a malformed viewing (%j) without a lookup",
      async (viewing) => {
        const res = await POST(post(valid({ viewing })));
        expect(res.status).toBe(200);
        expect(getProfile).not.toHaveBeenCalled();
        expect(viewingOf()).toBeUndefined();
      },
    );
  });
});

describe("email tools: only the Gmail owner, only the pipeline's own link", () => {
  const OWNER_CUSTOMER = "c0000000-0000-4000-8000-0000000000aa";
  const OWNER_PERSON = "p0000000-0000-4000-8000-0000000000bb";
  const link = (pipelineKey: string) => ({
    pipelineKey,
    refreshToken: "rt",
    mailbox: pipelineKey === "zeroone" ? "vincent@01.co" : "someone@traxo.example",
    historyId: null,
    syncAfter: null,
    lastRunAt: null,
    lastOkAt: null,
    lastError: null,
  });
  const gmailOf = () => runAsk.mock.calls[0][0].gmail;
  const signInOwner = (over: { code?: string; ownerKey?: string } = {}) =>
    signInAs(
      fakeAccount({
        customer: { id: OWNER_CUSTOMER, code: over.code ?? "quantcloud" },
        person: { id: OWNER_PERSON, name: "Vincent", ownerKey: over.ownerKey ?? "VF" },
        pipelines: PIPELINES,
        db: fakeDb,
        claude: { messages: fakeMessages },
      }),
    );

  beforeEach(() => {
    findOwner.mockReset().mockResolvedValue({ customerId: OWNER_CUSTOMER, personId: OWNER_PERSON });
    // Every pipeline has a link, so only the checks in the route decide.
    loadLink.mockReset().mockImplementation(async (_db: unknown, _o: unknown, key: string) => link(key));
    withAccountsDb.mockClear();
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_ZEROONE", "cid");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_ZEROONE", "csecret");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_TRAXO", "cid");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_TRAXO", "csecret");
  });

  it("gives the owner on zeroone the email tools, with that mailbox in the prompt lines", async () => {
    signInOwner();
    expect((await POST(post(valid({ estate: "zeroone" })))).status).toBe(200);
    const gmail = gmailOf();
    expect(gmail.tools.map((t: { name: string }) => t.name)).toEqual(["search_email", "read_email_thread", "create_email_draft"]);
    expect(gmail.promptLines).toContain("Vincent's vincent@01.co Gmail");
    expect(loadLink).toHaveBeenCalledWith(accountsDb, { customerId: OWNER_CUSTOMER, personId: OWNER_PERSON }, "zeroone");
  });

  it("gives a customer other than quantcloud no email tools even when a link exists, without looking", async () => {
    signInOwner({ code: "traxo" });
    await POST(post(valid({ estate: "zeroone" })));
    expect(gmailOf()).toBeUndefined();
    expect(withAccountsDb).not.toHaveBeenCalled();
  });

  it("gives another person at quantcloud no email tools", async () => {
    signInOwner({ ownerKey: "AL" });
    await POST(post(valid({ estate: "zeroone" })));
    expect(gmailOf()).toBeUndefined();
    expect(withAccountsDb).not.toHaveBeenCalled();
  });

  it("gives the owner on traxo no email tools when only a zeroone link exists", async () => {
    signInOwner();
    loadLink.mockImplementation(async (_db: unknown, _o: unknown, key: string) => (key === "zeroone" ? link("zeroone") : null));
    await POST(post(valid({ estate: "traxo" })));
    expect(gmailOf()).toBeUndefined();
    expect(loadLink.mock.calls.every((c) => c[2] === "traxo")).toBe(true);
  });

  it.each([
    ["another pipeline's key", { pipelineKey: "traxo" }],
    ["another mailbox", { mailbox: "someone@traxo.example" }],
  ])("gives the owner on zeroone no email tools when the link found has %s", async (_name, over) => {
    signInOwner();
    loadLink.mockImplementation(async () => ({ ...link("zeroone"), ...over }));
    await POST(post(valid({ estate: "zeroone" })));
    expect(loadLink).toHaveBeenCalled();
    expect(gmailOf()).toBeUndefined();
  });

  it("gives no email tools when the signed-in person is not the owner the accounts database names", async () => {
    signInOwner();
    findOwner.mockResolvedValue({ customerId: OWNER_CUSTOMER, personId: "p0000000-0000-4000-8000-0000000000cc" });
    await POST(post(valid({ estate: "zeroone" })));
    expect(gmailOf()).toBeUndefined();
  });

  it("gives no email tools without the mailbox's OAuth client", async () => {
    signInOwner();
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_ZEROONE", "");
    await POST(post(valid({ estate: "zeroone" })));
    expect(gmailOf()).toBeUndefined();
  });

  it("answers as usual with no email tools when the link lookup fails, logging only a code", async () => {
    signInOwner();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    loadLink.mockRejectedValue(Object.assign(new Error("postgres://u:pw@h secret"), { code: "28P01" }));
    expect((await POST(post(valid({ estate: "zeroone" })))).status).toBe(200);
    expect(gmailOf()).toBeUndefined();
    expect(spy.mock.calls).toEqual([["monsoon: ask gmail setup failed", "28P01"]]);
  });

  it("gives up on the link lookup after 3 seconds and answers without email tools", async () => {
    signInOwner();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    loadLink.mockImplementation(() => new Promise(() => undefined));
    const pending = POST(post(valid({ estate: "zeroone" })));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(runAsk).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).status).toBe(200);
    expect(gmailOf()).toBeUndefined();
  });
});
