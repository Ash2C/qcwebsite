import { describe, expect, it } from "vitest";
import { counted, serverTimingValue, timed, timedRoute } from "./timing";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("timing", () => {
  it("formats the total first, then each step with its duration and count", () => {
    const steps = new Map([
      ["connect", { ms: 640.4, n: 1 }],
      ["queries", { ms: 0, n: 12 }],
    ]);
    expect(serverTimingValue(812.2, steps)).toBe('total;dur=812, connect;dur=640;desc="x1", queries;desc="x12"');
  });

  it("a wrapped route answers with what the steps below it reported", async () => {
    const route = timedRoute("/x", async () => {
      await timed("crm", () => wait(15));
      await timed("crm", () => wait(15));
      counted("queries", 3);
      return Response.json({ ok: true });
    });
    const res = await route(new Request("http://localhost/x"));
    const header = res.headers.get("Server-Timing") ?? "";
    expect(header).toMatch(/^total;dur=\d+, crm;dur=\d+;desc="x2", queries;desc="x3"$/);
    expect(Number(/crm;dur=(\d+)/.exec(header)?.[1])).toBeGreaterThanOrEqual(25);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("requests running at the same time keep their own steps", async () => {
    const make = (n: number) =>
      timedRoute("/x", async () => {
        await wait(5);
        counted("queries", n);
        return Response.json({});
      });
    const [a, b] = await Promise.all([make(1)(new Request("http://localhost/x")), make(7)(new Request("http://localhost/x"))]);
    expect(a.headers.get("Server-Timing")).toContain('queries;desc="x1"');
    expect(b.headers.get("Server-Timing")).toContain('queries;desc="x7"');
  });

  it("outside a wrapped route, timed just runs the function and a failure passes through", async () => {
    expect(await timed("crm", async () => 4)).toBe(4);
    counted("queries");
    await expect(timed("crm", async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
  });
});
