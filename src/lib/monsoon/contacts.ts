// Contacts tab lookups: search, recent pipeline members and one contact's profile. Read-only,
// fixed-text, parameterised queries; each export runs inside `readOnly` (one read-only transaction,
// unnamed statements, connection left outside a transaction on return or throw). Nothing here writes.
import type { ClientBase } from "pg";
import { clip, readOnly, type MemberKind, type MemberRef, type QueryOptions, type TimelineEntry } from "./ask/queries";
import type { ContactGroup, MoveUp } from "./group-names";
import { groupsReady, moveUpFor } from "./groups";
import { RECENT_AT_SQL } from "./import/entries";
import { dueBucket, type DueBucket } from "./rules";

export type ContactHit = {
  kind: MemberKind; // a person or a company
  personId: string | null;
  orgId: string | null; // the company's id for a company hit; the person's company for a person hit
  name: string;
  title: string | null;
  company: string | null; // person hits: their company name
  email: string | null;
  member: MemberRef | null; // own membership, else the company's, else null
  memberOf: "self" | "company" | null;
};

export type Profile = {
  kind: MemberKind;
  personId: string | null;
  orgId: string | null; // company profile: its id; person profile: their company's id
  name: string;
  title: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  linkedin: string | null;
  country: string | null;
  website: string | null; // company profile; for a person, their company's website
  notes: string | null; // the person's or company's own notes field
  member:
    | (MemberRef & {
        owner: string | null;
        priority: string | null;
        nextAction: string | null;
        nextActionDate: string | null;
        due: DueBucket;
        notes: string | null;
      })
    | null;
  memberOf: "self" | "company" | null;
  /** The group of the membership shown (own, else the company's); null off the pipeline or below schema version 3. */
  group: ContactGroup | null;
  /** The suggestion to move this contact up to a relationship, when there is one (null below schema version 3). */
  moveUp: MoveUp | null;
  timelineOf: string | null; // the company's name when the timeline shown is the company's
  timeline: TimelineEntry[]; // newest first, up to 50, summaries clipped to 600
  timelineTotal: number;
  people: { personId: string; name: string; title: string | null; email: string | null; phone: string | null }[]; // company profile, up to 50
  stages: { key: string; label: string; terminal: boolean }[]; // every stage of the estate, in pipeline order
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEARCH_MAX = 30;
const RECENT_MAX = 20;
const LIST_MAX = 50;
const NOTES_MAX = 6000;
const SUMMARY_MAX = 600;

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function ref(id: string | null, role: string | null, stage: string | null, kind: MemberKind, group?: unknown): MemberRef | null {
  if (!id) return null;
  const out: MemberRef = { memberId: id, memberKind: kind, role: role as string, stage: stage as string };
  if (typeof group === "string") out.group = group as ContactGroup;
  return out;
}

/** What narrows a search before its cap: the groups of the membership shown, high priority, one stage. */
export type SearchFilters = { groups?: ContactGroup[]; high?: boolean; stage?: string };

// --- search ------------------------------------------------------------------------------------

type Ranked = { rank: number; hit: ContactHit };

const byRankThenName = (a: Ranked, b: Ranked): number =>
  a.rank - b.rank ||
  a.hit.name.toLowerCase().localeCompare(b.hit.name.toLowerCase()) ||
  (a.hit.personId ?? a.hit.orgId ?? "").localeCompare(b.hit.personId ?? b.hit.orgId ?? "");

/**
 * Case-insensitive substring search over a person's name, email and company name, and over company
 * names. Rows whose name starts with the text come first, then rows whose name contains it, then rows
 * matched only through the company or the email; within each, by name. At most 30.
 */
export async function searchContacts(db: ClientBase, q: string, opts?: QueryOptions & SearchFilters): Promise<ContactHit[]> {
  const text = (q ?? "").trim();
  if (text.length === 0) return [];
  const pattern = escapeLike(text);
  // Before the read-only transaction: the groups do not exist below schema version 3.
  const ready = await groupsReady(db);
  const groups = ready ? opts?.groups : undefined;
  // The shown membership is the person's own, else their company's; the filters judge that one.
  const shown = (col: string) => `(CASE WHEN own.id IS NOT NULL THEN own.${col} ELSE cm.${col} END)`;
  const peopleParams: unknown[] = [pattern];
  const orgParams: unknown[] = [pattern];
  const peopleWhere: string[] = [];
  const orgWhere: string[] = [];
  if (groups) {
    peopleParams.push(groups);
    orgParams.push(groups);
    peopleWhere.push(`${shown("contact_group")} = ANY($${peopleParams.length}::text[])`);
    orgWhere.push(`m.contact_group = ANY($${orgParams.length}::text[])`);
  }
  if (opts?.high === true) {
    peopleWhere.push(`${shown("priority")} = 'high'`);
    orgWhere.push("m.priority = 'high'");
  }
  if (typeof opts?.stage === "string" && opts.stage !== "") {
    peopleParams.push(opts.stage);
    orgParams.push(opts.stage);
    peopleWhere.push(`${shown("stage")} = $${peopleParams.length}`);
    orgWhere.push(`m.stage = $${orgParams.length}`);
  }
  const and = (list: string[]) => list.map((c) => ` AND ${c}`).join("");
  return readOnly(
    db,
    async () => {
      // Each source keeps its own best 30, so the best 30 of the two together are among them.
      const people = await db.query(
        `SELECT p.id, p.name, p.title, p.email, p.org_id, po.name AS company,
                CASE WHEN p.name ILIKE $1 || '%' ESCAPE '\\' THEN 0
                     WHEN p.name ILIKE '%' || $1 || '%' ESCAPE '\\' THEN 1 ELSE 2 END AS rank,
                own.id AS own_id, own.role AS own_role, own.stage AS own_stage,
                cm.id AS co_id, cm.role AS co_role, cm.stage AS co_stage${
                  ready ? ", own.contact_group AS own_group, cm.contact_group AS co_group" : ""
                }
           FROM people p
           LEFT JOIN orgs po ON po.id = p.org_id
           LEFT JOIN members own ON own.person_id = p.id
           LEFT JOIN members cm ON cm.org_id = p.org_id
          WHERE (p.name ILIKE '%' || $1 || '%' ESCAPE '\\'
             OR p.email ILIKE '%' || $1 || '%' ESCAPE '\\'
             OR po.name ILIKE '%' || $1 || '%' ESCAPE '\\')${and(peopleWhere)}
          ORDER BY rank, lower(p.name), p.id
          LIMIT ${SEARCH_MAX}`,
        peopleParams,
      );
      const orgs = await db.query(
        `SELECT o.id, o.name,
                CASE WHEN o.name ILIKE $1 || '%' ESCAPE '\\' THEN 0 ELSE 1 END AS rank,
                m.id AS mid, m.role, m.stage${ready ? ", m.contact_group AS grp" : ""}
           FROM orgs o LEFT JOIN members m ON m.org_id = o.id
          WHERE o.name ILIKE '%' || $1 || '%' ESCAPE '\\'${and(orgWhere)}
          ORDER BY rank, lower(o.name), o.id
          LIMIT ${SEARCH_MAX}`,
        orgParams,
      );
      const found: Ranked[] = [];
      for (const r of people.rows) {
        const own = ref(r.own_id, r.own_role, r.own_stage, "person", r.own_group);
        const viaCompany = ref(r.co_id, r.co_role, r.co_stage, "company", r.co_group);
        found.push({
          rank: r.rank,
          hit: {
            kind: "person",
            personId: r.id,
            orgId: r.org_id,
            name: r.name,
            title: r.title,
            company: r.company,
            email: r.email,
            member: own ?? viaCompany,
            memberOf: own ? "self" : viaCompany ? "company" : null,
          },
        });
      }
      for (const r of orgs.rows) {
        const own = ref(r.mid, r.role, r.stage, "company", r.grp);
        found.push({
          rank: r.rank,
          hit: {
            kind: "company",
            personId: null,
            orgId: r.id,
            name: r.name,
            title: null,
            company: null,
            email: null,
            member: own,
            memberOf: own ? "self" : null,
          },
        });
      }
      return found.sort(byRankThenName).slice(0, SEARCH_MAX).map((f) => f.hit);
    },
    opts,
  );
}

// --- recent ------------------------------------------------------------------------------------

/** The 20 pipeline members touched or updated most recently, a person or a company each. */
export async function recentContacts(db: ClientBase, opts?: QueryOptions & { groups?: ContactGroup[] }): Promise<ContactHit[]> {
  const ready = await groupsReady(db);
  const groups = ready ? opts?.groups : undefined;
  return readOnly(
    db,
    async () => {
      const r = await db.query(
        `SELECT m.id AS mid, m.role, m.stage, m.person_id, m.org_id AS member_org_id${ready ? ", m.contact_group AS grp" : ""},
                p.name AS person_name, p.title, p.email, p.org_id AS person_org_id,
                po.name AS company, o.name AS org_name
           FROM members m
           LEFT JOIN people p ON p.id = m.person_id
           LEFT JOIN orgs po ON po.id = p.org_id
           LEFT JOIN orgs o ON o.id = m.org_id
          ${groups ? "WHERE m.contact_group = ANY($1::text[])" : ""}
          ORDER BY ${RECENT_AT_SQL} DESC NULLS LAST,
                   lower(COALESCE(p.name, o.name)), m.id
          LIMIT ${RECENT_MAX}`,
        groups ? [groups] : [],
      );
      return r.rows.map((x): ContactHit => {
        const person = x.person_id !== null;
        return {
          kind: person ? "person" : "company",
          personId: person ? x.person_id : null,
          orgId: person ? x.person_org_id : x.member_org_id,
          name: person ? x.person_name : x.org_name,
          title: person ? x.title : null,
          company: person ? x.company : null,
          email: person ? x.email : null,
          member: ref(x.mid, x.role, x.stage, person ? "person" : "company", x.grp),
          memberOf: "self",
        };
      });
    },
    opts,
  );
}

// --- profile -----------------------------------------------------------------------------------

type Target = { memberId?: string; personId?: string; orgId?: string };
// Every stage of the estate, in pipeline order, read with the contact's own row to save a round trip.
const STAGES_COLUMN = `(SELECT coalesce(json_agg(json_build_object('key', s.key, 'label', s.label, 'terminal', s.terminal)
                                         ORDER BY s.ord, s.key), '[]'::json) FROM stages s) AS stages`;
const stagesOf = (rows: unknown): Profile["stages"] =>
  (rows as Profile["stages"]).map((r) => ({ key: r.key, label: r.label, terminal: r.terminal }));
type ProfileMember = NonNullable<Profile["member"]>;

async function loadMember(
  db: ClientBase,
  memberId: string,
  today: string,
  ready: boolean,
): Promise<{ member: ProfileMember; timeline: TimelineEntry[]; total: number }> {
  // One statement, so one round trip: the membership, its newest touches and how many there are.
  const m = (
    await db.query(
      `SELECT m.id, m.person_id, m.role, m.stage, m.owner, m.priority, m.next_action, m.next_action_date::text AS next_action_date, m.notes${
        ready ? ", m.contact_group" : ""
      },
              (SELECT coalesce(json_agg(json_build_object('at', t.at, 'kind', t.kind, 'by_whom', t.by_whom, 'summary', t.summary)
                                        ORDER BY t.at DESC, t.id DESC), '[]'::json)
                 FROM (SELECT id, at, kind, by_whom, summary FROM touches WHERE member_id = m.id ORDER BY at DESC, id DESC LIMIT ${LIST_MAX}) t) AS timeline,
              (SELECT count(*)::int FROM touches WHERE member_id = m.id) AS total
         FROM members m WHERE m.id = $1`,
      [memberId],
    )
  ).rows[0];
  const tl = { rows: m.timeline as { at: string; kind: string; by_whom: string | null; summary: string }[] };
  const total = { rows: [{ n: m.total as number }] };
  return {
    member: {
      memberId: m.id,
      memberKind: m.person_id ? "person" : "company",
      role: m.role,
      stage: m.stage,
      ...(ready ? { group: m.contact_group as ContactGroup } : {}),
      owner: m.owner,
      priority: m.priority,
      nextAction: m.next_action,
      nextActionDate: m.next_action_date,
      due: dueBucket(m, today),
      notes: clip(m.notes, NOTES_MAX),
    },
    timeline: tl.rows.map((t) => ({
      // Read out of JSON, so text: the same instant in the form a timestamp column gives.
      at: new Date(t.at).toISOString(),
      kind: t.kind,
      by: t.by_whom,
      summary: clip(t.summary, SUMMARY_MAX) as string,
    })),
    total: total.rows[0].n,
  };
}

async function personProfile(db: ClientBase, personId: string, today: string, ready: boolean): Promise<Profile | null> {
  const r = (
    await db.query(
      `SELECT p.id, p.org_id, p.name, p.title, p.email, p.phone, p.linkedin_url, p.country, p.notes,
              po.name AS company, po.website, own.id AS own_id, cm.id AS co_id, ${STAGES_COLUMN}
         FROM people p
         LEFT JOIN orgs po ON po.id = p.org_id
         LEFT JOIN members own ON own.person_id = p.id
         LEFT JOIN members cm ON cm.org_id = p.org_id
        WHERE p.id = $1`,
      [personId],
    )
  ).rows[0];
  if (!r) return null;
  const memberOf: Profile["memberOf"] = r.own_id ? "self" : r.co_id ? "company" : null;
  const loaded = memberOf ? await loadMember(db, (r.own_id ?? r.co_id) as string, today, ready) : null;
  return {
    kind: "person",
    personId: r.id,
    orgId: r.org_id,
    name: r.name,
    title: r.title,
    company: r.company,
    email: r.email,
    phone: r.phone,
    linkedin: r.linkedin_url,
    country: r.country,
    website: r.website,
    notes: clip(r.notes, NOTES_MAX),
    member: loaded?.member ?? null,
    memberOf,
    group: loaded?.member.group ?? null,
    moveUp: null,
    timelineOf: memberOf === "company" ? r.company : null,
    timeline: loaded?.timeline ?? [],
    timelineTotal: loaded?.total ?? 0,
    people: [],
    stages: stagesOf(r.stages),
  };
}

async function companyProfile(db: ClientBase, orgId: string, today: string, ready: boolean): Promise<Profile | null> {
  const r = (
    await db.query(
      `SELECT o.id, o.name, o.country, o.website, o.notes, m.id AS mid, ${STAGES_COLUMN}
         FROM orgs o LEFT JOIN members m ON m.org_id = o.id WHERE o.id = $1`,
      [orgId],
    )
  ).rows[0];
  if (!r) return null;
  const loaded = r.mid ? await loadMember(db, r.mid, today, ready) : null;
  const people = await db.query(
    `SELECT id, name, title, email, phone FROM people WHERE org_id = $1 ORDER BY name, id LIMIT ${LIST_MAX}`,
    [orgId],
  );
  return {
    kind: "company",
    personId: null,
    orgId: r.id,
    name: r.name,
    title: null,
    company: null,
    email: null,
    phone: null,
    linkedin: null,
    country: r.country,
    website: r.website,
    notes: clip(r.notes, NOTES_MAX),
    member: loaded?.member ?? null,
    memberOf: loaded ? "self" : null,
    group: loaded?.member.group ?? null,
    moveUp: null,
    timelineOf: null,
    timeline: loaded?.timeline ?? [],
    timelineTotal: loaded?.total ?? 0,
    people: people.rows.map((p) => ({ personId: p.id, name: p.name, title: p.title, email: p.email, phone: p.phone })),
    stages: stagesOf(r.stages),
  };
}

/**
 * One contact's profile and timeline, by member, person or company id (the first given is used).
 * A malformed id answers null without querying, as does an id that matches nothing.
 */
export async function getProfile(db: ClientBase, target: Target, today: string, opts?: QueryOptions): Promise<Profile | null> {
  const valid = (v: string | undefined): v is string => typeof v === "string" && UUID_RE.test(v);
  const key = (["memberId", "personId", "orgId"] as const).find((k) => target?.[k] !== undefined);
  if (!key || !valid(target[key])) return null;
  const id = target[key] as string;
  // Before the read-only transaction: the check may have to ask the database.
  const ready = await groupsReady(db);
  // One transaction for the page and its move-up suggestion (the reads inside join it).
  return readOnly(
    db,
    async () => {
      const profile = await readProfile(db, key, id, today, ready, opts);
      if (profile?.member && ready) profile.moveUp = await moveUpFor(db, profile.member.memberId, opts);
      return profile;
    },
    opts,
  );
}

function readProfile(
  db: ClientBase,
  key: "memberId" | "personId" | "orgId",
  id: string,
  today: string,
  ready: boolean,
  opts?: QueryOptions,
): Promise<Profile | null> {
  return readOnly(
    db,
    async () => {
      let found: Profile | null;
      if (key === "personId") found = await personProfile(db, id, today, ready);
      else if (key === "orgId") found = await companyProfile(db, id, today, ready);
      else {
        const m = (await db.query("SELECT person_id, org_id FROM members WHERE id = $1", [id])).rows[0];
        if (!m) return null;
        found = m.person_id ? await personProfile(db, m.person_id, today, ready) : await companyProfile(db, m.org_id, today, ready);
      }
      return found;
    },
    opts,
  );
}

// --- profiles in bulk ---------------------------------------------------------------------------

/** How many contact pages one call of listProfilePages may read. */
export const PAGES_MAX = 20;

/**
 * The contact pages of the pipeline's members, a few at a time in id order, each exactly what
 * getProfile answers for that member. The app reads them in the background and keeps them, so a
 * contact opens at once. `after` is the last member id of the call before; `next` is the value to
 * pass in the following call, null when there are no more. `groups` keeps only members of those
 * contact groups; leave it out below schema version 3, where the groups do not exist.
 */
export async function listProfilePages(
  db: ClientBase,
  today: string,
  opts: { after?: string | null; limit?: number; groups?: ContactGroup[] },
): Promise<{ pages: Profile[]; next: string | null }> {
  const after = opts.after ?? null;
  if (after !== null && !UUID_RE.test(after)) return { pages: [], next: null };
  const wanted = opts.limit;
  const limit = Math.min(PAGES_MAX, Math.max(1, typeof wanted === "number" && Number.isFinite(wanted) ? Math.trunc(wanted) : 10));
  // Before the read-only transaction: the check may have to ask the database.
  const ready = await groupsReady(db);
  const groups = ready ? opts.groups : undefined;
  return readOnly(db, async () => {
    const found = await db.query(
      `SELECT id, person_id, org_id FROM members
        WHERE ($1::uuid IS NULL OR id > $1::uuid)${groups ? " AND contact_group = ANY($3::text[])" : ""}
        ORDER BY id LIMIT $2::int`,
      [after, limit + 1, ...(groups ? [groups] : [])],
    );
    const rows = found.rows.slice(0, limit);
    const pages: Profile[] = [];
    for (const m of rows) {
      const profile = m.person_id ? await personProfile(db, m.person_id, today, ready) : await companyProfile(db, m.org_id, today, ready);
      if (!profile) continue;
      if (profile.member && ready) profile.moveUp = await moveUpFor(db, profile.member.memberId);
      pages.push(profile);
    }
    return { pages, next: found.rows.length > limit ? (rows[rows.length - 1].id as string) : null };
  });
}
