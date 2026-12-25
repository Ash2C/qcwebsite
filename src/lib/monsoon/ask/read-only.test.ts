import type { ClientBase } from "pg";
import { describe, expect, it } from "vitest";
import { readOnly } from "./queries";

function fakeDb() {
  const seen: string[] = [];
  const db = { query: async (sql: string) => (seen.push(sql), { rows: [] }) } as unknown as ClientBase;
  return { db, seen };
}

describe("readOnly round trips", () => {
  it("opens with one statement that also sets the timeout, and commits", async () => {
    const { db, seen } = fakeDb();
    expect(await readOnly(db, async () => (await db.query("SELECT 1"), "out"))).toBe("out");
    expect(seen).toEqual(["BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8s'", "SELECT 1", "COMMIT"]);
  });

  it("keeps a caller's shorter timeout, within its limits", async () => {
    const { db, seen } = fakeDb();
    await readOnly(db, async () => undefined, { timeoutMs: 2500.7 });
    await readOnly(db, async () => undefined, { timeoutMs: 5 });
    expect(seen[0]).toBe("BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '2500ms'");
    expect(seen[2]).toBe("BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '1000ms'");
  });

  it("a readOnly inside another on the same connection joins it instead of opening its own", async () => {
    const { db, seen } = fakeDb();
    await readOnly(db, async () => {
      await readOnly(db, async () => db.query("SELECT 'a'"));
      await readOnly(db, async () => db.query("SELECT 'b'"), { timeoutMs: 2000 });
    });
    expect(seen).toEqual(["BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8s'", "SELECT 'a'", "SELECT 'b'", "COMMIT"]);
    // Finished: the next one opens a transaction of its own again.
    await readOnly(db, async () => undefined);
    expect(seen.slice(4)).toEqual(["BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8s'", "COMMIT"]);
  });

  it("another connection is not joined", async () => {
    const a = fakeDb();
    const b = fakeDb();
    await readOnly(a.db, async () => readOnly(b.db, async () => undefined));
    expect(b.seen).toEqual(["BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8s'", "COMMIT"]);
  });

  it("a failure inside, even in a joined one, rolls the whole transaction back once and passes on", async () => {
    const { db, seen } = fakeDb();
    await expect(
      readOnly(db, async () => {
        await readOnly(db, async () => Promise.reject(new Error("bad")));
      }),
    ).rejects.toThrow("bad");
    expect(seen).toEqual(["BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8s'", "ROLLBACK"]);
    await readOnly(db, async () => undefined);
    expect(seen).toHaveLength(4);
  });

  it("a BEGIN that fails leaves the connection free for the next call", async () => {
    let fail = true;
    const seen: string[] = [];
    const db = {
      query: async (sql: string) => {
        if (fail) return Promise.reject(new Error("down"));
        seen.push(sql);
        return { rows: [] };
      },
    } as unknown as ClientBase;
    await expect(readOnly(db, async () => undefined)).rejects.toThrow("down");
    fail = false;
    await readOnly(db, async () => undefined);
    expect(seen[0]).toMatch(/^BEGIN TRANSACTION READ ONLY;/);
  });
});
