import type { ClientBase } from "pg";
import { describe, expect, it } from "vitest";
import { MAX_BULK, runBulkTool } from "./bulk";
import { runTool, toolsFor, type ToolContext } from "./tools";

// A database that must never be reached: these tests stop at validation and gating.
const db = {
  query: () => {
    throw new Error("the database was reached");
  },
} as unknown as ClientBase;
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const ID = "11111111-1111-4111-8111-111111111111";
const VIEWER = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };
const ctx: ToolContext = { db, customerId: CUSTOMER, estate: "traxo", defaultRole: "lp_prospect", today: "2026-11-30", nowMs: 1_000, show: true };

const bad = async (input: unknown, context: ToolContext = ctx) => {
  const out = await runBulkTool(context, input);
  expect(out.bulk).toBeUndefined();
  return (out.result as { error: string }).error;
};
const changeEnum = (list: { name: string; input_schema: unknown }[]) => {
  const t = list.find((x) => x.name === "propose_bulk") as { input_schema: { properties: { change: { enum: string[] } } } } | undefined;
  return t?.input_schema.properties.change.enum;
};

describe("propose_bulk input", () => {
  it("refuses input that is not an object, and member_ids that are not a usable list", async () => {
    expect(await bad("nope")).toBe("Input must be an object.");
    expect(await bad({ change: "stage", stage: "won" })).toBe("member_ids must be a list.");
    expect(await bad({ member_ids: [], change: "stage", stage: "won" })).toBe("member_ids must not be empty.");
    expect(await bad({ member_ids: [ID, 7], change: "stage", stage: "won" })).toBe("member_ids must be a list of ids.");
  });

  it("refuses more than 25 contacts", async () => {
    const ids = Array.from({ length: MAX_BULK + 1 }, (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`);
    expect(await bad({ member_ids: ids, change: "stage", stage: "won" })).toBe("At most 25 contacts.");
  });

  it("refuses an unknown change, and the to-do change without to-dos", async () => {
    expect(await bad({ member_ids: [ID], change: "delete" })).toBe("Unknown change.");
    expect(await bad({ member_ids: [ID], change: "todo", title: "Call" })).toBe("Unknown change.");
  });

  it("needs the value for the change", async () => {
    expect(await bad({ member_ids: [ID], change: "stage" })).toBe("Give the stage.");
    expect(await bad({ member_ids: [ID], change: "role" })).toBe("Give the role.");
    expect(await bad({ member_ids: [ID], change: "priority", priority: "urgent" })).toBe("priority must be one of: high, medium, low, none.");
    expect(await bad({ member_ids: [ID], change: "priority" })).toBe("priority must be one of: high, medium, low, none.");
  });

  it("checks a to-do's title and date", async () => {
    const withTodos = { ...ctx, todos: { viewer: VIEWER } };
    expect(await bad({ member_ids: [ID], change: "todo" }, withTodos)).toBe("The to-do is empty.");
    expect(await bad({ member_ids: [ID], change: "todo", title: "x".repeat(301) }, withTodos)).toBe("The to-do is too long (limit 300 characters).");
    expect(await bad({ member_ids: [ID], change: "todo", title: "Call", due_date: "2026-02-31" }, withTodos)).toBe("That date is not a real day.");
  });
});

describe("propose_bulk is a desktop tool", () => {
  it("cannot be run by a request that is not from the desktop layout", async () => {
    const out = await runTool({ ...ctx, show: undefined }, "propose_bulk", { member_ids: [ID], change: "stage", stage: "won" });
    expect(out.result).toEqual({ error: "Unknown tool." });
    expect(out.bulk).toBeUndefined();
  });

  it("is offered only with show, and the to-do change only with to-dos", () => {
    expect(toolsFor(false, false, false)).toBe(toolsFor(false, false));
    expect(changeEnum(toolsFor(false, false))).toBeUndefined();
    expect(changeEnum(toolsFor(true, true))).toBeUndefined();
    expect(changeEnum(toolsFor(false, false, true))).toEqual(["stage", "priority", "role", "group"]);
    expect(changeEnum(toolsFor(false, true, true))).toEqual(["stage", "priority", "role", "group", "todo"]);
    expect(toolsFor(false, true, true).filter((t) => t.name === "propose_bulk")).toHaveLength(1);
  });
});
