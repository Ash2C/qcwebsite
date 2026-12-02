import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { makeV2TestDb, testDb } from "./testing/db";

const SQL_0003 = readFileSync(join(__dirname, "testing", "0003_groups.sql"), "utf8");

describe.skipIf(!testDb.available)("CRM schema version 3: contact groups", () => {
  const db = makeV2TestDb("groups_schema");
  let c: Client;

  beforeEach(async () => {
    await db.reset();
    c = await db.connect();
    await c.query("INSERT INTO tags (key, label) VALUES ('intel', 'Intel'), ('audience', 'Audience')");
    for (const k of ["a", "b", "c", "d"]) {
      await c.query("INSERT INTO orgs (name, name_key, source) VALUES ($1, $1, 'test')", [k]);
      await c.query(
        "INSERT INTO members (org_id, role, stage, source) SELECT id, 'investor', 'uncontacted', 'test' FROM orgs WHERE name_key = $1",
        [k],
      );
    }
    const tag = (nk: string, t: string) =>
      c.query(
        "INSERT INTO member_tags (member_id, tag_key) SELECT m.id, $2 FROM members m JOIN orgs o ON o.id = m.org_id WHERE o.name_key = $1",
        [nk, t],
      );
    await tag("a", "intel");
    await tag("b", "audience");
    await tag("c", "intel");
    await tag("c", "audience");
  });
  afterAll(async () => {
    await c?.end();
  });

  const groups = async () =>
    (await c.query("SELECT o.name_key AS k, m.contact_group AS g FROM members m JOIN orgs o ON o.id = m.org_id ORDER BY o.name_key")).rows.map(
      (r) => `${r.k}:${r.g}`,
    );

  it("backfills intel and audience from tags, intel winning", async () => {
    await c.query(SQL_0003);
    expect(await groups()).toEqual(["a:intel", "b:audience", "c:intel", "d:relationship"]);
    // The tag rows stay where they were.
    expect((await c.query("SELECT count(*)::int AS n FROM member_tags")).rows[0].n).toBe(4);
  });

  it("does not bump updated_at when it backfills, and leaves the trigger on", async () => {
    await c.query("ALTER TABLE members DISABLE TRIGGER trg_members_updated");
    await c.query("UPDATE members SET updated_at = '2020-01-01T00:00:00Z'");
    await c.query("ALTER TABLE members ENABLE TRIGGER trg_members_updated");
    await c.query(SQL_0003);
    const rows = (await c.query("SELECT DISTINCT updated_at FROM members")).rows;
    expect(rows).toHaveLength(1);
    expect(new Date(rows[0].updated_at).toISOString()).toBe("2020-01-01T00:00:00.000Z");
    expect(await groups()).toContain("a:intel");
    const trg = await c.query("SELECT tgenabled FROM pg_trigger WHERE tgname = 'trg_members_updated'");
    expect(trg.rows).toEqual([{ tgenabled: "O" }]);
    await c.query("UPDATE members SET notes = 'x'");
    expect((await c.query("SELECT count(*)::int AS n FROM members WHERE updated_at > '2021-01-01'")).rows[0].n).toBe(4);
  });

  it("backfills nothing when the CRM has no such tags", async () => {
    await c.query("DELETE FROM tags");
    await c.query(SQL_0003);
    expect(await groups()).toEqual(["a:relationship", "b:relationship", "c:relationship", "d:relationship"]);
  });

  it("runs twice", async () => {
    await c.query(SQL_0003);
    const before = (await c.query("SELECT * FROM group_settings ORDER BY 1, 2")).rows;
    const members = (await c.query("SELECT id, contact_group, group_checked_at FROM members ORDER BY id")).rows;
    await expect(c.query(SQL_0003)).resolves.toBeDefined();
    expect((await c.query("SELECT * FROM group_settings ORDER BY 1, 2")).rows).toEqual(before);
    expect((await c.query("SELECT id, contact_group, group_checked_at FROM members ORDER BY id")).rows).toEqual(members);
    expect(await groups()).toEqual(["a:intel", "b:audience", "c:intel", "d:relationship"]);
  });

  it("keeps a switch that was changed before a second run", async () => {
    await c.query(SQL_0003);
    await c.query("UPDATE group_settings SET enabled = true WHERE contact_group = 'intel' AND process = 'nudges'");
    await c.query(SQL_0003);
    expect((await c.query("SELECT enabled FROM group_settings WHERE contact_group = 'intel' AND process = 'nudges'")).rows).toEqual([{ enabled: true }]);
  });

  it("seeds default switches", async () => {
    await c.query(SQL_0003);
    const rows = (await c.query("SELECT contact_group AS g, process AS p, enabled AS e FROM group_settings ORDER BY 1, 2")).rows;
    expect(rows).toHaveLength(12);
    const on = rows.filter((r) => r.e).map((r) => `${r.g}:${r.p}`).sort();
    expect(on).toEqual([
      "audience:email_log",
      "intel:email_log",
      "relationship:ask",
      "relationship:contacts",
      "relationship:email_log",
      "relationship:nudges",
    ]);
  });

  it("rejects an unknown group", async () => {
    await c.query(SQL_0003);
    await expect(c.query("UPDATE members SET contact_group = 'vip'")).rejects.toMatchObject({ code: "23514" });
  });

  it("keeps row security on, and indexes the group", async () => {
    await c.query(SQL_0003);
    expect((await c.query("SELECT relrowsecurity FROM pg_class WHERE relname = 'group_settings'")).rows).toEqual([{ relrowsecurity: true }]);
    expect((await c.query("SELECT 1 FROM pg_indexes WHERE indexname = 'idx_members_contact_group'")).rowCount).toBe(1);
  });
});
