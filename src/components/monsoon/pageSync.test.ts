// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPage } from "./pageStore";
import { clearSyncMarks, RESYNC_MS, syncPages, type PagesLoader } from "./pageSync";

const KEY = "monsoon.kept.sync.v1";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

const page = (n: number) => ({ kind: "person", personId: `p${n}`, name: `Person ${n}`, member: null, memberOf: null }) as never;
const marks = () => JSON.parse(localStorage.getItem(KEY) ?? "{}");
const ok = (pages: unknown[], next: string | null) => ({ status: 200, body: { pages, next } });
const pause = async () => {};

function twoBatches() {
  return vi
    .fn<PagesLoader>()
    .mockResolvedValueOnce(ok([page(1), page(2)], "m2"))
    .mockResolvedValueOnce(ok([page(3)], null));
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("indexedDB", new IDBFactory());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("syncPages", () => {
  it("keeps every page of every batch and marks the CRM done", async () => {
    const load = twoBatches();
    const kept = await syncPages("traxo", load, () => false, { now: () => 1000, pause });
    expect(kept).toBe(3);
    expect(load.mock.calls).toEqual([
      ["traxo", null, 10],
      ["traxo", "m2", 10],
    ]);
    for (const n of [1, 2, 3]) expect(await readPage("traxo", { personId: `p${n}` })).toEqual(page(n));
    expect(marks().traxo).toEqual({ doneAt: 1000 });
  });

  it("does not read again within 24 hours, but does after", async () => {
    await syncPages("traxo", twoBatches(), () => false, { now: () => 1000, pause });
    const again = vi.fn<PagesLoader>().mockResolvedValue(ok([], null));
    expect(await syncPages("traxo", again, () => false, { now: () => 1000 + RESYNC_MS - 1, pause })).toBe(0);
    expect(again).not.toHaveBeenCalled();
    await syncPages("traxo", again, () => false, { now: () => 1000 + RESYNC_MS, pause });
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("stops on a 502 and resumes from the saved next", async () => {
    const failing = vi
      .fn<PagesLoader>()
      .mockResolvedValueOnce(ok([page(1), page(2)], "m2"))
      .mockResolvedValueOnce({ status: 502, body: { error: "x" } });
    expect(await syncPages("traxo", failing, () => false, { now: () => 5, pause })).toBe(2);
    expect(marks().traxo).toEqual({ next: "m2" });
    const resume = vi.fn<PagesLoader>().mockResolvedValue(ok([page(3)], null));
    await syncPages("traxo", resume, () => false, { now: () => 6, pause });
    expect(resume.mock.calls).toEqual([["traxo", "m2", 10]]);
    expect(marks().traxo).toEqual({ doneAt: 6 });
  });

  it("stops when the loader throws and leaves the next mark", async () => {
    const throwing = vi
      .fn<PagesLoader>()
      .mockResolvedValueOnce(ok([page(1)], "m1"))
      .mockRejectedValueOnce(new Error("net"));
    expect(await syncPages("traxo", throwing, () => false, { now: () => 5, pause })).toBe(1);
    expect(marks().traxo).toEqual({ next: "m1" });
    const resume = vi.fn<PagesLoader>().mockResolvedValue(ok([], null));
    await syncPages("traxo", resume, () => false, { now: () => 6, pause });
    expect(resume.mock.calls[0]).toEqual(["traxo", "m1", 10]);
  });

  it("stops when stopped() turns true after the first batch", async () => {
    const load = twoBatches();
    let calls = 0;
    const kept = await syncPages("traxo", load, () => calls++ >= 2, { now: () => 5, pause });
    expect(kept).toBe(2);
    expect(load).toHaveBeenCalledTimes(1);
    expect(marks().traxo).toEqual({ next: "m2" });
  });

  it("clearSyncMarks removes the key", async () => {
    await syncPages("traxo", twoBatches(), () => false, { now: () => 1, pause });
    expect(localStorage.getItem(KEY)).not.toBeNull();
    clearSyncMarks();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
