import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testDb } from "./testing/db";
import { loadHelpSubject } from "./todo-help";
import { addTodo, completeTodo, type Viewer } from "./todos";

const TODAY = "2026-12-26";
const VF: Viewer = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };

describe.skipIf(!testDb.available)("Help subject (real Postgres)", () => {
  let db: Client;
  const id = {
    acme: randomUUID(),
    solo: randomUUID(),
    empty: randomUUID(),
    anna: randomUUID(),
    ben: randomUUID(),
    cara: randomUUID(),
    sam: randomUUID(),
    mAcme: randomUUID(),
    mSolo: randomUUID(),
    mEmpty: randomUUID(),
    mSam: randomUUID(),
  };

  async function todo(title: string, target?: { memberId?: string; personId?: string }): Promise<string> {
    const r = await addTodo(db, { title, dueDate: TODAY, target, source: "app" }, VF, TODAY);
    if (r.status !== "ok") throw new Error(`add failed: ${r.status}`);
    return r.todo.id;
  }

  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    await db.query(
      `INSERT INTO orgs (id, name, name_key, source) VALUES
         ($1, 'Acme', 'acme', 'test'), ($2, 'Solo Capital', 'solo capital', 'test'), ($3, 'Empty Fund', 'empty fund', 'test')`,
      [id.acme, id.solo, id.empty],
    );
    await db.query(
      `INSERT INTO people (id, org_id, name, name_key, title, email, phone, notes, source) VALUES
         ($1, $5, 'Anna Lee', 'anna lee', 'CIO', 'anna@acme.com', '+65 9123 4567', 'Likes short emails.', 'test'),
         ($2, $5, 'Ben Koh', 'ben koh', NULL, 'ben@acme.com', NULL, NULL, 'test'),
         ($3, $6, 'Cara Diaz', 'cara diaz', NULL, 'cara@solo.com', '9123 4567', NULL, 'test'),
         ($4, NULL, 'Sam Ortiz', 'sam ortiz', NULL, 'a@b.co, c@d.co', NULL, NULL, 'test')`,
      [id.anna, id.ben, id.cara, id.sam, id.acme, id.solo],
    );
    await db.query(
      `INSERT INTO members (id, org_id, person_id, role, stage, notes, source) VALUES
         ($1, $5, NULL, 'investor', 'engaged', 'Wants the Q1 deck.', 'test'),
         ($2, $6, NULL, 'investor', 'engaged', NULL, 'test'),
         ($3, $7, NULL, 'investor', 'engaged', NULL, 'test'),
         ($4, NULL, $8, 'investor', 'contacted', NULL, 'test')`,
      [id.mAcme, id.mSolo, id.mEmpty, id.mSam, id.acme, id.solo, id.empty, id.sam],
    );
  });
  afterEach(async () => {
    await db.end();
  });

  it("a to-do about a person at a company goes to that person", async () => {
    const s = await loadHelpSubject(db, VF, await todo("Send Anna the Q1 deck", { personId: id.anna }), TODAY, "Vincent");
    expect(s).toMatchObject({
      todo: { title: "Send Anna the Q1 deck", dueDate: TODAY },
      user: "Vincent",
      recipient: { name: "Anna Lee", title: "CIO", email: "anna@acme.com", phone: "+65 9123 4567" },
      company: "Acme",
      canEmail: true,
      canWhatsApp: true,
      why: null,
    });
    expect(s?.notes).toEqual(expect.arrayContaining(["Wants the Q1 deck.", "Likes short emails."]));
  });

  it("a to-do on a person's own pipeline entry goes to that person; an address that is not plain cannot be emailed", async () => {
    const s = await loadHelpSubject(db, VF, await todo("Chase Sam", { memberId: id.mSam }), TODAY, "Vincent");
    expect(s).toMatchObject({ recipient: { name: "Sam Ortiz" }, canEmail: false, canWhatsApp: false, why: null });
  });

  it("a to-do on a company with one person goes to that person; a number with no country code is not WhatsApp", async () => {
    const s = await loadHelpSubject(db, VF, await todo("Follow up with Solo", { memberId: id.mSolo }), TODAY, "Vincent");
    expect(s).toMatchObject({ recipient: { name: "Cara Diaz", email: "cara@solo.com" }, company: "Solo Capital", canEmail: true, canWhatsApp: false, why: null });
  });

  it("a to-do on a company with several people goes to nobody, and says why", async () => {
    const s = await loadHelpSubject(db, VF, await todo("Send Anna the Q1 deck", { memberId: id.mAcme }), TODAY, "Vincent");
    expect(s).toMatchObject({ recipient: null, company: "Acme", canEmail: false, canWhatsApp: false, why: "This to-do is on Acme, not on a person." });
  });

  it("a to-do on a company with nobody on file says so", async () => {
    const s = await loadHelpSubject(db, VF, await todo("Call Empty Fund", { memberId: id.mEmpty }), TODAY, "Vincent");
    expect(s).toMatchObject({ recipient: null, why: "No person on file at Empty Fund." });
  });

  it("a to-do with no contact has no recipient", async () => {
    const s = await loadHelpSubject(db, VF, await todo("File the tax return"), TODAY, "Vincent");
    expect(s).toMatchObject({ recipient: null, company: null, notes: [], timeline: [], why: "No contact on this to-do." });
  });

  it("is null for a done to-do, a missing one and a bad id", async () => {
    const done = await todo("Done already", { memberId: id.mSam });
    await completeTodo(db, done, VF, TODAY);
    expect(await loadHelpSubject(db, VF, done, TODAY, "Vincent")).toBeNull();
    expect(await loadHelpSubject(db, VF, randomUUID(), TODAY, "Vincent")).toBeNull();
    expect(await loadHelpSubject(db, VF, "nope", TODAY, "Vincent")).toBeNull();
  });

  it("sends at most 15 timeline entries, newest first, each clipped", async () => {
    for (let i = 0; i < 20; i++) {
      await db.query(
        "INSERT INTO touches (member_id, kind, by_whom, summary, at) VALUES ($1, 'note', 'VF', $2, now() - ($3::int * interval '1 hour'))",
        [id.mSam, i === 0 ? "x".repeat(900) : `note ${i}`, i],
      );
    }
    const s = await loadHelpSubject(db, VF, await todo("Chase Sam", { memberId: id.mSam }), TODAY, "Vincent");
    expect(s?.timeline).toHaveLength(15);
    expect(s?.timeline[0].summary.startsWith("x".repeat(400))).toBe(true);
    expect(s?.timeline[0].summary.length).toBeLessThan(420);
    expect(s?.timeline[1].summary).toBe("note 1");
  });
});
