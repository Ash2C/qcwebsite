import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testDb } from "../testing/db";
import { addTodo, type Viewer } from "../todos";
import { membersByIds } from "./queries";
import { runShowTool } from "./show";
import type { ToolContext } from "./tools";

const TODAY = "2026-11-29";
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const VF: Viewer = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };

describe.skipIf(!testDb.available)("show tools (real Postgres)", () => {
  let db: Client;
  let ctx: ToolContext;
  const id = { raf: randomUUID(), mia: randomUUID(), sam: randomUUID(), mRaf: randomUUID(), mSam: randomUUID() };
  const UNKNOWN = "99999999-9999-4999-8999-999999999999";

  const counts = async () => {
    const r = await db.query("SELECT (SELECT count(*) FROM members) AS m, (SELECT count(*) FROM touches) AS t, (SELECT count(*) FROM todos) AS d");
    return r.rows[0];
  };

  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    ctx = { db, customerId: CUSTOMER, estate: "main", defaultRole: "investor", today: TODAY, nowMs: Date.parse(`${TODAY}T09:00:00Z`), show: true, todos: { viewer: VF } };
    await db.query("INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Raffles Family Office', 'raffles family office', 'test')", [id.raf]);
    await db.query(
      `INSERT INTO people (id, org_id, name, name_key, source) VALUES
         ($1, $3, 'Mia Chen', 'mia chen', 'test'), ($2, $3, 'Sam Ortiz', 'sam ortiz', 'test')`,
      [id.mia, id.sam, id.raf],
    );
    await db.query(
      `INSERT INTO members (id, org_id, person_id, role, stage, source) VALUES
         ($1, $3, NULL, 'investor', 'engaged', 'test'), ($2, NULL, $4, 'investor', 'contacted', 'test')`,
      [id.mRaf, id.mSam, id.raf, id.sam],
    );
    await db.query("INSERT INTO touches (member_id, at, kind, by_whom, summary) VALUES ($1, $2, 'note', 'VF', 'Met at the forum')", [id.mSam, "2026-09-10T12:00:00Z"]);
  });
  afterEach(async () => {
    await db.end();
  });

  it("membersByIds returns the rows in the order asked and skips what is not there", async () => {
    const rows = await membersByIds(db, [id.mSam, UNKNOWN, "not-a-uuid", id.mRaf], TODAY);
    expect(rows.map((r) => r.memberId)).toEqual([id.mSam, id.mRaf]);
    expect(rows[0]).toMatchObject({ name: "Sam Ortiz", company: "Raffles Family Office", memberKind: "person", stage: "contacted" });
    expect(rows[0].lastActionAt).toContain("2026-09-10");
    expect(rows[1]).toMatchObject({ name: "Raffles Family Office", memberKind: "company", lastActionAt: null });
    expect(await membersByIds(db, [], TODAY)).toEqual([]);
    expect(await membersByIds(db, ["nope"], TODAY)).toEqual([]);
  });

  it("show_contacts shows the contacts that exist, in order, with cleaned reasons, and reports the rest", async () => {
    const before = await counts();
    const out = await runShowTool(ctx, "show_contacts", {
      title: "  Quiet\ninvestors ",
      contacts: [
        { member_id: id.mSam, reason: "Met at the forum;\nnever followed up" },
        { member_id: UNKNOWN, reason: "ghost" },
        { member_id: id.mRaf },
        { member_id: id.mSam, reason: "duplicate" },
      ],
    });
    expect(out.result).toEqual({ status: "shown on the left", shown: 2, notFound: [UNKNOWN] });
    const view = out.view;
    if (view?.kind !== "contacts") throw new Error("no contacts view");
    expect(view.title).toBe("Quiet investors");
    expect(view.note).toBe("Showed 2 contacts in Contacts on the left");
    expect(view.label).toBe("2 contacts · Quiet investors");
    expect(view.contacts.map((c) => c.ref.memberId)).toEqual([id.mSam, id.mRaf]);
    expect(view.contacts[0]).toMatchObject({
      ref: { memberId: id.mSam, name: "Sam Ortiz", company: "Raffles Family Office", kind: "person" },
      stage: "contacted",
      reason: "Met at the forum; never followed up",
    });
    expect(view.contacts[0].lastActionAt).toContain("2026-09-10");
    expect(view.contacts[1]).toMatchObject({ ref: { memberId: id.mRaf, kind: "company" }, reason: null, lastActionAt: null });
    expect(out.refs.map((r) => r.memberId)).toEqual([id.mSam, id.mRaf]);
    expect(await counts()).toEqual(before);
  });

  it("one contact is 'contact', and a long reason is clipped", async () => {
    const out = await runShowTool(ctx, "show_contacts", { title: "One", contacts: [{ member_id: id.mSam, reason: "r".repeat(500) }] });
    if (out.view?.kind !== "contacts") throw new Error("no view");
    expect(out.view.note).toBe("Showed 1 contact in Contacts on the left");
    expect(out.view.label).toBe("1 contact · One");
    expect(out.view.contacts[0].reason).toHaveLength(120);
    expect((out.result as { notFound?: unknown }).notFound).toBeUndefined();
  });

  it("show_contacts with nobody in this CRM is an error and no view", async () => {
    const out = await runShowTool(ctx, "show_contacts", { title: "Ghosts", contacts: [{ member_id: UNKNOWN }] });
    expect(out.result).toEqual({ error: "None of those contacts are in this CRM." });
    expect(out.view).toBeUndefined();
  });

  it("show_contact opens a member, or a person filed under their company", async () => {
    const own = await runShowTool(ctx, "show_contact", { member_id: id.mSam });
    if (own.view?.kind !== "contact") throw new Error("no view");
    expect(own.view).toMatchObject({ note: "Opened Sam Ortiz on the left", label: "Sam Ortiz", ref: { memberId: id.mSam, name: "Sam Ortiz", kind: "person" } });
    expect(own.result).toEqual({ status: "opened on the left", name: "Sam Ortiz" });

    const filed = await runShowTool(ctx, "show_contact", { person_id: id.mia });
    if (filed.view?.kind !== "contact") throw new Error("no view");
    expect(filed.view).toMatchObject({
      note: "Opened Mia Chen on the left",
      ref: { memberId: id.mRaf, name: "Mia Chen", company: "Raffles Family Office", kind: "company", personId: id.mia },
    });

    // A member id decides; a person id given beside it that belongs to someone else is ignored,
    // so the note and the profile that opens are always the same contact.
    const both = await runShowTool(ctx, "show_contact", { member_id: id.mSam, person_id: id.mia });
    if (both.view?.kind !== "contact") throw new Error("no view");
    expect(both.view.note).toBe("Opened Sam Ortiz on the left");
    expect(both.view.ref).toEqual({ memberId: id.mSam, name: "Sam Ortiz", company: "Raffles Family Office", kind: "person" });

    const none = await runShowTool(ctx, "show_contact", { member_id: UNKNOWN });
    expect(none.view).toBeUndefined();
    expect(none.result).toHaveProperty("error");
  });

  it("show_todos highlights the viewer's own open to-dos and names the bucket", async () => {
    const mine = await addTodo(db, { title: "Send deck", dueDate: "2026-11-20", target: { memberId: id.mSam }, source: "app" }, VF, TODAY);
    const other = await addTodo(db, { title: "Theirs", dueDate: null, source: "app" }, { ownerKey: "ZZ", solo: false, appOwnerKeys: ["VF", "ZZ"] }, TODAY);
    if (mine.status !== "ok" || other.status !== "ok") throw new Error("setup failed");
    const before = await counts();

    // On a team, a colleague's to-do is not on this person's list (a solo user sees every to-do).
    ctx = { ...ctx, todos: { viewer: { ownerKey: "VF", solo: false, appOwnerKeys: ["VF", "ZZ"] } } };
    const out = await runShowTool(ctx, "show_todos", { due: "overdue", todo_ids: [mine.todo.id, UNKNOWN, other.todo.id] });
    if (out.view?.kind !== "todos") throw new Error("no view");
    expect(out.view).toMatchObject({ note: "Opened To do · Overdue on the left", label: "To do · Overdue", bucket: "overdue", todoIds: [mine.todo.id] });
    expect(out.result).toEqual({ status: "shown on the left", highlighted: 1, notFound: [UNKNOWN, other.todo.id] });

    const plain = await runShowTool(ctx, "show_todos", {});
    if (plain.view?.kind !== "todos") throw new Error("no view");
    expect(plain.view).toMatchObject({ note: "Opened To do on the left", label: "To do", bucket: null, todoIds: [] });

    const week = await runShowTool(ctx, "show_todos", { due: "week" });
    expect(week.view).toMatchObject({ note: "Opened To do · This week on the left" });
    const bad = await runShowTool(ctx, "show_todos", { due: "someday" });
    expect(bad.view).toBeUndefined();
    expect(await counts()).toEqual(before);
  });
});
