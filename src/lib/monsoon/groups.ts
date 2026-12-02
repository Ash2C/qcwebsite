// Contact groups: which group each member sits in, which processes run for which group, and the
// move-up flags that suggest an intel or audience contact has become a relationship. Nothing here
// deletes. On a CRM below schema version 3 the groups do not exist: reads fall back to defaults.
import type { ClientBase } from "pg";
import { transaction } from "./ask/actions";
import { readOnly } from "./ask/queries";

export const GROUPS = ["relationship", "intel", "audience"] as const;
export type ContactGroup = (typeof GROUPS)[number];
export const PROCESSES = ["contacts", "nudges", "ask", "email_log"] as const;
export type GroupProcess = (typeof PROCESSES)[number];
export type GroupSwitches = Record<ContactGroup, Record<GroupProcess, boolean>>;

/** What the schema seeds: a relationship takes part in everything, the others only have email logged. */
export const DEFAULT_SWITCHES: GroupSwitches = {
  relationship: { contacts: true, nudges: true, ask: true, email_log: true },
  intel: { contacts: false, nudges: false, ask: false, email_log: true },
  audience: { contacts: false, nudges: false, ask: false, email_log: true },
};

function freshDefaults(): GroupSwitches {
  return {
    relationship: { ...DEFAULT_SWITCHES.relationship },
    intel: { ...DEFAULT_SWITCHES.intel },
    audience: { ...DEFAULT_SWITCHES.audience },
  };
}

/** True when the CRM is at schema version 3 or later. False only when the version table is missing (42P01). */
export async function groupsReady(db: ClientBase): Promise<boolean> {
  try {
    const r = await db.query("SELECT coalesce(max(version), 0)::int AS v FROM schema_migrations");
    return r.rows[0].v >= 3;
  } catch (err) {
    if ((err as { code?: unknown })?.code === "42P01") return false;
    throw err;
  }
}

export async function readSwitches(db: ClientBase): Promise<GroupSwitches> {
  if (!(await groupsReady(db))) return freshDefaults();
  const out = freshDefaults();
  const rows = await readOnly(db, async () => (await db.query("SELECT contact_group, process, enabled FROM group_settings")).rows);
  for (const r of rows) {
    if ((GROUPS as readonly string[]).includes(r.contact_group) && (PROCESSES as readonly string[]).includes(r.process)) {
      out[r.contact_group as ContactGroup][r.process as GroupProcess] = r.enabled === true;
    }
  }
  return out;
}

/** The groups a process runs for, in GROUPS order. */
export function groupsOn(s: GroupSwitches, p: GroupProcess): ContactGroup[] {
  return GROUPS.filter((g) => s[g][p]);
}

export async function setSwitch(db: ClientBase, g: ContactGroup, p: GroupProcess, enabled: boolean): Promise<void> {
  if (!(await groupsReady(db))) throw new Error("groups not ready");
  await transaction<void>(db, async () => {
    await db.query(
      `INSERT INTO group_settings (contact_group, process, enabled) VALUES ($1, $2, $3)
       ON CONFLICT (contact_group, process) DO UPDATE SET enabled = EXCLUDED.enabled`,
      [g, p, enabled],
    );
    return { value: undefined, commit: true };
  });
}

export async function groupCounts(db: ClientBase): Promise<Record<ContactGroup, number>> {
  const out: Record<ContactGroup, number> = { relationship: 0, intel: 0, audience: 0 };
  if (!(await groupsReady(db))) {
    const r = await readOnly(db, async () => (await db.query("SELECT count(*)::int AS n FROM members")).rows[0].n as number);
    out.relationship = r;
    return out;
  }
  const rows = await readOnly(db, async () => (await db.query("SELECT contact_group, count(*)::int AS n FROM members GROUP BY contact_group")).rows);
  for (const r of rows) if (r.contact_group in out) out[r.contact_group as ContactGroup] = r.n;
  return out;
}

export type GroupResult = { status: "set" | "already" | "changed" | "missing"; group: ContactGroup | null };

/**
 * Moves a member to another group when it still is what the caller saw. Logged on the timeline as a
 * system entry with who made the change, and group_checked_at is stamped so the move-up flag resets.
 */
export async function setGroup(db: ClientBase, memberId: string, from: ContactGroup, to: ContactGroup, owner: string): Promise<GroupResult> {
  if (!(await groupsReady(db))) throw new Error("groups not ready");
  return transaction<GroupResult>(db, async () => {
    const found = await db.query("SELECT contact_group FROM members WHERE id = $1 FOR UPDATE", [memberId]);
    if (found.rows.length === 0) return { value: { status: "missing" as const, group: null }, commit: false };
    const current: ContactGroup = found.rows[0].contact_group;
    if (current === to) return { value: { status: "already" as const, group: current }, commit: false };
    if (current !== from) return { value: { status: "changed" as const, group: current }, commit: false };
    await db.query("UPDATE members SET contact_group = $1, group_checked_at = now() WHERE id = $2", [to, memberId]);
    await db.query("INSERT INTO touches (member_id, kind, by_whom, summary) VALUES ($1, 'system', $2, $3)", [
      memberId,
      owner,
      `Group: ${from} → ${to}`,
    ]);
    return { value: { status: "set" as const, group: to }, commit: true };
  });
}

export type MoveUp = {
  memberId: string;
  name: string;
  company: string | null;
  group: Exclude<ContactGroup, "relationship">;
  reason: "two_way_email" | "meeting" | "logged";
  emails: number;
  lastAt: string;
};

// Touches written by the Gmail log end in " [gm:<messageId>]" and start "Email in: " / "Email out: ".
// Only touches after group_checked_at count (all of them when it is null).
const MOVE_UP_SQL = `
  WITH t AS (
    SELECT m.id AS member_id, x.at, x.kind,
           CASE WHEN x.kind = 'email' AND x.summary ~ '^Email in: .* \\[gm:[^\\]]*\\]$' THEN 'in'
                WHEN x.kind = 'email' AND x.summary ~ '^Email out: .* \\[gm:[^\\]]*\\]$' THEN 'out' END AS gm,
           position('[gm:' in x.summary) > 0 AS has_gm
      FROM members m
      JOIN touches x ON x.member_id = m.id
     WHERE m.contact_group IN ('intel', 'audience')
       AND ($1::uuid IS NULL OR m.id = $1::uuid)
       AND (m.group_checked_at IS NULL OR x.at > m.group_checked_at)
  ), agg AS (
    SELECT member_id,
           count(*) FILTER (WHERE gm IS NOT NULL)::int AS emails,
           max(at) FILTER (WHERE gm IS NOT NULL AND EXISTS (
             SELECT 1 FROM t b WHERE b.member_id = t.member_id AND b.gm IS NOT NULL AND b.gm <> t.gm
                AND abs(extract(epoch FROM (b.at - t.at))) <= 30 * 86400)) AS two_way_at,
           max(at) FILTER (WHERE kind = 'meeting') AS meeting_at,
           max(at) FILTER (WHERE kind IN ('email', 'call') AND NOT has_gm) AS logged_at
      FROM t GROUP BY member_id
  ), flagged AS (
    SELECT member_id, emails,
           CASE WHEN two_way_at IS NOT NULL THEN 'two_way_email' WHEN meeting_at IS NOT NULL THEN 'meeting' ELSE 'logged' END AS reason,
           coalesce(two_way_at, meeting_at, logged_at) AS last_at
      FROM agg WHERE two_way_at IS NOT NULL OR meeting_at IS NOT NULL OR logged_at IS NOT NULL
  )
  SELECT f.member_id, f.reason, f.emails, f.last_at, m.contact_group,
         COALESCE(p.name, o.name) AS name,
         CASE WHEN m.person_id IS NOT NULL THEN po.name END AS company,
         count(*) OVER ()::int AS total
    FROM flagged f
    JOIN members m ON m.id = f.member_id
    LEFT JOIN people p ON p.id = m.person_id
    LEFT JOIN orgs po ON po.id = p.org_id
    LEFT JOIN orgs o ON o.id = m.org_id
   ORDER BY f.last_at DESC, f.member_id
   LIMIT $2`;

function toMoveUp(r: Record<string, unknown>): MoveUp {
  return {
    memberId: r.member_id as string,
    name: r.name as string,
    company: (r.company as string | null) ?? null,
    group: r.contact_group as MoveUp["group"],
    reason: r.reason as MoveUp["reason"],
    emails: r.emails as number,
    lastAt: (r.last_at as Date).toISOString(),
  };
}

export async function listMoveUps(db: ClientBase, limit = 20): Promise<{ rows: MoveUp[]; total: number }> {
  if (!(await groupsReady(db))) return { rows: [], total: 0 };
  const rows = await readOnly(db, async () => (await db.query(MOVE_UP_SQL, [null, limit])).rows);
  return { rows: rows.map(toMoveUp), total: rows.length > 0 ? rows[0].total : 0 };
}

export async function moveUpFor(db: ClientBase, memberId: string): Promise<MoveUp | null> {
  if (!(await groupsReady(db))) return null;
  const rows = await readOnly(db, async () => (await db.query(MOVE_UP_SQL, [memberId, 1])).rows);
  return rows.length > 0 ? toMoveUp(rows[0]) : null;
}

/** Marks the member's current touches as seen, so the flag only returns on newer contact. */
export async function dismissMoveUp(db: ClientBase, memberId: string): Promise<{ status: "ok" | "missing" }> {
  if (!(await groupsReady(db))) return { status: "missing" };
  return transaction<{ status: "ok" | "missing" }>(db, async () => {
    const r = await db.query("UPDATE members SET group_checked_at = now() WHERE id = $1", [memberId]);
    return r.rowCount === 0
      ? { value: { status: "missing" as const }, commit: false }
      : { value: { status: "ok" as const }, commit: true };
  });
}
