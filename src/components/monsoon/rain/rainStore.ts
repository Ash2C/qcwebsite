// Keeps the state of "Make it Rain" in this browser's database, per person and CRM, for 7 days (see outlasts for what stays longer): it holds
// uploads, which localStorage cannot. It is not part of clearKept(), so a run outlives an expired session;
// loading, and every sign-in, instead delete whatever is another person's or too old.
import { KEEP_MS, outlasts, type Handed, type OfferedChange, type RainRow, type RainState, type RowPhase, type Trying } from "./rainState";

const DB_NAME = "monsoon-rain";
const STORE = "runs";
/** Raise it when the shape of RainState changes: a state of any other version is dropped, not guessed at. */
const VERSION = 1;

const PHASES: Record<RowPhase, true> = {
  idle: true, skipped: true, queued: true, working: true, ready: true, failed: true, to_send: true, closed: true,
};

const VIAS: Record<Handed["via"], true> = { gmail: true, email: true, whatsapp: true, linkedin: true, share: true };

/** Encoded, so a "|" inside an id cannot make two people or CRMs share a key. */
const keyOf = (personId: string, estate: string) => `${encodeURIComponent(personId)}|${encodeURIComponent(estate)}`;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";
const orNull = (v: unknown, test: (v: unknown) => boolean) => v === null || test(v);
/** For what rows kept by an earlier version do not have. */
const orNone = (v: unknown, test: (v: unknown) => boolean) => v === undefined || orNull(v, test);

function isMaterial(v: unknown): boolean {
  if (!isObj(v)) return false;
  if (v.kind === "link") return isText(v.url);
  if (v.kind === "upload") return v.file instanceof File;
  return v.kind === "drive" && [v.id, v.name, v.modifiedTime, v.url].every(isText);
}

const isHanded = (v: unknown): v is Handed =>
  isObj(v) && isText(v.via) && Object.hasOwn(VIAS, v.via) && isText(v.body) && orNull(v.subject, isText) && orNull(v.link, isText);

const isOffered = (v: unknown): v is OfferedChange =>
  isObj(v) && isText(v.label) && typeof v.ticked === "boolean" && typeof v.done === "boolean" && orNull(v.message, isText) &&
  [null, "open", "refused"].includes(v.doubt as null) && isObj(v.signed) && isText(v.signed.signature) && isObj(v.signed.proposal) && isText(v.signed.proposal.kind);

const isTrying = (v: unknown): v is Trying =>
  isObj(v) && ((v.kind === "draft" && orNull(v.subject, isText) && isText(v.body)) || (v.kind === "changes" && Array.isArray(v.items) && v.items.every(isOffered)));

function isRow(v: unknown): v is RainRow {
  return (
    isObj(v) &&
    isText(v.todoId) &&
    isText(v.title) &&
    isText(v.phase) &&
    Object.hasOwn(PHASES, v.phase) &&
    typeof v.own === "boolean" &&
    orNull(v.turn, Number.isFinite) &&
    [v.direction, v.change, v.problem].every((t) => orNull(t, isText)) &&
    orNull(v.plan, (p) => isObj(p) && isText(p.todoId) && isText(p.kind) && isText(p.plan)) &&
    orNull(v.material, isMaterial) &&
    orNull(v.sealed, (r) => isObj(r) && isText(r.todoId) && isText(r.title) && isObj(r.result) && isText(r.result.kind)) &&
    orNull(v.reach, isObj) &&
    orNull(v.research, (r) => isObj(r) && isText(r.personId) && isText(r.summary) && orNull(r.signed, isObj)) &&
    orNull(v.handed, isHanded) &&
    orNone(v.contact, (c) => isObj(c) && orNull(c.memberId, isText) && orNull(c.personId, isText)) &&
    orNone(v.planned, (p) => isObj(p) && Number.isFinite(p.at) && orNone(p.due, isText)) &&
    orNone(v.madeAt, Number.isFinite) &&
    orNone(v.trying, isTrying)
  );
}

const areRows = (v: unknown) => isObj(v) && Object.entries(v).every(([id, row]) => isRow(row) && row.todoId === id);

type Kept = { version: typeof VERSION; state: RainState };

/** Checked before the page relies on it: anything in this browser could have been written by other code. */
const isRain = (v: unknown): v is RainState =>
  isObj(v) && isText(v.estate) && isText(v.personId) && Number.isFinite(v.savedAt) && areRows(v.rows) && orNull(v.undo, areRows) && orNone(v.stopped, isText);

const isKept = (v: unknown): v is Kept => isObj(v) && v.version === VERSION && isRain(v.state);

/** With all fields. What was kept without a time of its own is as old as the last time all was kept. */
function complete(s: RainState): RainState {
  const rows = (all: Record<string, RainRow>) =>
    Object.fromEntries(
      Object.entries(all).map(([id, row]) => {
        const planned = row.planned ?? (row.plan && { at: s.savedAt });
        const madeAt = row.madeAt ?? (row.sealed || row.research ? s.savedAt : null);
        return [id, { ...row, planned, madeAt, contact: row.contact ?? null, trying: row.trying ?? null }];
      }),
    );
  return { ...s, rows: rows(s.rows), undo: s.undo && rows(s.undo), stopped: s.stopped ?? null };
}

/** What stays of a state nobody used for too long; null when that is nothing. */
function remains(s: RainState): RainState | null {
  const rows = Object.fromEntries(Object.entries(s.rows).filter(([, row]) => outlasts(row)));
  return Object.keys(rows).length > 0 ? { ...s, rows, undo: null } : null;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => void req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Runs `work` in one transaction and resolves when it has completed; the database is closed after. */
async function within(work: (store: IDBObjectStore) => void): Promise<void> {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error); // also how a full disk is reported
      work(tx.objectStore(STORE));
    });
  } finally {
    db.close();
  }
}

/** Deletes every state that is unreadable or not this person's, and what is too old of theirs, and gives the one kept under `wanted`. Never throws. */
async function sweep(personId: string, wanted: string | null): Promise<RainState | null> {
  try {
    const oldest = Date.now() - KEEP_MS;
    let found: RainState | null = null;
    await within((store) => {
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const value: unknown = cursor.value;
        const own = isKept(value) && value.state.personId === personId && cursor.key === keyOf(personId, value.state.estate) ? value.state : null;
        const state = own && own.savedAt < oldest ? remains(own) : own;
        if (!state) cursor.delete();
        else if (state !== own) cursor.update({ version: VERSION, state } satisfies Kept);
        if (state && cursor.key === wanted) found = state;
        cursor.continue();
      };
    });
    return found && complete(found);
  } catch {
    return null;
  }
}

/** This person's state for this CRM, or null; sweeps as well. */
export const loadRain = (personId: string, estate: string): Promise<RainState | null> => {
  let wanted: string;
  try {
    wanted = keyOf(personId, estate);
  } catch {
    return Promise.resolve(null); // an id that is not valid text
  }
  return sweep(personId, wanted);
};

/** For when a person has signed in: what others left in this browser goes, also if they never open the page. */
export async function sweepRain(personId: string): Promise<void> {
  await sweep(personId, null);
}

/** Keeps the state, stamped with the time. Never throws. */
export async function keepRain(s: RainState): Promise<void> {
  try {
    const kept: Kept = { version: VERSION, state: { ...s, savedAt: Date.now() } };
    await within((store) => void store.put(kept, keyOf(s.personId, s.estate)));
  } catch {
    // Private mode or no room: the page works on, and only forgets when it is closed.
  }
}
