import type { ClientBase } from "pg";
import type { ContactGroup } from "../group-names";
import { threadUrl, type GmailMessage } from "./client";
import { isInternal, parseAddresses } from "./mail";
import { GMAIL_OWNER_KEY, type GmailMailbox } from "./owner";

// Decides which mail counts, finds the CRM contacts it involves, and writes one guarded
// `email` touch per contact. Matching uses the From/To/Cc headers only, never the body.

export type Classified = { direction: "in" | "out"; external: string[] } | null;

// Never engagement: unsent drafts, spam and trash.
const SKIP_LABELS = ["DRAFT", "SPAM", "TRASH"];

/**
 * Direction comes from Gmail's labels, never the From header (which anyone can forge):
 * "out" only when Gmail labelled it SENT. Mail claiming to be from the mailbox without SENT is skipped.
 */
export function classify(m: GmailMessage, mailbox: GmailMailbox): Classified {
  if (m.labelIds.some((l) => SKIP_LABELS.includes(l))) return null;
  const mine = mailbox.address.trim().toLowerCase();
  const from = parseAddresses(m.headers.from);
  const all = [...from, ...parseAddresses(m.headers.to), ...parseAddresses(m.headers.cc)];
  if (!all.includes(mine)) return null;
  const sent = m.labelIds.includes("SENT");
  if (!sent && from.includes(mine)) return null; // spoofed: claims to be from the mailbox, Gmail did not send it
  const external = all.filter(
    (a, i) => a !== mine && !isInternal(a, mailbox.internalDomains) && all.indexOf(a) === i,
  );
  if (external.length === 0) return null;
  return { direction: sent ? "out" : "in", external };
}

const MAX_SUMMARY = 500;
// One line, with marker look-alikes defused: the only "[gm:" in a summary is the real trailing one.
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ").replace(/\[gm:/gi, "(gm:").trim();

export function touchSummary(a: {
  /** The mailbox address, so the link opens that account in a browser signed in to several. */
  mailbox: string;
  direction: "in" | "out";
  subject: string;
  line: string | null;
  threadId: string;
  messageId: string;
}): string {
  const prefix = `Email ${a.direction}: `;
  const suffix = ` (gmail:${threadUrl(a.mailbox, a.threadId)}) [gm:${a.messageId}]`;
  const subject = oneLine(a.subject) || "(no subject)";
  const line = a.line ? oneLine(a.line) : "";
  const body = line ? `${subject} - ${line}` : subject;
  const room = Math.max(0, MAX_SUMMARY - prefix.length - suffix.length);
  let cut = body.slice(0, room);
  // Never leave half of a surrogate pair at the cut.
  if (cut.length < body.length && /[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  return prefix + cut + suffix;
}

export type LogTarget = { memberId: string; personEmail: string };

/**
 * People whose email matches (lowercased, exact): their own member row, else their org's, else none.
 * With `groups`, only members in one of those contact groups count (schema v3+); without it, all do.
 */
export async function findTargets(db: ClientBase, emails: string[], groups?: ContactGroup[]): Promise<LogTarget[]> {
  const wanted = [...new Set(emails.map((e) => e.trim().toLowerCase()))];
  if (wanted.length === 0) return [];
  // The member is chosen first, as before; the group then decides whether that member is logged.
  const r = await db.query<{ member_id: string | null; email: string }>(
    `SELECT t.member_id, t.email FROM (SELECT p.id AS pid, COALESCE(
              (SELECT m.id FROM members m WHERE m.person_id = p.id ORDER BY m.created_at, m.id LIMIT 1),
              (SELECT m.id FROM members m WHERE p.org_id IS NOT NULL AND m.org_id = p.org_id AND m.person_id IS NULL
                ORDER BY m.created_at, m.id LIMIT 1)
            ) AS member_id,
            lower(p.email) AS email
       FROM people p
      WHERE lower(p.email) = ANY($1::text[])
      ) t${groups ? " JOIN members g ON g.id = t.member_id AND g.contact_group = ANY($2::text[])" : ""}
      ORDER BY t.email, t.pid`,
    groups ? [wanted, groups] : [wanted],
  );
  const seen = new Set<string>();
  const out: LogTarget[] = [];
  for (const row of r.rows) {
    if (!row.member_id || seen.has(row.member_id)) continue;
    seen.add(row.member_id);
    out.push({ memberId: row.member_id, personEmail: row.email });
  }
  return out;
}

/** Which of these members already have this message's touch, so a rerun skips them before any summary call. */
export async function loggedMembers(db: ClientBase, memberIds: string[], messageId: string): Promise<Set<string>> {
  if (memberIds.length === 0) return new Set();
  const r = await db.query<{ member_id: string }>(
    `SELECT DISTINCT member_id FROM touches
      WHERE member_id = ANY($1::uuid[]) AND position('[gm:' || $2::text || ']' in summary) > 0`,
    [memberIds, messageId],
  );
  return new Set(r.rows.map((row) => row.member_id));
}

/**
 * One guarded insert. True when a row was written; false when this email is already logged.
 * `backfill` (mail from before the link was connected) also skips a member that already has a
 * hand-logged `email` touch on the same UTC day; Gmail's own touches do not count for that.
 */
export async function writeTouch(
  db: ClientBase,
  t: LogTarget,
  a: { at: Date; direction: "in" | "out"; summary: string; messageId: string; backfill: boolean },
): Promise<boolean> {
  const r = await db.query(
    `INSERT INTO touches (member_id, at, kind, by_whom, summary)
     SELECT $1::uuid, $2::timestamptz, 'email',
            CASE WHEN $3::text = 'out' THEN (SELECT key FROM owners WHERE key = $4::text) ELSE NULL END,
            $5::text
      WHERE NOT EXISTS (
              SELECT 1 FROM touches x
               WHERE x.member_id = $1::uuid
                 AND position('[gm:' || $6::text || ']' in x.summary) > 0)
        AND NOT ($7::boolean AND EXISTS (
              SELECT 1 FROM touches y
               WHERE y.member_id = $1::uuid AND y.kind = 'email'
                 AND position('[gm:' in y.summary) = 0
                 AND (y.at AT TIME ZONE 'UTC')::date = ($2::timestamptz AT TIME ZONE 'UTC')::date))`,
    [t.memberId, a.at, a.direction, GMAIL_OWNER_KEY, a.summary, a.messageId, a.backfill],
  );
  return (r.rowCount ?? 0) > 0;
}
