import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SWITCHES } from "../group-names";
import { testDb } from "../testing/db";
import type { Viewer } from "../todos";
import { runBulkTool, type BulkGroup } from "./bulk";
import { verifyProposal } from "./proposal";
import type { ToolContext } from "./tools";

const TODAY = "2026-11-30";
const NOW = Date.parse(`${TODAY}T09:00:00Z`);
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const VF: Viewer = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };

describe.skipIf(!testDb.available)("propose_bulk (real Postgres)", () => {
  let db: Client;
  let ctx: ToolContext;
  const id = { raf: randomUUID(), mia: randomUUID(), sam: randomUUID(), mRaf: randomUUID(), mSam: randomUUID() };
  const UNKNOWN = "99999999-9999-4999-8999-999999999999";

  const counts = async () =>
    (await db.query("SELECT (SELECT count(*) FROM members) AS m, (SELECT count(*) FROM touches) AS t, (SELECT count(*) FROM todos) AS d")).rows[0];
  const group = (out: { bulk?: BulkGroup }) => {
    if (!out.bulk) throw new Error("no group");
    return out.bulk;
  };

  beforeEach(async () => {
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
    await testDb.reset();
    db = await testDb.connect();
    ctx = { db, customerId: CUSTOMER, estate: "main", defaultRole: "investor", today: TODAY, nowMs: NOW, show: true, todos: { viewer: VF } };
    await db.query("INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Raffles Family Office', 'raffles family office', 'test')", [id.raf]);
    await db.query(
      `INSERT INTO people (id, org_id, name, name_key, source) VALUES
         ($1, $3, 'Mia Chen', 'mia chen', 'test'), ($2, NULL, 'Sam Ortiz', 'sam ortiz', 'test')`,
      [id.mia, id.sam, id.raf],
    );
    await db.query(
      `INSERT INTO members (id, org_id, person_id, role, stage, source) VALUES
         ($1, $3, NULL, 'investor', 'contacted', 'test'), ($2, NULL, $4, 'investor', 'uncontacted', 'test')`,
      [id.mRaf, id.mSam, id.raf, id.sam],
    );
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.end();
  });

  it("prepares a signed stage move for each contact that exists, and reports the rest", async () => {
    const before = await counts();
    const out = await runBulkTool(ctx, { member_ids: [id.mSam, UNKNOWN, id.mRaf, id.mSam], change: "stage", stage: "engaged" });
    const g = group(out);
    expect(g.title).toBe("Move 2 contacts to Engaged");
    expect(g.proposals.map((p) => p.proposal)).toMatchObject([
      { kind: "move_stage", customer: CUSTOMER, estate: "main", memberId: id.mSam, memberName: "Sam Ortiz", fromStage: "uncontacted", toStage: "engaged" },
      { kind: "move_stage", memberId: id.mRaf, memberName: "Raffles Family Office", fromStage: "contacted", toStage: "engaged" },
    ]);
    for (const p of g.proposals) expect(verifyProposal(p.proposal, p.signature, NOW)).toBe(true);
    expect(out.result).toEqual({
      status: "shown to the user for confirmation; not done yet",
      change: "Move 2 contacts to Engaged",
      skipped: [{ memberId: UNKNOWN, reason: "not in this CRM" }],
    });
    expect(await counts()).toEqual(before);
  });

  it("leaves out a contact already at the target, and with nobody left returns an error and no card", async () => {
    const one = await runBulkTool(ctx, { member_ids: [id.mSam, id.mRaf], change: "stage", stage: "contacted" });
    expect(group(one).title).toBe("Move 1 contact to Contacted");
    expect((one.result as { skipped: unknown }).skipped).toEqual([{ name: "Raffles Family Office", reason: "already Contacted" }]);

    const none = await runBulkTool(ctx, { member_ids: [id.mRaf], change: "stage", stage: "contacted" });
    expect(none.bulk).toBeUndefined();
    expect(none.result).toEqual({ error: "None of those contacts can be changed: Raffles Family Office is already Contacted." });
  });

  it("refuses a stage or a role the CRM does not have, with the single tools' wording", async () => {
    const stage = await runBulkTool(ctx, { member_ids: [id.mSam], change: "stage", stage: "nowhere" });
    expect((stage.result as { error: string }).error).toMatch(/^Unknown stage\. Stages are: /);
    const role = await runBulkTool(ctx, { member_ids: [id.mSam], change: "role", role: "wizard" });
    expect((role.result as { error: string }).error).toMatch(/^Unknown contact type\. Types are: /);
  });

  it("prepares priority and role changes", async () => {
    await db.query("UPDATE members SET priority = 'high' WHERE id = $1", [id.mRaf]);
    const high = group(await runBulkTool(ctx, { member_ids: [id.mSam, id.mRaf], change: "priority", priority: "high" }));
    expect(high.title).toBe("Set priority to high for 1 contact");
    expect(high.proposals[0].proposal).toMatchObject({ kind: "set_priority", memberId: id.mSam, fromPriority: null, toPriority: "high" });

    const cleared = group(await runBulkTool(ctx, { member_ids: [id.mSam, id.mRaf], change: "priority", priority: "none" }));
    expect(cleared.title).toBe("Clear the priority of 1 contact");
    expect(cleared.proposals[0].proposal).toMatchObject({ kind: "set_priority", memberId: id.mRaf, fromPriority: "high", toPriority: null });

    const role = group(await runBulkTool(ctx, { member_ids: [id.mSam, id.mRaf], change: "role", role: "introducer" }));
    expect(role.title).toBe("Set 2 contacts to Introducer");
    expect(role.proposals[0].proposal).toMatchObject({ kind: "set_role", fromRole: "investor", toRole: "introducer" });
  });

  it("bulk group change proposes set_group and skips already-in", async () => {
    await db.query("UPDATE members SET contact_group = 'intel' WHERE id = $1", [id.mRaf]);
    const gctx = { ...ctx, switches: DEFAULT_SWITCHES };
    const before = await counts();
    const out = await runBulkTool(gctx, { member_ids: [id.mSam, id.mRaf], change: "group", group: "intel" });
    const g = group(out);
    expect(g.title).toBe("Move 1 contact to intel");
    expect(g.proposals.map((p) => p.proposal)).toMatchObject([
      { kind: "set_group", memberId: id.mSam, fromGroup: "relationship", toGroup: "intel" },
    ]);
    for (const p of g.proposals) expect(verifyProposal(p.proposal, p.signature, NOW)).toBe(true);
    expect((out.result as { skipped: unknown }).skipped).toEqual([{ name: "Raffles Family Office", reason: "already in intel" }]);
    expect(await counts()).toEqual(before);
    const bad = await runBulkTool(gctx, { member_ids: [id.mSam], change: "group", group: "nope" });
    expect((bad.result as { error: string }).error).toMatch(/^group must be one of/);
  });

  it("a CRM without groups answers a clear failure for a group change", async () => {
    const out = await runBulkTool(ctx, { member_ids: [id.mSam], change: "group", group: "intel" });
    expect(out.bulk).toBeUndefined();
    expect(out.result).toEqual({ error: "This CRM needs an upgrade before groups can be changed." });
  });

  it("prepares the same to-do for each contact", async () => {
    const before = await counts();
    const g = group(await runBulkTool(ctx, { member_ids: [id.mSam, id.mRaf], change: "todo", title: " Send the deck ", due_date: "2026-12-04" }));
    expect(g.title).toBe("Add a to-do for 2 contacts: Send the deck");
    expect(g.proposals.map((p) => p.proposal)).toMatchObject([
      { kind: "add_todo", title: "Send the deck", dueDate: "2026-12-04", memberId: id.mSam, memberName: "Sam Ortiz" },
      { kind: "add_todo", title: "Send the deck", dueDate: "2026-12-04", memberId: id.mRaf },
    ]);
    for (const p of g.proposals) expect(verifyProposal(p.proposal, p.signature, NOW)).toBe(true);
    expect(await counts()).toEqual(before);
  });

  it("looks every contact up in one query, however many there are", async () => {
    const extra: string[] = [];
    for (let i = 0; i < 23; i++) {
      const person = randomUUID();
      const member = randomUUID();
      await db.query("INSERT INTO people (id, org_id, name, name_key, source) VALUES ($1, NULL, $2, $3, 'test')", [person, `Person ${i}`, `person ${i}`]);
      await db.query("INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $2, 'investor', 'uncontacted', 'test')", [member, person]);
      extra.push(member);
    }
    const seen: string[] = [];
    const real = db.query.bind(db);
    (db as unknown as { query: (...a: unknown[]) => unknown }).query = (...a: unknown[]) => {
      if (typeof a[0] === "string") seen.push(a[0]);
      return (real as (...x: unknown[]) => unknown)(...a);
    };
    const g = group(await runBulkTool(ctx, { member_ids: [id.mSam, id.mRaf, ...extra], change: "priority", priority: "high" }));
    expect(g.proposals).toHaveLength(25);
    expect(seen.filter((q) => /FROM members m/.test(q))).toHaveLength(1);
  });
});
