"use client";

import { useEffect, useRef, useState } from "react";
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
/** For tests: forget what was seen. */
export function forgetBoards(): void {
  lastSeen.clear();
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
  onOpen(target: ContactTarget): void;
  /** Shows the list of everyone in that stage (a stage holds more contacts than it has dots). */
  onShowStage(stage: string): void;
  onUnauthorized(): void;
  reloadSignal?: number;
}) {
  const [stages, setStages] = useState<BoardStage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [choices, setChoices] = useState<Record<string, boolean>>(() => readChoices(estate.key));
  const [picked, setPicked] = useState<string | null>(null);
  const [dropped, setDropped] = useState<Set<string>>(() => new Set());
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    let live = true;
    setFailed(false);
    loadBoard(estate.key, group, role || undefined).then(
      (res) => {
        if (!live) return;
        if (res.status === 401) return unauthorizedRef.current();
        if (res.status === 200 && res.body && "board" in res.body) {
          const board = res.body.board;
          const seenKey = `${estate.key}|${group}|${role ?? ""}`;
          const before = lastSeen.get(seenKey);
          const now = new Map<string, string>();
          const moved = new Set<string>();
          for (const s of board) {
            for (const d of s.dots) {
              now.set(d.memberId, s.key);
              const was = before?.get(d.memberId);
              if (was !== undefined && was !== s.key) moved.add(d.memberId);
            }
          }
          lastSeen.set(seenKey, now);
          setDropped(moved);
          setStages(board);
          return;
        }
        setFailed(true);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [estate.key, group, role, tick, reloadSignal]);

  // A swipe to the left opens the contact whose dot is picked, as the Open button does.
  const pickedDot = picked === null ? null : (stages?.flatMap((s) => s.dots).find((d) => d.memberId === picked) ?? null);
  const swipe = useSwipe({ onLeft: pickedDot ? () => onOpen(targetOfDot(pickedDot)) : undefined });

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
      aria-label="Monsoon view"
      {...swipe}
      className={`${card} divide-y divide-black/5 overflow-hidden dark:divide-white/10 ${slideIn ? "motion-safe:animate-ms-in-left" : ""}`}
    >
      {stages.map((s) => {
        const open = isOpen(s);
        const chosen = open ? (s.dots.find((d) => d.memberId === picked) ?? null) : null;
        const more = s.count - s.dots.length;
        return (
          <div key={s.key}>
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${s.label}, ${s.count} ${s.count === 1 ? "contact" : "contacts"}`}
              onClick={() => toggle(s)}
              className="flex min-h-[48px] w-full items-center gap-3 px-4 py-2 text-left active:bg-neutral-100 dark:active:bg-white/10"
            >
              <span className="w-[7.5rem] shrink-0 break-words text-[16px] font-semibold text-neutral-900 dark:text-white">{s.label}</span>
              <span className="w-10 shrink-0 text-right text-[16px] tabular-nums text-neutral-600 dark:text-neutral-300">{s.count}</span>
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
                  <button
                    key={d.memberId}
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
            {chosen ? (
              <div className="flex items-center justify-between gap-3 px-4 pb-3">
                <span className="min-w-0 break-words text-[16px] font-semibold text-neutral-900 dark:text-white">
                  {chosen.company ? `${chosen.name} · ${chosen.company}` : chosen.name}
                </span>
                <button
                  type="button"
                  aria-label={`Open ${chosen.name}`}
                  onClick={() => onOpen(targetOfDot(chosen))}
                  className="flex h-10 shrink-0 items-center rounded-full bg-ms-blue px-4 text-[15px] font-semibold text-white active:bg-ms-blue-deep dark:bg-ms-marigold dark:text-ms-on-marigold dark:active:bg-ms-marigold-deep"
                >
                  Open
                </button>
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
