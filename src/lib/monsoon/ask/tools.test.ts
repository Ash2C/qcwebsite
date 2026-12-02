import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientBase } from "pg";

const { q, a } = vi.hoisted(() => ({ q: {
  findContacts: vi.fn(),
  getContact: vi.fn(),
  getPerson: vi.fn(),
  listPipeline: vi.fn(),
  pipelineSummary: vi.fn(),
  chaseList: vi.fn(),
  searchNotes: vi.fn(),
  recentActivity: vi.fn(),
}, a: { proposeNote: vi.fn(), proposeStage: vi.fn() } }));
vi.mock("./queries", async (orig) => ({ ...(await orig<typeof import("./queries")>()), ...q }));
vi.mock("./actions", () => a);
const { d } = vi.hoisted(() => ({ d: { proposeDetails: vi.fn() } }));
vi.mock("../details", async (orig) => ({ ...(await orig<typeof import("../details")>()), ...d }));

const { rs } = vi.hoisted(() => ({ rs: { readSubject: vi.fn() } }));
vi.mock("../research-subject", () => rs);

import { refKey, runTool, TOOLS, type ToolContext } from "./tools";

const db = { fake: true } as unknown as ClientBase;
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const BIND = { customer: CUSTOMER, estate: "traxo" };
const ctx: ToolContext = { db, customerId: CUSTOMER, estate: "traxo", defaultRole: "lp_prospect", today: "2026-11-13", nowMs: 1_000 };
const ID = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  for (const f of [...Object.values(q), ...Object.values(a), ...Object.values(d), ...Object.values(rs)]) f.mockReset();
});

describe("TOOLS", () => {
  it("has exactly the twelve tools, each with an object schema", () => {
    expect(TOOLS.map((t) => t.name)).toEqual([
      "find_contacts",
      "get_contact",
      "get_person",
      "list_pipeline",
      "pipeline_summary",
      "chase_list",
      "search_notes",
      "recent_activity",
      "propose_note",
      "propose_stage",
      "propose_update",
      "propose_research",
    ]);
    for (const t of TOOLS) {
      expect(t.input_schema).toMatchObject({ type: "object" });
      expect(t.description.length).toBeGreaterThan(20);
    }
  });
});

describe("group input", () => {
  const ON: ToolContext["switches"] = {
    relationship: { contacts: true, nudges: true, ask: true, email_log: true },
    intel: { contacts: true, nudges: false, ask: false, email_log: false },
    audience: { contacts: true, nudges: false, ask: false, email_log: false },
  };
  const LEFT = [{ group: "intel", count: 2 }];

  it("tool schemas list the group enum", () => {
    for (const name of ["list_pipeline", "pipeline_summary", "chase_list"]) {
      const t = TOOLS.find((x) => x.name === name)!;
      expect(t.input_schema.properties.group.enum).toEqual(["relationship", "intel", "audience", "all"]);
      expect(t.input_schema.required).not.toContain("group");
    }
  });

  it("applies the Ask switches by default and reports leftOut", async () => {
    q.pipelineSummary.mockResolvedValue({ total: 4, leftOut: LEFT });
    q.listPipeline.mockResolvedValue({ rows: [], total: 0, leftOut: LEFT });
    q.chaseList.mockResolvedValue({ due: [], stale: [], dueTotal: 0, staleTotal: 0, leftOut: LEFT });
    const c = { ...ctx, switches: ON };
    const s = await runTool(c, "pipeline_summary", {});
    expect(q.pipelineSummary).toHaveBeenCalledWith(db, "2026-11-13", { groups: ["relationship"] });
    expect(s.result).toMatchObject({ total: 4, leftOut: LEFT });
    expect((await runTool(c, "list_pipeline", {})).result).toMatchObject({ leftOut: LEFT });
    expect(q.listPipeline.mock.calls[0][1]).toMatchObject({ groups: ["relationship"] });
    expect((await runTool(c, "chase_list", {})).result).toMatchObject({ leftOut: LEFT });
    expect(q.chaseList.mock.calls[0][1]).toEqual({ groups: ["relationship"] });
  });

  it("group all and a named group override the switches and report nothing left out", async () => {
    q.pipelineSummary.mockResolvedValue({ total: 4, leftOut: LEFT });
    const c = { ...ctx, switches: ON };
    const all = await runTool(c, "pipeline_summary", { group: "all" });
    expect(q.pipelineSummary).toHaveBeenLastCalledWith(db, "2026-11-13", { groups: ["relationship", "intel", "audience"] });
    expect(all.result).not.toHaveProperty("leftOut");
    await runTool(c, "pipeline_summary", { group: "intel" });
    expect(q.pipelineSummary).toHaveBeenLastCalledWith(db, "2026-11-13", { groups: ["intel"] });
  });

  it("passes no groups without switches, and the result has no leftOut", async () => {
    q.pipelineSummary.mockResolvedValue({ total: 4, leftOut: [] });
    const out = await runTool(ctx, "pipeline_summary", {});
    expect(q.pipelineSummary).toHaveBeenCalledWith(db, "2026-11-13", undefined);
    expect(out.result).not.toHaveProperty("leftOut");
  });
});

describe("read tools", () => {
  it("call their query with mapped arguments and today", async () => {
    q.findContacts.mockResolvedValue([]);
    q.getContact.mockResolvedValue(null);
    q.getPerson.mockResolvedValue(null);
    q.listPipeline.mockResolvedValue({ rows: [], total: 0 });
    q.pipelineSummary.mockResolvedValue({ total: 0 });
    q.chaseList.mockResolvedValue({ due: [], stale: [], dueTotal: 0, staleTotal: 0 });
    q.searchNotes.mockResolvedValue({ hits: [], total: 0 });
    q.recentActivity.mockResolvedValue([]);

    await runTool(ctx, "find_contacts", { query: "jane" });
    expect(q.findContacts).toHaveBeenCalledWith(db, "jane", undefined);
    await runTool(ctx, "get_contact", { member_id: ID });
    expect(q.getContact).toHaveBeenCalledWith(db, ID, "2026-11-13", undefined);
    await runTool(ctx, "get_person", { person_id: ID });
    expect(q.getPerson).toHaveBeenCalledWith(db, ID, undefined);
    await runTool(ctx, "list_pipeline", { stage: "engaged", owner: "VF", due: "overdue" });
    expect(q.listPipeline).toHaveBeenCalledWith(db, { stage: "engaged", owner: "VF", due: "overdue" }, "2026-11-13", undefined);
    await runTool(ctx, "list_pipeline", {});
    expect(q.listPipeline).toHaveBeenLastCalledWith(db, {}, "2026-11-13", undefined);
    await runTool(ctx, "pipeline_summary", {});
    expect(q.pipelineSummary).toHaveBeenCalledWith(db, "2026-11-13", undefined);
    await runTool(ctx, "chase_list", { owner: "VF" });
    expect(q.chaseList).toHaveBeenCalledWith(db, { owner: "VF" }, "2026-11-13", undefined);
    await runTool(ctx, "search_notes", { text: "fund" });
    expect(q.searchNotes).toHaveBeenCalledWith(db, "fund", undefined);
    await runTool(ctx, "recent_activity", { days: 7 });
    expect(q.recentActivity).toHaveBeenCalledWith(db, 7, "2026-11-13", undefined);
  });

  it("returns the result and the members it names, in order", async () => {
    const rows = [
      { memberId: "m1", memberKind: "person", name: "Jane Tan", company: "Acme", owner: "unassigned" },
      { memberId: "m2", memberKind: "company", name: "Northwind", company: null },
    ];
    q.listPipeline.mockResolvedValue({ rows, total: 2 });
    const out = await runTool(ctx, "list_pipeline", {});
    expect(out.result).toEqual({
      rows: [
        { memberId: "m1", memberKind: "person", name: "Jane Tan", company: "Acme", owner: "unassigned" },
        { memberId: "m2", memberKind: "company", name: "Northwind", owner: "unassigned" },
      ],
      total: 2,
    });
    expect(out.refs).toEqual([
      { memberId: "m1", name: "Jane Tan", company: "Acme", kind: "person" },
      { memberId: "m2", name: "Northwind", company: null, kind: "company" },
    ]);
  });

  it("takes refs from a member object beside a name, and gives results without members none", async () => {
    q.findContacts.mockResolvedValue([
      { kind: "person", name: "Jane Tan", company: "Acme", member: { memberId: "m1", memberKind: "company", role: "x", stage: "y" } },
      { kind: "person", name: "Jane Roe", company: null, member: null },
    ]);
    const out = await runTool(ctx, "find_contacts", { query: "jane" });
    expect(out.refs).toEqual([{ memberId: "m1", name: "Jane Tan", company: "Acme", kind: "company" }]);
    q.pipelineSummary.mockResolvedValue({ total: 3, byStage: [] });
    expect((await runTool(ctx, "pipeline_summary", {})).refs).toEqual([]);
  });

  it("passes the remaining time to every query as a statement timeout, minus 3 seconds, at least 1 second", async () => {
    q.findContacts.mockResolvedValue([]);
    q.getContact.mockResolvedValue(null);
    q.getPerson.mockResolvedValue(null);
    q.listPipeline.mockResolvedValue({ rows: [], total: 0 });
    q.pipelineSummary.mockResolvedValue({ total: 0 });
    q.chaseList.mockResolvedValue({ due: [], stale: [], dueTotal: 0, staleTotal: 0 });
    q.searchNotes.mockResolvedValue({ hits: [], total: 0 });
    q.recentActivity.mockResolvedValue([]);
    let left = 20_000;
    const timed: ToolContext = { ...ctx, remainingMs: () => left };
    await runTool(timed, "find_contacts", { query: "jane" });
    expect(q.findContacts).toHaveBeenCalledWith(db, "jane", { timeoutMs: 17_000 });
    await runTool(timed, "get_contact", { member_id: ID });
    expect(q.getContact).toHaveBeenCalledWith(db, ID, "2026-11-13", { timeoutMs: 17_000 });
    await runTool(timed, "get_person", { person_id: ID });
    expect(q.getPerson).toHaveBeenCalledWith(db, ID, { timeoutMs: 17_000 });
    left = 9_000;
    await runTool(timed, "list_pipeline", { stage: "engaged" });
    expect(q.listPipeline).toHaveBeenCalledWith(db, { stage: "engaged" }, "2026-11-13", { timeoutMs: 6_000 });
    await runTool(timed, "pipeline_summary", {});
    expect(q.pipelineSummary).toHaveBeenCalledWith(db, "2026-11-13", { timeoutMs: 6_000 });
    await runTool(timed, "chase_list", {});
    expect(q.chaseList).toHaveBeenCalledWith(db, {}, "2026-11-13", { timeoutMs: 6_000 });
    left = 2_000;
    await runTool(timed, "search_notes", { text: "fund" });
    expect(q.searchNotes).toHaveBeenCalledWith(db, "fund", { timeoutMs: 1_000 });
    await runTool(timed, "recent_activity", { days: 7 });
    expect(q.recentActivity).toHaveBeenCalledWith(db, 7, "2026-11-13", { timeoutMs: 1_000 });
  });

  it("infers the kind of an activity row, which has no memberKind", async () => {
    q.recentActivity.mockResolvedValue([
      { memberId: "m1", name: "Jane", company: "Acme", summary: "x" },
      { memberId: "m2", name: "Northwind", company: null, summary: "y" },
    ]);
    const out = await runTool(ctx, "recent_activity", { days: 3 });
    expect(out.refs.map((r) => r.kind)).toEqual(["person", "company"]);
  });
});

describe("refs for a person filed under a company (I1)", () => {
  const nw = { memberId: "m-nw", memberKind: "company", role: "investor", stage: "engaged" };
  const JANE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const OMAR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  it("gives each such person their own ref with the company's member and their person id", async () => {
    q.findContacts.mockResolvedValue([
      { kind: "person", personId: JANE, name: "Jane Tan", company: "Northwind", member: nw },
      { kind: "person", personId: OMAR, name: "Omar Reyes", company: "Northwind", member: nw },
      { kind: "person", personId: "p3", name: "Li Wei", company: "Acme", member: { memberId: "m-li", memberKind: "person", role: "x", stage: "y" } },
      { kind: "company", personId: null, name: "Northwind", company: null, member: nw },
    ]);
    const out = await runTool(ctx, "find_contacts", { query: "northwind" });
    expect(out.refs).toEqual([
      { memberId: "m-nw", name: "Jane Tan", company: "Northwind", kind: "company", personId: JANE },
      { memberId: "m-nw", name: "Omar Reyes", company: "Northwind", kind: "company", personId: OMAR },
      { memberId: "m-li", name: "Li Wei", company: "Acme", kind: "person", personId: "p3" },
      { memberId: "m-nw", name: "Northwind", company: null, kind: "company" },
    ]);
    expect(out.refs.map(refKey)).toEqual([JANE, OMAR, "p3", "m-nw"]);
    expect(new Set(out.refs.map(refKey)).size).toBe(4);
  });

  it("does the same for get_person and for a hit in a person's notes", async () => {
    q.getPerson.mockResolvedValue({ personId: JANE, name: "Jane Tan", company: "Northwind", member: nw });
    expect((await runTool(ctx, "get_person", { person_id: JANE })).refs).toEqual([
      { memberId: "m-nw", name: "Jane Tan", company: "Northwind", kind: "company", personId: JANE },
    ]);
    q.searchNotes.mockResolvedValue({
      hits: [
        { member: nw, personId: JANE, name: "Jane Tan", company: "Northwind", where: "person notes", snippet: "x", at: null },
        { member: nw, personId: null, name: "Northwind", company: null, where: "company notes", snippet: "y", at: null },
      ],
      total: 2,
    });
    expect((await runTool(ctx, "search_notes", { text: "long" })).refs).toEqual([
      { memberId: "m-nw", name: "Jane Tan", company: "Northwind", kind: "company", personId: JANE },
      { memberId: "m-nw", name: "Northwind", company: null, kind: "company" },
    ]);
  });
});

describe("refs that carry the company's id", () => {
  const ORG = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const JANE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const nw = { memberId: "m-nw", memberKind: "company", role: "investor", stage: "engaged" };

  it("fills orgId on find_contacts rows and keeps the person id of a person filed under a company", async () => {
    q.findContacts.mockResolvedValue([
      { kind: "person", personId: JANE, orgId: ORG, name: "Jane Tan", company: "Northwind", member: nw },
      { kind: "company", personId: null, orgId: ORG, name: "Northwind", company: null, member: nw },
    ]);
    const out = await runTool(ctx, "find_contacts", { query: "northwind" });
    expect(out.refs).toEqual([
      { memberId: "m-nw", name: "Jane Tan", company: "Northwind", kind: "company", personId: JANE, orgId: ORG },
      { memberId: "m-nw", name: "Northwind", company: null, kind: "company", orgId: ORG },
    ]);
    expect(JSON.stringify(out.result)).toContain(ORG);
  });

  it("gives a person on the pipeline their personId and no orgId", async () => {
    const own = { memberId: "m-li", memberKind: "person", role: "investor", stage: "engaged" };
    q.findContacts.mockResolvedValue([
      { kind: "person", personId: "p-li", orgId: ORG, name: "Li Wei", company: "Acme", member: own },
    ]);
    const out = await runTool(ctx, "find_contacts", { query: "li" });
    expect(out.refs).toEqual([{ memberId: "m-li", name: "Li Wei", company: "Acme", kind: "person", personId: "p-li" }]);
  });

  it("keeps a personId on a member row and attaches orgId only to a company row", async () => {
    q.listPipeline.mockResolvedValue({
      rows: [
        { memberId: "m-li", memberKind: "person", name: "Li Wei", company: "Acme", personId: "p-li", orgId: ORG },
        { memberId: "m-x", memberKind: "person", name: "Xu", company: "Acme", orgId: ORG },
      ],
      total: 2,
    });
    const out = await runTool(ctx, "list_pipeline", {});
    expect(out.refs).toEqual([
      { memberId: "m-li", name: "Li Wei", company: "Acme", kind: "person", personId: "p-li" },
      { memberId: "m-x", name: "Xu", company: "Acme", kind: "person" },
    ]);
  });

  it("takes orgId from a row that names a member directly, and ignores one that is not text", async () => {
    q.listPipeline.mockResolvedValue({
      rows: [
        { memberId: "m1", memberKind: "company", name: "Northwind", company: null, orgId: ORG },
        { memberId: "m2", memberKind: "company", name: "Acme", company: null, orgId: 5 },
      ],
      total: 2,
    });
    const out = await runTool(ctx, "list_pipeline", {});
    expect(out.refs).toEqual([
      { memberId: "m1", name: "Northwind", company: null, kind: "company", orgId: ORG },
      { memberId: "m2", name: "Acme", company: null, kind: "company" },
    ]);
  });
});

describe("bad calls", () => {
  it("returns an error result and never throws", async () => {
    const cases: [string, unknown][] = [
      ["no_such_tool", {}],
      ["find_contacts", {}],
      ["find_contacts", { query: 5 }],
      ["find_contacts", { query: "  " }],
      ["find_contacts", null],
      ["recent_activity", { days: "7" }],
      ["recent_activity", { days: 1.5 }],
      ["list_pipeline", { due: "someday" }],
      ["propose_note", { member_id: ID }],
      ["propose_update", { member_id: ID, title: 5 }],
      ["propose_update", { member_id: ID, org_id: 7 }],
      ["propose_update", { member_id: ID, new_company: "no" }],
    ];
    for (const [name, input] of cases) {
      const out = await runTool(ctx, name, input);
      expect(out.result).toEqual({ error: expect.any(String) });
      expect(out.refs).toEqual([]);
      expect(out.proposal).toBeUndefined();
    }
    for (const f of [...Object.values(q), ...Object.values(a), ...Object.values(d), ...Object.values(rs)]) expect(f).not.toHaveBeenCalled();
  });

  it("does not leak the message of a thrown query", async () => {
    q.searchNotes.mockRejectedValue(new Error("connection to postgres://u:secret@host failed"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const out = await runTool(ctx, "search_notes", { text: "fund" });
    expect(out).toEqual({ result: { error: "That lookup failed." }, refs: [] });
    a.proposeNote.mockRejectedValue(new Error("secret"));
    const p = await runTool(ctx, "propose_note", { member_id: ID, text: "hi" });
    expect(JSON.stringify(p)).not.toContain("secret");
    spy.mockRestore();
  });
});

describe("logging a failed tool (D12)", () => {
  it("logs the tool name, the error name and a numeric or SQLSTATE code, and nothing else", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const err = Object.assign(new Error("connection to postgres://u:secret@host failed for jane@x.com"), { code: "57014" });
    q.searchNotes.mockRejectedValue(err);
    await runTool(ctx, "search_notes", { text: "secret topic" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual(["monsoon: ask tool failed", "search_notes", "Error", "57014"]);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/secret|jane@x|postgres:/);

    spy.mockClear();
    q.getPerson.mockRejectedValue(Object.assign(new Error("m"), { code: "ECONNREFUSED with text", status: 503 }));
    await runTool(ctx, "get_person", { person_id: ID });
    expect(spy.mock.calls[0]).toEqual(["monsoon: ask tool failed", "get_person", "Error", 503]);

    spy.mockClear();
    q.getContact.mockRejectedValue("a string with secret");
    await runTool(ctx, "get_contact", { member_id: ID });
    expect(spy.mock.calls[0]).toEqual(["monsoon: ask tool failed", "get_contact", "error"]);
    spy.mockRestore();
  });
});

describe("propose tools", () => {
  const signed = {
    proposal: {
      kind: "add_note",
      customer: CUSTOMER,
      estate: "traxo",
      memberId: ID,
      memberKind: "person",
      memberName: "Jane Tan",
      company: "Acme",
      about: null,
      expires: 5,
    },
    signature: "sig",
    text: "Call back Tuesday",
  };

  it("propose_note returns the proposal and says it is not done yet", async () => {
    a.proposeNote.mockResolvedValue({ ok: true, signed });
    const out = await runTool(ctx, "propose_note", { member_id: ID, text: "Call back Tuesday" });
    expect(a.proposeNote).toHaveBeenCalledWith(db, BIND, { memberId: ID }, "Call back Tuesday", 1_000);
    expect(out.proposal).toBe(signed);
    expect(out.result).toEqual({
      status: "shown to the user for confirmation; not done yet",
      change: "Add a note to Jane Tan (Acme): Call back Tuesday",
    });
  });

  it("propose_stage maps person_id and describes the move", async () => {
    a.proposeStage.mockResolvedValue({
      ok: true,
      signed: {
        proposal: { ...signed.proposal, kind: "move_stage", fromStage: "contacted", toStage: "engaged" },
        signature: "s",
      },
    });
    const out = await runTool(ctx, "propose_stage", { person_id: ID, stage: "engaged" });
    expect(a.proposeStage).toHaveBeenCalledWith(db, BIND, { personId: ID }, "engaged", 1_000);
    expect(out.result).toMatchObject({ change: "Move Jane Tan (Acme) from contacted to engaged" });
  });

  it("returns a refusal as an error and no proposal", async () => {
    a.proposeStage.mockResolvedValue({ ok: false, reason: "Jane is already in engaged." });
    const out = await runTool(ctx, "propose_stage", { member_id: ID, stage: "engaged" });
    expect(out).toEqual({ result: { error: "Jane is already in engaged." }, refs: [] });
  });
});

describe("result shaping for the model", () => {
  const row = (i: number, over: Record<string, unknown> = {}) => ({
    memberId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    memberKind: "person",
    name: `Contact Number ${i}`,
    company: `Company ${i}`,
    role: "investor",
    stage: "engaged",
    owner: i % 2 ? "VF" : null,
    lastActionAt: "2026-10-01T09:00:00.000Z",
    lastActionKind: "email",
    nextAction: "x".repeat(600),
    nextActionDate: "2026-11-01",
    due: "overdue",
    ...over,
  });
  const many = Array.from({ length: 120 }, (_, i) => row(i));

  it("chase_list fits the cap with totals, a note, clipped text and no empty fields", async () => {
    q.chaseList.mockResolvedValue({ due: many.slice(0, 50), stale: many.slice(50, 100), dueTotal: 73, staleTotal: 50 });
    const out = await runTool(ctx, "chase_list", {});
    const json = JSON.stringify(out.result);
    expect(json.length).toBeLessThan(24_000);
    const r = out.result as { due: Record<string, unknown>[]; stale: unknown[]; dueTotal: number; staleTotal: number; note: string };
    expect(r.due).toHaveLength(25);
    expect(r.stale).toHaveLength(15);
    expect(r.dueTotal).toBe(73);
    expect(r.staleTotal).toBe(50);
    // 73 - 25 + 50 - 15 = 83 left out of what is shown; the totals are true counts
    expect(r.note).toBe("Showing the 25 most urgent due and 15 longest-quiet of 73 due and 50 quiet; 83 not shown.");
    expect(r.note).not.toContain("or more");
    expect(r.due[0].memberId).toBeDefined();
    expect((r.due[0].nextAction as string).length).toBeLessThan(180);
    expect(r.due[0].nextAction).toContain("[cut]");
    expect(Object.values(r.due[0]).some((v) => v === null || v === "")).toBe(false);
    expect(out.refs).toHaveLength(40);
  });

  it("chase_list adds no note when everything fits", async () => {
    q.chaseList.mockResolvedValue({ due: many.slice(0, 3), stale: [], dueTotal: 3, staleTotal: 0 });
    const out = await runTool(ctx, "chase_list", { owner: "VF" });
    expect(out.result).toMatchObject({ dueTotal: 3, staleTotal: 0 });
    expect(out.result).not.toHaveProperty("note");
  });

  it("list_pipeline fits the cap with 40 rows, the total and a note", async () => {
    q.listPipeline.mockResolvedValue({ rows: many.slice(0, 50), total: 120 });
    const out = await runTool(ctx, "list_pipeline", {});
    expect(JSON.stringify(out.result).length).toBeLessThan(24_000);
    const r = out.result as { rows: unknown[]; total: number; note: string };
    expect(r.rows).toHaveLength(40);
    expect(r.total).toBe(120);
    expect(r.note).toContain("120");
  });

  it("clips free text in find_contacts, search_notes and recent_activity rows", async () => {
    q.findContacts.mockResolvedValue([{ kind: "person", name: "J", email: null, company: "", member: null }]);
    expect((await runTool(ctx, "find_contacts", { query: "jj" })).result).toEqual([{ kind: "person", name: "J" }]);
    q.searchNotes.mockResolvedValue({ hits: [{ member: null, name: "J", snippet: "y".repeat(400), at: null }], total: 1 });
    const { hits } = (await runTool(ctx, "search_notes", { text: "yy" })).result as { hits: { snippet: string }[] };
    expect(hits[0].snippet.length).toBeLessThan(180);
    q.recentActivity.mockResolvedValue([{ memberId: "m", name: "J", company: null, summary: "z".repeat(400), by: null }]);
    const act = (await runTool(ctx, "recent_activity", { days: 3 })).result as Record<string, string>[];
    expect(act[0].summary.length).toBeLessThan(180);
    expect(act[0]).not.toHaveProperty("by");
  });

  it("states in the chase_list description that owner includes unassigned contacts, with no stray space", () => {
    const d = TOOLS.find((t) => t.name === "chase_list")!.description;
    expect(d).toMatch(/includes unassigned/);
    expect(d).toContain("for one owner.");
    expect(d).not.toMatch(/ \./);
  });

  it("says outright that a row has no owner, in list_pipeline and chase_list", async () => {
    q.listPipeline.mockResolvedValue({ rows: [row(0, { owner: null }), row(1, { owner: "VF" })], total: 2 });
    const lp = (await runTool(ctx, "list_pipeline", {})).result as { rows: { owner: string }[] };
    expect(lp.rows.map((r) => r.owner)).toEqual(["unassigned", "VF"]);
    q.chaseList.mockResolvedValue({ due: [row(2, { owner: null })], stale: [row(3, { owner: null })], dueTotal: 1, staleTotal: 1 });
    const cl = (await runTool(ctx, "chase_list", {})).result as { due: { owner: string }[]; stale: { owner: string }[] };
    expect([cl.due[0].owner, cl.stale[0].owner]).toEqual(["unassigned", "unassigned"]);
  });

  it("search_notes passes the hits and the true total, with a left-out note only when some are not shown", async () => {
    const hit = (i: number) => ({ member: null, personId: null, name: `N${i}`, company: null, where: "timeline", snippet: `s${i}`, at: null });
    q.searchNotes.mockResolvedValue({ hits: [hit(1), hit(2)], total: 2 });
    const all = (await runTool(ctx, "search_notes", { text: "ab" })).result as Record<string, unknown>;
    expect(all.total).toBe(2);
    expect((all.hits as unknown[]).length).toBe(2);
    expect(all).not.toHaveProperty("note");
    q.searchNotes.mockResolvedValue({ hits: [hit(1), hit(2)], total: 47 });
    const some = (await runTool(ctx, "search_notes", { text: "ab" })).result as { total: number; note: string };
    expect(some.total).toBe(47);
    expect(some.note).toContain("2 newest of 47");
    expect(some.note).toContain("45 not shown");
  });
});

describe("propose_update", () => {
  const ORG = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const signed = {
    proposal: {
      kind: "update_details",
      customer: CUSTOMER,
      estate: "traxo",
      target: { type: "person", id: ID },
      targetName: "Jane Tan",
      company: "Acme",
      changes: [
        { field: "title", from: null, to: "CFO" },
        { field: "phone", from: "123", to: null },
      ],
      logMemberId: "m1",
      addsToPipeline: null,
      expires: 5,
    },
    signature: "sig",
  };

  it("maps the arguments, takes an empty string as clear, and passes the estate's default role", async () => {
    d.proposeDetails.mockResolvedValue({ ok: true, signed });
    const out = await runTool(ctx, "propose_update", { member_id: ID, title: "CFO", phone: "", new_company: "yes" });
    expect(d.proposeDetails).toHaveBeenCalledWith(
      db,
      BIND,
      { memberId: ID },
      { title: "CFO", phone: "" },
      { nowMs: 1_000, defaultRole: "lp_prospect", newCompany: true },
    );
    expect(out.proposal).toBe(signed);
    expect(out.refs).toEqual([]);
    expect(out.result).toEqual({
      status: "shown to the user for confirmation; not done yet",
      change: "Update the details of Jane Tan: Title: (empty) → CFO; Phone: 123 → (empty)",
    });
  });

  it("uses the Zero One default role, and addresses a person or a company by id", async () => {
    d.proposeDetails.mockResolvedValue({ ok: true, signed });
    await runTool({ ...ctx, estate: "zeroone", defaultRole: "investor" }, "propose_update", { person_id: ID, name: "Jane T" });
    expect(d.proposeDetails).toHaveBeenLastCalledWith(
      db,
      { customer: CUSTOMER, estate: "zeroone" },
      { personId: ID },
      { name: "Jane T" },
      { nowMs: 1_000, defaultRole: "investor", newCompany: false },
    );
    await runTool(ctx, "propose_update", { org_id: ORG, website: "acme.com", country: "" });
    expect(d.proposeDetails).toHaveBeenLastCalledWith(
      db,
      BIND,
      { orgId: ORG },
      { website: "acme.com", country: "" },
      { nowMs: 1_000, defaultRole: "lp_prospect", newCompany: false },
    );
  });

  it("drops unknown keys and leaves absent fields out of the input", async () => {
    d.proposeDetails.mockResolvedValue({ ok: true, signed });
    const input = JSON.parse(
      `{"member_id":"${ID}","linkedin":"li.com/jane","notes":"x","stage":"passed","email":null,"__proto__":{"title":"Evil"},"constructor":"x"}`,
    );
    await runTool(ctx, "propose_update", input);
    expect(d.proposeDetails.mock.calls[0][3]).toEqual({ linkedin: "li.com/jane" });
    expect(Object.keys(d.proposeDetails.mock.calls[0][3])).toEqual(["linkedin"]);
  });

  it("passes only one id, the most specific: person, then company, then member", async () => {
    d.proposeDetails.mockResolvedValue({ ok: true, signed });
    await runTool(ctx, "propose_update", { member_id: "m-9", person_id: ID, org_id: ORG, title: "CFO" });
    expect(d.proposeDetails.mock.calls[0][2]).toEqual({ personId: ID });
    await runTool(ctx, "propose_update", { member_id: "m-9", org_id: ORG, website: "a.com" });
    expect(d.proposeDetails.mock.calls[1][2]).toEqual({ orgId: ORG });
    await runTool(ctx, "propose_update", { member_id: ID, title: "CFO" });
    expect(d.proposeDetails.mock.calls[2][2]).toEqual({ memberId: ID });
  });

  it("binds the proposal to the context's customer, never to one named in the input", async () => {
    d.proposeDetails.mockResolvedValue({ ok: true, signed });
    a.proposeNote.mockResolvedValue({ ok: true, signed });
    const other = "c0000000-0000-4000-8000-00000000000b";
    await runTool(ctx, "propose_update", { member_id: ID, title: "CFO", customer: other, customerId: other, estate: "x" });
    expect(d.proposeDetails.mock.calls[0][1]).toEqual(BIND);
    await runTool(ctx, "propose_note", { member_id: ID, text: "hi", customer: other, estate: "x" });
    expect(a.proposeNote.mock.calls[0][1]).toEqual(BIND);
  });

  it("feeds a refusal back as the error and returns no proposal", async () => {
    d.proposeDetails.mockResolvedValue({ ok: false, reason: "Nothing to change." });
    const out = await runTool(ctx, "propose_update", { member_id: ID, title: "CFO" });
    expect(out).toEqual({ result: { error: "Nothing to change." }, refs: [] });
  });

  it("does not leak the message of a thrown error", async () => {
    d.proposeDetails.mockRejectedValue(new Error("secret"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const out = await runTool(ctx, "propose_update", { member_id: ID, title: "CFO" });
    expect(JSON.stringify(out)).not.toContain("secret");
    spy.mockRestore();
  });
});

describe("propose_research", () => {
  const ok = (company: string | null) => ({
    ok: true,
    subject: { name: "Jane Tan", company },
    person: { id: ID, name: "Jane Tan" },
    company: company ? { id: "o1", name: company } : null,
    logMemberId: null,
  });

  it("offers research for a person and carries the offer; it searches nothing", async () => {
    rs.readSubject.mockResolvedValue(ok("Acme Capital"));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const out = await runTool(ctx, "propose_research", { person_id: ID });
    expect(rs.readSubject).toHaveBeenCalledWith(db, { personId: ID });
    expect(out.result).toMatchObject({ offered: true });
    expect(out.research).toEqual({ personId: ID, name: "Jane Tan", company: "Acme Capital" });
    expect(out.proposal).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("passes a member id through and reports no company as null", async () => {
    rs.readSubject.mockResolvedValue(ok(null));
    const out = await runTool(ctx, "propose_research", { member_id: ID });
    expect(rs.readSubject).toHaveBeenCalledWith(db, { memberId: ID });
    expect(out.research).toEqual({ personId: ID, name: "Jane Tan", company: null });
  });

  it("refuses a company with the plain sentence", async () => {
    rs.readSubject.mockResolvedValue({ ok: false, reason: "company" });
    const out = await runTool(ctx, "propose_research", { member_id: ID });
    expect(out.result).toEqual({ error: "Research works on a person. Open a person's profile." });
    expect(out.research).toBeUndefined();
  });

  it("refuses an unknown id and a call with no id", async () => {
    rs.readSubject.mockResolvedValue({ ok: false, reason: "missing" });
    expect((await runTool(ctx, "propose_research", { person_id: ID })).result).toEqual({ error: "No such contact." });
    expect((await runTool(ctx, "propose_research", {})).result).toEqual({ error: "No such contact." });
  });
});

describe("list_pipeline: priority, quiet and no to-do", () => {
  const VIEWER = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };
  beforeEach(() => q.listPipeline.mockResolvedValue({ rows: [], total: 0 }));
  const filterOf = () => q.listPipeline.mock.calls[0][1];

  it("refuses an unknown priority and a quiet_days out of range", async () => {
    expect((await runTool(ctx, "list_pipeline", { priority: "urgent" })).result).toHaveProperty("error");
    expect((await runTool(ctx, "list_pipeline", { quiet_days: 0 })).result).toEqual({ error: "quiet_days must be between 1 and 3650." });
    expect((await runTool(ctx, "list_pipeline", { quiet_days: 4000 })).result).toEqual({ error: "quiet_days must be between 1 and 3650." });
    expect(q.listPipeline).not.toHaveBeenCalled();
  });

  it("passes priority and quiet_days to the query", async () => {
    await runTool(ctx, "list_pipeline", { quiet_days: 30, priority: "high" });
    expect(filterOf()).toEqual({ priority: "high", quietDays: 30 });
  });

  it("no_todo needs a CRM with to-dos", async () => {
    await runTool({ ...ctx, todos: { viewer: VIEWER } }, "list_pipeline", { no_todo: "yes" });
    expect(filterOf()).toEqual({ noTodo: true });
    q.listPipeline.mockClear();
    const out = await runTool(ctx, "list_pipeline", { no_todo: "yes" });
    expect(out.result).toEqual({ error: "This CRM has no to-dos." });
    expect(q.listPipeline).not.toHaveBeenCalled();
  });
});
