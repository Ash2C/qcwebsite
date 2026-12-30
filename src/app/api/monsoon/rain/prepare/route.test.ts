import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prepareChanges = vi.fn();
vi.mock("@/lib/monsoon/rain/prepare", () => ({ prepareChanges: (...a: unknown[]) => prepareChanges(...a) }));
const todosReady = vi.fn();
vi.mock("@/lib/monsoon/todos", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/todos")>()),
  todosReady: (...a: unknown[]) => todosReady(...a),
}));
vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import { sealResult } from "@/lib/monsoon/rain/seal";
import type { RainResult, Sealed } from "@/lib/monsoon/rain/types";
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { POST } from "./route";

const FAKE_DB = { query: vi.fn() };
const READY = { ok: true, changes: [] };
const DROP: RainResult = { kind: "changes", method: "Not a fit.", changes: [{ kind: "drop_todo" }], finding: null, sources: [] };
let account: ReturnType<typeof fakeAccount>;

const seal = (over: Partial<Omit<Sealed, "seal">> = {}) =>
  sealResult({
    customer: account.customer.id, estate: "main", todoId: "11111111-1111-4111-8111-111111111111", title: "Triage Sam", memberId: null, personId: null, personPlace: null,
    result: DROP, expires: Date.now() + 60_000, ...over,
  });
const req = (body: unknown, raw?: string) =>
  new Request("http://localhost/api/monsoon/rain/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: raw ?? JSON.stringify(body) });
const valid = (over: Record<string, unknown> = {}) => ({ estate: "main", sealed: seal(), ...over });

beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
  prepareChanges.mockReset().mockResolvedValue(READY);
  todosReady.mockReset().mockResolvedValue(true);
  account = fakeAccount({ db: FAKE_DB, pipelines: [{ key: "main", label: "Main", defaultRole: "investor", connected: true }, { key: "other", label: "Other", defaultRole: "lp", connected: true }] });
  signInAs(account);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/monsoon/rain/prepare", () => {
  it("answers 401 signed out", async () => {
    signOut();
    expect((await POST(req(valid()))).status).toBe(401);
    expect(prepareChanges).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown, string?]>([
    ["malformed JSON", () => null, "{nope"],
    ["a body that is not an object", () => [1]],
    ["an unknown estate", () => valid({ estate: "nope" })],
    ["no sealed result", () => valid({ sealed: undefined })],
    ["an altered result", () => valid({ sealed: { ...seal(), title: "Another" } })],
    ["an expired result", () => valid({ sealed: seal({ expires: Date.now() - 1 }) })],
    ["another customer's result", () => valid({ sealed: seal({ customer: "00000000-0000-4000-8000-000000000009" }) })],
    ["another CRM's result", () => valid({ estate: "other" })],
    ["a message", () => valid({ sealed: seal({ result: { kind: "message", method: "m", channel: null, subject: null, body: "Hi", to: null, found: false, threadId: null, note: null } }) })],
    ["points", () => valid({ sealed: seal({ result: { kind: "points", method: "m", points: ["Ask"] } }) })],
    ["a result without a change", () => valid({ sealed: seal({ result: { kind: "cannot", method: "m", changes: [] } }) })],
  ])("400 on %s", async (_n, body, raw) => {
    expect((await POST(req(body(), raw))).status).toBe(400);
    expect(prepareChanges).not.toHaveBeenCalled();
  });

  it("413 on a body over the cap", async () => {
    expect((await POST(req(valid({ x: "x".repeat(140_000) })))).status).toBe(413);
    expect(prepareChanges).not.toHaveBeenCalled();
  });

  it("returns what was prepared for the viewer; no AI use and nothing logged as done", async () => {
    const body = valid();
    const res = await POST(req(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(READY);
    expect(prepareChanges).toHaveBeenCalledWith(
      FAKE_DB, body.sealed, await account.viewer(), { customer: account.customer.id, estate: "main" },
      { nowMs: expect.any(Number), today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), defaultRole: "investor" },
    );
    expect(account.beginAi).not.toHaveBeenCalled();
    expect(account.record).not.toHaveBeenCalled();
  });

  it("goes by the user's own day when it is given", async () => {
    const today = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await POST(req(valid({ today })));
    expect(prepareChanges.mock.calls[0][4]).toMatchObject({ today });
  });

  it("answers 200 with the reason when something changed since", async () => {
    const stale = { ok: false, stale: "This To Do changed since. Nothing was applied." };
    prepareChanges.mockResolvedValue(stale);
    const res = await POST(req(valid()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(stale);
  });

  it("409 while the CRM has no to-dos yet", async () => {
    todosReady.mockResolvedValue(false);
    expect((await POST(req(valid()))).status).toBe(409);
    expect(prepareChanges).not.toHaveBeenCalled();
  });

  it("502 when the CRM fails, logging the error's name and code only", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    prepareChanges.mockRejectedValue(Object.assign(new Error("secret Sam Ortiz"), { code: "57014" }));
    const res = await POST(req(valid()));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not reach the Main CRM" });
    expect(logged.mock.calls).toEqual([["monsoon: rain prepare could not read main", "Error", "57014"]]);
  });
});
