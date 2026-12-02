import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { testDb } from "../testing/db";
import { findTargets, loggedMembers, writeTouch } from "./log";

describe.skipIf(!testDb.available)("gmail matching and touch writing (real Postgres)", () => {
  let db: Client;
  const id = {
    org: randomUUID(),
    orgB: randomUUID(),
    ann: randomUUID(),
    bob: randomUUID(),
    cy: randomUUID(),
    mAnn: randomUUID(),
    mOrg: randomUUID(),
  };

  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    await db.query(`INSERT INTO orgs (id, name, name_key, source) VALUES ($1,'Acme','acme','test'), ($2,'Beta','beta','test')`, [
      id.org,
      id.orgB,
    ]);
    const person = (pid: string, name: string, org: string | null, email: string) =>
      db.query(`INSERT INTO people (id, org_id, name, name_key, email, source) VALUES ($1,$2,$3,$4,$5,'test')`, [
        pid,
        org,
        name,
        name.toLowerCase(),
        email,
      ]);
    await person(id.ann, "Ann", id.org, "Ann@Acme.com");
    await person(id.bob, "Bob", id.org, "bob@acme.com");
    await person(id.cy, "Cy", id.orgB, "cy@beta.com");
    await db.query(
      `INSERT INTO members (id, org_id, person_id, role, stage, source) VALUES
         ($1, NULL, $2, 'investor', 'uncontacted', 'test'),
         ($3, $4, NULL, 'investor', 'uncontacted', 'test')`,
      [id.mAnn, id.ann, id.mOrg, id.org],
    );
  });
  afterEach(async () => {
    await db.end();
  });

  const base = (over: Partial<Parameters<typeof writeTouch>[2]> = {}) => ({
    at: new Date("2026-11-20T10:00:00Z"),
    direction: "in" as const,
    summary: "Email in: Hi (gmail:u) [gm:m1]",
    messageId: "m1",
    backfill: false,
    ...over,
  });
  const ann = () => ({ memberId: id.mAnn, personEmail: "ann@acme.com" });

  it("uses the person's own member, else the org's member, else nothing", async () => {
    expect(await findTargets(db, ["ann@acme.com"])).toEqual([{ memberId: id.mAnn, personEmail: "ann@acme.com" }]);
    expect(await findTargets(db, ["bob@acme.com"])).toEqual([{ memberId: id.mOrg, personEmail: "bob@acme.com" }]);
    expect(await findTargets(db, ["cy@beta.com"])).toEqual([]);
    expect(await findTargets(db, ["nobody@x.com"])).toEqual([]);
    expect(await findTargets(db, [])).toEqual([]);
  });

  it("gives one target per member", async () => {
    await db.query(`INSERT INTO people (org_id, name, name_key, email, source) VALUES ($1,'Dee','dee','dee@acme.com','test')`, [id.org]);
    const t = await findTargets(db, ["bob@acme.com", "dee@acme.com", "ann@acme.com"]);
    expect(t.map((x) => x.memberId).sort()).toEqual([id.mAnn, id.mOrg].sort());
  });

  it("writes the same message only once", async () => {
    expect(await writeTouch(db, ann(), base())).toBe(true);
    expect(await writeTouch(db, ann(), base())).toBe(false);
    const r = await db.query("SELECT kind FROM touches WHERE member_id = $1", [id.mAnn]);
    expect(r.rows).toEqual([{ kind: "email" }]);
  });

  it("matches the marker exactly, with no wildcards", async () => {
    expect(await writeTouch(db, ann(), base({ summary: "x [gm:abc]", messageId: "abc" }))).toBe(true);
    expect(await writeTouch(db, ann(), base({ summary: "x [gm:%]", messageId: "%" }))).toBe(true);
    expect(await writeTouch(db, ann(), base({ summary: "x [gm:a_c]", messageId: "a_c" }))).toBe(true);
  });

  it("backfill skips a member with an email touch on the same UTC day; the hourly run does not", async () => {
    await db.query(`INSERT INTO touches (member_id, at, kind, summary) VALUES ($1, '2026-11-20T23:30:00Z', 'email', 'manual')`, [id.mAnn]);
    expect(await writeTouch(db, ann(), base({ backfill: true }))).toBe(false);
    expect(
      await writeTouch(db, ann(), base({ backfill: true, at: new Date("2026-11-21T00:10:00Z"), messageId: "m2", summary: "s [gm:m2]" })),
    ).toBe(true);
    expect(await writeTouch(db, ann(), base({ backfill: false }))).toBe(true);
  });

  it("backfill ignores Gmail's own touches: two messages to one member on the same UTC day are both written", async () => {
    expect(await writeTouch(db, ann(), base({ backfill: true, messageId: "g1", summary: "Email in: a (gmail:u) [gm:g1]" }))).toBe(true);
    expect(
      await writeTouch(
        db,
        ann(),
        base({ backfill: true, at: new Date("2026-11-20T15:00:00Z"), messageId: "g2", summary: "Email out: b (gmail:u) [gm:g2]" }),
      ),
    ).toBe(true);
    const r = await db.query("SELECT count(*)::int AS n FROM touches WHERE member_id = $1", [id.mAnn]);
    expect(r.rows[0].n).toBe(2);
  });

  it("loggedMembers names only members that already have this message's marker", async () => {
    await writeTouch(db, ann(), base({ messageId: "k1", summary: "s [gm:k1]" }));
    expect(await loggedMembers(db, [id.mAnn, id.mOrg], "k1")).toEqual(new Set([id.mAnn]));
    expect(await loggedMembers(db, [id.mAnn, id.mOrg], "k")).toEqual(new Set());
    expect(await loggedMembers(db, [], "k1")).toEqual(new Set());
  });

  it("sets by_whom VF for out mail when the owner exists, NULL otherwise", async () => {
    await writeTouch(db, ann(), base({ direction: "out", messageId: "o1", summary: "s [gm:o1]" }));
    await writeTouch(db, ann(), base({ direction: "in", messageId: "i1", summary: "s [gm:i1]" }));
    const r = await db.query("SELECT summary, by_whom FROM touches WHERE member_id = $1", [id.mAnn]);
    expect(r.rows.find((x) => x.summary.includes("o1")).by_whom).toBe("VF");
    expect(r.rows.find((x) => x.summary.includes("i1")).by_whom).toBeNull();
  });

  it("leaves by_whom NULL for out mail when the owner does not exist", async () => {
    await db.query("UPDATE owners SET key = 'ZZ' WHERE key = 'VF'");
    await writeTouch(db, ann(), base({ direction: "out", messageId: "o2", summary: "s [gm:o2]" }));
    const r = await db.query("SELECT by_whom FROM touches WHERE summary = 's [gm:o2]'");
    expect(r.rows).toEqual([{ by_whom: null }]);
  });

  it("findTargets skips members whose group has the email log off", async () => {
    await db.query("UPDATE members SET contact_group = 'intel' WHERE id = $1", [id.mAnn]);
    // No filter: both still found. With relationship only: the intel member is skipped.
    expect((await findTargets(db, ["ann@acme.com"])).map((t) => t.memberId)).toEqual([id.mAnn]);
    expect(await findTargets(db, ["ann@acme.com"], ["relationship"])).toEqual([]);
    expect((await findTargets(db, ["bob@acme.com"], ["relationship"])).map((t) => t.memberId)).toEqual([id.mOrg]);
    expect((await findTargets(db, ["ann@acme.com"], ["relationship", "intel"])).map((t) => t.memberId)).toEqual([id.mAnn]);
    expect(await findTargets(db, ["ann@acme.com", "bob@acme.com"], [])).toEqual([]);
  });
});
