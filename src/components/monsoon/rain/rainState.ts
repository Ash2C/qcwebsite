// The state of "Make it Rain" as a pure reducer: what was directed, how far each row is, and its result.
// Replies can arrive after the user moved on, so every action says which phases it counts in.
import type { SignedProposal } from "@/lib/monsoon/ask/proposal";
import type { SentVia } from "../sendLinks";
import { AT_ONCE, MAX_PER_PRESS, type RainPlan, type Reach, type Sealed } from "@/lib/monsoon/rain/types";

export type DriveMaterial = { kind: "drive"; id: string; name: string; modifiedTime: string; url: string };
export type Material = { kind: "link"; url: string } | { kind: "upload"; file: File } | DriveMaterial;

/** What the research step found about one person: the to-do can get another contact under the same title. */
export type RainResearch = { personId: string; summary: string; signed: SignedProposal | null };

/** An approved message as it left Monsoon, for the user to send: its final words, and where its Gmail draft is. */
export type Handed = { via: "gmail" | SentVia; subject: string | null; body: string; link: string | null };

/** One change of a result as it is offered and applied, one after another. */
export type OfferedChange = { signed: SignedProposal; label: string; ticked: boolean; done: boolean; message: string | null;
  /** "open": no answer says whether it was made. "refused": then tried again and refused, so the first try may still have made it. */
  doubt: "open" | "refused" | null;
};

/**
 * What may have been saved although the page never heard so: the words that went to Gmail, or a result's
 * changes with what is known of each. Noted before the request, so it is still there when the page is dropped.
 */
export type Trying = { kind: "draft"; subject: string | null; body: string } | { kind: "changes"; items: OfferedChange[] };

/** Whom a to-do is about: its contact in the pipeline, and the person, null for a company. */
export type Whom = { memberId: string | null; personId: string | null };
/** What the list says of a to-do. */
export type Listed = { id: string; title: string } & Whom;

export type RowPhase = "idle" | "skipped" | "queued" | "working" | "ready" | "failed" | "to_send" | "closed";

export type RainRow = {
  todoId: string;
  title: string;
  plan: RainPlan | null;
  direction: string | null; // null: not selected
  material: Material | null;
  phase: RowPhase;
  sealed: Sealed | null;
  reach: Reach | null;
  research: RainResearch | null;
  change: string | null; // the words of a Change, until its new result is in
  problem: string | null;
  handed: Handed | null; // null until its message is approved
  own: boolean; // directed by itself, not through its group
  turn: number | null; // its place in the queue, which is not its place on screen
  contact: Whom | null; // as in the list; null: kept before this was, and not known yet
  planned: { at: number; due?: string | null } | null; // when its plan was made, and for which date
  madeAt: number | null; // when its result or research was made
  trying: Trying | null;
};

export type RainState = {
  estate: string;
  personId: string;
  savedAt: number;
  rows: Record<string, RainRow>;
  undo: Record<string, RainRow> | null; // the rows as they were before the last directMany
  stopped: string | null; // why the run stopped, for all rows that wait; only the user starts it again
};

/** Directed through its group: true leaves the members with a direction of their own, "all" covers them too. */
export type GroupMode = boolean | "all";

export type RainAction =
  | { type: "sync"; todos: Listed[] }
  | { type: "plans"; plans: RainPlan[]; at: number; dues: Map<string, string | null> }
  | { type: "direct"; ids: string[]; direction: string; group?: GroupMode }
  | { type: "directMany"; matches: { todoId: string; direction: string }[] }
  | { type: "undoDirect" }
  | { type: "skip"; ids: string[] }
  | { type: "material"; ids: string[]; material: Material | null }
  | { type: "start"; order?: string[] } // order: the ids as they stand on screen
  | { type: "working"; id: string }
  | { type: "research"; id: string; research: RainResearch; at: number }
  | { type: "ready"; id: string; sealed: Sealed; reach: Reach; at: number }
  | { type: "failed"; id: string; problem: string; dropResearch?: boolean } // dropResearch: it cannot be used again
  | { type: "requeue"; id: string } // its work stopped half-way, as the view was closed: it waits again
  | { type: "retry"; id: string }
  | { type: "change"; id: string; words: string }
  | { type: "approved"; id: string; handed: Handed } // a message handed over: to_send
  | { type: "trying"; id: string; trying: Trying | null }
  | { type: "expire"; at: number } // results and research over KEEP_MS old go
  | { type: "stopped"; words: string | null }
  | { type: "applied"; id: string }
  | { type: "sent"; id: string }; // both: closed

/** The problem of a row whose triage has no objectives to judge by; the page asks for them. */
export const NEEDS_OBJECTIVES = "What makes a contact a good fit?";
const ELSEWHERE = "Changed elsewhere.";
/** How long a result is kept, however often the page is used. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const PLAN_MS = 3 * 24 * 60 * 60 * 1000;
const NO_RESULT = { sealed: null, reach: null, research: null, change: null, problem: null, handed: null, turn: null, madeAt: null, trying: null };

const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === Array.prototype;
};

/** Equal by content. A File has no fields to compare, so it equals only itself. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}

// Rows are always rebuilt with fromEntries: assigning rows["__proto__"] would set the prototype instead.
const rowsOf = (rows: RainRow[]): Record<string, RainRow> => Object.fromEntries(rows.map((r) => [r.todoId, r]));

/** Edits the rows with these ids; ids that are not there are ignored. The same state when no row changed. */
function edit(s: RainState, ids: Iterable<string>, change: (row: RainRow) => RainRow): RainState {
  const wanted = new Set(ids);
  let changed = false;
  const rows = Object.values(s.rows).map((row) => {
    if (!wanted.has(row.todoId)) return row;
    const next = change(row);
    if (same(next, row)) return row;
    changed = true;
    return next;
  });
  return changed ? { ...s, rows: rowsOf(rows) } : s;
}

/** Edits one row, only while it is in one of these phases. */
const step = (s: RainState, id: string, phases: RowPhase[], change: (row: RainRow) => Partial<RainRow>): RainState =>
  edit(s, [id], (row) => (phases.includes(row.phase) ? { ...row, ...change(row) } : row));

/** Undo must not reverse what the user did to a row after the top box, nor bring back a row that left. */
function forgetUndo(before: RainState, after: RainState): RainState {
  if (after === before || after.undo === null) return after;
  const left = Object.values(after.undo).filter(
    ({ todoId: id }) => Object.hasOwn(after.rows, id) && Object.hasOwn(before.rows, id) && after.rows[id] === before.rows[id],
  );
  return { ...after, undo: left.length > 0 ? rowsOf(left) : null };
}

const outOfRun = (row: RainRow) => row.phase === "idle" || row.phase === "skipped" || row.phase === "failed";
const isSelected = (row: RainRow) => row.phase === "idle" && row.direction !== null;
/** An upload is held only while it can still be needed; a link costs nothing to keep. */
const withoutUpload = (m: Material | null) => (m?.kind === "upload" ? null : m);

const closed = (row: RainRow): RainRow => ({ ...row, phase: "closed", material: withoutUpload(row.material), trying: null });
const isMessage = (row: RainRow) => row.sealed?.result.kind === "message";

/** Closed rows end with their run: a to-do still open can be directed again, and old text is not kept. */
function withoutClosed(s: RainState): RainState {
  const rows = Object.values(s.rows);
  const open = rows.filter((row) => row.phase !== "closed");
  return open.length === rows.length ? s : { ...s, rows: rowsOf(open) };
}

/** Directed afresh: an old result or change belonged to the old direction; research is about the contact. Blank deselects. */
function directed(row: RainRow, words: string, own: boolean): RainRow {
  if (!outOfRun(row)) return row;
  const direction = words.trim() || null;
  return { ...row, ...NO_RESULT, research: row.research, madeAt: row.research && row.madeAt, phase: "idle", direction, own: own && direction !== null };
}

const newRow = (todoId: string, title: string, contact: Whom | null): RainRow => ({
  todoId, title, plan: null, direction: null, material: null, phase: "idle", ...NO_RESULT, own: false, contact, planned: null,
});

/** Whether a result was made for this contact. The list does not name a company's only person, whom the result may be to. */
const isFor = (r: Sealed, { memberId, personId }: Whom) => (r.memberId ?? null) === memberId && (personId === null || (r.personId ?? null) === personId);

/** The row against the fresh list, where `todo` is undefined when it is gone; null removes it. */
function synced(row: RainRow, todo: Listed | undefined): RainRow | null {
  if (row.phase === "closed") return row;
  if (todo === undefined) {
    return row.phase === "idle" || row.phase === "skipped" ? null : { ...closed(row), problem: ELSEWHERE };
  }
  const { title } = todo;
  const contact: Whom = { memberId: todo.memberId, personId: todo.personId };
  const sameContact = row.contact ? same(row.contact, contact) : row.sealed === null || isFor(row.sealed, contact);
  if (row.title === title && sameContact) return row.contact ? row : { ...row, contact };
  // A message already handed over is still waiting to be sent, whatever the to-do is called now, and whoever it is about.
  return row.phase === "to_send" ? { ...row, title, contact } : newRow(row.todoId, title, contact);
}

function sync(s: RainState, todos: Listed[]): RainState {
  const listed = new Map(todos.map((t) => [t.id, t]));
  const before = Object.values(s.rows);
  const kept = before.map((row) => synced(row, listed.get(row.todoId)));
  const added = [...listed.values()].filter((t) => !Object.hasOwn(s.rows, t.id)).map((t) => newRow(t.id, t.title, { memberId: t.memberId, personId: t.personId }));
  if (added.length === 0 && kept.every((row, i) => row === before[i])) return s;
  return { ...s, rows: rowsOf([...kept.filter((row) => row !== null), ...added]) };
}

function directMany(s: RainState, matches: { todoId: string; direction: string }[]): RainState {
  const words = new Map(matches.map((m) => [m.todoId, m.direction]));
  const next = edit(s, words.keys(), (row) => directed(row, words.get(row.todoId) ?? "", true));
  if (next === s) return s;
  // Without the material, which undo leaves alone: a dropped upload must not live on here.
  const changed = Object.values(s.rows).filter((row) => next.rows[row.todoId] !== row);
  return { ...next, undo: rowsOf(changed.map((row) => ({ ...row, material: null }))) };
}

function undoDirect(s: RainState): RainState {
  const { undo } = s;
  if (undo === null) return s;
  const restored = edit(s, Object.keys(undo), (row) => {
    if (!outOfRun(row)) return row;
    const old = undo[row.todoId];
    // Plan, material and research are not the top box's doing, so they stay as they are now.
    const material = old.phase === "skipped" ? withoutUpload(row.material) : row.material;
    return { ...old, title: row.title, plan: row.plan, planned: row.planned, research: row.research, madeAt: row.madeAt ?? old.madeAt, contact: row.contact, material };
  });
  return { ...restored, undo: null };
}

/** Whether the row can take this material; `alone` when the action names only this row. */
function takes(row: RainRow, material: Material | null, alone: boolean): boolean {
  if (row.phase === "idle" || row.phase === "failed") return true;
  // A ready result was written with its link in the text, so only a file can still come or go.
  return row.phase === "ready" && alone && row.material?.kind !== "link" && material?.kind !== "link";
}

function start(before: RainState, order: string[]): RainState {
  const s = withoutClosed(before);
  const place = new Map(order.map((id, i) => [id, i]));
  const at = (id: string) => place.get(id) ?? order.length;
  const ids = selectedIds(s).sort((a, b) => at(a) - at(b)).slice(0, MAX_PER_PRESS);
  if (ids.length === 0) return s;
  // After those of an earlier press.
  const last = Math.max(0, ...Object.values(s.rows).map((row) => row.turn ?? 0));
  const turns = new Map(ids.map((id, i) => [id, last + 1 + i]));
  return { ...edit(s, ids, (row) => ({ ...row, phase: "queued", problem: null, turn: turns.get(row.todoId) ?? null })), undo: null };
}

/** Neither directed nor in the run: its plan is still only a suggestion. */
const isOpen = (row: RainRow) => row.phase === "skipped" || (row.phase === "idle" && row.direction === null);

/** Whether to ask for a plan: there is none and one is of use, or the one shown was made for another date or long ago. */
export function needsPlan(row: RainRow, due: string | null, now: number): boolean {
  if (row.plan === null) return outOfRun(row) || row.phase === "queued";
  if (!isOpen(row) || row.planned === null) return false;
  return now - row.planned.at > PLAN_MS || (row.planned.due !== undefined && row.planned.due !== due);
}

/** Never too old: it is in the run, waits to be sent, or may have been saved without the user knowing. */
export const outlasts = (row: RainRow) => row.phase === "queued" || row.phase === "working" || row.phase === "to_send" || !!row.trying;

/** Without its result or research when that is too old. */
function expired(row: RainRow, now: number): RainRow {
  if (row.madeAt === null || now - row.madeAt <= KEEP_MS || outlasts(row) || row.phase === "closed") return row;
  if (row.sealed) return { ...newRow(row.todoId, row.title, row.contact), plan: row.plan, planned: row.planned };
  return { ...row, research: null, madeAt: null };
}

export function rainReducer(s: RainState, a: RainAction): RainState {
  switch (a.type) {
    case "sync":
      return forgetUndo(s, sync(s, a.todos));
    case "plans": {
      const plans = new Map(a.plans.map((p) => [p.todoId, p]));
      return edit(s, plans.keys(), (row) =>
        row.plan === null || isOpen(row)
          ? { ...row, plan: plans.get(row.todoId) ?? row.plan, planned: { at: a.at, due: a.dues.get(row.todoId) ?? null } }
          : row,
      );
    }
    case "direct": {
      const { group = false } = a;
      // A member the user directed or skipped by itself is not the group's to change.
      const apart = (row: RainRow) => row.phase === "skipped" || (group !== "all" && row.own && row.direction !== null);
      return forgetUndo(s, edit(s, a.ids, (row) => (group && apart(row) ? row : directed(row, a.direction, !group))));
    }
    case "directMany":
      return directMany(s, a.matches);
    case "undoDirect":
      return undoDirect(s);
    case "skip":
      return forgetUndo(s, edit(s, a.ids, (row) =>
        row.phase === "to_send" || row.phase === "closed"
          ? row
          : { ...row, ...NO_RESULT, phase: "skipped", direction: null, own: false, material: withoutUpload(row.material) },
      ));
    case "material": {
      const alone = new Set(a.ids).size === 1;
      return edit(s, a.ids, (row) => (takes(row, a.material, alone) ? { ...row, material: a.material } : row));
    }
    case "start":
      return start(s, a.order ?? []);
    case "working":
      return step(s, a.id, ["queued"], () => ({ phase: "working" }));
    case "research":
      return step(s, a.id, ["working"], () => ({ research: a.research, madeAt: a.at }));
    case "ready":
      // The server read the to-do itself: under another title, or for another contact, it is no longer what the user directed.
      return step(s, a.id, ["working"], (row) =>
        a.sealed.todoId === row.todoId && a.sealed.title === row.title && (row.contact === null || isFor(a.sealed, row.contact))
          ? { phase: "ready", sealed: a.sealed, reach: a.reach, change: null, problem: null, madeAt: a.at, trying: null }
          : {},
      );
    case "failed":
      return step(s, a.id, ["working"], () => ({ phase: "failed", problem: a.problem, ...(a.dropResearch ? { research: null } : {}) }));
    case "requeue":
      return step(s, a.id, ["working"], () => ({ phase: "queued" }));
    case "retry":
      return step(s, a.id, ["failed"], () => ({ phase: "queued", problem: null }));
    case "change": {
      const change = a.words.trim();
      if (change === "") return s;
      // The result and research stay: the next request sends them back to be improved on.
      return step(s, a.id, ["ready", "failed"], (row) => (row.sealed ? { phase: "queued", change, problem: null, trying: null } : {}));
    }
    case "approved":
      return step(s, a.id, ["ready"], (row) => (isMessage(row) ? { phase: "to_send", handed: a.handed, material: withoutUpload(row.material), trying: null } : {}));
    case "trying":
      return step(s, a.id, ["ready"], () => ({ trying: a.trying }));
    case "expire":
      return forgetUndo(s, edit(s, Object.keys(s.rows), (row) => expired(row, a.at)));
    case "stopped":
      return a.words === s.stopped ? s : { ...s, stopped: a.words };
    case "applied":
      return step(s, a.id, ["ready"], (row) => (isMessage(row) ? {} : closed(row)));
    case "sent":
      return step(s, a.id, ["to_send"], () => ({ phase: "closed" }));
  }
}

const idsWhere = (s: RainState, test: (row: RainRow) => boolean) =>
  Object.values(s.rows).filter(test).map((row) => row.todoId);

/** What the next press would work on, in row order. */
export const selectedIds = (s: RainState): string[] => idsWhere(s, isSelected);

/** The rows to start now, so that no more than AT_ONCE are being worked on. */
export function nextQueued(s: RainState): string[] {
  const free = AT_ONCE - idsWhere(s, (row) => row.phase === "working").length;
  const turn = (row: RainRow) => row.turn ?? 0;
  const queued = Object.values(s.rows).filter((row) => row.phase === "queued").sort((a, b) => turn(a) - turn(b));
  return queued.slice(0, Math.max(free, 0)).map((row) => row.todoId);
}

/** After the page was left, no reply is coming for a row that was being worked on: it waits again. Closed rows go. */
export const resume = (s: RainState): RainState =>
  edit(withoutClosed(s), Object.keys(s.rows), (row) => (row.phase === "working" ? { ...row, phase: "queued" } : row));
