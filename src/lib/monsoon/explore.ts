// The contacts explorer's one read: every pipeline member the list shows, in short, for the browser
// to count and filter. Read-only, fixed-text, parameterised, like sift.ts. No email, phone or notes.
import type { ClientBase } from "pg";
import { readOnly, type QueryOptions } from "./ask/queries";
import { groupsReady } from "./groups";
import type { ContactGroup } from "./group-names";
import { RECENT_AT_SQL } from "./import/entries";
import { entryText } from "./explore-rules";
import { actionLabel, captureOrigin } from "./rules";

export type ExploreRow = {
  memberId: string;
  personId: string | null;
  /** A company's own entry; null for a person. */
  orgId: string | null;
  name: string;
  company: string | null;
  country: string | null;
  role: string;
  stage: string;
  group: ContactGroup | null;
  priority: "high" | "medium" | "low" | null;
  next: { text: string; day: string | null } | null;
  /** The newest call, meeting, email or note; an entry that only records the contact being added is not one. */
  last: { kind: string; at: string; text: string } | null;
  recentAt: string | null;
};
export type ExploreStage = { key: string; label: string };
export type Explore = { rows: ExploreRow[]; stages: ExploreStage[]; total: number };

/** More members than this are not read; `total` still counts them and the screen says so. */
export const EXPLORE_MAX = 10_000;

/** What Vercel sends in one answer is capped at 4.5 MB; rows past this much are left out, and `total` tells. */
const MAX_BYTES = 4_000_000;

/** An entry that only records the contact coming in, typed in or read off a screenshot. A card or badge taken in person means they met. */
const onlyAdded = (summary: string | null): boolean => captureOrigin(summary) !== null && /by hand|screenshot/i.test((summary ?? "").slice(0, 250));

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

export async function listExplore(
  db: ClientBase,
  o: { groups?: ContactGroup[]; memberId?: string; importLabel?: string },
  opts?: QueryOptions,
): Promise<Explore> {
  // Before the read-only transaction: the groups do not exist below schema version 3.
  const ready = await groupsReady(db);
  const groups = ready ? o.groups : undefined;
  return readOnly(
    db,
    async () => {
      const stages = await db.query("SELECT key, label FROM stages ORDER BY ord, key LIMIT 100");
      const r = await db.query(
        `SELECT m.id AS mid, m.role, m.stage, m.priority, m.person_id, m.next_action, m.next_action_date::text AS next_day,
                ${ready ? "m.contact_group" : "NULL::text"} AS grp, count(*) OVER () AS total,
                COALESCE(p.name, o.name) AS name, COALESCE(p.org_id, m.org_id) AS org_id, po.name AS company,
                COALESCE(NULLIF(trim(p.country), ''), NULLIF(trim(po.country), ''), NULLIF(trim(o.country), '')) AS country,
                la.entries, ${RECENT_AT_SQL} AS recent_at
           FROM members m
           LEFT JOIN people p ON p.id = m.person_id
           LEFT JOIN orgs po ON po.id = p.org_id
           LEFT JOIN orgs o ON o.id = m.org_id
           LEFT JOIN LATERAL (
             SELECT json_agg(json_build_object('kind', e.kind, 'at', e.at, 'summary', e.summary) ORDER BY e.at DESC) AS entries
               FROM (SELECT t.kind, t.at, left(t.summary, 700) AS summary FROM touches t
                      WHERE t.member_id = m.id AND t.kind IN ('note', 'email', 'call', 'meeting')
                      ORDER BY t.at DESC LIMIT 5) e
           ) la ON true
          WHERE ($1::uuid IS NULL OR m.id = $1)
            -- One import's people: their own entry, else their company's (as listImported has it).
            AND ($2::text IS NULL OR EXISTS (
                  SELECT 1 FROM people ip WHERE ip.source = $2
                     AND (ip.id = m.person_id OR (ip.org_id = m.org_id AND NOT EXISTS (SELECT 1 FROM members own WHERE own.person_id = ip.id)))))
            ${groups ? "AND m.contact_group = ANY($3::text[])" : ""}
          ORDER BY m.id
          LIMIT ${EXPLORE_MAX}`,
        [o.memberId ?? null, o.importLabel ? `import:${o.importLabel}` : null, ...(groups ? [groups] : [])],
      );
      const rows = r.rows.map((x): ExploreRow => {
        const entries = (x.entries ?? []) as { kind: string; at: string; summary: string | null }[];
        const last = entries.find((e) => !(e.kind === "meeting" && onlyAdded(e.summary)));
        const next = text(x.next_action);
        return {
          memberId: x.mid,
          personId: x.person_id,
          orgId: x.person_id ? null : x.org_id,
          name: x.name ?? "Unnamed",
          company: x.person_id ? x.company : null,
          country: x.country,
          role: x.role,
          stage: x.stage,
          group: (x.grp as ContactGroup | null) ?? null,
          priority: x.priority ?? null,
          next: next ? { text: next, day: x.next_day ? String(x.next_day).slice(0, 10) : null } : null,
          last: last ? { kind: actionLabel(last.kind, last.summary), at: new Date(last.at).toISOString(), text: entryText(last.summary) } : null,
          recentAt: iso(x.recent_at),
        };
      });
      let bytes = 0;
      const fits = rows.findIndex((row) => (bytes += Buffer.byteLength(JSON.stringify(row)) + 1) > MAX_BYTES);
      return { rows: fits === -1 ? rows : rows.slice(0, fits), stages: stages.rows as ExploreStage[], total: Number(r.rows[0]?.total ?? 0) };
    },
    opts,
  );
}
