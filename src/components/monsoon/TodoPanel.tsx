"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ContactTarget } from "./ContactsPanel";
import MonsoonLoader from "./MonsoonLoader";
import NudgeList from "./NudgeList";
import RainView from "./rain/RainView";
import TickSheet from "./TickSheet";
import TodoCard from "./TodoCard";
import TodoForm from "./TodoForm";
import TodoMonsoon, { type TodoGroup } from "./TodoMonsoon";
import TodoRowView from "./TodoRowView";
import UndoBar, { useUndo } from "./UndoBar";
import { useAskPage, usePageWrite } from "./askPage";
import { loadTodos, type EstateInfo, type Nudge, type Nudges, type Todo, type TodoContact, type TodoTarget, type TodosReply } from "./api";
import { card, secondaryButton } from "./styles";
import { bucketOf, localToday, shortDate, type TodoBucket } from "./todoDates";
import { useTodoActions } from "./useTodoActions";
import { GONE, SAVE_FAILED, contactTarget, succeeded, writeFailure, writeTodo } from "./todoWrites";

/** Which form is open: held here so it survives a tab switch. An add can start with a contact filled in. */
type FormState = { kind: "add"; contact?: { target: TodoTarget; name: string } } | { kind: "edit"; id: string };

/**
 * What the To do tab shows. It lives in MonsoonApp so it survives tab switches. `estate` is the CRM it
 * was read from; `ready` is null until the first reply and false for a CRM not yet set up for to-dos.
 */
export type TodosState = {
  estate: string | null;
  ready: boolean | null;
  open: Todo[];
  done: Todo[];
  nudges?: Nudges;
  form: FormState | null;
  /** When the list was last read (ms), by the tab or by MonsoonApp's background read. */
  loadedAt?: number;
  /** The To do view (dots by due date) or the list; absent for the view. */
  view?: "list" | "monsoon";
  /** The to-do open as a card on the To do view. */
  card?: string | null;
  /** "Make it Rain" is open in place of the list. */
  rain?: boolean;
};
export const EMPTY_TODOS: TodosState = { estate: null, ready: null, open: [], done: [], form: null };

/** A list read this recently shows at full strength while the tab reads it again on opening. */
export const FRESH_MS = 60_000;

/** The state after a successful read: shared by the tab's own read and MonsoonApp's background read. */
export function afterRead(s: TodosState, body: TodosReply, now: number): Partial<TodosState> {
  if (!body.ready) return { ready: false, open: [], done: [], nudges: undefined, form: null, loadedAt: now };
  return {
    ready: true,
    open: body.open,
    done: body.done,
    nudges: body.nudges,
    // An open edit view of a to-do that is gone from the list closes.
    form: s.form?.kind === "edit" && !body.open.some((t) => t.id === (s.form as { id: string }).id) ? null : s.form,
    loadedAt: now,
  };
}

const NOT_READY = "To do is being set up for this CRM.";
const EMPTY = "Nothing to do yet. Add your first to-do.";
const LOAD_FAILED = "Could not load to-dos. Check signal.";

const GROUPS: { bucket: TodoBucket; heading: string }[] = [
  { bucket: "overdue", heading: "Overdue" },
  { bucket: "today", heading: "Today" },
  { bucket: "week", heading: "This week" },
  { bucket: "later", heading: "Later" },
  { bucket: "undated", heading: "No date" },
];

// A row an Ask answer pointed at (desktop layout).
const HIGHLIGHT = "bg-ms-blue/10 shadow-[inset_4px_0_0_theme(colors.ms-blue)] dark:bg-ms-marigold/10 dark:shadow-[inset_4px_0_0_theme(colors.ms-marigold)]";

const byDue = (a: Todo, b: Todo) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "");

const isHigh = (t: Todo) => t.contact?.priority === "high";
/** The order of the dots and of the cards: by day, a high-priority contact's first within a day. */
const byDueThenHigh = (a: Todo, b: Todo) => byDue(a, b) || Number(isHigh(b)) - Number(isHigh(a)) || a.title.localeCompare(b.title);

/** The open to-dos as the To do view shows them: every stretch of time, in order, empty or not. */
export function grouped(open: Todo[], today: string): TodoGroup[] {
  return GROUPS.map(({ bucket, heading }) => ({
    bucket,
    heading,
    todos: open.filter((t) => bucketOf(t.dueDate, today) === bucket).sort(byDueThenHigh),
  }));
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** How many to-dos were ticked off in the last 7 days (dropped ones do not count). */
export function doneThisWeek(done: Todo[], now: number = Date.now()): number {
  return done.filter((t) => t.status === "done" && t.closedAt && now - Date.parse(t.closedAt) < WEEK_MS).length;
}

/** A contact's profile target for a row: the person, else the company, else its pipeline entry. */
function targetOf(todo: Todo): ContactTarget | null {
  const c = todo.contact;
  if (!c) return null;
  if (c.personId) return { personId: c.personId };
  if (c.orgId) return { orgId: c.orgId };
  return { memberId: c.memberId };
}

/** The nudge lists without a contact's no-next-step row (the contact now has a to-do). */
function withoutNoNextStep(nudges: Nudges | undefined, memberId: string | undefined): Nudges | undefined {
  if (!nudges || !memberId) return nudges;
  const rows = nudges.noNextStep.filter((n) => n.contact.memberId !== memberId);
  const gone = nudges.noNextStep.length - rows.length;
  return gone === 0 ? nudges : { ...nudges, noNextStep: rows, noNextStepTotal: Math.max(0, nudges.noNextStepTotal - gone) };
}

/** Shows itself when it appears below what is on screen. */
function InView({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.scrollIntoView?.({ block: "nearest" }), []);
  return (
    <div ref={ref} className="scroll-mb-4">
      {children}
    </div>
  );
}

export default function TodoPanel({
  estate,
  personId = null,
  state,
  onState,
  onUnauthorized,
  onOpenContact,
  onPrepare,
  reloadSignal,
  focus,
  inline = false,
  onAsk,
}: {
  estate: EstateInfo;
  /** Who is signed in; "Make it Rain" is offered only once it is known. */
  personId?: string | null;
  state: TodosState;
  onState(next: TodosState): void;
  /** A 401 from the server: back to sign-in. */
  onUnauthorized(): void;
  onOpenContact(target: ContactTarget): void;
  onPrepare(todo: Todo): void;
  /** A change to this number reads the list again (a change confirmed in Ask). */
  reloadSignal?: number;
  /**
   * Desktop layout: what an Ask answer pointed at. The rows in `ids` are highlighted, and each new
   * `nonce` scrolls the first of them (else the bucket) into view. The phone never passes it.
   */
  focus?: { bucket: TodoBucket | null; ids: string[]; nonce: number };
  /** Desktop layout: a click on a dot opens the card in the page, under the dots. */
  inline?: boolean;
  /** Opens Ask; a to-do open as a full-screen card covers the bottom bar, so the card offers it. */
  onAsk?(): void;
}) {
  // The page stays live under Ask: its writes wait while Ask is busy, and the Undo bar sits above Ask.
  const { askBusy, above } = useAskPage();
  // Not now's write counts as in flight for Ask until it settles (tick and reopen do so in useTodoActions).
  const track = usePageWrite();
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [notice, setNotice] = useState<string | null>(null);
  // The words for the last write that failed (a tick, a reopen, a Not now).
  const [problem, setProblem] = useState<string | null>(null);
  // The to-do whose "what happened" sheet is open.
  const [sheet, setSheet] = useState<Todo | null>(null);
  // After a tick with no contact or a drop: one Undo at a time, for 6 seconds.
  const { undo, showUndo, clearUndo } = useUndo();
  const [doneOpen, setDoneOpen] = useState(false);
  // The side a card (or the view, come back to) slides in from.
  const [slide, setSlide] = useState<"left" | "right" | null>(null);
  // The latest props, so a reply that arrives later builds on what is on screen now.
  const stateRef = useRef(state);
  stateRef.current = state;
  // The estate on screen right now (the prop), not the one the held list was last read for.
  const estateKeyRef = useRef(estate.key);
  estateKeyRef.current = estate.key;
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  // A reply for an older request (or another estate) is dropped.
  const genRef = useRef(0);

  // Rows and forms of another estate are never shown, even for the moment before its list arrives.
  const view = state.estate === estate.key ? state : EMPTY_TODOS;
  const supported = estate.todos && view.ready !== false;
  // The To do view is on: to-dos are acted on one card after another, so a tick does not stop for the sheet.
  const flow = (view.view ?? "monsoon") === "monsoon";
  const flowRef = useRef(flow);
  flowRef.current = flow;
  // The desktop's form of the view: the card stands under the dots, not over the page.
  const under = flow && inline;
  // What the arrow keys and Escape do, set below while such a card is on screen.
  const keysRef = useRef<((e: KeyboardEvent) => void) | null>(null);
  keysRef.current = null;
  // The card in the page is keyed by its to-do: focus inside it would be lost with it, so the next takes it.
  const takeFocusRef = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keysRef.current?.(e);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** Applies a change to the state of this estate (or a fresh one when the stored state is another's). */
  function change(key: string, fn: (s: TodosState) => Partial<TodosState>) {
    const base = stateRef.current.estate === key ? stateRef.current : EMPTY_TODOS;
    const next = { ...base, ...fn(base), estate: key };
    stateRef.current = next;
    onStateRef.current(next);
  }

  async function load(key: string, allNudges = false) {
    const gen = ++genRef.current;
    setPhase("loading");
    try {
      const res = await (allNudges ? loadTodos(key, { allNudges: true }) : loadTodos(key));
      if (gen !== genRef.current) return;
      if (res.status === 401) return unauthorizedRef.current();
      const body = res.status === 200 ? res.body : null;
      if (body && "ready" in body) {
        change(key, (s) => afterRead(s, body, Date.now()));
        return setPhase("ready");
      }
      setPhase("failed");
    } catch {
      if (gen === genRef.current) setPhase("failed");
    }
  }

  // An approval in "Make it Rain" can end after the tab closed or the CRM changed: neither list is its to replace.
  // Not set yet when the page itself mounts with the tab, whose own first read then serves for both.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  function reread(key: string) {
    if (mountedRef.current && estateKeyRef.current === key) void load(key);
  }

  // Read when the tab opens and when the estate changes.
  useEffect(() => {
    // A sheet, an Undo or an error from another estate's to-dos does not carry over.
    setSheet(null);
    setProblem(null);
    clearUndo();
    if (!estate.todos) return;
    void load(estate.key);
    return () => {
      genRef.current += 1;
      clearUndo();
    };
    // load and clearUndo only read refs and their arguments
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estate.key, estate.todos]);

  // A change confirmed in Ask reads the list again at once; the first value is the mount, already read above.
  const reloadRef = useRef(reloadSignal);
  useEffect(() => {
    if (reloadRef.current === reloadSignal) return;
    reloadRef.current = reloadSignal;
    if (estate.todos) void load(estate.key);
    // load only reads refs and its arguments
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSignal]);

  /** A new to-do joins the open list, and its contact's "needs a next step" row goes. */
  function addOpen(key: string, added: Todo) {
    change(key, (s) => ({
      open: [...s.open.filter((t) => t.id !== added.id), added],
      nudges: withoutNoNextStep(s.nudges, added.contact?.memberId),
    }));
  }

  // Tick and reopen are shared with a contact's profile.
  const { tick, reopen } = useTodoActions({
    estateKey: estate.key,
    onUnauthorized: () => unauthorizedRef.current(),
    // Applied only while the screen is still that estate AND the held list is that estate's.
    current: (key) => estateKeyRef.current === key && stateRef.current.estate === key,
    problem: setProblem,
    reload: (key) => void load(key),
    ticking: (t, key) => {
      clearUndo();
      setNotice(null);
      change(key, (s) => ({ open: s.open.filter((x) => x.id !== t.id), done: [{ ...t, status: "done" }, ...s.done.filter((x) => x.id !== t.id)] }));
    },
    ticked: (saved, t, key, withOutcome) => {
      change(key, (s) => ({ done: s.done.map((x) => (x.id === t.id ? saved : x)) }));
      // On a card the to-do was just on screen: the bar stays short. A tick that wrote its outcome
      // ("Sent, done") has nothing left to ask: no note, no sheet.
      if (flowRef.current) showUndo(saved, "Done", { note: !!t.contact && !withOutcome, card: true });
      else if (t.contact && !withOutcome) setSheet(saved);
      else showUndo(saved, `Done: ${saved.title}`);
    },
    tickFailed: (t, key) =>
      change(key, (s) => ({
        done: s.done.filter((x) => x.id !== t.id),
        open: s.open.some((x) => x.id === t.id) ? s.open : [...s.open, t],
      })),
    reopened: (back, t, key) =>
      change(key, (s) => ({ done: s.done.filter((x) => x.id !== t.id), open: [...s.open.filter((x) => x.id !== t.id), back] })),
  });

  /** Later: the to-do moves to another day at once and comes back, with the reason, if the server does not agree. */
  async function moveTo(t: Todo, dueDate: string | null, words: string | null) {
    const key = estate.key;
    setProblem(null);
    setNotice(null);
    clearUndo();
    change(key, (s) => ({ open: s.open.map((x) => (x.id === t.id ? { ...x, dueDate } : x)) }));
    const res = await track(() => writeTodo(key, { action: "edit", id: t.id, dueDate }));
    if (res?.status === 401) return unauthorizedRef.current();
    if (estateKeyRef.current !== key || stateRef.current.estate !== key) return;
    if (res && succeeded(res) && res.body && "todo" in res.body) {
      const saved = res.body.todo;
      change(key, (s) => ({ open: s.open.map((x) => (x.id === t.id ? saved : x)) }));
      // An Undo of a move is not itself offered an Undo.
      if (words !== null) showUndo(saved, `Moved to ${words}`, { moved: { from: t.dueDate }, card: true });
      return;
    }
    change(key, (s) => ({ open: s.open.map((x) => (x.id === t.id ? t : x)) }));
    setProblem(res ? writeFailure(res.status, res.body) : SAVE_FAILED);
    if (res?.status === 404) void load(key);
  }

  /** Not now: the row goes at once and comes back, with the reason, if the call fails. */
  async function snooze(memberId: string) {
    const key = estate.key;
    const before = stateRef.current.nudges;
    if (!before) return;
    const pull = (list: Nudge[]) => list.filter((n) => n.contact.memberId !== memberId);
    const found = (list: Nudge[]) => list.map((n, i) => ({ n, i })).filter(({ n }) => n.contact.memberId === memberId);
    const removed = { noNextStep: found(before.noNextStep), quiet: found(before.quiet) };
    setProblem(null);
    change(key, (s) =>
      s.nudges
        ? {
            nudges: {
              noNextStep: pull(s.nudges.noNextStep),
              quiet: pull(s.nudges.quiet),
              noNextStepTotal: Math.max(0, s.nudges.noNextStepTotal - removed.noNextStep.length),
              quietTotal: Math.max(0, s.nudges.quietTotal - removed.quiet.length),
            },
          }
        : {},
    );
    const res = await track(() => writeTodo(key, { action: "snooze", memberId }));
    if (res?.status === 401) return unauthorizedRef.current();
    if (succeeded(res) || stateRef.current.estate !== key) return;
    const put = (list: Nudge[], back: { n: Nudge; i: number }[]) => {
      const next = [...list];
      for (const { n, i } of back) next.splice(Math.min(i, next.length), 0, n);
      return next;
    };
    change(key, (s) =>
      s.nudges
        ? {
            nudges: {
              noNextStep: put(pull(s.nudges.noNextStep), removed.noNextStep),
              quiet: put(pull(s.nudges.quiet), removed.quiet),
              noNextStepTotal: s.nudges.noNextStepTotal + removed.noNextStep.length,
              quietTotal: s.nudges.quietTotal + removed.quiet.length,
            },
          }
        : {},
    );
    setProblem(res ? writeFailure(res.status, res.body) : SAVE_FAILED);
  }

  /** A nudge's contact opens its profile, as a row's contact does. */
  function openNudgeContact(c: TodoContact) {
    onOpenContact(c.personId ? { personId: c.personId } : c.orgId ? { orgId: c.orgId } : { memberId: c.memberId });
  }

  // Rows Ask points at are shown in the list, so the dots and any open card give way to it. Only a new
  // focus does this: the user can switch back to the dots afterwards.
  const focusedRef = useRef<number | null>(null);
  useEffect(() => {
    const nonce = focus?.nonce ?? null;
    if (nonce === null || focusedRef.current === nonce) return;
    focusedRef.current = nonce;
    if (under) change(estate.key, () => ({ view: "list", card: null }));
    // the view is read as it was when the focus arrived
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce]);

  // On the desktop Back from "Make it Rain" leaves the focus on the button that opened it.
  const rainButtonRef = useRef<HTMLButtonElement>(null);
  const cameBackRef = useRef(false);
  const raining = !!view.rain;
  useLayoutEffect(() => {
    if (raining || !cameBackRef.current) return;
    cameBackRef.current = false;
    if (inline) rainButtonRef.current?.focus({ preventScroll: true });
  }, [raining, inline]);

  // Each new focus from Ask scrolls to what it points at, once the list is on screen.
  const listRef = useRef<HTMLDivElement>(null);
  const scrolledRef = useRef<number | null>(null);
  const focusNonce = focus?.nonce ?? null;
  const listed = view.open.length;
  useEffect(() => {
    // The dots have lines for the same buckets: wait for the list.
    if (!focus || under || focusNonce === null || scrolledRef.current === focusNonce) return;
    const root = listRef.current;
    if (!root) return;
    const target =
      root.querySelector('[data-highlight="true"]') ?? (focus.bucket ? root.querySelector(`[data-bucket="${focus.bucket}"]`) : null);
    // Nothing to point at yet (the list is still loading): try again when the rows arrive.
    if (!target && (focus.ids.length > 0 || focus.bucket) && phase !== "ready") return;
    scrolledRef.current = focusNonce;
    (target as HTMLElement | null)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    // focus is read at the nonce it came with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNonce, listed, phase, under]);

  if (!supported) {
    return <p className="px-1 text-neutral-600 dark:text-neutral-300">{NOT_READY}</p>;
  }

  const setForm = (form: FormState | null) => change(estate.key, () => ({ form }));
  const editing = view.form?.kind === "edit" ? view.open.find((t) => t.id === (view.form as { id: string }).id) : undefined;

  if (view.form?.kind === "add" || editing) {
    const prefilled = view.form?.kind === "add" ? view.form.contact : undefined;
    return (
      <div className="flex flex-col gap-4">
        <h2 className="px-1 text-sm font-semibold text-neutral-500 dark:text-neutral-400">
          {editing ? "Edit to-do" : "New to-do"}
        </h2>
        <TodoForm
          key={editing?.id ?? `add:${prefilled?.name ?? ""}`}
          estate={estate}
          initial={editing}
          contact={prefilled}
          onUnauthorized={onUnauthorized}
          onPrepare={onPrepare}
          onSentDone={(t, outcome) => {
            // The same tick as anywhere else: the row moves at once, Undo is offered, a refusal puts it back.
            setNotice(null);
            setForm(null);
            void tick(t, outcome);
          }}
          onGone={() => {
            setNotice(GONE);
            void load(estate.key);
          }}
          onDropped={(dropped) => {
            // A drop that ends after the estate changed is left to that estate's next read.
            const key = estate.key;
            if (estateKeyRef.current !== key || stateRef.current.estate !== key) return;
            setNotice(null);
            change(key, (s) => ({ open: s.open.filter((t) => t.id !== dropped.id), form: null }));
            showUndo(dropped, `Dropped: ${dropped.title}`);
          }}
          onDone={(saved) => {
            setNotice(null);
            if (!saved) return setForm(null);
            // The changed to-do replaces its old row (or joins the list); the groups put it where its date says.
            change(estate.key, (s) => {
              const rest = s.open.filter((t) => t.id !== saved.id);
              return {
                open: saved.status === "open" ? [...rest, saved] : rest,
                // A contact that now has a to-do no longer needs a next step.
                nudges: saved.status === "open" ? withoutNoNextStep(s.nudges, saved.contact?.memberId) : s.nudges,
                form: null,
              };
            });
          }}
        />
      </div>
    );
  }

  if (view.rain && personId) {
    return (
      <RainView
        key={estate.key}
        estate={estate}
        personId={personId}
        todos={view}
        readFailed={phase === "failed"}
        onClose={() => {
          cameBackRef.current = true;
          change(estate.key, () => ({ rain: false }));
        }}
        onUnauthorized={() => unauthorizedRef.current()}
        onChanged={() => reread(estate.key)}
      />
    );
  }

  const today = localToday();
  const rows = view.open;
  const focusIds = new Set(focus?.ids ?? []);
  // The To do view: the open to-dos by stretch of time, and the one open as a card.
  const groups = flow ? grouped(rows, today) : [];
  const cards = groups.flatMap((g) => g.todos);
  const cardAt = flow && view.card ? cards.findIndex((t) => t.id === view.card) : -1;
  const cardTodo = cardAt >= 0 ? cards[cardAt] : null;
  const showCard = (id: string | null, from: "left" | "right" | null) => {
    // Nothing slides on the desktop: the card and the dots stay where they are.
    setSlide(inline ? null : from);
    takeFocusRef.current = inline && id !== null && !!document.activeElement?.closest("[data-todo-card]");
    change(estate.key, () => ({ card: id }));
  };
  /** The card that takes this one's place once it is acted on: the next, else the one before, else the view. */
  const after = (t: Todo) => {
    const i = cards.findIndex((x) => x.id === t.id);
    return cards[i + 1]?.id ?? cards[i - 1]?.id ?? null;
  };
  const messages = (
    <>
      {notice ? (
        <p role="status" className="px-1 text-[15px] font-medium text-neutral-800 dark:text-neutral-100">
          {notice}
        </p>
      ) : null}

      {problem ? (
        <p role="alert" className="px-1 text-[15px] font-medium text-red-700 dark:text-red-300">
          {problem}
        </p>
      ) : null}
    </>
  );
  const undoBar = (inline: boolean) =>
    undo ? (
      <UndoBar
        text={undo.text}
        above={above}
        inline={inline}
        disabled={askBusy}
        extra={
          undo.note
            ? {
                label: "Add what happened",
                onClick: () => {
                  const t = undo.todo;
                  clearUndo();
                  setSheet(t);
                },
              }
            : undefined
        }
        onUndo={() => {
          const { todo: t, moved, card: wasCard } = undo;
          clearUndo();
          // The card comes back with its to-do.
          if (wasCard && flow) showCard(t.id, "left");
          if (moved) void moveTo(t, moved.from, null);
          else void reopen(t);
        }}
      />
    ) : null;
  const tickSheet = sheet ? (
    <TickSheet
      estate={estate}
      todo={sheet}
      onUnauthorized={onUnauthorized}
      onClose={(result) => {
        setSheet(null);
        if (result.next) addOpen(estate.key, result.next);
      }}
    />
  ) : null;
  const rainButton =
    personId && rows.some((t) => t.mine) ? (
      <button
        ref={rainButtonRef}
        type="button"
        onClick={() => {
          // Undo belongs to the list it stands on.
          clearUndo();
          setNotice(null);
          setProblem(null);
          change(estate.key, () => ({ rain: true, card: null }));
        }}
        className={secondaryButton}
      >
        Make it Rain
      </button>
    ) : null;
  // Floating, it could cover that button.
  const undoUnderRain = under && !cardTodo && rainButton !== null;
  const bars = (
    <>
      {/* The desktop's open card holds the bar itself, and without one it stands under "Make it Rain". */}
      {(under && cardTodo) || undoUnderRain ? null : undoBar(false)}
      {tickSheet}
    </>
  );

  const openCard = () => {
    if (!cardTodo) return null;
    const target = targetOf(cardTodo);
    const group = groups.find((g) => g.todos.some((t) => t.id === cardTodo.id));
    const run = { index: Math.max(0, group?.todos.findIndex((t) => t.id === cardTodo.id) ?? 0), count: group?.todos.length ?? 1 };
    const onNext = () => {
      const next = cards[cardAt + 1];
      if (next) showCard(next.id, "right");
    };
    const onPrev = () => {
      const prev = cards[cardAt - 1];
      // On the first card there is none before it: the phone goes back to the view.
      if (prev) showCard(prev.id, "left");
      else if (!inline) showCard(null, "left");
    };
    const onBack = () => showCard(null, "left");
    if (inline) {
      keysRef.current = (e) => {
        // A key already used (Escape closing a header menu) is done with. Keys meant for a box move its
        // cursor, and the what-happened sheet keeps the card as it is.
        if (e.defaultPrevented || sheet || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        const from = e.target instanceof Element ? e.target : null;
        if (from?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
        if (e.key === "ArrowLeft") onPrev();
        else if (e.key === "ArrowRight") onNext();
        else if (e.key === "Escape") onBack();
      };
    }
    return (
      <TodoCard
        key={cardTodo.id}
        inline={inline}
        todo={cardTodo}
        index={cardAt}
        total={cards.length}
        run={run}
        from={slide}
        notices={messages}
        undo={undoBar(true)}
        takeFocus={takeFocusRef}
        // In the page, the sheet stands in its usual place and Ask has its own.
        onAsk={inline ? undefined : onAsk}
        disabled={askBusy}
        help={{ estateKey: estate.key, mailbox: estate.mailbox, onProblem: setProblem, onUnauthorized: () => unauthorizedRef.current() }}
        onDone={(outcome) => {
          if (askBusy) return;
          const next = after(cardTodo);
          void tick(cardTodo, outcome);
          showCard(next, "right");
        }}
        onLater={(day, words) => {
          if (askBusy) return;
          const next = after(cardTodo);
          void moveTo(cardTodo, day, words);
          showCard(next, "right");
        }}
        onNext={onNext}
        onPrev={onPrev}
        onBack={onBack}
        onEdit={() => {
          setNotice(null);
          setForm({ kind: "edit", id: cardTodo.id });
        }}
        onOpenContact={target ? () => onOpenContact(target) : undefined}
        onPrepare={() => onPrepare(cardTodo)}
      >
        {inline ? null : tickSheet}
      </TodoCard>
    );
  };

  // The phone's card is the whole screen.
  if (cardTodo && !inline) return openCard();

  // Read moments ago (usually in the background before the tab was opened): no dimming while it refreshes.
  const fresh = view.loadedAt !== undefined && Date.now() - view.loadedAt < FRESH_MS;
  return (
    <div ref={listRef} className={`flex flex-col gap-4 pb-[max(1rem,env(safe-area-inset-bottom))] ${flow && !inline ? "flex-1" : ""}`}>
      {/* Adding and switching view are in the app's own bars. */}
      {flow ? null : rainButton}

      {/* An open card says it itself, where the user is looking. */}
      {cardTodo ? null : messages}

      {phase === "failed" ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="px-1 text-red-700 dark:text-red-300">
            {LOAD_FAILED}
          </p>
          <button type="button" onClick={() => void load(estate.key)} className={secondaryButton}>
            Retry
          </button>
        </div>
      ) : null}

      {phase === "loading" && rows.length === 0 ? (
        <p className="flex items-center gap-2 px-1 text-neutral-500 dark:text-neutral-400">
          <MonsoonLoader className="h-7 w-7" />
          Loading…
        </p>
      ) : phase === "ready" && rows.length === 0 ? (
        <p className="px-1 text-neutral-500 dark:text-neutral-400">{EMPTY}</p>
      ) : flow ? (
        <>
          <TodoMonsoon
            estateKey={estate.key}
            groups={groups}
            slideIn={slide === "left"}
            dimmed={phase === "loading" && !fresh}
            onOpen={(id) => showCard(id, "right")}
            onShowList={() => change(estate.key, () => ({ view: "list", card: null }))}
            direct={inline}
            openId={view.card ?? null}
            onClose={() => showCard(null, "left")}
          />
          {openCard()}
        </>
      ) : (
        GROUPS.map(({ bucket, heading }) => {
          const group = rows.filter((t) => bucketOf(t.dueDate, today) === bucket).sort(byDue);
          if (group.length === 0) return null;
          return (
            <section key={bucket} data-bucket={bucket} className={`flex flex-col gap-2 ${phase === "loading" && !fresh ? "opacity-60" : ""}`}>
              <h3 className="px-1 text-sm font-semibold text-neutral-500 dark:text-neutral-400">{heading}</h3>
              <ul className={`${card} divide-y divide-black/5 overflow-hidden dark:divide-white/10`}>
                {group.map((t) => {
                  const target = targetOf(t);
                  return (
                    <li key={t.id} {...(focusIds.has(t.id) ? { "data-highlight": "true", className: HIGHLIGHT } : {})}>
                      <TodoRowView
                        todo={t}
                        tickDisabled={askBusy}
                        onTick={() => {
                          if (!askBusy) void tick(t);
                        }}
                        onOpen={() => {
                          setNotice(null);
                          setForm({ kind: "edit", id: t.id });
                        }}
                        onOpenContact={target ? () => onOpenContact(target) : undefined}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}

      {/* Under the dots, and on the desktop under the open card, so nothing there moves. */}
      {flow ? rainButton : null}
      {undoUnderRain && undo ? <InView key={undo.todo.id}>{undoBar(true)}</InView> : null}

      {view.nudges && !flow ? (
        <NudgeList
          nudges={view.nudges}
          onAdd={(c) => {
            setNotice(null);
            setProblem(null);
            setForm({ kind: "add", contact: { target: contactTarget(c), name: c.name } });
          }}
          onSnooze={(id) => {
            if (!askBusy) void snooze(id);
          }}
          snoozeDisabled={askBusy}
          onShowAll={() => void load(estate.key, true)}
          onOpenContact={openNudgeContact}
        />
      ) : null}

      {view.done.length > 0 && !flow ? (
        <section className="flex flex-col gap-2">
          <button
            type="button"
            aria-expanded={doneOpen}
            onClick={() => setDoneOpen(!doneOpen)}
            className="flex min-h-[44px] items-center gap-2 px-1 text-left text-sm font-semibold text-neutral-500 dark:text-neutral-400"
          >
            <span aria-hidden="true">{doneOpen ? "▾" : "▸"}</span>
            Done (last 30 days)
          </button>
          {doneOpen ? (
            <ul className={`${card} divide-y divide-black/5 overflow-hidden dark:divide-white/10`}>
              {view.done.map((t) => (
                <li key={t.id} className="flex items-center gap-2 py-1 pl-4 pr-2">
                  <div className="flex min-w-0 flex-1 flex-col py-1">
                    <span className="break-words text-[16px] text-neutral-700 dark:text-neutral-200">{t.title}</span>
                    <span className="break-words text-[14px] text-neutral-500 dark:text-neutral-400">
                      {[t.contact?.name, t.closedAt ? shortDate(t.closedAt) : null].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-label={`Reopen: ${t.title}`}
                    onClick={() => void reopen(t)}
                    disabled={askBusy}
                    className="min-h-[44px] shrink-0 rounded-xl px-3 text-[16px] font-medium text-ms-blue active:bg-neutral-100 disabled:opacity-50 dark:text-ms-marigold dark:active:bg-white/10"
                  >
                    Reopen
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {bars}
    </div>
  );
}
