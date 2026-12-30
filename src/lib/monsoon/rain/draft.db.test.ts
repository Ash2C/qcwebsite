import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testDb } from "../testing/db";
import { addTodo, completeTodo, editTodo, type Viewer } from "../todos";
import { currentReach } from "./draft";
import type { Sealed } from "./types";

const TODAY = "2026-12-28";
const VF: Viewer = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };
const TODO_CHANGED = { ok: false, error: "This To Do changed since. Nothing was applied." };

describe.skipIf(!testDb.available)("currentReach (real Postgres)", () => {
  let db: Client;
  const id = { org: randomUUID(), joe: randomUUID(), ann: randomUUID(), mJoe: randomUUID(), mAnn: randomUUID() };
  let todoId: string;
  type Message = Parameters<typeof currentReach>[2];
  const message = (over: Partial<Message> = {}): Message => ({
    kind: "message", method: "m", channel: "whatsapp", subject: null, body: "Hi", to: { personId: id.joe, name: "Joe" }, found: false, threadId: null, note: null, ...over,
  });
  const reach = (result = message(), over: Partial<Sealed> = {}, viewer = VF) =>
    currentReach(
      db,
      { customer: "c", estate: "main", todoId, title: "Chase Joe", memberId: id.mJoe, personId: id.joe, personPlace: { orgId: null, memberId: id.mJoe }, result, expires: 1, seal: "", ...over },
      result, viewer, TODAY,
    );

  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    await db.query("INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Acme', 'acme', 'test')", [id.org]);
    await db.query(
      `INSERT INTO people (id, name, name_key, email, phone, linkedin_url, source) VALUES
         ($1, 'Joe', 'joe', 'joe@old.com', '+65 9123 4567', 'linkedin.com/in/joe', 'test'), ($2, 'Ann', 'ann', NULL, '+65 8000 0000', NULL, 'test')`,
      [id.joe, id.ann],
    );
    await db.query("INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $3, 'investor', 'contacted', 'test'), ($2, $4, 'investor', 'contacted', 'test')", [id.mJoe, id.mAnn, id.joe, id.ann]);
    const added = await addTodo(db, { title: "Chase Joe", dueDate: null, target: { memberId: id.mJoe }, source: "app" }, VF, TODAY);
    if (added.status !== "ok") throw new Error("setup failed");
    todoId = added.todo.id;
  });
  afterEach(() => db.end());

  it("gives the number, address and profile as corrected since", async () => {
    await db.query("UPDATE people SET phone = '+65 9999 0000', email = 'joe@new.com', linkedin_url = 'https://evil.com/joe' WHERE id = $1", [id.joe]);
    expect(await reach()).toEqual({ ok: true, reach: { email: true, whatsapp: "https://wa.me/6599990000", linkedin: null, mailto: "mailto:joe@new.com" } });
  });

  it("refuses a To Do given to another contact, reworded, closed, or not the viewer's", async () => {
    expect(await reach(message(), {}, { ownerKey: "XY", solo: false, appOwnerKeys: ["VF", "XY"] })).toEqual(TODO_CHANGED);
    await editTodo(db, todoId, { title: "Chase him" }, VF, TODAY);
    expect(await reach()).toEqual(TODO_CHANGED);
    await editTodo(db, todoId, { title: "Chase Joe", target: { memberId: id.mAnn } }, VF, TODAY);
    expect(await reach()).toEqual(TODO_CHANGED);
    await editTodo(db, todoId, { target: { memberId: id.mJoe } }, VF, TODAY);
    expect(await reach()).toMatchObject({ ok: true });
    await completeTodo(db, todoId, VF, TODAY);
    expect(await reach()).toEqual(TODO_CHANGED);
  });

  it("refuses a contact who moved to another company", async () => {
    await db.query("UPDATE people SET org_id = $1 WHERE id = $2", [id.org, id.joe]);
    expect(await reach()).toEqual({ ok: false, error: "Joe has changed since. Nothing was applied." });
  });

  it("reads a person a search found by the id in the seal", async () => {
    await editTodo(db, todoId, { target: null }, VF, TODAY);
    const none = { memberId: null, personId: null, personPlace: null };
    expect(await reach(message({ found: true, to: { personId: id.ann, name: "Ann" } }), none)).toEqual({
      ok: true, reach: { email: false, whatsapp: "https://wa.me/6580000000", linkedin: null, mailto: null },
    });
  });
});
