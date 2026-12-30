// In the node environment on purpose: node's own File keeps its name, type and bytes when fake-indexeddb clones it.
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RainRow, RainState } from "./rainState";
import { keepRain, loadRain, sweepRain } from "./rainStore";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 29);
const row = (over: Partial<RainRow> = {}): RainRow => ({
  todoId: "a", title: "Chase Joe", plan: { todoId: "a", kind: "message", plan: "Short email", needsFile: false }, direction: "Go",
  material: null, phase: "queued", sealed: null, reach: null, research: null, change: null, problem: null, handed: null, turn: null, own: true,
  contact: { memberId: "m1", personId: null }, planned: { at: NOW, due: null }, madeAt: null, trying: null, ...over,
});
const state = (over: Partial<RainState> = {}): RainState => ({
  estate: "traxo", personId: "me", savedAt: 0, rows: { a: row() }, undo: null, stopped: null, ...over,
});

const at = (ms: number) => vi.spyOn(Date, "now").mockReturnValue(ms);

/** Works on the database directly, as another version of the page might have left it. */
function raw<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("monsoon-rain", 1);
    open.onupgradeneeded = () => void open.result.createObjectStore("runs");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("runs", mode);
      const req = work(tx.objectStore("runs"));
      tx.oncomplete = () => {
        open.result.close();
        resolve(req.result);
      };
      tx.onabort = () => reject(tx.error);
    };
  });
}
const keys = () => raw("readonly", (store) => store.getAllKeys());

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  at(NOW);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("rainStore", () => {
  it("gives a state back, stamped with when it was kept", async () => {
    const kept = state({ undo: { a: row({ direction: null }) } });
    await keepRain(kept);
    expect(await loadRain("me", "traxo")).toEqual({ ...kept, savedAt: NOW });
    expect(kept.savedAt).toBe(0);
    expect(await keys()).toEqual(["me|traxo"]);
  });

  it("gives back an attempt that was under way, and why the run stopped", async () => {
    const items = [{ signed: { proposal: { kind: "add_note" }, signature: "s", text: "Hi" }, label: "add a note", ticked: true, done: false, message: null, doubt: "open" }] as never;
    const kept = state({ stopped: "No credit", rows: { a: row({ trying: { kind: "changes", items } }), b: row({ todoId: "b", trying: { kind: "draft", subject: null, body: "Hi" } }) } });
    await keepRain(kept);
    expect(await loadRain("me", "traxo")).toEqual({ ...kept, savedAt: NOW });
  });

  it("opens rows kept before these fields were, and dates their plan and result by when they were kept", async () => {
    const { contact, planned, madeAt, trying, ...old } = row({ phase: "ready", sealed: { todoId: "a", title: "Chase Joe", result: { kind: "points" } } as never });
    const { stopped, ...before } = state();
    await raw("readwrite", (store) => store.put({ version: 1, state: { ...before, savedAt: NOW - DAY, rows: { a: old }, undo: { a: old } } }, "me|traxo"));
    const read = await loadRain("me", "traxo");
    const now = { ...old, contact: null, planned: { at: NOW - DAY }, madeAt: NOW - DAY, trying: null };
    expect(read).toEqual({ ...before, savedAt: NOW - DAY, stopped: null, rows: { a: now }, undo: { a: now } });
    expect([contact, planned, madeAt, trying, stopped]).toHaveLength(5);
  });

  it("a sweep deletes other people's states and old ones, and leaves this person's", async () => {
    await keepRain(state({ personId: "you" }));
    await keepRain(state({ estate: "zeroone", rows: { a: row({ phase: "idle" }) } }));
    at(NOW + 8 * DAY);
    await keepRain(state());
    await sweepRain("me");
    expect(await keys()).toEqual(["me|traxo"]);
    vi.stubGlobal("indexedDB", undefined);
    await expect(sweepRain("me")).resolves.toBeUndefined();
  });

  it("gives an upload back with its name, type and bytes", async () => {
    const file = new File([new Uint8Array([0, 255, 7])], "deck.pdf", { type: "application/pdf" });
    await keepRain(state({ rows: { a: row({ material: { kind: "upload", file } }) } }));
    const material = (await loadRain("me", "traxo"))?.rows.a.material;
    if (material?.kind !== "upload") throw new Error("no upload");
    expect(material.file).toBeInstanceOf(File);
    expect([material.file.name, material.file.type]).toEqual(["deck.pdf", "application/pdf"]);
    expect([...new Uint8Array(await material.file.arrayBuffer())]).toEqual([0, 255, 7]);
  });

  it("gives back a row with a Drive file, and its plan with or without a suggested file", async () => {
    const material = { kind: "drive", id: "f1", name: "Deck.pdf", modifiedTime: "2026-12-23T10:00:00.000Z", url: "https://drive.google.com/file/d/f1/view" } as const;
    const plan = { todoId: "b", kind: "message", plan: "Send the deck", needsFile: true, fileId: "f1" } as const;
    const kept = state({ rows: { a: row({ material }), b: row({ todoId: "b", plan }) } });
    await keepRain(kept);
    expect((await loadRain("me", "traxo"))?.rows).toEqual(kept.rows);
  });

  it("gives back what was handed over", async () => {
    const handed = { via: "gmail", subject: null, body: "Hi", link: null } as const;
    await keepRain(state({ rows: { a: row({ phase: "to_send", handed }) } }));
    expect((await loadRain("me", "traxo"))?.rows.a.handed).toEqual(handed);
  });

  it("keeps the last of several states kept at once", async () => {
    await Promise.all(["1", "2", "3"].map((direction) => keepRain(state({ rows: { a: row({ direction }) } }))));
    expect((await loadRain("me", "traxo"))?.rows.a.direction).toBe("3");
  });

  it("keeps one CRM apart from another", async () => {
    await keepRain(state());
    expect(await loadRain("me", "zeroone")).toBeNull();
    expect(await loadRain("me", "traxo")).not.toBeNull();
  });

  it("gives null for a state older than 7 days and deletes it", async () => {
    await keepRain(state({ rows: { a: row({ phase: "ready" }) } }));
    at(NOW + 7 * DAY);
    expect(await loadRain("me", "traxo")).not.toBeNull();
    at(NOW + 7 * DAY + 1);
    expect(await loadRain("me", "traxo")).toBeNull();
    expect(await keys()).toEqual([]);
  });

  it("of an old state keeps only what may have been saved, waits to be sent or waits its turn, for its owner alone", async () => {
    const trying = { kind: "draft", subject: null, body: "Hi" } as const;
    const spared = {
      unsure: row({ todoId: "unsure", phase: "ready", trying }),
      send: row({ todoId: "send", phase: "to_send", handed: { via: "email", subject: null, body: "Hi", link: null } }),
      change: row({ todoId: "change", phase: "queued", change: "Shorter" }),
      working: row({ todoId: "working", phase: "working" }),
    };
    const old = state({ rows: { ...spared, idle: row({ todoId: "idle", phase: "idle" }), ready: row({ todoId: "ready", phase: "ready" }) }, undo: { a: row() }, stopped: "No credit" });
    await keepRain(old);
    at(NOW + 30 * DAY);
    await sweepRain("me"); // signing in does not take them either
    expect((await raw("readonly", (store) => store.get("me|traxo")) as { state: RainState }).state.rows).toEqual(spared);
    expect(await loadRain("me", "traxo")).toEqual({ ...old, savedAt: NOW, rows: spared, undo: null });
    await sweepRain("you");
    expect(await keys()).toEqual([]);
  });

  it("deletes old states of other CRMs too", async () => {
    await keepRain(state({ estate: "zeroone", rows: { a: row({ phase: "idle" }) } }));
    at(NOW + 8 * DAY);
    await keepRain(state());
    await loadRain("me", "traxo");
    expect(await keys()).toEqual(["me|traxo"]);
  });

  it("deletes every state of another person, whichever CRM", async () => {
    await keepRain(state());
    await keepRain(state({ estate: "zeroone" }));
    await keepRain(state({ personId: "you", estate: "zeroone" }));
    expect(await loadRain("you", "traxo")).toBeNull();
    expect(await keys()).toEqual(["you|zeroone"]);
  });

  it("never shares a key between two person and CRM pairs", async () => {
    await keepRain(state({ personId: "a|b", estate: "c" }));
    expect(await loadRain("a", "b|c")).toBeNull();
    await keepRain(state({ personId: "a|b", estate: "c" }));
    await keepRain(state({ personId: "a", estate: "b|c" }));
    expect(await keys()).toHaveLength(2);
    expect((await loadRain("a|b", "c"))?.personId).toBe("a|b");
  });

  const good = { ...state(), savedAt: NOW };
  const withRow = (over: object) => ({ ...good, rows: { a: { ...row(), ...over } } });
  it.each<[string, unknown]>([
    ["text", "hello"], ["null", null], ["a list", []], ["no rows", { ...good, rows: undefined }], ["rows as a list", { ...good, rows: [] }],
    ["no date", { ...good, savedAt: "today" }], ["a date that is no number", { ...good, savedAt: NaN }],
    ["another person inside", { ...good, personId: "you" }], ["another CRM inside", { ...good, estate: "zeroone" }],
    ["a row that is null", { ...good, rows: { a: null } }], ["a row under another id", { ...good, rows: { b: row() } }],
    ["an unknown phase", withRow({ phase: "flying" })], ["a row without research", withRow({ research: undefined })],
    ["a direction that is no text", withRow({ direction: 3 })], ["a bad plan", withRow({ plan: {} })],
    ["a bad result", withRow({ sealed: { todoId: "a", title: "Chase Joe", result: null } })],
    ["a bad reach", withRow({ reach: "yes" })], ["a bad research", withRow({ research: {} })],
    ["research without its person", withRow({ research: { summary: "Found", signed: null } })],
    ["a row without handed", withRow({ handed: undefined })],
    ["a row without its turn", withRow({ turn: undefined })],
    ["handed over by fax", withRow({ handed: { via: "fax", subject: null, body: "Hi", link: null } })],
    ["handed over without words", withRow({ handed: { via: "email", subject: null, link: null } })],
    ["an unknown material", withRow({ material: { kind: "fax" } })], ["an upload without its file", withRow({ material: { kind: "upload" } })],
    ["a bad contact", withRow({ contact: "Joe" })], ["a bad stamp", withRow({ madeAt: "today" })], ["a bad plan stamp", withRow({ planned: { at: null } })],
    ["an unknown attempt", withRow({ trying: { kind: "fax" } })], ["an attempt with a bad change", withRow({ trying: { kind: "changes", items: [{ label: "x" }] } })],
    ["a bad stop", { ...good, stopped: 3 }],
    ["a bad undo", { ...good, undo: { a: 1 } }],
  ])("gives null for %s and deletes it", async (_what, value) => {
    await raw("readwrite", (store) => store.put({ version: 1, state: value }, "me|traxo"));
    expect(await loadRain("me", "traxo")).toBeNull();
    expect(await keys()).toEqual([]);
  });

  it("writes a version number beside the state, and reads that version back", async () => {
    await keepRain(state());
    expect(await raw("readonly", (store) => store.get("me|traxo"))).toEqual({ version: 1, state: good });
    expect(await loadRain("me", "traxo")).toEqual(good);
  });

  it.each<[string, unknown]>([
    ["a newer version", { version: 2, state: good }], ["an older version", { version: 0, state: good }],
    ["a version as text", { version: "1", state: good }], ["no version", { state: good }],
    ["a bare state", good], ["text", "hello"], ["null", null],
  ])("gives null for %s and deletes it, under any CRM", async (_what, value) => {
    await raw("readwrite", (store) => store.put(value, "me|traxo"));
    await raw("readwrite", (store) => store.put(value, "me|zeroone"));
    expect(await loadRain("me", "traxo")).toBeNull();
    expect(await keys()).toEqual([]);
  });

  it("does nothing, and does not throw, with no database in the browser", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(loadRain("me", "traxo")).resolves.toBeNull();
    await expect(keepRain(state())).resolves.toBeUndefined();
  });

  it("does not throw when the browser forbids its database", async () => {
    vi.stubGlobal("indexedDB", { open: () => { throw new DOMException("no", "SecurityError"); } });
    await expect(loadRain("me", "traxo")).resolves.toBeNull();
    await expect(keepRain(state())).resolves.toBeUndefined();
  });

  it("does not reject when there is no room, and leaves what was kept", async () => {
    await keepRain(state());
    const { IDBObjectStore: Store } = await import("fake-indexeddb");
    const put = Store.prototype.put;
    // As a browser does it: the write is accepted, then its transaction is aborted.
    vi.spyOn(Store.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      const req = put.apply(this as never, args);
      this.transaction.abort();
      return req;
    } as never);
    await expect(keepRain(state({ rows: {} }))).resolves.toBeUndefined();
    expect(Object.keys((await loadRain("me", "traxo"))?.rows ?? {})).toEqual(["a"]);
  });

  it("does not reject for a state that cannot be stored", async () => {
    await expect(keepRain(state({ rows: { a: row({ title: (() => "x") as never }) } }))).resolves.toBeUndefined();
    await expect(loadRain("me", "traxo")).resolves.toBeNull();
  });

  it("does not reject for an id that is not valid text", async () => {
    await expect(keepRain(state({ personId: "\ud800" }))).resolves.toBeUndefined();
    await expect(loadRain("\ud800", "traxo")).resolves.toBeNull();
  });
});
