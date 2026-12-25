"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoardDot, BoardStage } from "@/lib/monsoon/sift";
import { loadBoard, type EstateInfo, type GroupChoice } from "./api";
import type { ContactTarget } from "./ContactsPanel";
import MonsoonLoader from "./MonsoonLoader";
import { card, secondaryButton } from "./styles";
import { useSwipe } from "./useSwipe";

const FAILURE = "Could not reach the server. Check signal and try again.";
/** A stage with this many contacts or fewer starts open; a larger one starts as one line. */
const OPEN_MAX = 30;

// Which stage each contact was in at the last look, per pipeline, so a contact that has moved since
// can be shown dropping into its new stage. Kept while the app is open (the view itself is taken
// off screen whenever a contact is opened).
const lastSeen = new Map<string, Map<string, string>>();
// The board as last read, per pipeline, group and role, kept while the app is open: coming back to
// the view shows it at once and the fresh read replaces it when it arrives.
const lastBoard = new Map<string, BoardStage[]>();
/** Forgets every picture kept: the session is over, or another person has signed in. */
export function forgetBoards(): void {
  lastSeen.clear();
  lastBoard.clear();
}

const storeKey = (estate: string) => `monsoon.view.${estate}`;

/** The stages opened or closed by hand in this browser: stage key to open. */
function readChoices(estate: string): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(storeKey(estate));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>;
  } catch {
    return {};
  }
}

const seenKey = (estate: string) => `monsoon.view.seen.${estate}`;

/** When this pipeline's view was last read in this browser (the server's `asOf`), or undefined. */
function readSeen(estate: string): string | undefined {
  try {
    const raw = window.localStorage.getItem(seenKey(estate));
    return raw && !Number.isNaN(Date.parse(raw)) ? raw : undefined;
  } catch {
    return undefined;
  }
}

function keepChoices(estate: string, choices: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(storeKey(estate), JSON.stringify(choices));
  } catch {
    // Private mode or a full store: the choice lasts for this visit only.
  }
}

const targetOfDot = (d: BoardDot): ContactTarget => (d.personId ? { personId: d.personId } : { memberId: d.memberId });

// The pipeline drawn top to bottom, like rain: each stage is a line (its name, its count and a bar as
// long as the stage is full) that opens into a dot for every contact. Early stages are wide and late
// ones narrow, so the funnel draws itself. A tap on a dot names the contact; Open opens them.
export default function MonsoonView({
  estate,
  group,
  role,
  slideIn,
  onOpen,
  onShowStage,
  onUnauthorized,
  reloadSignal,
}: {
  estate: EstateInfo;
  group: GroupChoice;
  /** Only the contacts of this role (the prospect type); absent or empty for every role. */
  role?: string;
  /** True when the view is come back to from a contact: it slides in from the left. */
  slideIn?: boolean;
  /** Opens a contact; `stage` is everyone in that contact's stage in the order of the dots, for stepping on from it. */
  onOpen(target: ContactTarget, stage: ContactTarget[]): void;
  /** Shows the list of everyone in that stage (a stage holds more contacts than it has dots). */
  onShowStage(stage: string): void;
  onUnauthorized(): void;
  reloadSignal?: number;
}) {
  const lookKey = `${estate.key}|${group}|${role ?? ""}`;
  const [stages, setStages] = useState<BoardStage[] | null>(() => lastBoard.get(lookKey) ?? null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [choices, setChoices] = useState<Record<string, boolean>>(() => readChoices(estate.key));
  const [picked, setPicked] = useState<string | null>(null);
  // How far the picked dot's name is moved sideways from its dot, so the whole name stays on the card;
  // null until it has been measured (the name then sits centred under the dot).
  const [nudge, setNudge] = useState<number | null>(null);
  const boardRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const name = nameRef.current;
    const board = boardRef.current?.getBoundingClientRect();
    const dot = name?.parentElement?.getBoundingClientRect();
    if (!name || !board || !dot || board.width === 0) return setNudge(null);
    const width = name.getBoundingClientRect().width;
    const centred = dot.width / 2 - width / 2;
    const least = board.left + 8 - dot.left;
    const most = board.right - 8 - width - dot.left;
    setNudge(Math.max(least, Math.min(centred, most)));
  }, [picked]);
  const [dropped, setDropped] = useState<Set<string>>(() => new Set());
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    let live = true;
    setFailed(false);
    // Another group or role: what is kept for it shows meanwhile, or the loader if nothing is.
    setStages(lastBoard.get(lookKey) ?? null);
    loadBoard(estate.key, group, role || undefined, readSeen(estate.key)).then(
      (res) => {
        if (!live) return;
        // Signed out, not allowed or gone: nothing kept for it is shown again.
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          lastBoard.delete(lookKey);
          lastSeen.delete(lookKey);
          setStages(null);
          return res.status === 401 ? unauthorizedRef.current() : setFailed(true);
        }
        if (res.status === 200 && res.body && "board" in res.body) {
          const board = res.body.board;
          const before = lastSeen.get(lookKey);
          const now = new Map<string, string>();
          const moved = new Set<string>();
          for (const s of board) {
            for (const d of s.dots) {
              now.set(d.memberId, s.key);
              const was = before?.get(d.memberId);
              // Moved since the last look in this visit, or added or moved since the last visit: it rains in.
              if ((was !== undefined && was !== s.key) || d.fresh) moved.add(d.memberId);
            }
          }
          lastSeen.set(lookKey, now);
          lastBoard.set(lookKey, board);
          if (res.body.asOf) {
            try {
              window.localStorage.setItem(seenKey(estate.key), res.body.asOf);
            } catch {
              // Private mode or a full store: the next visit rains in a little more than it should.
            }
          }
          // Added to, never cleared, so a dot already falling is not cut short by a second read.
          setDropped((prev) => (moved.size === 0 ? prev : new Set([...prev, ...moved])));
          setStages(board);
          return;
        }
        // The server or the network failed: with an earlier picture on screen that is silent, and the picture stays.
        if (!lastBoard.has(lookKey)) setFailed(true);
      },
      () => {
        if (live && !lastBoard.has(lookKey)) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
    // lookKey is estate, group and role together.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookKey, tick, reloadSignal]);

  // A swipe to the left opens the contact whose dot is picked; with none picked, the first contact of
  // the stage the swipe was made on (the dots run high priority first).
  const swipedOn = useRef<string | null>(null);
  const openDot = (d: BoardDot) => {
    const stage = stages?.find((s) => s.dots.some((x) => x.memberId === d.memberId));
    onOpen(targetOfDot(d), (stage?.dots ?? [d]).map(targetOfDot));
  };
  const swipe = useSwipe({
    onLeft: () => {
      const pickedDot = picked === null ? null : stages?.flatMap((s) => s.dots).find((d) => d.memberId === picked);
      const first = pickedDot ?? stages?.find((s) => s.key === swipedOn.current)?.dots[0];
      if (first) openDot(first);
    },
  });

  if (failed) {
    return (
      <div className="flex flex-col gap-3">
        <p role="alert" className="px-1 text-red-700 dark:text-red-300">
          {FAILURE}
        </p>
        <button type="button" onClick={() => setTick((n) => n + 1)} className={secondaryButton}>
          Retry
        </button>
      </div>
    );
  }
  if (stages === null) {
    return (
      <p className="flex items-center gap-2 px-1 text-neutral-500 dark:text-neutral-400">
        <MonsoonLoader className="h-7 w-7" />
        Loading…
      </p>
    );
  }

  const fullest = Math.max(1, ...stages.map((s) => s.count));
  const isOpen = (s: BoardStage) => choices[s.key] ?? (s.count > 0 && s.count <= OPEN_MAX);
  const toggle = (s: BoardStage) => {
    const next = { ...choices, [s.key]: !isOpen(s) };
    setChoices(next);
    keepChoices(estate.key, next);
    setPicked(null);
  };

  return (
    <section
      ref={boardRef}
      aria-label="Monsoon view"
      {...swipe}
      onTouchStart={(e) => {
        swipedOn.current = (e.target as Element).closest?.("[data-stage]")?.getAttribute("data-stage") ?? null;
        swipe.onTouchStart(e);
      }}
      className={`${card} divide-y divide-black/5 dark:divide-white/10 ${slideIn ? "motion-safe:animate-ms-in-left" : ""}`}
    >
      {stages.map((s, i) => {
        const open = isOpen(s);
        const more = s.count - s.dots.length;
        return (
          <div key={s.key} data-stage={s.key}>
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${s.label}, ${s.count} ${s.count === 1 ? "contact" : "contacts"}`}
              onClick={() => toggle(s)}
              className={`flex min-h-[48px] w-full items-center gap-3 px-4 py-2 text-left active:bg-neutral-100 dark:active:bg-white/10 ${
                i === 0 ? "rounded-t-2xl" : ""
              } ${i === stages.length - 1 && !(open && s.count > 0) ? "rounded-b-2xl" : ""}`}
            >
              <span className="w-[7.5rem] shrink-0 break-words text-[16px] font-semibold text-neutral-900 dark:text-white">{s.label}</span>
              <span className="w-10 shrink-0 text-right text-[16px] tabular-nums text-neutral-600 dark:text-neutral-300">{s.count}</span>
              {s.added > 0 || s.movedIn > 0 ? (
                <span
                  data-week
                  title={[s.added > 0 ? `${s.added} added in the last 7 days` : "", s.movedIn > 0 ? `${s.movedIn} moved in in the last 7 days` : ""].filter(Boolean).join(", ")}
                  className="flex shrink-0 gap-1.5 text-[13px] font-semibold tabular-nums text-ms-blue dark:text-ms-marigold"
                >
                  {s.added > 0 ? <span>{`+${s.added}`}</span> : null}
                  {s.movedIn > 0 ? <span>{`↓${s.movedIn}`}</span> : null}
                </span>
              ) : null}
              <span className="flex min-w-0 flex-1 justify-center">
                {!open && s.count > 0 ? (
                  <span
                    data-bar
                    className="block h-2 rounded-full bg-ms-blue/35 dark:bg-white/30"
                    style={{ width: `${Math.max(3, Math.round((s.count / fullest) * 100))}%` }}
                  />
                ) : null}
              </span>
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 text-neutral-500 transition-transform dark:text-neutral-400 ${open ? "rotate-90" : ""}`}>
                <path d="M9 6l6 6-6 6" />
              </svg>
            </button>
            {open && s.count > 0 ? (
              <div className="flex flex-wrap items-center justify-center gap-0.5 px-4 pb-3">
                {s.dots.map((d) => (
                  <span key={d.memberId} className="relative flex">
                    <button
                      type="button"
                      aria-label={d.name}
                      aria-pressed={d.memberId === picked}
                      title={d.company ? `${d.name} · ${d.company}` : d.name}
                      {...(dropped.has(d.memberId) ? { "data-dropped": "" } : {})}
                      onClick={() => setPicked(d.memberId === picked ? null : d.memberId)}
                      className={`relative flex h-8 w-8 items-center justify-center rounded-full ${
                        dropped.has(d.memberId) ? "motion-safe:animate-ms-drop" : ""
                      } ${d.memberId === picked ? "bg-neutral-200 dark:bg-white/15" : ""}`}
                    >
                      {dropped.has(d.memberId) ? (
                        <span aria-hidden="true" className="absolute h-4 w-4 rounded-full border-2 border-ms-blue opacity-0 motion-safe:animate-ms-ripple dark:border-ms-marigold" />
                      ) : null}
                      <span
                        {...(d.high ? { "data-high": "" } : {})}
                        className={`block h-4 w-4 rounded-full ${
                          d.high ? "bg-ms-blue dark:bg-ms-marigold" : "bg-ms-blue/30 dark:bg-white/45"
                        }`}
                      />
                    </button>
                    {/* The picked dot's name floats just under it; a tap on the name opens the contact, as a swipe to the left does. */}
                    {d.memberId === picked ? (
                      <button
                        ref={nameRef}
                        type="button"
                        style={nudge === null ? undefined : { left: nudge }}
                        aria-label={`Open ${d.name}`}
                        onClick={() => openDot(d)}
                        className={`absolute top-full z-10 max-w-[16rem] truncate rounded-full bg-white px-3 py-1 text-[14px] font-semibold text-neutral-900 shadow-md ring-1 ring-black/10 dark:bg-ms-night-line dark:text-white dark:ring-white/20 ${
                          nudge === null ? "left-1/2 -translate-x-1/2" : ""
                        }`}
                      >
                        {d.company ? `${d.name} · ${d.company}` : d.name}
                      </button>
                    ) : null}
                  </span>
                ))}
                {more > 0 ? (
                  <button
                    type="button"
                    onClick={() => onShowStage(s.key)}
                    className="ml-1 flex h-8 items-center rounded-full px-3 text-[14px] font-semibold text-ms-blue active:bg-neutral-100 dark:text-ms-marigold dark:active:bg-white/10"
                  >
                    {`+ ${more} more`}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
