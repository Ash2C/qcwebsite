import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Account, PipelineInfo } from "../accounts/account";
import { MAX_RESULT_CHARS, runTool } from "../ask/tools";
import { touchSummary } from "../gmail/log";
import { fakeAccount } from "../testing/account";
import { makeTestDb, makeV1TestDb } from "../testing/db";
import { addTodo, completeTodo, type Viewer } from "../todos";
import type { ConnectorCaller } from "./access";
import { callTool, READ_NAMES } from "./tools";

const testDb = makeTestDb("connector");
const v1Db = makeV1TestDb("connector_v1");
// To-dos are closed on the database's own clock, so the day is the real one.
const NOW = Date.now();
const TODAY = new Date(NOW).toISOString().slice(0, 10);
const VF: Viewer = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };
const HIDDEN = ["Secret subject", "Private summary line", "mail.google.com", "[gm:"];

const pipe = (key: string, label: string, connected = true): PipelineInfo => ({ key, label, defaultRole: "investor", connected });
const caller = (account: Account): ConnectorCaller => ({
  account,
  grant: {} as ConnectorCaller["grant"],
  today: TODAY,
  offsetMinutes: 0,
  nowMs: NOW,
});
const left = () => 30_000;

describe.skipIf(!testDb.available)("connector tools (real Postgres)", () => {
  let db: Client;
  const id = { org: randomUUID(), sam: randomUUID(), member: randomUUID() };
  const summary = (direction: "in" | "out", messageId: string) =>
    touchSummary({ direction, subject: "Secret subject", line: "Private summary line", threadId: "t1", messageId, mailbox: "v@example.com" });

  const account = (over: { db?: unknown; pipelines?: PipelineInfo[] } = {}) =>
    fakeAccount({ db: over.db ?? db, pipelines: over.pipelines ?? [pipe("main", "Main")] });
  const call = (name: string, args: unknown = {}, a: Account = account()) => callTool(caller(a), name, args, left);
  const json = async (name: string, args: unknown = {}) => JSON.parse((await call(name, args)).text);
  const counts = async () =>
    (await db.query("SELECT (SELECT count(*) FROM touches) AS t, (SELECT count(*) FROM todos) AS d")).rows[0];

  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    await db.query("INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Raffles Family Office', 'raffles family office', 'test')", [id.org]);
    await db.query("INSERT INTO people (id, org_id, name, name_key, source) VALUES ($1, $2, 'Sam Ortiz', 'sam ortiz', 'test')", [id.sam, id.org]);
    await db.query(
      "INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $2, 'investor', 'contacted', 'test')",
      [id.member, id.sam],
    );
    const touch = (kind: string, text: string) =>
      db.query("INSERT INTO touches (member_id, at, kind, by_whom, summary) VALUES ($1, $2, $3, 'VF', $4)", [
        id.member,
        new Date(NOW - 60_000).toISOString(),
        kind,
        text,
      ]);
    await touch("note", "Lunch, talked about the March numbers");
    await touch("email", "Sent the deck");
    await touch("email", summary("in", "m1"));
  });
  afterEach(async () => {
    await db.end();
  });

  it("no Gmail-written text leaves", async () => {
    await db.query("INSERT INTO touches (member_id, kind, summary) VALUES ($1, 'email', $2), ($1, 'email', $3)", [
      id.member,
      summary("out", "m2"),
      "Secret subject - Private summary line (gmail:https://mail.google.com/x) [gm:m3]",
    ]);
    await addTodo(db, { title: "Call Sam", dueDate: TODAY, target: { memberId: id.member }, source: "app" }, VF, TODAY);
    const args: Record<string, unknown> = {
      find_contacts: { query: "Sam" },
      get_contact: { member_id: id.member },
      get_person: { person_id: id.sam },
      list_pipeline: {},
      pipeline_summary: { group: "all" },
      chase_list: { group: "all" },
      search_notes: { text: "ma" },
      recent_activity: { days: 90 },
      list_todos: {},
      list_added_todos: {},
    };
    expect(Object.keys(args).sort()).toEqual([...READ_NAMES].sort());
    let all = "";
    for (const [name, a] of [...Object.entries(args), ["list_pipelines", {}] as const]) {
      const out = await call(name, a);
      expect([name, out.isError]).toEqual([name, false]);
      all += out.text;
    }
    for (const word of HIDDEN) expect(all).not.toContain(word);

    const contact = await call("get_contact", { member_id: id.member });
    for (const word of ["Email in", "Email out", '"Email"', "Sent the deck", "March numbers"]) expect(contact.text).toContain(word);
    const recent = await call("recent_activity", { days: 90 });
    expect(recent.text).toContain("Email in");
  });

  it('search_notes for "Secret" finds nothing and totals 0', async () => {
    expect(await json("search_notes", { text: "Secret" })).toEqual({ hits: [], total: 0 });
  });

  it('search_notes for "deck" finds the hand-logged email', async () => {
    const r = await json("search_notes", { text: "deck" });
    expect(r.total).toBe(1);
    expect(r.hits[0].snippet).toContain("Sent the deck");
  });

  it("propose_note, propose_todo, search_meetings and an invented name answer Unknown tool.", async () => {
    const before = await counts();
    const untouchable = account();
    untouchable.withDb = async () => {
      throw new Error("no database for an unknown tool");
    };
    for (const name of ["propose_note", "propose_todo", "search_meetings", "drop_everything"]) {
      const out = await call(name, { member_id: id.member, text: "x", title: "x" }, untouchable);
      expect(out).toEqual({ text: "Unknown tool.", isError: true, pipelineKey: null });
    }
    expect(await counts()).toEqual(before);
  });

  it("two pipelines and no pipeline argument lists both keys", async () => {
    const two = account({ pipelines: [pipe("zeroone", "Zero One"), pipe("traxo", "Traxo")] });
    const want = { text: "Say which pipeline: zeroone (Zero One), traxo (Traxo)", isError: true, pipelineKey: null };
    expect(await call("pipeline_summary", {}, two)).toEqual(want);
    expect(await call("pipeline_summary", { pipeline: "nope" }, two)).toEqual(want);
    expect(await call("pipeline_summary", { pipeline: "traxo" }, two)).toMatchObject({ isError: false, pipelineKey: "traxo" });
  });

  it("a pipeline with no stored address says it is not connected", async () => {
    const mixed = account({ pipelines: [pipe("main", "Main"), pipe("later", "Later", false)] });
    const want = { text: "That pipeline is not connected.", isError: true, pipelineKey: null };
    expect(await call("pipeline_summary", { pipeline: "later" }, mixed)).toEqual(want);
    expect(await call("pipeline_summary", {}, account({ pipelines: [pipe("later", "Later", false)] }))).toEqual(want);
    // With one connected pipeline, the argument may be left out.
    expect(await call("pipeline_summary", {}, mixed)).toMatchObject({ isError: false, pipelineKey: "main" });
  });

  it("list_pipelines gives stages and groups, and marks a pipeline that fails", async () => {
    const two = account({ pipelines: [pipe("main", "Main"), pipe("broken", "Broken"), pipe("later", "Later", false)] });
    const real = two.withDb.bind(two);
    two.withDb = (key, fn) => (key === "broken" ? Promise.reject(new Error("unreachable")) : real(key, fn));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await call("list_pipelines", {}, two);
    expect(logged.mock.calls).toEqual([["monsoon: connector tool failed", "list_pipelines", "broken"]]);
    logged.mockRestore();
    const { pipelines } = JSON.parse(out.text);
    expect(out).toMatchObject({ isError: false, pipelineKey: null });
    expect(pipelines.map((p: { key: string }) => p.key)).toEqual(["main", "broken"]);
    expect(pipelines[0]).toMatchObject({ label: "Main", groups: ["relationship", "intel", "audience"] });
    expect(pipelines[0].stages).toContainEqual({ key: "contacted", label: "Contacted" });
    expect(pipelines[0].roles).toContainEqual({ key: "investor", label: "Investor" });
    expect(pipelines[0].owners).toContainEqual({ key: "VF", name: "Vincent" });
    expect(pipelines[1]).toEqual({ key: "broken", label: "Broken", unavailable: true });
  });

  it.skipIf(!v1Db.available)("list_todos on a CRM without the to-do table says there are none", async () => {
    await v1Db.reset();
    const old = await v1Db.connect();
    try {
      for (const name of ["list_todos", "list_added_todos"]) {
        expect(await call(name, {}, account({ db: old }))).toEqual({
          text: "This pipeline has no to-dos.",
          isError: true,
          pipelineKey: "main",
        });
      }
    } finally {
      await old.end();
    }
  });

  it("get_contact includes the contact's open to-do", async () => {
    await addTodo(db, { title: "Call Sam", dueDate: TODAY, target: { memberId: id.member }, source: "app" }, VF, TODAY);
    const r = await json("get_contact", { member_id: id.member });
    expect(r.openTodos).toEqual([{ id: expect.any(String), title: "Call Sam", dueDate: TODAY, due: "today" }]);
  });

  it("list_todos includes a to-do completed today under recentlyDone", async () => {
    const added = await addTodo(db, { title: "Send figures", dueDate: null, source: "app" }, VF, TODAY);
    if (added.status !== "ok") throw new Error("not added");
    await completeTodo(db, added.todo.id, VF, TODAY);
    const r = await json("list_todos");
    expect(r.todos).toEqual([]);
    expect(r.recentlyDone).toEqual([{ id: added.todo.id, title: "Send figures", doneOn: TODAY }]);
  });

  it("the keys list_pipelines gives are the ones the filters take", async () => {
    await db.query("UPDATE members SET owner = 'VF' WHERE id = $1", [id.member]);
    const [p] = (await json("list_pipelines")).pipelines;
    const key = (list: { key: string; label?: string; name?: string }[], word: string) =>
      list.find((x) => (x.label ?? x.name) === word)!.key;
    const r = await json("list_pipeline", {
      stage: key(p.stages, "Contacted"),
      role: key(p.roles, "Investor"),
      owner: key(p.owners, "Vincent"),
    });
    expect(r.rows.map((x: { memberId: string }) => x.memberId)).toEqual([id.member]);
  });

  it("an error from a tool is flagged, and an oversized result is refused", async () => {
    expect(await call("get_contact", { member_id: randomUUID() })).toMatchObject({ isError: true });
    await db.query("UPDATE orgs SET name = repeat('o', 200) WHERE id = $1", [id.org]);
    await db.query("UPDATE people SET name = repeat('p', 200) WHERE id = $1", [id.sam]);
    await db.query("INSERT INTO touches (member_id, kind, summary) SELECT $1, 'note', repeat('x', 600) FROM generate_series(1, 50)", [
      id.member,
    ]);
    expect(await call("recent_activity", { days: 90 })).toEqual({
      text: "Too much to return. Narrow the question.",
      isError: true,
      pipelineKey: "main",
    });
  });

  const manyNotes = () =>
    db.query(
      `INSERT INTO touches (member_id, at, kind, summary)
       SELECT $1, $2::timestamptz - (n * interval '1 minute'), 'note', 'note ' || n || ' ' || repeat('x', 600)
         FROM generate_series(1, 60) n`,
      [id.member, new Date(NOW).toISOString()],
    );

  it("a contact with a long history is still readable, newest entries first", async () => {
    await manyNotes();
    await db.query("INSERT INTO touches (member_id, at, kind, summary) VALUES ($1, $2, 'note', 'the newest note')", [
      id.member,
      new Date(NOW).toISOString(),
    ]);
    const out = await call("get_contact", { member_id: id.member });
    expect(out.isError).toBe(false);
    expect(out.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const r = JSON.parse(out.text);
    expect(r.timeline[0].summary).toBe("the newest note");
    expect(r.timelineTruncated).toBe(true);
    expect(r.timelineTotal).toBe(64);
    expect(r.timeline.length).toBeGreaterThan(20);
    expect(r.timelineLeftOut).toBe(64 - r.timeline.length);
  });

  it("a contact whose notes and people fill the limit still shows the newest entry", async () => {
    const org = randomUUID();
    const member = randomUUID();
    await db.query("INSERT INTO orgs (id, name, name_key, notes, source) VALUES ($1, 'Big Co', 'big co', repeat('a' || chr(10), 4000), 'test')", [org]);
    await db.query(
      `INSERT INTO people (id, org_id, name, name_key, title, email, source)
       SELECT gen_random_uuid(), $1, 'P' || n || repeat('p', 100), 'p' || n, repeat('t', 100), repeat('e', 100), 'test'
         FROM generate_series(1, 30) n`,
      [org],
    );
    await db.query(
      "INSERT INTO members (id, org_id, role, stage, notes, source) VALUES ($1, $2, 'investor', 'contacted', repeat('b' || chr(10), 4000), 'test')",
      [member, org],
    );
    await db.query("INSERT INTO touches (member_id, kind, summary) VALUES ($1, 'note', 'the newest note')", [member]);
    const out = await call("get_contact", { member_id: member });
    expect(out.isError).toBe(false);
    expect(JSON.parse(out.text).timeline[0].summary).toBe("the newest note");
  });

  it("a short contact is not marked as truncated", async () => {
    const r = await json("get_contact", { member_id: id.member });
    for (const k of ["timelineTruncated", "timelineLeftOut", "openTodosNotShown"]) expect(r).not.toHaveProperty(k);
  });

  const todo = async (title: string) => {
    const added = await addTodo(db, { title, dueDate: TODAY, target: { memberId: id.member }, source: "app" }, VF, TODAY);
    if (added.status !== "ok") throw new Error("not added");
    return added.todo.id;
  };

  it("get_contact shows 20 open to-dos and counts the rest", async () => {
    for (let n = 0; n < 23; n++) await todo(`Task ${n}`);
    const r = await json("get_contact", { member_id: id.member });
    expect(r.openTodos).toHaveLength(20);
    expect(r.openTodosNotShown).toBe(3);
  });

  it("list_todos with many open and done to-dos stays within the limit", async () => {
    for (let n = 0; n < 20; n++) await completeTodo(db, await todo(`${n} ${'"'.repeat(290)}`), VF, TODAY);
    for (let n = 0; n < 50; n++) await todo(`${n} ${"t".repeat(290)}`);
    const out = await call("list_todos");
    expect(out.isError).toBe(false);
    expect(out.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const r = JSON.parse(out.text);
    expect(r.recentlyDone).toHaveLength(20);
    expect(r.total).toBe(50);
    expect(r.note).toContain(`of 50`);
  }, 30_000); // ninety to-dos written one by one

  it("every statement a tool runs is inside a read-only transaction", async () => {
    const seen: string[] = [];
    const recording = {
      query: (text: string, params?: unknown[]) => {
        seen.push(text.trim());
        return db.query(text, params);
      },
    };
    const out = await call("get_contact", { member_id: id.member }, account({ db: recording }));
    expect(out.isError).toBe(false);
    expect(seen[0]).toMatch(/^BEGIN TRANSACTION READ ONLY/);
    expect(seen.indexOf("COMMIT")).toBe(seen.length - 1);
    for (const s of seen) expect(s).not.toMatch(/^(INSERT|UPDATE|DELETE|SET)\b/i);
  });

  it("Ask is unchanged", async () => {
    const out = await runTool(
      { db, customerId: "c0000000-0000-4000-8000-00000000000a", estate: "main", defaultRole: "investor", today: TODAY, nowMs: NOW },
      "get_contact",
      { member_id: id.member },
    );
    expect(JSON.stringify(out.result)).toContain(summary("in", "m1"));
    expect(out.result).not.toHaveProperty("openTodos");
  });
});
