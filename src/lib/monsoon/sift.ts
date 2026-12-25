// Sifting the Contacts list: each row's priority, next action and last action, the high-priority
// filter and the sorts. Read-only, fixed-text, parameterised queries inside `readOnly`, like contacts.ts.
import type { ClientBase } from "pg";
import { readOnly, type QueryOptions } from "./ask/queries";
import type { ContactHit } from "./contacts";
import type { ContactGroup } from "./group-names";
import { groupsReady } from "./groups";
import { RECENT_AT_SQL } from "./import/entries";
import { actionLabel, dueBucket, type DueBucket } from "./rules";

export const SORTS = ["recent", "next", "last", "stage"] as const;
export type Sort = (typeof SORTS)[number];

/** What there is to do with a pipeline member. A blank field is null, never missing. */
export type Work = {
  priority: "high" | "medium" | "low" | null;
  nextAction: string | null;
  nextActionDate: string | null; // YYYY-MM-DD
  due: DueBucket;
  /** The newest call, meeting, email or note. */
  lastKind: string | null;
  lastAt: string | null; // ISO time
  /** The stage's place in the pipeline order. */
  stageOrd: number;
  /** The newer of the member's last update and newest timeline entry, an import's own entries aside (the "recent" order). */
  recentAt: string | null;
};

/** A Contacts row: `work` is its pipeline member's (its own, else its company's); null off the pipeline. */
export type SiftHit = ContactHit & { work: Work | null };

const LIST_MAX = 100;

const WORK_COLUMNS = `m.priority, m.next_action, m.next_action_date::text AS next_action_date, s.ord AS stage_ord,
       la.kind AS last_kind, la.summary AS last_summary, la.at AS last_at,
       ${RECENT_AT_SQL} AS recent_at`;
const WORK_JOINS = `JOIN stages s ON s.key = m.stage
  LEFT JOIN LATERAL (
    SELECT t.kind, t.summary, t.at FROM touches t
     WHERE t.member_id = m.id AND t.kind IN ('note', 'email', 'call', 'meeting')
     ORDER BY t.at DESC LIMIT 1
  ) la ON true`;

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v ? String(v) : null);

function toWork(r: Record<string, unknown>, today: string): Work {
  const nextAction = typeof r.next_action === "string" && r.next_action.trim() !== "" ? r.next_action.trim() : null;
  const nextActionDate = nextAction && r.next_action_date ? String(r.next_action_date).slice(0, 10) : null;
  return {
    priority: (r.priority as Work["priority"]) ?? null,
    nextAction,
    nextActionDate,
    due: dueBucket({ next_action: nextAction, next_action_date: nextActionDate }, today),
    lastKind: typeof r.last_kind === "string" ? actionLabel(r.last_kind, r.last_summary as string | null) : null,
    lastAt: iso(r.last_at),
    stageOrd: Number(r.stage_ord),
    recentAt: iso(r.recent_at),
  };
}

const byName = (a: SiftHit, b: SiftHit): number =>
  a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.personId ?? a.orgId ?? "").localeCompare(b.personId ?? b.orgId ?? "");

// Blank values sort after every real one, whichever way the real ones run.
function blanksLast(a: string | number | null, b: string | number | null, dir: 1 | -1): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  return a < b ? -dir : a > b ? dir : 0;
}

/**
 * `next`: the soonest dated next action first, then next actions with no date, then none.
 * `last`: the most recent last action first, then none. `stage`: in pipeline order.
 * `recent`: most recently touched or updated first. Rows off the pipeline come last; ties by name.
 * `flip` runs `next`, `last` or `stage` the other way; blanks still come last. `recent` has one direction.
 */
export function sortHits(hits: SiftHit[], sort: Sort, flip = false): SiftHit[] {
  const key = (h: SiftHit): [string | number | null, string | number | null] => {
    const w = h.work;
    if (!w) return [null, null];
    if (sort === "next") return [w.nextActionDate, w.nextAction ? 0 : null];
    if (sort === "last") return [w.lastAt, null];
    if (sort === "stage") return [w.stageOrd, null];
    return [w.recentAt, null];
  };
  const usual: 1 | -1 = sort === "next" || sort === "stage" ? 1 : -1;
  const dir: 1 | -1 = flip && sort !== "recent" ? (usual === 1 ? -1 : 1) : usual;
  return [...hits].sort((a, b) => {
    const [a1, a2] = key(a);
    const [b1, b2] = key(b);
    return blanksLast(a1, b1, dir) || blanksLast(a2, b2, 1) || byName(a, b);
  });
}

// `sortHits` for the pipeline's members, as SQL, so the list is cut after it is ordered: the same
// keys, blanks last, ties by name and then id. A next action counts when it is not blank, as in toWork.
const HAS_NEXT = "m.next_action ~ '\\S'";
function orderSql(sort: Sort, flip: boolean): string {
  const up = flip ? "DESC" : "ASC";
  const down = flip ? "ASC" : "DESC";
  if (sort === "next") return `(CASE WHEN ${HAS_NEXT} THEN m.next_action_date END) ${up} NULLS LAST, (CASE WHEN ${HAS_NEXT} THEN 0 ELSE 1 END)`;
  if (sort === "last") return `la.at ${down} NULLS LAST`;
  if (sort === "stage") return `s.ord ${up}`;
  return `${RECENT_AT_SQL} DESC NULLS LAST`;
}
const BY_NAME_SQL = "lower(COALESCE(p.name, o.name)), COALESCE(m.person_id, m.org_id)::text";

/** Adds each hit's work from its pipeline member. One query for all of them. */
export function withWork(db: ClientBase, hits: ContactHit[], today: string, opts?: QueryOptions): Promise<SiftHit[]> {
  const ids = [...new Set(hits.map((h) => h.member?.memberId).filter((x): x is string => typeof x === "string"))];
  if (ids.length === 0) return Promise.resolve(hits.map((h) => ({ ...h, work: null })));
  return readOnly(
    db,
    async () => {
      const r = await db.query(
        `SELECT m.id, ${WORK_COLUMNS}
           FROM members m
           ${WORK_JOINS}
          WHERE m.id = ANY($1::uuid[])`,
        [ids],
      );
      const byId = new Map<string, Work>(r.rows.map((x) => [x.id as string, toWork(x, today)]));
      return hits.map((h) => ({ ...h, work: (h.member && byId.get(h.member.memberId)) || null }));
    },
    opts,
  );
}

/**
 * The pipeline's members (a person or a company each), optionally only the high-priority ones
 * and only those in one stage, in the given order (`flip` reverses it). At most 100 rows, the first 100 of that order however many there are;
 * `total` counts all that matched.
 */
export async function listMembers(
  db: ClientBase,
  o: { high: boolean; sort: Sort; today: string; flip?: boolean; stage?: string; groups?: ContactGroup[] },
  opts?: QueryOptions,
): Promise<{ contacts: SiftHit[]; total: number }> {
  // Before the read-only transaction: the groups do not exist below schema version 3.
  const ready = await groupsReady(db);
  const groups = ready ? o.groups : undefined;
  return readOnly(
    db,
    async () => {
      const r = await db.query(
        `SELECT m.id AS mid, m.role, m.stage, m.person_id, m.org_id AS member_org_id,
                p.name AS person_name, p.title, p.email, p.org_id AS person_org_id,
                po.name AS company, o.name AS org_name,${ready ? " m.contact_group AS grp," : ""}
                count(*) OVER () AS total,
                ${WORK_COLUMNS}
           FROM members m
           ${WORK_JOINS}
           LEFT JOIN people p ON p.id = m.person_id
           LEFT JOIN orgs po ON po.id = p.org_id
           LEFT JOIN orgs o ON o.id = m.org_id
          WHERE ($1::boolean IS NOT TRUE OR m.priority = 'high')
            AND ($2::text IS NULL OR m.stage = $2)${groups ? "\n            AND m.contact_group = ANY($3::text[])" : ""}
          ORDER BY ${orderSql(o.sort, o.flip === true)}, ${BY_NAME_SQL}
          LIMIT ${LIST_MAX}`,
        groups ? [o.high, o.stage ?? null, groups] : [o.high, o.stage ?? null],
      );
      const hits = r.rows.map((x): SiftHit => {
        const person = x.person_id !== null;
        return {
          kind: person ? "person" : "company",
          personId: person ? x.person_id : null,
          orgId: person ? x.person_org_id : x.member_org_id,
          name: person ? x.person_name : x.org_name,
          title: person ? x.title : null,
          company: person ? x.company : null,
          email: person ? x.email : null,
          member: {
            memberId: x.mid,
            memberKind: person ? "person" : "company",
            role: x.role,
            stage: x.stage,
            ...(ready ? { group: x.grp as ContactGroup } : {}),
          },
          memberOf: "self",
          work: toWork(x, o.today),
        };
      });
      // The page is already in order; sortHits settles ties exactly as it does everywhere else.
      return { contacts: sortHits(hits, o.sort, o.flip), total: Number(r.rows[0]?.total ?? 0) };
    },
    opts,
  );
}

/** One stage of the pipeline, as the Contacts tab's Stage filter lists it. */
export type StageInfo = { key: string; label: string };

/** The pipeline's stages, in pipeline order. */
export function listStages(db: ClientBase, opts?: QueryOptions): Promise<StageInfo[]> {
  return readOnly(
    db,
    async () => {
      const r = await db.query("SELECT key, label FROM stages ORDER BY ord, key LIMIT 100");
      return r.rows.map((x) => ({ key: String(x.key), label: String(x.label) }));
    },
    opts,
  );
}

// --- imports -------------------------------------------------------------------------------------

/** One bulk import, as the Contacts tab's Imports filter lists it. */
export type ImportInfo = {
  label: string;
  /** People that came in with it (all imports that used this label together). */
  count: number;
  /** When its newest contact was added (ISO time). */
  at: string | null;
};

const IMPORT_PREFIX = "import:";
const IMPORTS_MAX = 200;
const IMPORTED_MAX = 5000;

/** The imports, newest first: every label a contact's source carries (`import:<label>`), with its count. */
export function listImports(db: ClientBase, opts?: QueryOptions): Promise<ImportInfo[]> {
  return readOnly(
    db,
    async () => {
      const r = await db.query(
        `SELECT substr(p.source, ${IMPORT_PREFIX.length + 1}) AS label, count(*)::int AS n, max(p.created_at) AS at
           FROM people p
          WHERE left(p.source, ${IMPORT_PREFIX.length}) = $1 AND length(p.source) > ${IMPORT_PREFIX.length}
          GROUP BY p.source
          ORDER BY max(p.created_at) DESC, p.source
          LIMIT ${IMPORTS_MAX}`,
        [IMPORT_PREFIX],
      );
      return r.rows.map((x) => ({ label: x.label as string, count: x.n as number, at: iso(x.at) }));
    },
    opts,
  );
}

/**
 * The people who came in with one import (its label, compared exactly), each with the work of their
 * pipeline entry: their own, else their company's. Optionally only the high-priority ones and only
 * those in one stage, in the given order (`flip` reverses it). At most 100 rows; `total` counts all that matched.
 */
export async function listImported(
  db: ClientBase,
  o: { label: string; high: boolean; sort: Sort; today: string; flip?: boolean; stage?: string; groups?: ContactGroup[] },
  opts?: QueryOptions,
): Promise<{ contacts: SiftHit[]; total: number }> {
  if (o.label === "") return { contacts: [], total: 0 };
  // Before the read-only transaction: the groups do not exist below schema version 3.
  const ready = await groupsReady(db);
  const groups = ready ? o.groups : undefined;
  return readOnly(
    db,
    async () => {
      const r = await db.query(
        `SELECT p.id AS person_id, p.name, p.title, p.email, p.org_id, po.name AS company,
                own.id AS own_id, m.id AS mid, m.role, m.stage,${ready ? " m.contact_group AS grp," : ""}
                ${WORK_COLUMNS}
           FROM people p
           LEFT JOIN orgs po ON po.id = p.org_id
           LEFT JOIN members own ON own.person_id = p.id
           LEFT JOIN members co ON co.org_id = p.org_id AND own.id IS NULL
           LEFT JOIN members m ON m.id = COALESCE(own.id, co.id)
           LEFT JOIN stages s ON s.key = m.stage
           LEFT JOIN LATERAL (
             SELECT t.kind, t.summary, t.at FROM touches t
              WHERE t.member_id = m.id AND t.kind IN ('note', 'email', 'call', 'meeting')
              ORDER BY t.at DESC LIMIT 1
           ) la ON true
          WHERE p.source = $1 AND ($2::boolean IS NOT TRUE OR m.priority = 'high')
            AND ($3::text IS NULL OR m.stage = $3)${groups ? "\n            AND m.contact_group = ANY($4::text[])" : ""}
          LIMIT ${IMPORTED_MAX}`,
        groups ? [IMPORT_PREFIX + o.label, o.high, o.stage ?? null, groups] : [IMPORT_PREFIX + o.label, o.high, o.stage ?? null],
      );
      const hits = r.rows.map((x): SiftHit => {
        const memberKind = x.own_id !== null ? "person" : "company";
        return {
          kind: "person",
          personId: x.person_id,
          orgId: x.org_id,
          name: x.name,
          title: x.title,
          company: x.company,
          email: x.email,
          member:
            x.mid === null
              ? null
              : { memberId: x.mid, memberKind, role: x.role, stage: x.stage, ...(ready ? { group: x.grp as ContactGroup } : {}) },
          memberOf: x.mid === null ? null : x.own_id !== null ? "self" : "company",
          work: x.mid === null ? null : toWork(x, o.today),
        };
      });
      return { contacts: sortHits(hits, o.sort, o.flip).slice(0, LIST_MAX), total: hits.length };
    },
    opts,
  );
}

// --- the Monsoon view ----------------------------------------------------------------------------

/** One contact on the Monsoon view: a pipeline entry (a person or a company), drawn as a dot. */
/** `fresh` is true for a contact that was added, or changed stage, after the `since` the board was asked with. */
export type BoardDot = { memberId: string; personId: string | null; name: string; company: string | null; high: boolean; fresh: boolean };
/** One stage of the Monsoon view: how many contacts it holds, and a dot for each up to the cap. */
/** `added` and `movedIn` count the last seven days: contacts new to the pipeline that are in this stage, and contacts that changed stage and are now in it. */
export type BoardStage = { key: string; label: string; count: number; added: number; movedIn: number; dots: BoardDot[] };

/** The most dots one stage carries; `count` still says how many contacts it holds. */
export const BOARD_DOTS_MAX = 150;

/**
 * The pipeline as the Monsoon view draws it: every stage in pipeline order (empty ones too), each
 * with its count and its contacts, high priority first and then by name, up to BOARD_DOTS_MAX a
 * stage. `groups` keeps only those groups (ignored below schema version 3); `role` keeps only the
 * contacts of that role (the prospect type).
 */
export async function listBoard(db: ClientBase, o: { groups?: ContactGroup[]; role?: string; since?: string }, opts?: QueryOptions): Promise<BoardStage[]> {
  // Before the read-only transaction: the groups do not exist below schema version 3.
  const ready = await groupsReady(db);
  const groups = ready ? o.groups : undefined;
  return readOnly(
    db,
    async () => {
      const stages = await db.query("SELECT key, label FROM stages ORDER BY ord, key LIMIT 100");
      const r = await db.query(
        `SELECT x.mid, x.stage, x.person_id, x.name, x.company, x.high, x.n, x.added, x.moved_in, x.fresh
           FROM (
             SELECT m.id AS mid, m.stage, m.person_id,
                    coalesce(p.name, o.name) AS name, po.name AS company,
                    (m.priority = 'high') IS TRUE AS high,
                    count(*) OVER (PARTITION BY m.stage) AS n,
                    count(*) FILTER (WHERE ls.at >= now() - interval '7 days') OVER (PARTITION BY m.stage) AS moved_in,
                    count(*) FILTER (
                      WHERE m.created_at >= now() - interval '7 days' AND (ls.at IS NULL OR ls.at < now() - interval '7 days')
                    ) OVER (PARTITION BY m.stage) AS added,
                    ($2::timestamptz IS NOT NULL AND greatest(m.created_at, ls.at) > $2::timestamptz) IS TRUE AS fresh,
                    row_number() OVER (
                      PARTITION BY m.stage
                      ORDER BY (m.priority = 'high') IS TRUE DESC, lower(coalesce(p.name, o.name)), m.id
                    ) AS rn
               FROM members m
               LEFT JOIN people p ON p.id = m.person_id
               LEFT JOIN orgs po ON po.id = p.org_id
               LEFT JOIN orgs o ON o.id = m.org_id
               LEFT JOIN LATERAL (
                 SELECT max(t.at) AS at FROM touches t WHERE t.member_id = m.id AND t.kind = 'stage'
               ) ls ON true
              WHERE ($1::text IS NULL OR m.role = $1)${groups ? "\n                AND m.contact_group = ANY($3::text[])" : ""}
           ) x
          WHERE x.rn <= ${BOARD_DOTS_MAX}
          ORDER BY x.stage, x.rn`,
        groups ? [o.role ?? null, o.since ?? null, groups] : [o.role ?? null, o.since ?? null],
      );
      const byStage = new Map<string, { count: number; added: number; movedIn: number; dots: BoardDot[] }>();
      for (const x of r.rows) {
        let s = byStage.get(x.stage);
        if (!s) byStage.set(x.stage, (s = { count: Number(x.n), added: Number(x.added), movedIn: Number(x.moved_in), dots: [] }));
        s.dots.push({ memberId: x.mid, personId: x.person_id, name: x.name ?? "", company: x.company ?? null, high: x.high === true, fresh: x.fresh === true });
      }
      return stages.rows.map((s): BoardStage => ({
        key: s.key,
        label: s.label,
        ...(byStage.get(s.key) ?? { count: 0, added: 0, movedIn: 0, dots: [] }),
      }));
    },
    opts,
  );
}
