"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DriveFile, EstateInfo } from "../api";
import { useAskPage } from "../askPage";
import MonsoonLoader from "../MonsoonLoader";
import type { TodosState } from "../TodoPanel";
import { localToday } from "../todoDates";
import { arrange, nameOf, whoOf, type Arranged, type Grouping } from "./arrange";
import { driveKey, fromDrive, isShown, suggested } from "./controls";
import FileOrLink from "./FileOrLink";
import { isInSight, useOffScreen } from "./inSight";
import RainApprove from "./RainApprove";
import RainDirect, { RainBox, RainObjectives } from "./RainDirect";
import type { Editor } from "./RainDirections";
import RainStart, { COVERED } from "./RainStart";
import { selectedIds, type RainRow } from "./rainState";
import { alertText, muted, quiet } from "./rainStyles";
import type { Directing } from "./RainTodo";
import RainWaiting from "./RainWaiting";
import SendFolder from "./SendFolder";
import { researchFirst } from "./rainSession";
import { useRain, type Rain } from "./useRain";
import { useSettling } from "./useSettling";

const DOUBLE_TAP_MS = 500;
/** At once: the site scrolls smoothly, and a long way would outlast the pause for the buttons. */
const AT_TOP: ScrollIntoViewOptions = { block: "start", behavior: "instant" };

function editorOf({ typing: { open, words }, type }: Rain): Editor {
  return {
    open,
    words,
    toggle: (key) => type({ open: open === key ? null : key }),
    show: (key) => type({ open: key }),
    type: (key, next) => type({ words: { ...words, [key]: next } }),
    finish: (key) => {
      const { [key]: _, ...rest } = words;
      type({ open: null, words: rest });
    },
  };
}

/** Whether the cursor is in a field, Ask's included, or one is listening. */
const isTyping = () => !!document.activeElement?.matches("input, textarea") || document.querySelector('[aria-label^="Stop listening"]') !== null;

/** Changes whenever a button of the list appears, goes or moves; not when a row only gets on with its work. */
function layoutOf({ groups, sections, waiting, skipped, gone }: Arranged, files: DriveFile[] | null): string {
  const one = (row: RainRow) => {
    const buttons = row.phase === "idle" || row.phase === "failed" ? row.phase : "";
    return `${row.todoId}${buttons}${row.plan !== null}${row.material !== null}${driveKey(row.material)}${suggested(row, files)?.id ?? ""}`;
  };
  const all = [...groups, ...sections, ...(waiting ? [waiting] : [])].map((part) => part.items.map((item) => one(item.row)).join());
  return `${all.join("|")} ${skipped.length} ${gone.length}`;
}

/** The rows from the top of the page down. */
const onScreen = ({ groups, sections, waiting }: Arranged): string[] =>
  [...groups, ...sections, ...(waiting ? [waiting] : [])].flatMap((part) => part.items.map((item) => item.row.todoId));

// "Make it Rain": the viewer's open To Dos with a plan each, directed here, worked on together and
// approved one at a time. It stands in the To Do list's place and scrolls as the list does.
export default function RainView({ estate, personId, todos: state, readFailed, onClose, onUnauthorized, onChanged }: {
  estate: EstateInfo;
  personId: string;
  /** The tab's list as it is held: possibly another CRM's, or one kept in this browser. */
  todos: TodosState;
  /** The last read of the list failed. */
  readFailed: boolean;
  onClose(): void;
  onUnauthorized(): void;
  /** Reads the list again. */
  onChanged(): void;
}) {
  // Worked out here, never in an effect: one render with another CRM's list, or an old one, would close every row.
  const really = state.estate === estate.key && state.ready === true && state.loadedAt !== undefined;
  const todos = useMemo(() => (really ? state.open.filter((t) => t.mine) : null), [really, state.open]);
  const rain = useRain({ estateKey: estate.key, personId, todos, onUnauthorized, onChanged });
  const loaded = rain.loaded && todos !== null;
  const rows = loaded ? Object.values(rain.state.rows) : [];

  const read = useRef(onChanged);
  read.current = onChanged;
  useEffect(() => read.current(), []);

  const ready = rows.filter((row) => row.phase === "ready");
  const queued = rows.filter((row) => row.phase === "queued").length;
  const working = rows.filter((row) => row.phase === "working").length;
  const running = queued + working;
  // Said once for all rows that wait: Claude cannot help until the user has done something, or later.
  const stopped = queued > 0 ? rain.state.stopped : null;
  // The card stays on its row until that row is no longer ready, whatever else gets ready meanwhile.
  const [showing, setShowing] = useState(false);
  const onCard = useRef<string | null>(null);
  const current = showing ? (ready.find((row) => row.todoId === onCard.current) ?? ready.at(0) ?? null) : null;
  if (loaded) onCard.current = current?.todoId ?? null;

  const editor = editorOf(rain);
  const [files, setFiles] = useState<DriveFile[] | null>(null); // in Ready to send
  const [rereads, setRereads] = useState(0); // of that folder, asked for by a card
  const { box, goodFit } = rain.typing; // goodFit stays after use: rows that fail later need the same answer
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => {
    editor.show(null); // it may be in what folds away
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  // Plans that arrive regroup the rows, but not while the user is busy in one.
  const grouping = useRef<Grouping>([]);
  const today = localToday();
  // An open field or "File or link" holds the grouping, for as long as it is on screen.
  const held = arrange(rows, todos ?? [], today, editor.open === null ? null : grouping.current);
  const editing = editor.open !== null && isShown(editor.open, held, opened);
  const arranged = editor.open === null || editing ? held : arrange(rows, todos ?? [], today, null);
  grouping.current = arranged.grouping;
  // Once gone it does not open again when its row returns.
  const orphan = loaded && editor.open !== null && !editing;
  const { type } = rain;
  useEffect(() => {
    if (orphan) type({ open: null });
  }, [orphan, type]);

  // The first card would push the list down. It comes by itself only where the user sees it come and is not
  // busy below; otherwise it waits for "n ready". Decided before the browser paints.
  const place = useRef<HTMLDivElement>(null);
  const { above } = useAskPage();
  const heading = useRef<HTMLHeadingElement>(null);
  // The desktop's pane still stands where the To Do list was: to its top first, as what is in sight counts from there.
  useLayoutEffect(() => {
    if (above !== "pane") return;
    const pane = heading.current?.closest("[data-pane-scroller]");
    if (pane) pane.scrollTop = 0;
    if (!isTyping()) heading.current?.focus({ preventScroll: true });
    // only as the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const known = useRef<string[]>([]);
  const readyIds = ready.map((row) => row.todoId).join(" ");
  const inUse = editing || box.trim() !== "" || (rain.needsObjectives !== null && goodFit.trim() !== "");
  useLayoutEffect(() => {
    const ids = readyIds === "" ? [] : readyIds.split(" ");
    const isNew = ids.some((id) => !known.current.includes(id));
    known.current = ids;
    if (ids.length === 0) setShowing(false);
    else if (isNew && !inUse && !isTyping() && isInSight(place.current)) setShowing(true);
    // inUse is read when a result gets ready; the card does not jump in when the user is done
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyIds]);
  const away = useOffScreen(place, current !== null);
  const outOfSight = current === null || away ? ready.length : 0;
  const [brought, setBrought] = useState(0);
  useLayoutEffect(() => {
    if (brought > 0) place.current?.scrollIntoView?.(AT_TOP);
  }, [brought]);
  // The next card starts at its top, not with its approve button under the thumb that dealt with the last one.
  const dealt = useRef<string | null>(null);
  const deal = (act: (id: string) => void) => {
    if (!current) return;
    dealt.current = current.todoId;
    act(current.todoId);
  };
  const shownId = current?.todoId ?? null;
  const before = useRef(shownId);
  useLayoutEffect(() => {
    const follows = before.current !== null && before.current === dealt.current;
    before.current = shownId;
    dealt.current = null;
    // Typing anywhere, Ask included, keeps the page where it is.
    if (follows && shownId !== null && !isTyping() && !isInSight(place.current)) place.current?.scrollIntoView?.(AT_TOP);
  }, [shownId]);
  // Beside Back, where a line that comes and goes moves nothing.
  const total = ready.length + running;
  const status = rain.planning && loaded ? "Planning…" : rain.pausing && queued > 0 ? "Claude is busy. Waiting…" : current === null && total > 0 ? `${ready.length} of ${total} ready` : null;

  const empty = [arranged.groups, arranged.sections, arranged.skipped, arranged.gone].every((part) => part.length === 0) && arranged.waiting === null;

  // A second tap on "Use plan" takes it back, but a double tap is one.
  const used = useRef({ key: "", at: -DOUBLE_TAP_MS });
  const usePlans: Directing["usePlans"] = (key, those, on, group) => {
    const now = performance.now();
    if (used.current.key === key && now - used.current.at < DOUBLE_TAP_MS) return;
    used.current = { key, at: now };
    // Each its own: the plans in a group can differ in a word, and triage must recognise its plan as such.
    const ids = new Map<string, string[]>();
    for (const row of those) if (row.plan) ids.set(row.plan.plan, [...(ids.get(row.plan.plan) ?? []), row.todoId]);
    for (const [plan, members] of ids) rain.use(members, on ? "" : plan, group);
    // Each its own file as well, and only the one shown as its suggestion.
    for (const row of those) {
      const file = suggested(row, files);
      if (!on && file) rain.attach([row.todoId], fromDrive(file));
      if (on && row.material?.kind === "drive" && row.material.id === row.plan?.fileId) rain.attach([row.todoId], null);
    }
  };

  const chosen = selectedIds(rain.state);
  const selected = chosen.length;
  const uses = chosen.reduce((n, id) => n + (researchFirst(rain.state.rows[id].plan?.kind) ? 2 : 1), 0);
  const { undo } = rain.state;
  const layout = [
    layoutOf(arranged, files), editor.open, [...opened].join(), readFailed, rain.say, undo !== null, rain.needsObjectives !== null, selected > 0, brought, stopped !== null,
    current === null && ready.length > 0, // not "out of sight": scrolling moves nothing but the bar
  ].join(" ");
  const guard = useSettling("page", loaded ? layout : "");
  const around = { approving: rain.approving, approvalEnded: rain.approvalEnded, attempting: rain.attempting, onChanged, onUnauthorized };

  // On screen with it. What leaving the page would lose: text in a field or on the card, and what is selected.
  const listed = loaded && !empty;
  const typed = [box, goodFit, ...Object.values(editor.words)].some((words) => words.trim() !== "");

  const item = current && { row: current, todo: todos?.find((t) => t.id === current.todoId) ?? null };
  const result = current?.sealed?.result;
  // The text of a result is written with its link in it, so from then on only a file can come or go.
  const file =
    item && current && result?.kind === "message" && result.channel !== null && current.material?.kind !== "link" ? (
      <FileOrLink
        key={current.todoId}
        filesOnly
        name={nameOf(item)}
        material={current.material}
        prominent={current.plan?.needsFile}
        onAttach={(material) => rain.attach([current.todoId], material)}
        files={files}
      />
    ) : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <div className="flex items-center justify-between gap-2">
          <button type="button" onClick={onClose} className="flex min-h-[44px] items-center gap-1.5 px-1 text-[16px] font-medium text-ms-blue dark:text-ms-marigold">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 5l-7 7 7 7" />
            </svg>
            Back
          </button>
          {status ? <p role="status" className={`${muted} px-1`}>{status}</p> : null}
        </div>
        <h2 ref={heading} tabIndex={-1} className="px-1 font-display outline-none text-[26px] font-normal">Make it Rain</h2>
      </div>
      {/* Back never moves, so it needs no pause. */}
      <div onClickCapture={guard} className="flex min-w-0 flex-col gap-4">
        {readFailed ? (
          <div className="flex items-center justify-between gap-2">
            <p role="status" className={`${muted} px-1`}>{loaded ? "Could not refresh the list." : "Could not load to-dos. Check signal."}</p>
            <button type="button" className={`${quiet} shrink-0`} onClick={onChanged}>
              Retry
            </button>
          </div>
        ) : null}

        {/* These two stay mounted with nothing to show, so the first thing that appears in them gets its pause too. */}
        {/* The card's place, there without one too, and then without a gap of its own. */}
        <div ref={place} className={`scroll-mt-[calc(1rem+env(safe-area-inset-top))] ${COVERED[above]} ${current ? "" : "-mb-4"}`}>
          <RainApprove
            {...around}
            row={current}
            who={item && whoOf(item)}
            position={ready.length}
            total={total}
            working={stopped === null ? running : working}
            estate={estate}
            onMaterial={file}
            onFile={(material) => current && rain.attach([current.todoId], material)}
            onFolder={() => setRereads((n) => n + 1)}
            onApproved={(handed) => deal((id) => rain.approved(id, handed))}
            onApplied={() => deal(rain.applied)}
            onChange={(words) => deal((id) => rain.change(id, words))}
            onSkip={() => deal((id) => rain.skip([id]))}
          />
        </div>
        <RainWaiting {...around} rows={rows} estate={estate} onSent={rain.sent} />

        {stopped !== null ? (
          <div className="flex items-center justify-between gap-2">
            <p role="alert" className={`${alertText} min-w-0 px-1`}>{stopped}</p>
            <button type="button" className={`${quiet} shrink-0`} onClick={rain.resume}>
              Try again
            </button>
          </div>
        ) : null}

        {!loaded ? (
          readFailed ? null : rain.elsewhere ? (
            <p role="status" className={`${muted} px-1`}>Open in another tab</p>
          ) : (
            <p className="flex items-center gap-2 px-1 text-neutral-500 dark:text-neutral-400">
              <MonsoonLoader className="h-7 w-7" />
              Loading…
            </p>
          )
        ) : empty ? (
          rows.some((row) => row.phase === "to_send") ? null : <p className={`${muted} px-1`}>Nothing left to do here.</p>
        ) : (
          <>
            <RainObjectives rain={rain} words={goodFit} onWords={(words) => type({ goodFit: words })} />
            <RainBox rain={rain} words={box} onWords={(words) => type({ box: words })} />
            <RainDirect arranged={arranged} d={{ rain, editor, today, files, usePlans }} opened={opened} onToggle={toggle} />
          </>
        )}
        {/* Mounted from the start, so it loads as the page opens. It comes in below the To Dos and moves none of them. */}
        <SendFolder estateKey={estate.key} shown={listed} unsaved={typed || editing || selected > 0 || current !== null} rereads={rereads} onFiles={setFiles} onUnauthorized={onUnauthorized} />
        {listed ? (
          <RainStart
            count={selected}
            uses={uses}
            ready={outOfSight}
            onReady={() => {
              setShowing(true);
              setBrought((n) => n + 1);
            }}
            settled={!rain.planning && working === 0 && (queued === 0 || stopped !== null)}
            onUnauthorized={onUnauthorized}
            onStart={() => {
              editor.show(null);
              rain.start(onScreen(arranged));
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
