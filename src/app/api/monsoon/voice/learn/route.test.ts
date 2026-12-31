import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const learnNext = vi.fn();
vi.mock("@/lib/monsoon/voice/learn", () => ({ learnNext: (...a: unknown[]) => learnNext(...a) }));
import { GET } from "./route";

const get = (auth?: string, q = "") => GET(new Request(`http://localhost/api/monsoon/voice/learn${q}`, { headers: auth ? { authorization: auth } : {} }));
beforeEach(() => {
  vi.stubEnv("CRON_SECRET", "s3cret");
  learnNext.mockReset().mockResolvedValue({ pipelineKey: "main", samples: 9, status: "learned" });
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/monsoon/voice/learn", () => {
  it("runs for the cron only", async () => {
    for (const a of [undefined, "Bearer no", "Bearer "]) expect((await get(a)).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await get("Bearer ")).status).toBe(401);
    expect(learnNext).not.toHaveBeenCalled();
  });

  it("answers with counts, for one CRM when named, and never with an error's words", async () => {
    expect(await (await get("Bearer s3cret", "?crm=main")).json()).toEqual({ pipelineKey: "main", samples: 9, status: "learned" });
    expect(learnNext).toHaveBeenCalledWith("main");
    expect((await get("Bearer s3cret", "?crm=../x")).status).toBe(400);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    learnNext.mockRejectedValue(new Error("anna@acme.com"));
    const res = await get("Bearer s3cret");
    expect([res.status, await res.json()]).toEqual([500, { error: "failed" }]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("anna");
  });
});
