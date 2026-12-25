// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearKept,
  dropKeptProfile,
  readKeptContacts,
  readKeptProfile,
  readKeptTodos,
  storeKeptContacts,
  storeKeptProfile,
  storeKeptTodos,
} from "./listCache";

const KEY = "monsoon.kept.v1";

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

const todo = (id: string, title: string) => ({ id, title, status: "open" });
const TODOS = { open: [todo("t1", "Send deck")], done: [todo("t2", "Call Jane")] } as never;
const TODOS_B = { open: [todo("t9", "Other CRM job")], done: [] } as never;
const CONTACTS = { contacts: [{ kind: "person", personId: "p1", name: "Jane Tan" }], total: 12, groupFilter: null, allShown: false } as never;
const CONTACTS_B = { contacts: [{ kind: "person", personId: "p7", name: "Raj Rao" }], total: 1 } as never;

beforeEach(() => {
  // Node's own experimental localStorage can shadow jsdom's; use a fixed fake.
  vi.stubGlobal("localStorage", memoryStorage());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("listCache", () => {
  it("round-trips the To do list of a CRM", () => {
    expect(readKeptTodos("traxo")).toBeNull();
    storeKeptTodos("traxo", TODOS);
    expect(readKeptTodos("traxo")).toEqual(TODOS);
  });

  it("round-trips the nudges with the To do list", () => {
    const withNudges = { ...(TODOS as object), nudges: { noNextStep: [{ id: "n1" }], quiet: [] } } as never;
    storeKeptTodos("traxo", withNudges);
    expect(readKeptTodos("traxo")).toEqual(withNudges);
  });

  it("round-trips the plain Contacts list of a CRM", () => {
    expect(readKeptContacts("traxo")).toBeNull();
    storeKeptContacts("traxo", CONTACTS);
    expect(readKeptContacts("traxo")).toEqual(CONTACTS);
  });

  it("keeps To dos and Contacts of one CRM side by side", () => {
    storeKeptTodos("traxo", TODOS);
    storeKeptContacts("traxo", CONTACTS);
    expect(readKeptTodos("traxo")).toEqual(TODOS);
    expect(readKeptContacts("traxo")).toEqual(CONTACTS);
  });

  it("does not leak one CRM's data into another", () => {
    storeKeptTodos("traxo", TODOS);
    storeKeptContacts("traxo", CONTACTS);
    expect(readKeptTodos("zeroone")).toBeNull();
    expect(readKeptContacts("zeroone")).toBeNull();
    storeKeptTodos("zeroone", TODOS_B);
    storeKeptContacts("zeroone", CONTACTS_B);
    expect(readKeptTodos("traxo")).toEqual(TODOS);
    expect(readKeptContacts("traxo")).toEqual(CONTACTS);
    expect(readKeptTodos("zeroone")).toEqual(TODOS_B);
    expect(readKeptContacts("zeroone")?.contacts).toEqual((CONTACTS_B as { contacts: unknown[] }).contacts);
  });

  it("returns null for malformed stored JSON", () => {
    localStorage.setItem(KEY, "{not json");
    expect(readKeptTodos("traxo")).toBeNull();
    expect(readKeptContacts("traxo")).toBeNull();
  });

  it("returns null when the whole value has the wrong shape", () => {
    for (const bad of ["null", "[]", "42", '"text"']) {
      localStorage.setItem(KEY, bad);
      expect(readKeptTodos("traxo")).toBeNull();
      expect(readKeptContacts("traxo")).toBeNull();
    }
  });

  it("returns null for To dos in the wrong shape", () => {
    const cases: unknown[] = [
      { todos: { open: "x", done: [] } },
      { todos: { open: [], done: {} } },
      { todos: { open: [1], done: [] } },
      { todos: { open: [{ id: 5, title: "x" }], done: [] } },
      { todos: { open: [], done: [{ id: "a" }] } },
      { todos: { open: [], done: [], nudges: { noNextStep: [] } } },
      { todos: { open: [], done: [], nudges: "x" } },
      { todos: null },
      "text",
    ];
    for (const traxo of cases) {
      localStorage.setItem(KEY, JSON.stringify({ traxo }));
      expect(readKeptTodos("traxo")).toBeNull();
    }
  });

  it("returns null for Contacts in the wrong shape", () => {
    const cases: unknown[] = [
      { contacts: { contacts: "x" } },
      { contacts: { contacts: [1, 2] } },
      { contacts: { contacts: null } },
      { contacts: "x" },
      { contacts: null },
    ];
    for (const traxo of cases) {
      localStorage.setItem(KEY, JSON.stringify({ traxo }));
      expect(readKeptContacts("traxo")).toBeNull();
    }
  });

  it("clearKept removes everything", () => {
    storeKeptTodos("traxo", TODOS);
    storeKeptContacts("zeroone", CONTACTS_B);
    expect(localStorage.getItem(KEY)).not.toBeNull();
    clearKept();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(readKeptTodos("traxo")).toBeNull();
    expect(readKeptContacts("zeroone")).toBeNull();
  });

  it("storing does not throw when localStorage.setItem throws", () => {
    vi.stubGlobal("localStorage", {
      ...memoryStorage(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    expect(() => storeKeptTodos("traxo", TODOS)).not.toThrow();
    expect(() => storeKeptContacts("traxo", CONTACTS)).not.toThrow();
    expect(readKeptTodos("traxo")).toBeNull();
  });

  it("does not keep a list past the size limit", () => {
    const big = { contacts: [{ name: "x".repeat(1_600_000) }] } as never;
    storeKeptContacts("traxo", big);
    expect(readKeptContacts("traxo")).toBeNull();
  });
});

describe("listCache: contact pages", () => {
  const page = (name: string) => ({ kind: "person", personId: "p1", name }) as never;

  it("round-trips a contact page under its CRM and contact", () => {
    expect(readKeptProfile("traxo", { personId: "p1" })).toBeNull();
    storeKeptProfile("traxo", { personId: "p1" }, page("Jane Tan"));
    expect(readKeptProfile("traxo", { personId: "p1" })).toEqual(page("Jane Tan"));
    expect(readKeptProfile("zeroone", { personId: "p1" })).toBeNull();
    expect(readKeptProfile("traxo", { memberId: "p1" })).toBeNull();
  });

  it("a newer page of the same contact replaces the older one", () => {
    storeKeptProfile("traxo", { personId: "p1" }, page("Jane Tan"));
    storeKeptProfile("traxo", { personId: "p1" }, page("Jane Tan-Lee"));
    expect(readKeptProfile("traxo", { personId: "p1" })).toEqual(page("Jane Tan-Lee"));
    expect(JSON.parse(localStorage.getItem("monsoon.kept.profiles.v1")!)).toHaveLength(1);
  });

  it("keeps the newest pages and lets the oldest go", () => {
    for (let i = 0; i < 160; i++) storeKeptProfile("traxo", { personId: `p${i}` }, page(`Contact ${i}`));
    expect(readKeptProfile("traxo", { personId: "p159" })).not.toBeNull();
    expect(readKeptProfile("traxo", { personId: "p0" })).toBeNull();
    expect(JSON.parse(localStorage.getItem("monsoon.kept.profiles.v1")!)).toHaveLength(150);
  });

  it("drops one contact's page, and clearKept drops them all", () => {
    storeKeptProfile("traxo", { personId: "p1" }, page("Jane Tan"));
    storeKeptProfile("traxo", { personId: "p2" }, page("Raj Rao"));
    dropKeptProfile("traxo", { personId: "p1" });
    expect(readKeptProfile("traxo", { personId: "p1" })).toBeNull();
    expect(readKeptProfile("traxo", { personId: "p2" })).not.toBeNull();
    clearKept();
    expect(readKeptProfile("traxo", { personId: "p2" })).toBeNull();
  });

  it("returns null for stored text that is not a list of pages", () => {
    localStorage.setItem("monsoon.kept.profiles.v1", "{not json");
    expect(readKeptProfile("traxo", { personId: "p1" })).toBeNull();
    localStorage.setItem("monsoon.kept.profiles.v1", JSON.stringify({ a: 1 }));
    expect(readKeptProfile("traxo", { personId: "p1" })).toBeNull();
  });
});
