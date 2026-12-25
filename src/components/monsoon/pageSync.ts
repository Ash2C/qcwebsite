// Fills pageStore in the background: reads a CRM's contact pages a few at a time and keeps them, so
// a contact opens at once even the first time. A CRM is read through once a day at most; a read
// that was cut short (the app closed, the signal went) carries on from where it stopped next time.
import type { Profile } from "@/lib/monsoon/contacts";
import { keepPages, pagesSupported } from "./pageStore";

const KEY = "monsoon.kept.sync.v1";
/** A CRM read through this recently is not read again. */
export const RESYNC_MS = 24 * 60 * 60_000;
const BATCH = 10;
const PAUSE_MS = 300;

type Mark = { doneAt?: number; next?: string | null };
type Marks = Record<string, Mark>;

export type PagesReply = { status: number; body: unknown };
export type PagesLoader = (estate: string, after: string | null, limit: number) => Promise<PagesReply>;

function readMarks(): Marks {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Marks) : {};
  } catch {
    return {};
  }
}

function mark(estate: string, value: Mark): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readMarks(), [estate]: value }));
  } catch {
    // Not remembered: the CRM is simply read through again next time.
  }
}

export function clearSyncMarks(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored
  }
}

const isPages = (body: unknown): body is { pages: Profile[]; next: string | null } =>
  typeof body === "object" &&
  body !== null &&
  Array.isArray((body as { pages?: unknown }).pages) &&
  ((body as { next?: unknown }).next === null || typeof (body as { next?: unknown }).next === "string");

/**
 * Reads the CRM's contact pages into pageStore unless that was done in the last day. Stops quietly
 * on any failure or sign-out (the next opening carries on), and when `stopped` says so. Resolves to
 * how many pages it kept.
 */
export async function syncPages(
  estate: string,
  load: PagesLoader,
  stopped: () => boolean,
  opts?: { now?: () => number; pause?: (ms: number) => Promise<void> },
): Promise<number> {
  if (!pagesSupported()) return 0;
  const now = opts?.now ?? Date.now;
  const pause = opts?.pause ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const at = readMarks()[estate];
  if (at?.doneAt !== undefined && now() - at.doneAt < RESYNC_MS) return 0;
  let after = typeof at?.next === "string" ? at.next : null;
  let kept = 0;
  while (!stopped()) {
    let reply: PagesReply;
    try {
      reply = await load(estate, after, BATCH);
    } catch {
      return kept;
    }
    if (stopped() || reply.status !== 200 || !isPages(reply.body)) return kept;
    await keepPages(estate, reply.body.pages);
    kept += reply.body.pages.length;
    after = reply.body.next;
    if (after === null) {
      mark(estate, { doneAt: now() });
      return kept;
    }
    mark(estate, { next: after });
    await pause(PAUSE_MS);
  }
  return kept;
}
