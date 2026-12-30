import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const currentReach = vi.fn();
vi.mock("@/lib/monsoon/rain/draft", () => ({ currentReach: (...a: unknown[]) => currentReach(...a) }));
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
const JOE = "11111111-2222-4111-8111-111111111111";
const NOW = { ok: true, reach: { email: true, whatsapp: "https://wa.me/6590000000", linkedin: null, mailto: "mailto:joe@acme.com" } };
const message = (over: object = {}): RainResult => ({
  kind: "message", method: "m", channel: "whatsapp", subject: null, body: "Hi", to: { personId: JOE, name: "Joe" }, found: false, threadId: null, note: null, ...over,
}) as RainResult;
let account: ReturnType<typeof fakeAccount>;

const seal = (over: Partial<Omit<Sealed, "seal">> = {}) =>
  sealResult({
    customer: account.customer.id, estate: "main", todoId: "11111111-1111-4111-8111-111111111111", title: "Chase Joe", memberId: null, personId: JOE, personPlace: null,
    result: message(), expires: Date.now() + 60_000, ...over,
  });
const req = (body: unknown, raw?: string) =>
  new Request("http://localhost/api/monsoon/rain/reach", { method: "POST", headers: { "Content-Type": "application/json" }, body: raw ?? JSON.stringify(body) });
const valid = (over: Record<string, unknown> = {}) => ({ estate: "main", sealed: seal(), ...over });

beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
  currentReach.mockReset().mockResolvedValue(NOW);
  todosReady.mockReset().mockResolvedValue(true);
  account = fakeAccount({ db: FAKE_DB, pipelines: [{ key: "main", label: "Main", defaultRole: "investor", connected: true }, { key: "other", label: "Other", defaultRole: "lp", connected: true }] });
  signInAs(account);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/monsoon/rain/reach", () => {
  it("answers 401 signed out", async () => {
    signOut();
    expect((await POST(req(valid()))).status).toBe(401);
    expect(currentReach).not.toHaveBeenCalled();
  });

  it.each<[string, number, () => unknown, string?]>([
    ["malformed JSON", 400, () => null, "{nope"],
    ["a body that is not an object", 400, () => [1]],
    ["an unknown estate", 400, () => valid({ estate: "nope" })],
    ["no sealed result", 403, () => valid({ sealed: undefined })],
    ["an altered result", 403, () => valid({ sealed: { ...seal(), title: "Another" } })],
    ["an expired result", 403, () => valid({ sealed: seal({ expires: Date.now() - 1 }) })],
    ["another customer's result", 403, () => valid({ sealed: seal({ customer: "00000000-0000-4000-8000-000000000009" }) })],
    ["another CRM's result", 403, () => valid({ estate: "other" })],
    ["a message to nobody", 400, () => valid({ sealed: seal({ result: message({ to: null }) }) })],
    ["points", 400, () => valid({ sealed: seal({ result: { kind: "points", method: "m", points: ["Ask"] } }) })],
    ["a body over the cap", 413, () => valid({ x: "x".repeat(140_000) })],
  ])("%s is refused with %i and reads nothing", async (_n, status, body, raw) => {
    expect((await POST(req(body(), raw))).status).toBe(status);
    expect(currentReach).not.toHaveBeenCalled();
  });

  it("answers what the CRM says now, for this viewer and day, without a Claude call; an address sent along counts for nothing", async () => {
    const sealed = seal();
    const res = await POST(req({ estate: "main", sealed, today: "2026-12-30", whatsapp: "https://wa.me/1", to: "evil@x.com" }));
    expect([res.status, await res.json()]).toEqual([200, NOW]);
    const [db, given, result, viewer] = currentReach.mock.calls[0];
    expect([db, given, result]).toEqual([FAKE_DB, sealed, sealed.result]);
    expect(viewer).toEqual(await account.viewer());
    expect(account.beginAi).not.toHaveBeenCalled();
    expect(account.record).not.toHaveBeenCalled();
  });

  it("says when the result no longer holds", async () => {
    currentReach.mockResolvedValue({ ok: false, error: "Joe has changed since. Nothing was applied." });
    const res = await POST(req(valid()));
    expect([res.status, await res.json()]).toEqual([200, { ok: false, stale: "Joe has changed since. Nothing was applied." }]);
  });

  it("409 while to-dos are being set up", async () => {
    todosReady.mockResolvedValue(false);
    expect((await POST(req(valid()))).status).toBe(409);
  });

  it("502 when the CRM cannot be read, with the error's name and code only in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    currentReach.mockRejectedValue(Object.assign(new Error("password=secret joe@acme.com"), { code: "08006" }));
    const res = await POST(req(valid()));
    expect([res.status, await res.json()]).toEqual([502, { error: "Could not reach the Main CRM" }]);
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/secret|acme/);
    expect(log.mock.calls.flat().join(" ")).toContain("08006");
  });
});
