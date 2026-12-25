"use client";

import { useRef, useState, type ReactNode } from "react";
import type { Todo } from "./api";
import { primaryButton } from "./styles";
import { addDays, bucketOf, formatDay, localToday } from "./todoDates";
import { useSwipe } from "./useSwipe";

/** When the to-do is due, in a few words. */
function dueWords(todo: Todo, today: string): string {
  if (!todo.dueDate) return "No date";
  const bucket = bucketOf(todo.dueDate, today);
  if (bucket === "overdue") return `Overdue · ${formatDay(todo.dueDate)}`;
  if (bucket === "today") return "Due today";
  return `Due ${formatDay(todo.dueDate)}`;
}

const movedWords = (n: number) => (n < 2 ? "" : n === 2 ? "moved twice" : `moved ${n} times`);

/** A stretch of time with more to-dos than this shows one bar that fills, not a segment for each. */
const SEGMENTS_MAX = 12;

const big = "min-h-[60px] flex-1 rounded-2xl px-4 text-[19px] font-semibold disabled:opacity-50";
const quiet =
  "min-h-[44px] rounded-xl px-3 text-[16px] font-medium text-ms-blue active:bg-neutral-100 disabled:opacity-50 dark:text-ms-marigold dark:active:bg-white/10";
const option =
  "min-h-[52px] flex-1 rounded-2xl bg-neutral-200/80 px-3 text-[17px] font-semibold text-neutral-900 active:bg-neutral-300 disabled:opacity-50 dark:bg-white/10 dark:text-white dark:active:bg-white/20";

// One to-do filling the whole screen, to act on: Done, or Later (tomorrow, next week, a date). It is a
// layer over the page (the top row and the bottom bar are under it), so the page itself is not
// changed and comes back as it was. A swipe to the left or right steps to the next or the one
// before; a swipe down, or the cross, goes back to the view.
export default function TodoCard({
  todo,
  index,
  total,
  run,
  from,
  disabled = false,
  onDone,
  onLater,
  onNext,
  onPrev,
  onBack,
  onEdit,
  onOpenContact,
  onPrepare,
  onAsk,
  notices,
  undo,
  children,
}: {
  todo: Todo;
  /** Where this to-do stands among all the open ones, from 0. */
  index: number;
  total: number;
  /** Where it stands in its own stretch of time (overdue, today, …), from 0, and how many that holds. */
  run: { index: number; count: number };
  /** The side the card comes in from; null for no movement. */
  from: "left" | "right" | null;
  /** Done and Later write: they wait while Ask is busy. */
  disabled?: boolean;
  onDone(): void;
  onLater(dueDate: string, words: string): void;
  onNext(): void;
  onPrev(): void;
  onBack(): void;
  onEdit(): void;
  onOpenContact?(): void;
  onPrepare?(): void;
  /** Opens Ask over the card. */
  onAsk?(): void;
  /** What the last write said (a failure, a notice), shown at the top of the card. */
  notices?: ReactNode;
  /** The Undo bar for the card just acted on, shown just above Done and Later. */
  undo?: ReactNode;
  /** What stands over the card: the what-happened sheet. */
  children?: ReactNode;
}) {
  const [later, setLater] = useState(false);
  const today = localToday();
  const layer = useRef<HTMLDivElement>(null);
  // The layer scrolls on its own (a very long to-do): a swipe down goes back only from its top.
  const swipe = useSwipe({ onLeft: onNext, onRight: onPrev, onDown: onBack, atTop: () => (layer.current?.scrollTop ?? 0) <= 0 });
  const overdue = bucketOf(todo.dueDate, today) === "overdue";
  const moved = movedWords(todo.movedCount);
  const c = todo.contact;
  const who = c ? (c.company ? `${c.name} · ${c.company}` : c.name) : null;
  const segmented = run.count <= SEGMENTS_MAX;

  return (
    <div
      ref={layer}
      {...swipe}
      data-full-bleed
      className="fixed inset-0 z-[15] flex flex-col overflow-y-auto overscroll-contain bg-ms-paper px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))] dark:bg-ms-night"
    >
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col">
        {/* Where this to-do stands in its stretch of time: a segment for each, or one bar that fills. */}
        <div aria-hidden="true" data-run className="flex gap-1">
          {segmented ? (
            Array.from({ length: run.count }, (_, i) => (
              <span
                key={i}
                className={`h-[3px] flex-1 rounded-full ${
                  i < run.index ? "bg-ms-blue dark:bg-ms-marigold" : i === run.index ? "bg-neutral-900 dark:bg-white" : "bg-neutral-300 dark:bg-white/20"
                }`}
              />
            ))
          ) : (
            <span className="h-[3px] flex-1 overflow-hidden rounded-full bg-neutral-300 dark:bg-white/20">
              <span className="block h-full rounded-full bg-ms-blue dark:bg-ms-marigold" style={{ width: `${Math.round(((run.index + 1) / run.count) * 100)}%` }} />
            </span>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[14px] tabular-nums text-neutral-500 dark:text-neutral-400">{`${index + 1} of ${total}`}</span>
          <button
            type="button"
            aria-label="Back to To do"
            onClick={onBack}
            className="-mr-2 flex h-11 w-11 items-center justify-center rounded-full text-neutral-500 active:bg-neutral-200/70 dark:text-neutral-300 dark:active:bg-white/10"
          >
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        {notices}

        <article
          aria-label={todo.title}
          className={`flex flex-1 flex-col gap-6 pt-6 ${
            from === "right" ? "motion-safe:animate-ms-in-right" : from === "left" ? "motion-safe:animate-ms-in-left" : ""
          }`}
        >
          <div className="flex flex-col gap-4">
            <p className={`text-[15px] font-semibold ${overdue ? "text-red-700 dark:text-red-300" : "text-neutral-500 dark:text-neutral-400"}`}>
              {[dueWords(todo, today), moved].filter(Boolean).join(" · ")}
            </p>
            <h2 className="break-words text-[34px] font-semibold leading-[1.15] text-neutral-900 dark:text-white">{todo.title}</h2>
            {who && onOpenContact ? (
              <button
                type="button"
                onClick={onOpenContact}
                className="-mx-2 min-h-[44px] self-start break-words rounded-xl px-2 text-left text-[18px] font-medium text-ms-blue active:bg-neutral-100 dark:text-ms-marigold dark:active:bg-white/10"
              >
                {who}
              </button>
            ) : who ? (
              <p className="break-words text-[18px] text-neutral-600 dark:text-neutral-300">{who}</p>
            ) : null}
          </div>

          <div className="mt-auto flex flex-col gap-3">
            {undo}
            {later ? (
              <div role="group" aria-label="Later" className="flex flex-col gap-2">
                <div className="flex gap-2">
                  <button type="button" disabled={disabled} className={option} onClick={() => onLater(addDays(today, 1), "tomorrow")}>
                    Tomorrow
                  </button>
                  <button type="button" disabled={disabled} className={option} onClick={() => onLater(addDays(today, 7), "next week")}>
                    Next week
                  </button>
                </div>
                <label className={`${option} flex items-center justify-between gap-2`}>
                  <span className="whitespace-nowrap">Pick a date</span>
                  <input
                    type="date"
                    aria-label="Pick a date"
                    min={addDays(today, 1)}
                    disabled={disabled}
                    onChange={(e) => {
                      const day = e.target.value;
                      if (/^\d{4}-\d{2}-\d{2}$/.test(day)) onLater(day, formatDay(day));
                    }}
                    className="min-h-[44px] min-w-0 bg-transparent text-[16px] text-neutral-900 focus:outline-none dark:text-white dark:[color-scheme:dark]"
                  />
                </label>
              </div>
            ) : (
              <div className="flex gap-3">
                <button type="button" disabled={disabled} onClick={onDone} className={`${primaryButton} ${big} !w-auto`}>
                  Done
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => setLater(true)}
                  className={`${big} bg-neutral-200/80 text-neutral-900 active:bg-neutral-300 dark:bg-white/10 dark:text-white dark:active:bg-white/20`}
                >
                  Later
                </button>
              </div>
            )}
            <div className="flex min-h-[48px] items-center justify-between gap-2">
              <div className="-ml-3 flex gap-1">
                {later ? (
                  <button type="button" className={quiet} onClick={() => setLater(false)}>
                    Cancel
                  </button>
                ) : (
                  <>
                    {c && onPrepare ? (
                      <button type="button" disabled={disabled} className={quiet} onClick={onPrepare}>
                        Prepare me
                      </button>
                    ) : null}
                    <button type="button" className={quiet} onClick={onEdit}>
                      Edit
                    </button>
                  </>
                )}
              </div>
              {onAsk ? (
                <button
                  type="button"
                  aria-label="Ask Monsoon"
                  onClick={onAsk}
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-ms-blue text-white shadow-md shadow-black/25 active:bg-ms-blue-deep dark:bg-ms-marigold dark:text-ms-on-marigold dark:active:bg-ms-marigold-deep"
                >
                  <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 5.5h16v10.5H10.5L6 20v-4H4z" />
                  </svg>
                </button>
              ) : null}
            </div>
          </div>
        </article>
      </div>
      {children}
    </div>
  );
}
