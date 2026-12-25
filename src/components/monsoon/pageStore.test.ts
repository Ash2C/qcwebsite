// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPages, dropPage, keepPages, pagesSupported, readPage } from "./pageStore";

const person = (over: Record<string, unknown> = {}) =>
  ({ kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", member: null, memberOf: null, ...over }) as never;
const company = (over: Record<string, unknown> = {}) =>
  ({ kind: "company", orgId: "o9", name: "Acme Capital", member: { memberId: "m9" }, memberOf: "self", ...over }) as never;

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("pageStore", () => {
  it("round-trips a page by person id", async () => {
    expect(pagesSupported()).toBe(true);
    expect(await readPage("traxo", { personId: "p1" })).toBeNull();
    const page = person();
    await keepPages("traxo", [page]);
    expect(await readPage("traxo", { personId: "p1" })).toEqual(page);
  });

  it("also reads a person page with its own membership by member id", async () => {
    const page = person({ member: { memberId: "m1" }, memberOf: "self" });
    await keepPages("traxo", [page]);
    expect(await readPage("traxo", { memberId: "m1" })).toEqual(page);
    expect(await readPage("traxo", { personId: "p1" })).toEqual(page);
  });

  it("does not read a person page with the company's membership by that member id", async () => {
    await keepPages("traxo", [person({ member: { memberId: "m2" }, memberOf: "company" })]);
    expect(await readPage("traxo", { memberId: "m2" })).toBeNull();
    expect(await readPage("traxo", { personId: "p1" })).not.toBeNull();
  });

  it("reads a company page by org id and by its member id", async () => {
    const page = company();
    await keepPages("traxo", [page]);
    expect(await readPage("traxo", { orgId: "o9" })).toEqual(page);
    expect(await readPage("traxo", { memberId: "m9" })).toEqual(page);
  });

  it("keeps one CRM's pages apart from another's", async () => {
    await keepPages("traxo", [person()]);
    expect(await readPage("zeroone", { personId: "p1" })).toBeNull();
    expect(await readPage("traxo", { personId: "p1" })).not.toBeNull();
  });

  it("reads nothing when no id is given", async () => {
    await keepPages("traxo", [person()]);
    expect(await readPage("traxo", {})).toBeNull();
  });

  it("dropPage removes just that id", async () => {
    await keepPages("traxo", [person({ member: { memberId: "m1" }, memberOf: "self" }), company()]);
    await dropPage("traxo", { personId: "p1" });
    expect(await readPage("traxo", { personId: "p1" })).toBeNull();
    expect(await readPage("traxo", { memberId: "m1" })).not.toBeNull();
    expect(await readPage("traxo", { orgId: "o9" })).not.toBeNull();
  });

  it("clearPages removes every page of every CRM", async () => {
    await keepPages("traxo", [person(), company()]);
    await keepPages("zeroone", [person()]);
    await clearPages();
    expect(await readPage("traxo", { personId: "p1" })).toBeNull();
    expect(await readPage("traxo", { orgId: "o9" })).toBeNull();
    expect(await readPage("zeroone", { personId: "p1" })).toBeNull();
  });

  it("does nothing, and does not throw, with no database in the browser", async () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(pagesSupported()).toBe(false);
    await expect(keepPages("traxo", [person()])).resolves.toBeUndefined();
    await expect(readPage("traxo", { personId: "p1" })).resolves.toBeNull();
    await expect(dropPage("traxo", { personId: "p1" })).resolves.toBeUndefined();
    await expect(clearPages()).resolves.toBeUndefined();
  });
});
