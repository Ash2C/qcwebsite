import type { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SWITCHES, dismissMoveUp, groupCounts, groupsOn, groupsReady, listMoveUps, moveUpFor, readSwitches, setGroup, setSwitch } from "./groups";
import { makeV2TestDb, testDb } from "./testing/db";

describe.skipIf(!testDb.available)("groups module", () => {
  let c: Client;
  let n = 0;

  beforeEach(async () => {
    await testDb.reset();
    c = await testDb.connect();
    n = 0;
  });
  afterAll(async () => {
    await c?.end();
  });

  async function member(group: string, checkedAt: string | null = null): Promise<string> {
    n += 1;
    const o = await c.query("INSERT INTO orgs (name, name_key, source) VALUES ($1, $1, 'test') RETURNING id", [`Org${n}`]);
    const p = await c.query("INSERT INTO people (name, name_key, org_id, source) VALUES ($1, $1, $2, 'test') RETURNING id", [`Person${n}`, o.rows[0].id]);
    const m = await c.query(
      "INSERT INTO members (person_id, role, stage, source, contact_group, group_checked_at) VALUES ($1, 'investor', 'uncontacted', 'test', $2, $3) RETURNING id",
      [p.rows[0].id, group, checkedAt],
    );
    return m.rows[0].id;
  }
  const touch = (id: string, kind: string, summary: string, at: string) =>
    c.query("INSERT INTO touches (member_id, kind, summary, at) VALUES ($1, $2, $3, $4)", [id, kind, summary, at]);
  const gin = (id: string, at: string) => touch(id, "email", "Email in: Hello [gm:abc]", at);
  const gout = (id: string, at: string) => touch(id, "email", "Email out: Hi [gm:def]", at);

  it("readSwitches returns defaults on an empty table", async () => {
    await c.query("TRUNCATE group_settings");
    expect(await readSwitches(c)).toEqual(DEFAULT_SWITCHES);
    expect(DEFAULT_SWITCHES.relationship.ask).toBe(true);
    expect(DEFAULT_SWITCHES.intel.ask).toBe(false);
    expect(DEFAULT_SWITCHES.audience.email_log).toBe(true);
  });

  it("setSwitch persists and groupsOn reflects it", async () => {
    await setSwitch(c, "intel", "nudges", true);
    const s = await readSwitches(c);
    expect(s.intel.nudges).toBe(true);
    expect(groupsOn(s, "nudges")).toEqual(["relationship", "intel"]);
    await setSwitch(c, "relationship", "nudges", false);
    expect(groupsOn(await readSwitches(c), "nudges")).toEqual(["intel"]);
  });

  it("groupCounts counts per group", async () => {
    await member("relationship");
    await member("intel");
    await member("intel");
    expect(await groupCounts(c)).toEqual({ relationship: 1, intel: 2, audience: 0 });
  });

  it("setGroup writes the touch and stamps group_checked_at", async () => {
    const id = await member("intel");
    expect(await setGroup(c, id, "intel", "relationship", "VF")).toEqual({ status: "set", group: "relationship" });
    const m = await c.query("SELECT contact_group, group_checked_at FROM members WHERE id = $1", [id]);
    expect(m.rows[0].contact_group).toBe("relationship");
    expect(m.rows[0].group_checked_at).not.toBeNull();
    const t = await c.query("SELECT kind, by_whom, summary FROM touches WHERE member_id = $1", [id]);
    expect(t.rows).toEqual([{ kind: "system", by_whom: "VF", summary: "Group: intel → relationship" }]);
    expect(await setGroup(c, id, "intel", "relationship", "VF")).toEqual({ status: "already", group: "relationship" });
  });

  it("setGroup reports changed when from is stale", async () => {
    const id = await member("audience");
    expect(await setGroup(c, id, "intel", "relationship", "VF")).toEqual({ status: "changed", group: "audience" });
    expect((await c.query("SELECT count(*)::int AS n FROM touches WHERE member_id = $1", [id])).rows[0].n).toBe(0);
    expect(await setGroup(c, "00000000-0000-0000-0000-000000000000", "intel", "audience", "VF")).toEqual({ status: "missing", group: null });
  });

  it("flags two-way gmail email within 30 days", async () => {
    const id = await member("intel");
    await gin(id, "2026-11-01T10:00:00Z");
    await gout(id, "2026-11-20T10:00:00Z");
    const r = await listMoveUps(c);
    expect(r.total).toBe(1);
    expect(r.rows[0]).toMatchObject({ memberId: id, name: "Person1", company: "Org1", group: "intel", reason: "two_way_email", emails: 2, lastAt: "2026-11-20T10:00:00.000Z" });
    expect(await moveUpFor(c, id)).toMatchObject({ reason: "two_way_email" });
  });

  it("not when 31 days apart", async () => {
    const id = await member("intel");
    await gin(id, "2026-10-01T10:00:00Z");
    await gout(id, "2026-11-01T11:00:00Z");
    expect((await listMoveUps(c)).total).toBe(0);
    expect(await moveUpFor(c, id)).toBeNull();
  });

  it("not when only inbound", async () => {
    const id = await member("audience");
    await gin(id, "2026-11-01T10:00:00Z");
    await gin(id, "2026-11-02T10:00:00Z");
    expect((await listMoveUps(c)).total).toBe(0);
  });

  it("flags any meeting touch", async () => {
    const id = await member("audience");
    await touch(id, "meeting", "Coffee", "2026-11-05T10:00:00Z");
    expect(await moveUpFor(c, id)).toMatchObject({ reason: "meeting", group: "audience", lastAt: "2026-11-05T10:00:00.000Z" });
  });

  it("flags a hand-logged email", async () => {
    const id = await member("intel");
    await touch(id, "email", "Emailed him", "2026-11-05T10:00:00Z");
    expect(await moveUpFor(c, id)).toMatchObject({ reason: "logged" });
  });

  it("prefers two_way_email, then meeting, then logged", async () => {
    const id = await member("intel");
    await touch(id, "call", "Called", "2026-11-05T10:00:00Z");
    expect((await moveUpFor(c, id))?.reason).toBe("logged");
    await touch(id, "meeting", "Lunch", "2026-11-06T10:00:00Z");
    expect((await moveUpFor(c, id))?.reason).toBe("meeting");
    await gin(id, "2026-11-07T10:00:00Z");
    await gout(id, "2026-11-08T10:00:00Z");
    expect(await moveUpFor(c, id)).toMatchObject({ reason: "two_way_email", emails: 2 });
  });

  it("ignores touches before group_checked_at", async () => {
    const id = await member("intel", "2026-11-10T00:00:00Z");
    await touch(id, "meeting", "Old", "2026-11-05T10:00:00Z");
    expect(await moveUpFor(c, id)).toBeNull();
    await touch(id, "meeting", "New", "2026-11-11T10:00:00Z");
    expect(await moveUpFor(c, id)).toMatchObject({ reason: "meeting", lastAt: "2026-11-11T10:00:00.000Z" });
  });

  it("dismissMoveUp stamps group_checked_at", async () => {
    const id = await member("intel");
    await touch(id, "meeting", "Old", "2026-11-05T10:00:00Z");
    expect(await dismissMoveUp(c, id)).toEqual({ status: "ok" });
    expect(await moveUpFor(c, id)).toBeNull();
    expect(await dismissMoveUp(c, "00000000-0000-0000-0000-000000000000")).toEqual({ status: "missing" });
  });

  it("orders newest first and honours the limit but reports the total", async () => {
    const a = await member("intel");
    const b = await member("audience");
    await touch(a, "meeting", "x", "2026-11-05T10:00:00Z");
    await touch(b, "meeting", "y", "2026-11-06T10:00:00Z");
    const r = await listMoveUps(c, 1);
    expect(r.total).toBe(2);
    expect(r.rows.map((x) => x.memberId)).toEqual([b]);
  });

  it("never flags relationships", async () => {
    const id = await member("relationship");
    await touch(id, "meeting", "Coffee", "2026-11-05T10:00:00Z");
    expect((await listMoveUps(c)).total).toBe(0);
    expect(await moveUpFor(c, id)).toBeNull();
  });
});

describe.skipIf(!testDb.available)("groups module on a v2 CRM", () => {
  const db = makeV2TestDb("groups_mod");
  let c: Client;
  beforeEach(async () => {
    await db.reset();
    c = await db.connect();
  });
  afterAll(async () => {
    await c?.end();
  });

  it("v2 CRM: groupsReady false, readSwitches defaults, groupCounts all relationship", async () => {
    const o = await c.query("INSERT INTO orgs (name, name_key, source) VALUES ('a','a','test') RETURNING id");
    const m = await c.query("INSERT INTO members (org_id, role, stage, source) VALUES ($1, 'investor', 'uncontacted', 'test') RETURNING id", [o.rows[0].id]);
    expect(await groupsReady(c)).toBe(false);
    expect(await readSwitches(c)).toEqual(DEFAULT_SWITCHES);
    expect(await groupCounts(c)).toEqual({ relationship: 1, intel: 0, audience: 0 });
    expect(await listMoveUps(c)).toEqual({ rows: [], total: 0 });
    expect(await moveUpFor(c, m.rows[0].id)).toBeNull();
    expect(await dismissMoveUp(c, m.rows[0].id)).toEqual({ status: "missing" });
    await expect(setSwitch(c, "intel", "ask", true)).rejects.toThrow("groups not ready");
    await expect(setGroup(c, m.rows[0].id, "relationship", "intel", "VF")).rejects.toThrow("groups not ready");
  });
});
