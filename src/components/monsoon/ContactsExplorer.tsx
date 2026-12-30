"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TimelineEntry } from "@/lib/monsoon/ask/queries";
import type { ExploreRow, ExploreStage } from "@/lib/monsoon/explore";
import {
  arrange,
  dayOf,
  entryLine,
  entryText,
  facets,
  keepPlaces,
  NO_FILTERS,
  regionOf,
  REGIONS,
  tilesOf,
  type ExploreFilters,
  type ExploreOrder,
  type Layout,
} from "@/lib/monsoon/explore-rules";
import { actionLabel, ACTION_KINDS } from "@/lib/monsoon/rules";
import type { ImportInfo, SiftHit } from "@/lib/monsoon/sift";
import { actOnCrm, loadExplore, loadProfile, proposeChange, searchContacts, todoAction, type EstateInfo, type GroupChoice, type ProposeBody } from "./api";
import type { AskViewing } from "./AskPanel";
import { useAskPage, usePageWrite } from "./askPage";
import type { ContactTarget } from "./ContactsPanel";
import { shortDay, stageLabel } from "./labels";
import MonsoonLoader from "./MonsoonLoader";
import { roleLabel } from "./ProfileView";
import { card, chip, secondaryButton } from "./styles";
import { localToday } from "./todoDates";
import UndoBar from "./UndoBar";

const FIRST = 8;
const MORE = 100;
const UNDO_MS = 6000;
const MAX_NOTE = 2000;
const MAX_TODO = 300;
const SAVE_FAILURE = "Could not save. Check signal and try again.";

/** What was typed under a contact and not saved yet; it stays with them until it is. */
type Draft = { form: "todo" | "note" | "stage" | null; note: string; todo: string; /** null until chosen: today */ due: string | null };
const NO_DRAFT: Draft = { form: null, note: "", todo: "", due: null };
/**
 * What the explorer remembers while a profile, an Ask list or another tab is on screen. Held by the app in
 * memory only, for one CRM. `source` is the read the rows came from; `place.top` is the scroll position,
 * written as it moves without a redraw.
 */
export type ExploreMemory = {
  estate: string;
  filters: ExploreFilters;
  rows: ExploreRow[];
  stages: ExploreStage[];
  total: number;
  source: string;
  layout: Layout;
  limits: Record<string, number>;
  open: string | null;
  drafts: Record<string, Draft>;
  place: { top: number };
};
const blankMemory = (estate: string): ExploreMemory => ({
  estate, filters: NO_FILTERS, rows: [], stages: [], total: 0, source: "", layout: [], limits: {}, open: null, drafts: {}, place: { top: 0 },
});
type Change = (next: (m: ExploreMemory) => ExploreMemory) => void;

const personTarget = (r: ExploreRow): ContactTarget => (r.personId ? { personId: r.personId } : r.orgId ? { orgId: r.orgId } : { memberId: r.memberId });
/** The contacts as listed, for stepping from one profile to the next. */
export function exploreStops(m: ExploreMemory | null | undefined): ContactTarget[] {
  if (!m) return [];
  const by = new Map(m.rows.map((r) => [r.memberId, r]));
  return m.layout.flatMap((g) => g.ids.flatMap((id) => (by.has(id) ? [personTarget(by.get(id)!)] : [])));
}

/** The list laid out again for new filters; the open row stays open if it is still on screen. */
function refilter(m: ExploreMemory, filters: ExploreFilters, today: string): ExploreMemory {
  const layout = arrange(m.rows, filters, m.stages, today);
  const seen = layout.some((g) => g.ids.slice(0, FIRST).includes(m.open ?? ""));
  return { ...m, filters, layout, limits: {}, open: seen ? m.open : null };
}

const ORDERS: { value: string; order: ExploreOrder; flip: boolean; label: string }[] = [
  { value: "work", order: "work", flip: false, label: "Default" },
  { value: "next", order: "next", flip: false, label: "Next action: soonest first" },
  { value: "next-", order: "next", flip: true, label: "Next action: furthest out first" },
  { value: "last", order: "last", flip: false, label: "Last action: most recent first" },
  { value: "last-", order: "last", flip: true, label: "Last action: longest ago first" },
  { value: "recent", order: "recent", flip: false, label: "Recently added or updated" },
];
const GROUPS: [GroupChoice, string][] = [["default", "Default"], ["relationship", "Relationships"], ["intel", "Intel"], ["audience", "Audience"], ["all", "All groups"]];

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (s: string) => capital(/[^aeiou]y$/i.test(s) ? `${s.slice(0, -1)}ies` : /s$/i.test(s) ? s : `${s}s`);
const field =
  "rounded-xl bg-white px-3 text-[16px] text-neutral-900 ring-1 ring-black/10 placeholder:text-neutral-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-ms-blue dark:bg-ms-night-soft dark:text-white dark:ring-white/15 dark:placeholder:text-neutral-400 dark:focus-visible:ring-ms-marigold";
const action =
  "h-11 rounded-xl bg-white px-4 text-[15px] font-semibold text-neutral-800 ring-1 ring-black/10 hover:bg-neutral-100 disabled:opacity-50 dark:bg-ms-night-soft dark:text-neutral-100 dark:ring-white/15 dark:hover:bg-ms-night-line";
const goAction = "h-11 rounded-xl bg-ms-blue px-4 text-[15px] font-semibold text-white disabled:opacity-50 dark:bg-ms-marigold dark:text-ms-on-marigold";
const link = "min-h-[44px] px-1 text-[15px] font-semibold text-ms-blue dark:text-ms-marigold";
const dim = "text-neutral-600 dark:text-neutral-300";
const filled = "bg-ms-blue text-white dark:bg-ms-marigold dark:text-ms-on-marigold";

type Undo = { memberId: string; text: string; body: Pick<ProposeBody, "kind" | "stage" | "priority">; now: string | null };

/**
 * The desktop list side of Contacts: stage tiles and filters whose counts follow each other, and rows
 * that open in place to act on. Everything is counted in the browser from one short read. Who is
 * listed, and in what order, changes only when a filter is touched.
 */
export default function ContactsExplorer({
  estate,
  memory: kept,
  onMemory,
  start,
  group,
  onGroup,
  imports,
  importLabel,
  onImport,
  onOpen,
  onAskAbout,
  onUnauthorized,
  reloadSignal,
}: {
  estate: EstateInfo;
  memory: ExploreMemory | null;
  onMemory(next: (m: ExploreMemory | null) => ExploreMemory): void;
  /** A stage (and type) picked on the dots view, to start on; it replaces the filters. */
  start?: { stage: string; role: string } | null;
  group: GroupChoice;
  onGroup(group: GroupChoice): void;
  imports: ImportInfo[];
  importLabel: string | null;
  onImport(label: string | null): void;
  onOpen(target: ContactTarget): void;
  /** Points the Ask pane at this contact (null: at nobody); `focus` puts the cursor in its box. */
  onAskAbout?(viewing: AskViewing | null, focus: boolean): void;
  onUnauthorized(): void;
  reloadSignal?: number;
}) {
  const today = localToday();
  const key = estate.key;
  const m = kept && kept.estate === key ? kept : blankMemory(key);
  const latest = useRef({ onMemory, onUnauthorized, onAskAbout, importLabel, start });
  latest.current = { onMemory, onUnauthorized, onAskAbout, importLabel, start };
  // Always applied to this CRM's own memory: an answer that arrives after a change of CRM is dropped.
  const change: Change = useCallback(
    (next) => latest.current.onMemory((now) => (now && now.estate !== key ? now : next(now ?? blankMemory(key)))),
    [key],
  );
  // This CRM takes the memory over from the one shown before; from then on that one's answers are dropped.
  useEffect(() => {
    latest.current.onMemory((now) => (now?.estate === key ? now : blankMemory(key)));
  }, [key]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // --- Reading ----------------------------------------------------------------------------------
  const source = `${group}|${importLabel ?? ""}`;
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [tick, setTick] = useState(0);
  const [meta, setMeta] = useState({ grouped: false, allShown: false });
  // Counts writes as they start and settle: a read that overlapped one may carry the old value, and is made again.
  const writes = useRef(0);
  const saving = useRef(false);
  // A read landed during a write: it is made again once the write settles.
  const missed = useRef(false);
  useEffect(() => {
    let live = true;
    const began = writes.current;
    void (async () => {
      let res: Awaited<ReturnType<typeof loadExplore>> | null = null;
      try {
        res = await loadExplore(key, { group, importLabel: latest.current.importLabel });
      } catch {
        // no answer: said below
      }
      if (!live) return;
      if (res?.status === 401) return latest.current.onUnauthorized();
      if (res?.status !== 200 || !res.body || !("explore" in res.body)) return setPhase("failed");
      if (saving.current || began !== writes.current) {
        if (saving.current) missed.current = true;
        else setTick((n) => n + 1);
        return;
      }
      const { explore, groupFilter, allShown } = res.body;
      setMeta({ grouped: Array.isArray(groupFilter) || allShown === true || explore.rows.some((r) => r.group !== null), allShown: allShown === true });
      const picked = latest.current.start ?? null;
      change((was) => {
        const next = { ...was, ...explore, source };
        if (was.source !== source || was.stages.length === 0) return refilter(next, picked ? { ...NO_FILTERS, ...picked } : was.filters, today);
        const layout = keepPlaces(was.layout, explore.rows, was.filters, explore.stages, today);
        // The open row stays on screen when others come in above it, and closes only if the contact is gone.
        const at = layout.find((g) => g.ids.includes(was.open ?? ""));
        const needs = at ? at.ids.indexOf(was.open as string) + 1 : 0;
        const limits = at && needs > (was.limits[at.key] ?? FIRST) ? { ...was.limits, [at.key]: needs } : was.limits;
        return { ...next, layout, limits, open: at ? was.open : null };
      });
      setPhase("ready");
    })();
    return () => {
      live = false;
    };
    // `today` only orders what arrives; a new day alone re-reads nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, group, importLabel, source, tick, reloadSignal, change]);

  // A stage picked on the dots view starts the list on it, also when the list was here before.
  useEffect(() => {
    if (start) change((was) => refilter(was, { ...NO_FILTERS, ...start }, today));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Place on the page ------------------------------------------------------------------------
  const root = useRef<HTMLDivElement | null>(null);
  const place = useRef(m.place);
  place.current = m.place;
  useLayoutEffect(() => {
    const pane = root.current?.closest<HTMLElement>(".overflow-y-auto");
    if (!pane) return;
    pane.scrollTop = start ? 0 : place.current.top;
    const note = () => {
      place.current.top = pane.scrollTop;
    };
    pane.addEventListener("scroll", note, { passive: true });
    return () => {
      pane.removeEventListener("scroll", note);
      pane.scrollTop = 0; // whatever takes this place starts at its top
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const leaveFor = (target: ContactTarget) => {
    // The scroll event of the last movement may not have come yet.
    place.current.top = root.current?.closest<HTMLElement>(".overflow-y-auto")?.scrollTop ?? place.current.top;
    onOpen(target);
  };

  // --- Filters ----------------------------------------------------------------------------------
  const f = m.filters;
  const [everyone, setEveryone] = useState<{ q: string; hits: SiftHit[] | "loading" | "failed" } | null>(null);
  const touch = (patch: Partial<ExploreFilters>) => change((was) => refilter(was, { ...was.filters, ...patch }, today));
  const counts = facets(m.rows, f, m.stages, today);
  const tiles = tilesOf(m.stages);
  const by = new Map(m.rows.map((r) => [r.memberId, r]));
  const tally: Record<string, number> = {};
  for (const r of m.rows) tally[r.role] = (tally[r.role] ?? 0) + 1;
  const common = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0];
  const stageName = (k: string) => (k === tiles.later?.key ? "Still to approach" : (m.stages.find((s) => s.key === k)?.label ?? stageLabel(k)));
  const countries = [...new Set(m.rows.flatMap((r) => (r.country ? [r.country] : [])))].sort((a, b) => a.localeCompare(b));
  const regions = [...REGIONS.map(([name]) => name), "Other"].map((name) => ({ name, list: countries.filter((c) => regionOf(c) === name) })).filter((r) => r.list.length > 0);
  const shown = m.layout.reduce((n, g) => n + g.ids.length, 0);
  const order = ORDERS.find((o) => o.order === f.order && o.flip === f.flip) ?? ORDERS[0];
  const filtered = Boolean(f.stage || f.role || f.place || f.high || f.quiet || f.noNext || f.q.trim());

  async function searchEveryone() {
    const q = f.q.trim();
    setEveryone({ q, hits: "loading" });
    let hits: SiftHit[] | "failed" = "failed";
    try {
      const res = await searchContacts(key, q);
      if (res.status === 401) return latest.current.onUnauthorized();
      if (res.status === 200 && "contacts" in res.body) hits = res.body.contacts;
    } catch {
      // said on screen
    }
    if (alive.current) setEveryone((e) => (e?.q === q ? { q, hits } : e));
  }

  // --- Opening a row ----------------------------------------------------------------------------
  type History = TimelineEntry[] | "failed";
  const [history, setHistory] = useState<Record<string, History>>({});
  const asking = useRef<string | null>(null);
  const readHistory = useCallback(
    async (memberId: string) => {
      let got: History = "failed";
      try {
        const res = await loadProfile(key, { memberId }, localToday());
        if (res.status === 401) return latest.current.onUnauthorized();
        if (res.status === 200 && "profile" in res.body)
          got = res.body.profile.timeline.filter((t) => (ACTION_KINDS as readonly string[]).includes(t.kind)).slice(0, 3);
      } catch {
        // said in the row
      }
      if (alive.current) setHistory((h) => ({ ...h, [memberId]: got === "failed" && Array.isArray(h[memberId]) ? h[memberId] : got }));
    },
    [key],
  );
  useEffect(() => {
    if (m.open) void readHistory(m.open);
  }, [m.open, reloadSignal, readHistory]);
  // Ask points at a contact only while their row is open here.
  useEffect(() => {
    if (asking.current !== null && asking.current !== m.open) {
      asking.current = null;
      latest.current.onAskAbout?.(null, false);
    }
  }, [m.open]);
  useEffect(
    () => () => {
      if (asking.current !== null) latest.current.onAskAbout?.(null, false);
    },
    [],
  );
  const openRow = useRef<HTMLLIElement | null>(null);
  const opened = m.open !== null && Array.isArray(history[m.open]);
  // Only for a row just pressed: coming back to the list keeps the place it was left at.
  const pressed = useRef(false);
  useEffect(() => {
    if (!opened || !pressed.current) return;
    pressed.current = false;
    openRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [opened, m.open]);

  // --- Saving -----------------------------------------------------------------------------------
  const { askBusy, above } = useAskPage();
  const track = usePageWrite();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ memberId: string; text: string } | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const held = busy || askBusy;
  useEffect(() => {
    if (!undo || busy) return;
    const timer = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo, busy]);

  /** Runs one write, then reads that contact again. Answers what went wrong, or null when it was saved. */
  async function write(memberId: string, work: () => Promise<string | null>, saved: (r: ExploreRow) => ExploreRow): Promise<string | null> {
    if (saving.current || askBusy) return "Not saved: something else is being saved. Try again.";
    saving.current = true;
    writes.current += 1;
    setBusy(true);
    setProblem(null);
    let wrong: string | null = SAVE_FAILURE;
    try {
      wrong = await track(work);
    } catch {
      // the wording above
    } finally {
      writes.current += 1;
      saving.current = false;
      if (alive.current) {
        setBusy(false);
        if (missed.current) setTick((n) => n + 1);
        missed.current = false;
      }
    }
    if (wrong === null) change((was) => ({ ...was, rows: was.rows.map((r) => (r.memberId === memberId ? saved(r) : r)) }));
    else setProblem({ memberId, text: wrong });
    // Also after a refusal: the contact may have been changed elsewhere, which is why it was refused.
    void refresh(memberId);
    return wrong;
  }

  async function refresh(memberId: string) {
    void readHistory(memberId);
    const began = writes.current;
    try {
      const res = await loadExplore(key, { member: memberId });
      if (res.status !== 200 || !("explore" in res.body)) return;
      if (began !== writes.current) {
        if (saving.current) missed.current = true;
        else if (alive.current) setTick((n) => n + 1);
        return;
      }
      const fresh = res.body.explore.rows[0];
      if (fresh) change((was) => ({ ...was, rows: was.rows.map((r) => (r.memberId === memberId ? fresh : r)) }));
    } catch {
      // the row keeps what was just saved
    }
  }

  /** One change through the signed route, as on a profile: prepared, then carried out at once. */
  async function signed(body: Omit<ProposeBody, "estate">, expect?: string | null, changed = "Changed elsewhere in the meantime. This is how they are now; choose again."): Promise<string | null> {
    const res = await proposeChange({ estate: key, ...body });
    if (res.status === 401) return latest.current.onUnauthorized(), "Sign in again, then save.";
    if (res.status !== 200 || !("ok" in res.body)) return SAVE_FAILURE;
    if (!res.body.ok) return res.body.reason;
    const { proposal, signature } = res.body.signed;
    // Only from what this screen shows: never over a newer change made elsewhere, by a change or its undo.
    if (expect !== undefined) {
      const now = proposal.kind === "move_stage" ? proposal.fromStage : proposal.kind === "set_priority" ? proposal.fromPriority : expect;
      if (now !== expect) return changed;
    }
    const done = await actOnCrm({ estate: key, proposal, signature, ...(body.kind === "add_note" ? { text: body.text } : {}) });
    if (done.status === 401) return latest.current.onUnauthorized(), "Sign in again, then save.";
    if (done.status !== 200 || !("message" in done.body)) return SAVE_FAILURE;
    return ["added", "duplicate", "moved", "set", "already"].includes(done.body.status) ? null : done.body.message;
  }

  async function setStage(r: ExploreRow, stage: string) {
    if (stage === r.stage) return;
    const wrong = await write(r.memberId, () => signed({ kind: "move_stage", target: { memberId: r.memberId }, stage }, r.stage), (x) => ({ ...x, stage }));
    if (wrong === null) setDraft(r.memberId, { form: null });
    if (wrong === null) setUndo({ memberId: r.memberId, text: `${r.name} moved to ${stageName(stage)}`, body: { kind: "move_stage", stage: r.stage }, now: stage });
  }
  async function setHigh(r: ExploreRow) {
    const priority = r.priority === "high" ? null : ("high" as const);
    const wrong = await write(r.memberId, () => signed({ kind: "set_priority", target: { memberId: r.memberId }, priority }, r.priority), (x) => ({ ...x, priority }));
    if (wrong === null) setUndo({ memberId: r.memberId, text: `${r.name} is ${priority ? "now" : "no longer"} high priority`, body: { kind: "set_priority", priority: r.priority }, now: priority });
  }
  async function takeBack(u: Undo) {
    const { stage, priority } = u.body;
    const wrong = await write(u.memberId, () => signed({ ...u.body, target: { memberId: u.memberId } }, u.now, "They were changed again in the meantime."), (x) =>
      u.body.kind === "move_stage" ? { ...x, stage: stage as string } : { ...x, priority: priority ?? null },
    );
    // A failed undo can be tried again from the bar, which says so wherever the page is scrolled to.
    setUndo(wrong === null ? null : { ...u, text: `Not undone. ${wrong}` });
  }

  const draftOf = (id: string): Draft => m.drafts[id] ?? NO_DRAFT;
  const setDraft = (id: string, patch: Partial<Draft>) =>
    change((was) => ({ ...was, drafts: { ...was.drafts, [id]: { ...(was.drafts[id] ?? NO_DRAFT), ...patch } } }));
  async function saveNote(r: ExploreRow) {
    const text = draftOf(r.memberId).note.trim();
    if (!text) return;
    const wrong = await write(r.memberId, () => signed({ kind: "add_note", target: { memberId: r.memberId }, text }), (x) => ({ ...x, last: { kind: "note", at: new Date().toISOString(), text: entryText(text) } }));
    if (wrong === null) setDraft(r.memberId, { form: null, note: "" });
  }
  async function saveTodo(r: ExploreRow) {
    const { todo, due } = draftOf(r.memberId);
    const title = todo.trim();
    if (!title) return;
    const add = async () => {
      const res = await todoAction(key, { action: "add", title, dueDate: due === null ? today : due || null, target: { memberId: r.memberId } });
      if (res.status === 401) return latest.current.onUnauthorized(), "Sign in again, then save.";
      return res.status === 200 && res.body && "todo" in res.body ? null : SAVE_FAILURE;
    };
    const wrong = await write(r.memberId, add, (x) => x);
    if (wrong === null) setDraft(r.memberId, { form: null, todo: "", due: null });
  }

  // --- Drawing ----------------------------------------------------------------------------------
  const first = m.stages.length === 0;
  if (first && phase === "loading")
    return (
      <div ref={root}>
        <p className={`flex items-center gap-2 px-1 ${dim}`}>
          <MonsoonLoader className="h-7 w-7" />
          Loading…
        </p>
      </div>
    );
  if (first && phase === "failed")
    return (
      <div ref={root} className="flex flex-col gap-3">
        <p role="alert" className="px-1 text-red-700 dark:text-red-300">
          Could not load contacts. Check signal.
        </p>
        <button type="button" className={secondaryButton} onClick={() => { setPhase("loading"); setTick((n) => n + 1); }}>
          Retry
        </button>
      </div>
    );

  const tile = (s: ExploreStage, later = false) => {
    const n = counts.stages[s.key] ?? 0;
    const on = f.stage === s.key;
    return (
      <button
        key={s.key}
        type="button"
        aria-pressed={on}
        onClick={() => touch({ stage: on ? "" : s.key })}
        className={`min-w-0 rounded-2xl border px-1.5 py-3.5 text-center text-[14px] font-semibold leading-tight ${
          on
            ? `border-transparent ${filled}`
            : `${later ? "border-dashed border-neutral-400 dark:border-neutral-500" : "border-black/10 bg-white dark:border-white/10 dark:bg-ms-night-soft"} hover:border-ms-blue dark:hover:border-ms-marigold ${n === 0 ? "text-neutral-500 dark:text-neutral-400" : "text-neutral-900 dark:text-white"}`
        }`}
      >
        <span className={`mb-1 block text-[36px] font-semibold leading-[1.1] tabular-nums ${n === 0 && !on ? "opacity-60" : ""}`}>{n}</span>
        {stageName(s.key)}
      </button>
    );
  };
  const typeButton = (role: string, label: string, n: number) => (
    <button key={role} type="button" aria-pressed={f.role === role} onClick={() => touch({ role: f.role === role ? "" : role })} className={chip(f.role === role)}>
      {label}
      <span className="ml-1 tabular-nums">{n}</span>
    </button>
  );
  const flag = (name: "high" | "quiet" | "noNext", label: string, title?: string) => (
    <button type="button" aria-pressed={f[name]} title={title} onClick={() => touch({ [name]: !f[name] })} className={chip(f[name])}>
      {label}
    </button>
  );
  const extra: { label: string; clear(): void }[] = [
    ...(order.value === "work" ? [] : [{ label: order.label, clear: () => touch({ order: "work", flip: false }) }]),
    ...(group === "default" ? [] : [{ label: `Group: ${GROUPS.find(([g]) => g === group)?.[1] ?? group}`, clear: () => onGroup("default") }]),
    ...(importLabel === null ? [] : [{ label: `Import: ${importLabel}`, clear: () => onImport(null) }]),
  ];

  const row = (r: ExploreRow, listedUnder: string) => {
    const isOpen = m.open === r.memberId;
    const d = draftOf(r.memberId);
    const lastDay = r.last ? dayOf(r.last.at) : "";
    const late = r.next?.day ? r.next.day < today : false;
    const facts = [r.stage === listedUnder ? null : `Now ${stageName(r.stage)}`, r.company, r.country, r.role === common ? null : capital(roleLabel(estate, r.role))].filter(Boolean).join(" · ");
    const past = history[r.memberId];
    const wrong = problem?.memberId === r.memberId ? problem.text : null;
    return (
      <li key={r.memberId} ref={isOpen ? openRow : undefined} className={isOpen ? "bg-ms-blue/5 dark:bg-ms-night-line/60" : ""}>
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => {
            setProblem(null);
            pressed.current = !isOpen;
            change((was) => ({ ...was, open: was.open === r.memberId ? null : r.memberId }));
          }}
          className="grid w-full grid-cols-[minmax(0,1.15fr)_minmax(0,1.3fr)_minmax(0,1fr)] items-center gap-4 px-4 py-2.5 text-left hover:bg-ms-blue/5 focus-visible:outline-offset-[-3px] dark:hover:bg-ms-night-line/60"
        >
          <span className="min-w-0">
            <span className="break-words text-[16px] font-semibold text-neutral-900 dark:text-white">
              {r.name}
              {r.priority === "high" ? (
                <span role="img" aria-label="High priority" title="High priority" className="ml-1.5 text-ms-blue dark:text-ms-marigold">
                  ★
                </span>
              ) : null}
            </span>
            <span className={`block truncate text-[14px] ${dim}`}>{facts}</span>
          </span>
          <span className="min-w-0">
            <span className={`block text-[14px] ${dim}`}>{`Last${lastDay ? ` ${shortDay(lastDay)}` : ""}`}</span>
            <span className={`block truncate text-[15px] ${r.last ? "" : dim}`}>{r.last ? entryLine(r.last.kind, r.last.text) : "Not contacted yet"}</span>
          </span>
          <span className="min-w-0">
            <span className={`block text-[14px] ${late ? "font-semibold text-red-700 dark:text-red-300" : dim}`}>
              {`Next${r.next?.day ? ` ${shortDay(r.next.day)}` : ""}${late ? " · overdue" : ""}`}
            </span>
            <span className={`block truncate text-[15px] ${r.next ? "" : dim}`}>{r.next?.text ?? "None set"}</span>
          </span>
        </button>
        {isOpen ? (
          <div className="px-4 pb-4 pt-1">
            <div className="border-t border-black/10 py-3 text-[15px] dark:border-white/10">
              {past === undefined ? (
                <p className={dim}>Loading…</p>
              ) : past === "failed" ? (
                <p className={dim}>
                  Could not load the history.{" "}
                  <button type="button" className={link} onClick={() => void readHistory(r.memberId)}>
                    Retry
                  </button>
                </p>
              ) : past.length === 0 ? (
                <p className={dim}>Nothing logged yet.</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {past.map((t, i) => (
                    <li key={i} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
                      <span className={dim}>{shortDay(dayOf(t.at))}</span>
                      <span className="line-clamp-3 break-words">{entryLine(actionLabel(t.kind, t.summary), entryText(t.summary, 400))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {estate.todos ? (
                <button type="button" aria-expanded={d.form === "todo"} className={d.form === "todo" ? action : goAction} onClick={() => setDraft(r.memberId, { form: d.form === "todo" ? null : "todo" })}>
                  Add to-do
                </button>
              ) : null}
              <button type="button" aria-expanded={d.form === "note"} className={action} onClick={() => setDraft(r.memberId, { form: d.form === "note" ? null : "note" })}>
                Add note
              </button>
              <button type="button" aria-label={`Stage: ${stageName(r.stage)}`} aria-expanded={d.form === "stage"} className={action} onClick={() => setDraft(r.memberId, { form: d.form === "stage" ? null : "stage" })}>
                {stageName(r.stage)}
                <span aria-hidden="true" className="ml-1.5 text-[11px]">
                  ▾
                </span>
              </button>
              <button type="button" aria-pressed={r.priority === "high"} disabled={held} className={r.priority === "high" ? "h-11 rounded-xl bg-white px-4 text-[15px] font-semibold text-ms-blue ring-2 ring-ms-blue disabled:opacity-50 dark:bg-ms-night-soft dark:text-ms-marigold dark:ring-ms-marigold" : action} onClick={() => void setHigh(r)}>
                {r.priority === "high" ? "★ High priority" : "High priority"}
              </button>
              <button type="button" disabled={busy} className={action} onClick={() => leaveFor(personTarget(r))}>
                Open profile
              </button>
              {onAskAbout ? (
                <button
                  type="button"
                  className={action}
                  onClick={() => {
                    asking.current = r.memberId;
                    onAskAbout({ target: personTarget(r), name: r.name, company: r.company }, true);
                  }}
                >
                  Ask about them
                </button>
              ) : null}
            </div>
            {d.form === "stage" ? (
              <div role="group" aria-label={`Move ${r.name} to`} className="mt-3 flex flex-wrap items-center gap-2">
                <span className={`text-[15px] ${dim}`}>Move to</span>
                {m.stages.map((x) => (
                  <button key={x.key} type="button" aria-pressed={x.key === r.stage} disabled={held || x.key === r.stage} className={chip(x.key === r.stage)} onClick={() => void setStage(r, x.key)}>
                    {stageName(x.key)}
                  </button>
                ))}
              </div>
            ) : null}
            {d.form === "todo" && estate.todos ? (
              <form
                className="mt-3 flex flex-wrap gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveTodo(r);
                }}
              >
                <input autoFocus aria-label="To-do" placeholder={`What to do about ${r.name}`} maxLength={MAX_TODO} value={d.todo} readOnly={busy} onChange={(e) => setDraft(r.memberId, { todo: e.target.value })} className={`${field} h-11 min-w-0 flex-[1_1_260px]`} />
                <input type="date" aria-label="Due" value={d.due ?? today} readOnly={busy} onChange={(e) => setDraft(r.memberId, { due: e.target.value })} className={`${field} h-11`} />
                <button type="submit" disabled={held || !d.todo.trim()} className={goAction}>
                  Save to-do
                </button>
              </form>
            ) : null}
            {d.form === "note" ? (
              <form
                className="mt-3 flex flex-wrap items-start gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveNote(r);
                }}
              >
                <textarea autoFocus aria-label="Note" placeholder="What happened, or what to remember" maxLength={MAX_NOTE} rows={3} value={d.note} readOnly={busy} onChange={(e) => setDraft(r.memberId, { note: e.target.value })} className={`${field} min-w-0 flex-[1_1_260px] py-2.5`} />
                <button type="submit" disabled={held || !d.note.trim()} className={goAction}>
                  Save note
                </button>
              </form>
            ) : null}
            {busy ? (
              <p role="status" className={`mt-2 text-[15px] ${dim}`}>
                Saving…
              </p>
            ) : askBusy ? (
              <p className={`mt-2 text-[15px] ${dim}`}>Saving waits until Ask is done.</p>
            ) : wrong ? (
              <p role="alert" className="mt-2 text-[15px] font-medium text-red-700 dark:text-red-300">
                {wrong}
              </p>
            ) : null}
          </div>
        ) : null}
      </li>
    );
  };

  const found = everyone && everyone.q === f.q.trim() ? everyone.hits : null;
  return (
    <div ref={root} className="flex flex-col gap-3.5 pb-20 text-neutral-900 dark:text-white">
      {estate.roles.length > 1 ? (
        <div role="group" aria-label="Type" className="flex flex-wrap gap-2">
          <button type="button" aria-pressed={f.role === ""} onClick={() => touch({ role: "" })} className={chip(f.role === "")}>
            All
            <span className="ml-1 tabular-nums">{counts.all}</span>
          </button>
          {[...estate.roles].sort((x, y) => (tally[y.key] ?? 0) - (tally[x.key] ?? 0)).map((r) => typeButton(r.key, plural(r.label), counts.roles[r.key] ?? 0))}
        </div>
      ) : null}
      <div role="group" aria-label="Stage" className="grid grid-cols-[repeat(auto-fit,minmax(96px,1fr))] gap-2.5">
        {tiles.active.map((s) => tile(s))}
        {tiles.later ? tile(tiles.later, true) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          aria-label="Search name or firm"
          placeholder="Search name or firm"
          autoComplete="off"
          value={f.q}
          onChange={(e) => touch({ q: e.target.value, ...(f.q.trim() === "" && e.target.value.trim() !== "" ? { stage: "" } : {}) })}
          className={`${field} h-11 min-w-0 flex-[1_1_220px]`}
        />
        {countries.length > 0 || f.place ? (
          <select aria-label="Region" value={f.place} onChange={(e) => touch({ place: e.target.value })} className={`${chip(f.place !== "")} max-w-[14rem] [&_optgroup]:bg-white [&_optgroup]:text-neutral-900 dark:[&_optgroup]:bg-ms-night-soft dark:[&_optgroup]:text-white [&_option]:bg-white [&_option]:text-neutral-900 dark:[&_option]:bg-ms-night-soft dark:[&_option]:text-white`}>
            <option value="">All regions</option>
            {regions.map((g) => (
              <optgroup key={g.name} label={g.name}>
                <option value={`r:${g.name}`}>{`All ${g.name} (${g.list.reduce((n, c) => n + (counts.countries[c] ?? 0), 0)})`}</option>
                {g.list.map((c) => (
                  <option key={c} value={`c:${c}`}>{`${c} (${counts.countries[c] ?? 0})`}</option>
                ))}
              </optgroup>
            ))}
            {f.place.startsWith("c:") && !countries.includes(f.place.slice(2)) ? <option value={f.place}>{`${f.place.slice(2)} (0)`}</option> : null}
            {f.place.startsWith("r:") && !regions.some((g) => g.name === f.place.slice(2)) ? <option value={f.place}>{`All ${f.place.slice(2)} (0)`}</option> : null}
            <option value="-">{`No country set (${counts.countries[""] ?? 0})`}</option>
          </select>
        ) : null}
        {flag("high", "High priority")}
        {flag("quiet", "Gone quiet", "In touch before, and nothing logged for more than 30 days")}
        {flag("noNext", "No next action")}
        <MoreMenu
          order={order.value}
          onOrder={(v) => {
            const o = ORDERS.find((x) => x.value === v) ?? ORDERS[0];
            touch({ order: o.order, flip: o.flip });
          }}
          group={meta.grouped || group !== "default" ? group : null}
          onGroup={onGroup}
          imports={imports}
          importLabel={importLabel}
          onImport={onImport}
        />
      </div>
      {extra.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {extra.map((x) => (
            <button key={x.label} type="button" aria-label={`Remove ${x.label}`} onClick={x.clear} className={chip(true)}>
              {x.label}
              <span aria-hidden="true">×</span>
            </button>
          ))}
        </div>
      ) : null}
      {phase === "failed" ? (
        <p role="alert" className="px-1 text-[15px] text-red-700 dark:text-red-300">
          {m.source === source ? "Could not refresh; this is the list from before." : "Could not load these contacts; this is the list from before."}{" "}
          <button type="button" className={link} onClick={() => { setPhase("loading"); setTick((n) => n + 1); }}>
            Retry
          </button>
        </p>
      ) : null}
      {meta.allShown && importLabel === null && group === "default" ? <p className={`px-1 text-[14px] ${dim}`}>Every group is switched off for Contacts, so all are shown.</p> : null}
      {m.total > m.rows.length ? <p className={`px-1 text-[14px] ${dim}`}>{`Only ${m.rows.length.toLocaleString("en-GB")} of ${m.total.toLocaleString("en-GB")} contacts are counted here.`}</p> : null}
      {filtered ? (
        <div className={`flex items-center justify-between px-1 text-[15px] ${dim}`}>
          <span role="status">{`${shown} contact${shown === 1 ? "" : "s"}`}</span>
          <button type="button" className={link} onClick={() => touch({ ...NO_FILTERS, order: f.order, flip: f.flip })}>
            Clear filters
          </button>
        </div>
      ) : null}

      <div aria-busy={m.source !== source || phase === "loading"} className={m.source !== source ? "pointer-events-none opacity-60" : phase === "loading" ? "opacity-60" : ""}>
        {m.layout.map((g) => {
          const limit = m.limits[g.key] ?? FIRST;
          return (
            <section key={g.key} aria-label={stageName(g.key)} className="mb-5">
              <h2 className="mb-2 px-1 text-[19px] font-semibold">
                {stageName(g.key)}
                <span className={`ml-2 font-medium tabular-nums ${dim}`}>{g.ids.length}</span>
              </h2>
              <ul className={`${card} divide-y divide-black/10 overflow-hidden dark:divide-white/10`}>
                {g.ids.slice(0, limit).map((id) => {
                  const r = by.get(id);
                  return r ? row(r, g.key) : null;
                })}
              </ul>
              {g.ids.length > limit ? (
                <button type="button" className={link} onClick={() => change((was) => ({ ...was, limits: { ...was.limits, [g.key]: limit + MORE } }))}>
                  {`Show ${Math.min(MORE, g.ids.length - limit)} more`}
                </button>
              ) : null}
            </section>
          );
        })}
        {shown === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10">
            <p className={dim}>{m.rows.length === 0 ? "No contacts here yet." : "No contacts match."}</p>
            {f.q.trim().length >= 2 && found === null ? (
              <button type="button" className={link} onClick={() => void searchEveryone()}>
                Search everyone on file
              </button>
            ) : null}
            {found === "loading" ? <p className={dim}>Searching…</p> : null}
            {found === "failed" ? (
              <p role="alert" className="text-red-700 dark:text-red-300">
                Could not search.{" "}
                <button type="button" className={link} onClick={() => void searchEveryone()}>
                  Retry
                </button>
              </p>
            ) : null}
            {Array.isArray(found) && found.length === 0 ? <p className={dim}>{`Nobody on file matches “${f.q.trim()}”.`}</p> : null}
          </div>
        ) : null}
        {shown === 0 && Array.isArray(found) && found.length > 0 ? (
          <ul aria-label="Everyone on file" className={`${card} divide-y divide-black/10 overflow-hidden dark:divide-white/10`}>
            {found.map((h) => {
              const target: ContactTarget | null = h.kind === "person" && h.personId ? { personId: h.personId } : h.orgId ? { orgId: h.orgId } : h.member ? { memberId: h.member.memberId } : null;
              return target ? (
                <li key={`${h.kind}:${h.personId ?? h.orgId ?? h.member?.memberId}`}>
                  <button type="button" disabled={busy} onClick={() => leaveFor(target)} className="flex min-h-[56px] w-full flex-col justify-center px-4 py-2 text-left hover:bg-ms-blue/5 dark:hover:bg-ms-night-line/60">
                    <span className="font-semibold">{h.name}</span>
                    <span className={`text-[14px] ${dim}`}>{[h.kind === "company" ? "Company" : h.company, h.member ? stageName(h.member.stage) : "On file, not on the pipeline"].filter(Boolean).join(" · ")}</span>
                  </button>
                </li>
              ) : null;
            })}
          </ul>
        ) : null}
        {!f.stage && !f.q.trim() ? (
          <p className="flex gap-4">
            {tiles.out
              .filter((s) => (counts.stages[s.key] ?? 0) > 0)
              .map((s) => (
                <button key={s.key} type="button" className={link} onClick={() => touch({ stage: s.key })}>
                  {`${s.label} (${counts.stages[s.key]})`}
                </button>
              ))}
          </p>
        ) : null}
      </div>
      {undo ? <UndoBar text={undo.text} above={above} disabled={held} onUndo={() => void takeBack(undo)} /> : null}
    </div>
  );
}

/** The More card's width in px (w-72). */
const CARD_WIDTH = 288;

function MoreMenu({
  order,
  onOrder,
  group,
  onGroup,
  imports,
  importLabel,
  onImport,
}: {
  order: string;
  onOrder(value: string): void;
  /** null: this CRM has no groups. */
  group: GroupChoice | null;
  onGroup(group: GroupChoice): void;
  imports: ImportInfo[];
  importLabel: string | null;
  onImport(label: string | null): void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  // The button can wrap to the start of a line: the card opens to the right when it fits there, else to the left.
  const [toLeft, setToLeft] = useState(false);
  const toggle = () => {
    const at = button.current?.getBoundingClientRect();
    const pane = button.current?.closest(".overflow-y-auto")?.getBoundingClientRect();
    if (at) setToLeft(at.left + CARD_WIDTH > (pane?.right ?? window.innerWidth) - 16);
    setOpen((o) => !o);
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const pick = (label: string, value: string, onPick: (v: string) => void, options: [string, string][]) => (
    <label className={`flex flex-col gap-1 text-[14px] font-medium ${dim}`}>
      {label}
      <select
        value={value}
        onChange={(e) => {
          onPick(e.target.value);
        }}
        className={`${field} h-11 w-full`}
      >
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div ref={box} className="relative">
      <button ref={button} type="button" aria-expanded={open} onClick={toggle} className={chip(false)}>
        More
        <span aria-hidden="true" className="text-[11px]">
          ▾
        </span>
      </button>
      {open ? (
        <div role="group" aria-label="More" className={`${card} absolute ${toLeft ? "right-0" : "left-0"} top-12 z-20 flex w-72 flex-col gap-3 p-4 shadow-lg`}>
          {pick("Order", order, onOrder, ORDERS.map((o) => [o.value, o.label]))}
          {group === null ? null : pick("Group", group, (v) => onGroup(v as GroupChoice), GROUPS)}
          {imports.length === 0 && importLabel === null
            ? null
            : pick("Import", importLabel ?? "", (v) => onImport(v || null), [
                ["", "Everyone"],
                ...(importLabel !== null && !imports.some((i) => i.label === importLabel) ? [[importLabel, importLabel] as [string, string]] : []),
                ...imports.map((i): [string, string] => [i.label, `${i.label} (${i.count})`]),
              ])}
        </div>
      ) : null}
    </div>
  );
}
