import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const syncForOwner = vi.fn();
vi.mock("@/lib/monsoon/gmail/sync", () => ({
  syncForOwner: (...args: unknown[]) => syncForOwner(...args),
}));
import { GET, maxDuration } from "./route";

const SECRET = "cron-secret-0123456789abcdef";
const REPORT = [{ pipelineKey: "zeroone", scanned: 3, logged: 1, skipped: 2, stoppedEarly: false }];

function request(auth?: string): Request {
  return new Request("http://localhost/api/monsoon/gmail/sync", { headers: auth === undefined ? {} : { authorization: auth } });
}

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = SECRET;
  syncForOwner.mockReset();
  syncForOwner.mockResolvedValue(REPORT);
});
afterEach(() => {
  if (saved === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = saved;
  vi.restoreAllMocks();
});

describe("GET /api/monsoon/gmail/sync", () => {
  it("allows 60 seconds", () => {
    expect(maxDuration).toBe(60);
  });

  it("401 without an Authorization header, and never syncs", async () => {
    expect((await GET(request())).status).toBe(401);
    expect(syncForOwner).not.toHaveBeenCalled();
  });

  it("401 with the wrong secret, and never syncs", async () => {
    expect((await GET(request("Bearer wrong"))).status).toBe(401);
    expect((await GET(request(SECRET))).status).toBe(401);
    expect((await GET(request(`Bearer ${SECRET}x`))).status).toBe(401);
    expect(syncForOwner).not.toHaveBeenCalled();
  });

  it("401 when CRON_SECRET is unset, even for 'Bearer undefined' or an empty bearer", async () => {
    delete process.env.CRON_SECRET;
    expect((await GET(request("Bearer undefined"))).status).toBe(401);
    expect((await GET(request("Bearer "))).status).toBe(401);
    process.env.CRON_SECRET = "";
    expect((await GET(request("Bearer "))).status).toBe(401);
    expect(syncForOwner).not.toHaveBeenCalled();
  });

  it("200 with the report for the right secret", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await GET(request(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(REPORT);
    expect(syncForOwner).toHaveBeenCalledTimes(1);
    expect(syncForOwner.mock.calls[0][0]).toEqual({});
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
  });

  it("200 not_connected passes through", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    syncForOwner.mockResolvedValue({ skipped: "not_connected" });
    const res = await GET(request(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skipped: "not_connected" });
  });

  it("502 when the job throws, logging only the error name", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    syncForOwner.mockRejectedValue(new Error("postgres://user:pw@host/db is down"));
    const res = await GET(request(`Bearer ${SECRET}`));
    expect(res.status).toBe(502);
    expect(JSON.stringify(err.mock.calls)).not.toContain("postgres://");
  });

  describe("days", () => {
    const withDays = (d: string) =>
      new Request(`http://localhost/api/monsoon/gmail/sync?days=${d}`, { headers: { authorization: `Bearer ${SECRET}` } });

    it("passes a valid days value as lookbackDays", async () => {
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      expect((await GET(withDays("30"))).status).toBe(200);
      expect(syncForOwner).toHaveBeenCalledWith({ lookbackDays: 30 });
    });

    it("400 for anything but a whole number 1 to 90, and never syncs", async () => {
      for (const bad of ["0", "91", "120", "x", "1.5", "-3", ""]) expect((await GET(withDays(bad))).status).toBe(400);
      expect(syncForOwner).not.toHaveBeenCalled();
    });

    it("401 comes before days validation", async () => {
      expect((await GET(new Request("http://localhost/api/monsoon/gmail/sync?days=999"))).status).toBe(401);
    });
  });
});
