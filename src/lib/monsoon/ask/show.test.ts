import type { ClientBase } from "pg";
import { describe, expect, it } from "vitest";
import { MAX_REASON, MAX_SHOWN, MAX_TITLE, SHOW_NAMES, cleanText, runShowTool } from "./show";
import { runTool, toolsFor, type ToolContext } from "./tools";

// A database that must never be reached: these tests stop at validation and gating.
const db = {
  query: () => {
    throw new Error("the database was reached");
  },
} as unknown as ClientBase;
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const ID = "11111111-1111-4111-8111-111111111111";
const ctx: ToolContext = { db, customerId: CUSTOMER, estate: "traxo", defaultRole: "lp_prospect", today: "2026-11-29", nowMs: 1_000, show: true };
const names = (list: { name: string }[]) => list.map((t) => t.name);

describe("cleanText", () => {
  it("turns control characters and line breaks into single spaces", () => {
    expect(cleanText("a\nb\u0000c\u2028d  e", 80)).toBe("a b c d e");
  });
  it("clips to the limit and takes only strings", () => {
    expect(cleanText("x".repeat(5000), MAX_TITLE)).toHaveLength(80);
    expect(cleanText("y".repeat(5000), MAX_REASON)).toHaveLength(120);
    expect(cleanText(42, 80)).toBe("");
    expect(cleanText(null, 80)).toBe("");
  });
});

describe("which tools are offered", () => {
  it("without show the lists are the very arrays offered today", () => {
    expect(toolsFor(false, false, false)).toBe(toolsFor(false, false));
    expect(toolsFor(true, true, false)).toBe(toolsFor(true, true));
    expect(toolsFor(false, true)).toBe(toolsFor(false, true, undefined));
    for (const list of [toolsFor(false), toolsFor(true), toolsFor(false, true), toolsFor(true, true)]) {
      expect(names(list).some((n) => SHOW_NAMES.has(n))).toBe(false);
    }
  });
  it("with show the contact tools are added, and the to-do one only with to-dos", () => {
    const plain = names(toolsFor(false, false, true));
    expect(plain).toContain("show_contacts");
    expect(plain).toContain("show_contact");
    expect(plain).not.toContain("show_todos");
    const withTodos = names(toolsFor(false, true, true));
    expect(withTodos).toEqual(expect.arrayContaining(["show_contacts", "show_contact", "show_todos", "list_todos"]));
    expect(names(toolsFor(true, true, true))).toEqual(expect.arrayContaining(["show_todos", "search_meetings"]));
  });
});

describe("gating", () => {
  it("a request that is not from the desktop cannot run a show tool", async () => {
    const out = await runTool({ ...ctx, show: undefined }, "show_contacts", { title: "x", contacts: [{ member_id: ID }] });
    expect(out.result).toEqual({ error: "Unknown tool." });
    expect(out.view).toBeUndefined();
  });
  it("show_todos needs a CRM with to-dos", async () => {
    const out = await runTool(ctx, "show_todos", {});
    expect(out.result).toEqual({ error: "Unknown tool." });
    expect(out.view).toBeUndefined();
  });
});

describe("show_contacts input", () => {
  const bad = async (input: unknown) => {
    const out = await runShowTool(ctx, "show_contacts", input);
    expect(out.view).toBeUndefined();
    expect(out.result).toHaveProperty("error");
    return (out.result as { error: string }).error;
  };
  it("refuses a missing or blank title", async () => {
    expect(await bad({ contacts: [{ member_id: ID }] })).toBe("title must not be empty.");
    expect(await bad({ title: " \n ", contacts: [{ member_id: ID }] })).toBe("title must not be empty.");
  });
  it("refuses contacts that are not a list, an empty list, and an item without a member id", async () => {
    expect(await bad({ title: "x", contacts: "a,b" })).toBe("contacts must be a list.");
    expect(await bad({ title: "x", contacts: [] })).toBe("contacts must not be empty.");
    expect(await bad({ title: "x", contacts: [{ reason: "no id" }] })).toBe("Each contact needs a member_id.");
    expect(await bad("nope")).toBe("Input must be an object.");
  });
  it("refuses more than 25 contacts", async () => {
    const contacts = Array.from({ length: MAX_SHOWN + 1 }, (_, i) => ({ member_id: `11111111-1111-4111-8111-${String(i).padStart(12, "0")}` }));
    expect(await bad({ title: "x", contacts })).toBe("At most 25 contacts.");
  });
  it("show_contact needs an id", async () => {
    const out = await runShowTool(ctx, "show_contact", {});
    expect(out.result).toEqual({ error: "Give a member_id or a person_id." });
    expect(out.view).toBeUndefined();
  });
});
