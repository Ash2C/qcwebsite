"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Todo } from "./api";
import { card } from "./styles";
import type { TodoBucket } from "./todoDates";
import { useSwipe } from "./useSwipe";

export type TodoGroup = { bucket: TodoBucket; heading: string; todos: Todo[] };

/** A row this full or less opens as dots by default; a fuller one starts as a line. */
const OPEN_MAX = 30;
/** The most dots one row draws. */
const DOTS_MAX = 150;

const choicesKey = (estate: string) => `monsoon.todoview.${estate}`;
function readChoices(estate: string): Record<string, boolean> {
  try {
    const kept: unknown = JSON.parse(
      localStorage.getItem(choicesKey(estate)) ?? "{}",
    );
    return kept && typeof kept === "object"
      ? (kept as Record<string, boolean>)
      : {};
  } catch {
    return {};
  }
}
function keepChoices(estate: string, choices: Record<string, boolean>): void {
  try {
    localStorage.setItem(choicesKey(estate), JSON.stringify(choices));
  } catch {
    // No storage: the choice lasts while the view is open.
  }
}

// The open to-dos drawn as the Monsoon view draws the pipeline: a line for each stretch of time
// (overdue first), its count, and a dot for every to-do. A tap on a dot names the to-do; a swipe to
// the left anywhere on the page (the view, the space under it down to the bottom bar, the top row)
// opens the picked to-do, else the very first one (the most overdue), as a card.
export default function TodoMonsoon({
  estateKey,
  groups,
  slideIn,
  dimmed,
  onOpen,
  onShowList,
}: {
  estateKey: string;
  groups: TodoGroup[];
  /** True when the view is come back to from a card: it slides in from the left. */
  slideIn?: boolean;
  /** The list is being read again and what is shown is not fresh. */
  dimmed?: boolean;
  onOpen(id: string): void;
  /** A row holds more to-dos than it draws dots: the list shows them all. */
  onShowList(): void;
}) {
  const [choices, setChoices] = useState<Record<string, boolean>>(() =>
    readChoices(estateKey),
  );
  const [picked, setPicked] = useState<string | null>(null);
  // How far the picked dot's title is moved sideways from its dot, so all of it stays on the card.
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
  }, [picked, groups]);

  const swipe = useSwipe({
    onLeft: () => {
      const all = groups.flatMap((g) => g.todos);
      const first =
        (picked === null ? undefined : all.find((t) => t.id === picked)) ??
        all[0];
      if (first) onOpen(first.id);
    },
  });
  // The swipe is listened for on the whole page, not only on the view: the page's own padding lies
  // between the view and the bottom bar, and the thumb should not have to find a line. What stands
  // over the page (the bottom bar, the Ask window, a menu) is outside it and keeps its own touches.
  const swipeRef = useRef(swipe);
  swipeRef.current = swipe;
  useEffect(() => {
    const onPage = (e: TouchEvent) => {
      const page = document.querySelector("main");
      return !page || (e.target instanceof Node && page.contains(e.target));
    };
    const start = (e: TouchEvent) => {
      if (onPage(e)) swipeRef.current.onTouchStart(e as never);
    };
    const end = (e: TouchEvent) => swipeRef.current.onTouchEnd(e as never);
    const cancel = () => swipeRef.current.onTouchCancel();
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchend", end, { passive: true });
    document.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", cancel);
    };
  }, []);

  const fullest = Math.max(1, ...groups.map((g) => g.todos.length));
  const isOpen = (g: TodoGroup) =>
    choices[g.bucket] ?? (g.todos.length > 0 && g.todos.length <= OPEN_MAX);
  const toggle = (g: TodoGroup) => {
    const next = { ...choices, [g.bucket]: !isOpen(g) };
    setChoices(next);
    keepChoices(estateKey, next);
    setPicked(null);
  };

  return (
    <div data-swipe-area className="flex min-h-[55dvh] flex-1 flex-col">
      <section
        ref={boardRef}
        aria-label="To do view"
        className={`${card} divide-y divide-black/5 dark:divide-white/10 ${slideIn ? "motion-safe:animate-ms-in-left" : ""} ${dimmed ? "opacity-60" : ""}`}
      >
        {groups.map((g, i) => {
          const count = g.todos.length;
          const open = count > 0 && isOpen(g);
          const dots = g.todos.slice(0, DOTS_MAX);
          const more = count - dots.length;
          const late = g.bucket === "overdue" && count > 0;
          return (
            <div key={g.bucket} data-bucket={g.bucket}>
              <button
                type="button"
                aria-expanded={open}
                aria-label={`${g.heading}, ${count} ${count === 1 ? "to-do" : "to-dos"}`}
                disabled={count === 0}
                onClick={() => toggle(g)}
                className={`flex min-h-[48px] w-full items-center gap-3 px-4 py-2 text-left active:bg-neutral-100 dark:active:bg-white/10 ${
                  i === 0 ? "rounded-t-2xl" : ""
                } ${i === groups.length - 1 && !open ? "rounded-b-2xl" : ""}`}
              >
                <span
                  className={`w-[7.5rem] shrink-0 text-[16px] font-semibold ${count === 0 ? "text-neutral-400 dark:text-neutral-500" : "text-neutral-900 dark:text-white"}`}
                >
                  {g.heading}
                </span>
                <span
                  className={`w-10 shrink-0 text-right text-[16px] tabular-nums ${
                    late
                      ? "font-semibold text-red-700 dark:text-red-300"
                      : count === 0
                        ? "text-neutral-400 dark:text-neutral-500"
                        : "text-neutral-600 dark:text-neutral-300"
                  }`}
                >
                  {count}
                </span>
                <span className="flex min-w-0 flex-1 justify-center">
                  {!open && count > 0 ? (
                    <span
                      data-bar
                      className="block h-2 rounded-full bg-ms-blue/35 dark:bg-white/30"
                      style={{
                        width: `${Math.max(3, Math.round((count / fullest) * 100))}%`,
                      }}
                    />
                  ) : null}
                </span>
                <svg
                  aria-hidden="true"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={`shrink-0 text-neutral-500 transition-transform dark:text-neutral-400 ${open ? "rotate-90" : ""} ${count === 0 ? "invisible" : ""}`}
                >
                  <path d="M9 6l6 6-6 6" />
                </svg>
              </button>
              {open ? (
                <div className="flex flex-wrap items-center justify-center gap-0.5 px-4 pb-3">
                  {dots.map((t) => {
                    const high = t.contact?.priority === "high";
                    const words = t.contact
                      ? `${t.title} · ${t.contact.name}`
                      : t.title;
                    return (
                      <span key={t.id} className="relative flex">
                        <button
                          type="button"
                          aria-label={t.title}
                          aria-pressed={t.id === picked}
                          title={words}
                          onClick={() =>
                            setPicked(t.id === picked ? null : t.id)
                          }
                          className={`relative flex h-8 w-8 items-center justify-center rounded-full ${t.id === picked ? "bg-neutral-200 dark:bg-white/15" : ""}`}
                        >
                          <span
                            {...(high ? { "data-high": "" } : {})}
                            className={`block h-4 w-4 rounded-full ${high ? "bg-ms-blue dark:bg-ms-marigold" : "bg-ms-blue/30 dark:bg-white/45"}`}
                          />
                        </button>
                        {/* The picked dot's to-do floats just under it; a tap on it opens the card, as a swipe to the left does. */}
                        {t.id === picked ? (
                          <button
                            ref={nameRef}
                            type="button"
                            style={nudge === null ? undefined : { left: nudge }}
                            aria-label={`Open: ${t.title}`}
                            onClick={() => onOpen(t.id)}
                            className={`absolute top-full z-10 max-w-[18rem] truncate rounded-full bg-white px-3 py-1 text-[14px] font-semibold text-neutral-900 shadow-md ring-1 ring-black/10 dark:bg-ms-night-line dark:text-white dark:ring-white/20 ${
                              nudge === null ? "left-1/2 -translate-x-1/2" : ""
                            }`}
                          >
                            {words}
                          </button>
                        ) : null}
                      </span>
                    );
                  })}
                  {more > 0 ? (
                    <button
                      type="button"
                      onClick={onShowList}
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
    </div>
  );
}
