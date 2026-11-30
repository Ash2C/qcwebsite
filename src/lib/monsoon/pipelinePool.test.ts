import { EventEmitter } from "node:events";
import type { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_IDLE_MS, MAX_IDLE_PER_KEY, PING_AFTER_MS, closeIdleConnections, poolKey, withReusedConnection } from "./pipelinePool";

class FakeClient extends EventEmitter {
  static made = 0;
  id = ++FakeClient.made;
  ended = false;
  failPing = false;
  password: string | undefined = "secret";
  connectionParameters = { password: "secret" as string | undefined };
  queries: string[] = [];
  async query(sql: string) {
    this.queries.push(sql);
    if (sql === "SELECT 1" && this.failPing) throw new Error("Connection terminated");
    return { rows: [] };
  }
  async end() {
    this.ended = true;
  }
}

function deps(start = 1_000_000) {
  let t = start;
  const made: FakeClient[] = [];
  return {
    made,
    advance: (ms: number) => (t += ms),
    d: {
      connect: vi.fn(async () => {
        const c = new FakeClient();
        made.push(c);
        return c as unknown as Client;
      }),
      now: () => t,
    },
  };
}

const run = (key: string, d: ReturnType<typeof deps>["d"]) =>
  withReusedConnection(key, d, async (db) => (db as unknown as FakeClient).id);

afterEach(() => closeIdleConnections());

describe("withReusedConnection", () => {
  it("hands a cleanly finished connection to the next call for the same CRM", async () => {
    const { d } = deps();
    const first = await run("a", d);
    const second = await run("a", d);
    expect(second).toBe(first);
    expect(d.connect).toHaveBeenCalledTimes(1);
  });

  it("never shares a connection between different CRMs", async () => {
    const { d } = deps();
    expect(await run("a", d)).not.toBe(await run("b", d));
  });

  it("closes the connection when the call throws, and opens a fresh one next time", async () => {
    const { d, made } = deps();
    await expect(withReusedConnection("a", d, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(made[0].ended).toBe(true);
    await run("a", d);
    expect(d.connect).toHaveBeenCalledTimes(2);
  });

  it("does not reuse a connection that reported an error", async () => {
    const { d, made } = deps();
    await run("a", d);
    made[0].emit("error", new Error("socket closed"));
    await run("a", d);
    expect(made[0].ended).toBe(true);
    expect(d.connect).toHaveBeenCalledTimes(2);
  });

  it("checks a connection idle for a while with SELECT 1, and replaces it if the check fails", async () => {
    const { d, made, advance } = deps();
    await run("a", d);
    advance(PING_AFTER_MS + 1);
    expect(await run("a", d)).toBe(made[0].id);
    expect(made[0].queries).toEqual(["SELECT 1"]);
    advance(PING_AFTER_MS + 1);
    made[0].failPing = true;
    const id = await run("a", d);
    expect(id).toBe(made[1].id);
    expect(made[0].ended).toBe(true);
  });

  it("skips the check for a connection used moments ago", async () => {
    const { d, made } = deps();
    await run("a", d);
    await run("a", d);
    expect(made[0].queries).toEqual([]);
  });

  it("closes a connection idle past the limit instead of reusing it", async () => {
    const { d, made, advance } = deps();
    await run("a", d);
    advance(MAX_IDLE_MS + 1);
    await run("a", d);
    expect(made[0].ended).toBe(true);
    expect(d.connect).toHaveBeenCalledTimes(2);
  });

  it("keeps at most a few idle connections per CRM and gives each concurrent call its own", async () => {
    const { d, made } = deps();
    const ids = await Promise.all(Array.from({ length: MAX_IDLE_PER_KEY + 1 }, () => run("a", d)));
    expect(new Set(ids).size).toBe(MAX_IDLE_PER_KEY + 1);
    expect(made.filter((c) => c.ended)).toHaveLength(1);
  });

  it("drops the password from a connection once it is signed in", async () => {
    const { d, made } = deps();
    await run("a", d);
    expect(made[0].password).toBeUndefined();
    expect(made[0].connectionParameters.password).toBeUndefined();
  });

  it("keys connections by a hash, not the connection details", () => {
    const key = poolKey(["postgresql://u:pw@host/db", ""]);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("pw");
  });
});
