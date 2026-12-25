import type { ClientBase } from "pg";
import { describe, expect, it, vi } from "vitest";
import { schemaAtLeast } from "./schema-version";

function fakeDb(answer: () => Promise<{ rows: { v: number }[] }>) {
  const query = vi.fn(answer);
  return { db: { query } as unknown as ClientBase, query };
}

describe("schemaAtLeast", () => {
  it("asks a connection once and then answers from memory", async () => {
    const { db, query } = fakeDb(async () => ({ rows: [{ v: 3 }] }));
    expect(await schemaAtLeast(db, 2)).toBe(true);
    expect(await schemaAtLeast(db, 3)).toBe(true);
    expect(await schemaAtLeast(db, 2)).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("asks again when the version seen was too low: the CRM may have been updated since", async () => {
    let version = 1;
    const { db, query } = fakeDb(async () => ({ rows: [{ v: version }] }));
    expect(await schemaAtLeast(db, 2)).toBe(false);
    version = 2;
    expect(await schemaAtLeast(db, 2)).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("keeps each connection's answer to itself", async () => {
    const high = fakeDb(async () => ({ rows: [{ v: 3 }] }));
    const low = fakeDb(async () => ({ rows: [{ v: 1 }] }));
    expect(await schemaAtLeast(high.db, 3)).toBe(true);
    expect(await schemaAtLeast(low.db, 3)).toBe(false);
  });

  it("is false when the version table is missing, and remembers nothing", async () => {
    const { db, query } = fakeDb(async () => Promise.reject(Object.assign(new Error("no table"), { code: "42P01" })));
    expect(await schemaAtLeast(db, 1)).toBe(false);
    expect(await schemaAtLeast(db, 1)).toBe(false);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("passes any other error on", async () => {
    const { db } = fakeDb(async () => Promise.reject(Object.assign(new Error("down"), { code: "57P01" })));
    await expect(schemaAtLeast(db, 1)).rejects.toThrow("down");
  });
});
