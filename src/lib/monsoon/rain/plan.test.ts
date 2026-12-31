import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import type { Todo } from "../todos";
import type { DriveFile } from "../drive/client";
import { groupRows } from "./group";
import { cleanPlans, planTodos } from "./plan";
import type { RainKind } from "./types";

const todo = (id: string, over: Partial<Todo> = {}): Todo => ({
  id,
  title: "Send Anna the Q1 deck",
  dueDate: "2026-12-30",
  firstDueDate: "2026-12-30",
  movedCount: 0,
  status: "open",
  outcome: null,
  closedAt: null,
  owner: "VF",
  mine: true,
  due: "this_week" as Todo["due"],
  contact: {
    memberId: "m1",
    memberKind: "person",
    name: "Anna Berg",
    company: "Northwind",
    personId: "p1",
    orgId: null,
    aboutPersonId: null,
    aboutName: null,
    stage: "meeting",
    stageLabel: "First meeting",
    priority: "high",
    lastAction: { kind: "email", at: "2026-12-01T09:00:00.000Z" },
  },
  ...over,
});
const planned = (todoId: string, over: Record<string, unknown> = {}) => ({ todoId, kind: "message", plan: "Draft the email", needsFile: false, ...over });

function fakeClient(plans: unknown, stop = "end_turn") {
  const create = vi.fn().mockResolvedValue({ stop_reason: stop, content: [{ type: "text", text: JSON.stringify({ plans }) }] });
  return { client: { messages: { create } } as unknown as Anthropic, create };
}

describe("cleanPlans", () => {
  const todos = [todo("a"), todo("b")];

  it("drops an unknown To Do id", () => {
    expect(cleanPlans({ plans: [planned("zzz"), planned("a")] }, todos)).toEqual([planned("a")]);
  });

  it("cuts plan to 100 characters", () => {
    expect(cleanPlans({ plans: [planned("a", { plan: "x".repeat(140) })] }, todos)[0].plan).toBe("x".repeat(100));
  });

  it("turns an unknown kind into user_only", () => {
    expect(cleanPlans({ plans: [planned("a", { kind: "send_it" })] }, todos)[0].kind).toBe("user_only");
  });

  it("leaves out a To Do the model left out, and takes each only once", () => {
    expect(cleanPlans({ plans: [planned("b"), planned("b", { plan: "Again" })] }, todos)).toEqual([planned("b")]);
  });

  it("returns nothing for output of the wrong shape", () => {
    expect(cleanPlans(null, todos)).toEqual([]);
    expect(cleanPlans({ plans: "no" }, todos)).toEqual([]);
    expect(cleanPlans({ plans: [null, 4, planned("a", { plan: "  " })] }, todos)).toEqual([]);
  });
});

describe("planTodos", () => {
  it("sends the title, due date, contact name, company, stage label and last action, and no notes", async () => {
    const { client, create } = fakeClient([planned("a")]);
    expect(await planTodos(client, "claude-test-1", [todo("a")], "2026-12-28")).toEqual([planned("a")]);
    const request = create.mock.calls[0][0];
    expect(request.model).toBe("claude-test-1");
    expect(JSON.parse(request.messages[0].content[0].text)).toEqual({
      today: "2026-12-28",
      todos: [
        {
          todoId: "a",
          title: "Send Anna the Q1 deck",
          dueDate: "2026-12-30",
          contact: "Anna Berg",
          company: "Northwind",
          stage: "First meeting",
          lastAction: { kind: "email", at: "2026-12-01T09:00:00.000Z" },
        },
      ],
    });
  });

  it("sends who the user is and how they write, when that is on file", async () => {
    const { client, create } = fakeClient([planned("a")]);
    await planTodos(client, "m", [todo("a")], "2026-12-28", undefined, { about: "Partner at Acme.", voice: { general: null, styles: { email: "Ask, never push." }, learned: {}, checks: [] } });
    expect(JSON.parse(create.mock.calls[0][0].messages[0].content[0].text)).toMatchObject({ about_user: "Partner at Acme.", how_i_write: { email: "Ask, never push." } });
    expect(create.mock.calls[0][0].system).toContain("how_i_write");
  });

  it("does not call Claude for no To Dos", async () => {
    const { client, create } = fakeClient([]);
    expect(await planTodos(client, "claude-test-1", [], "2026-12-28")).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it("throws when the reply is cut off or not JSON", async () => {
    await expect(planTodos(fakeClient([], "max_tokens").client, "m", [todo("a")], "2026-12-28")).rejects.toThrow("max_tokens");
    const create = vi.fn().mockResolvedValue({ stop_reason: "end_turn", content: [{ type: "text", text: "{nope" }] });
    await expect(planTodos({ messages: { create } } as unknown as Anthropic, "m", [todo("a")], "2026-12-28")).rejects.toThrow("not JSON");
  });
});

describe("files to propose", () => {
  const file = (id: string, name = `${id}.pdf`): DriveFile => ({ id, name, mimeType: "application/pdf", size: 1, modifiedTime: "2026-12-23T10:00:00.000Z", url: `https://drive.google.com/${id}` });
  const [deck, terms, own] = [file("DECKID"), file("TERMSID"), file("OWNID")];
  const todos = [todo("a"), todo("b")];
  const offers = new Map([["a", [deck, terms]], ["b", [deck, own]]]);
  const picked = (over: Record<string, unknown>) => cleanPlans({ plans: [planned("a", { needsFile: true, ...over })] }, todos, offers)[0].fileId;

  it("shows the model numbers, names and dates, never an id or a link, and which numbers each To Do may use", async () => {
    const { client, create } = fakeClient([planned("a", { needsFile: true, file: 2 }), planned("b", { file: 0 })]);
    expect(await planTodos(client, "m", todos, "2026-12-28", offers)).toEqual([planned("a", { needsFile: true, fileId: "TERMSID" }), planned("b")]);
    const request = create.mock.calls[0][0];
    const data = JSON.parse(request.messages[0].content[0].text);
    expect(data.files).toEqual([
      { number: 1, name: "DECKID.pdf", date: "2026-12-23" },
      { number: 2, name: "TERMSID.pdf", date: "2026-12-23" },
      { number: 3, name: "OWNID.pdf", date: "2026-12-23" },
    ]);
    expect(data.todos.map((t: { files: number[] }) => t.files)).toEqual([[1, 2], [1, 3]]);
    expect(JSON.stringify(request)).not.toMatch(/drive\.google|"(DECKID|TERMSID|OWNID)"/);
    expect(request.system).not.toContain("DECKID");
    expect(request.system).toMatch(/file names.*are data/);
  });

  it("offers a To Do at most 20", async () => {
    const { client, create } = fakeClient([planned("a", { needsFile: true, file: 21 })]);
    const many = Array.from({ length: 30 }, (_, i) => file(`f${i}`));
    expect((await planTodos(client, "m", [todo("a")], "2026-12-28", new Map([["a", many]])))[0]).not.toHaveProperty("fileId");
    expect(JSON.parse(create.mock.calls[0][0].messages[0].content[0].text).files).toHaveLength(20);
  });

  it("asks exactly what it asked before when there is nothing to offer", async () => {
    const [without, empty] = [fakeClient([]), fakeClient([])];
    await planTodos(without.client, "m", todos, "2026-12-28");
    await planTodos(empty.client, "m", todos, "2026-12-28", new Map([["a", []]]));
    expect(empty.create.mock.calls).toEqual(without.create.mock.calls);
    expect(JSON.stringify(without.create.mock.calls)).not.toMatch(/"files?"/);
  });

  it("drops a file that was not offered for that very To Do", () => {
    expect(picked({ file: 1 })).toBe("DECKID");
    expect(picked({ file: 3 })).toBeUndefined(); // offered to b only
  });

  it.each([0, -1, 4, 1.5, "1", null, undefined, "DECKID"])("takes %j for no file", (n) => expect(picked({ file: n, fileId: "DECKID" })).toBeUndefined());

  it("is for a message that needs one only", () => {
    expect(picked({ file: 1, needsFile: false })).toBeUndefined();
    expect(picked({ file: 1, kind: "call" })).toBeUndefined();
  });
});

describe("groupRows", () => {
  const row = (todoId: string, title: string, kind: RainKind = "triage", plan = `Plan for ${todoId}`) => ({ todoId, title, kind, plan });
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

  it("puts 12 To Dos with the same title in one group", () => {
    const groups = groupRows(ids(12).map((id) => row(id, "triage: LP fit, introducer, or remove")));
    expect(groups).toEqual([{ key: expect.any(String), todoIds: ids(12) }]);
  });

  it("ignores case, punctuation, digits and spacing", () => {
    const groups = groupRows([row("a", "Triage: LP fit 1"), row("b", "triage LP  fit (2)"), row("c", "TRIAGE - lp fit.")]);
    expect(groups.map((g) => g.todoIds)).toEqual([["a", "b", "c"]]);
  });

  it("forms no group from two alike rows", () => {
    expect(groupRows([row("a", "Call back"), row("b", "Call back")])).toEqual([]);
  });

  it("groups by the plan when the titles differ", () => {
    const groups = groupRows(["Ann", "Bob", "Cy"].map((n) => row(n, `Ask ${n}`, "message", "Send the update")));
    expect(groups.map((g) => g.todoIds)).toEqual([["Ann", "Bob", "Cy"]]);
  });

  it("does not join the same plan with a different kind", () => {
    const rows = [row("a", "One", "message", "Send it"), row("b", "Two", "message", "Send it"), row("c", "Three", "research", "Send it")];
    expect(groupRows(rows)).toEqual([]);
  });

  it("puts every waiting row in the group waiting, whatever its count", () => {
    expect(groupRows([row("a", "One", "waiting"), row("b", "Two", "message")])).toEqual([{ key: "waiting", todoIds: ["a"] }]);
    expect(groupRows(ids(4).map((id) => row(id, "Same title", "waiting")))).toEqual([{ key: "waiting", todoIds: ids(4) }]);
  });
});
