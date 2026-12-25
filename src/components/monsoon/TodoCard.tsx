"use client";

import { useState } from "react";
import type { Todo } from "./api";
import { card, primaryButton } from "./styles";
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

const big =
  "min-h-[56px] flex-1 rounded-2xl px-4 text-[18px] font-semibold disabled:opacity-50";
const quiet =
  "min-h-[44px] rounded-xl px-3 text-[16px] font-medium text-ms-blue active:bg-neutral-100 disabled:opacity-50 dark:text-ms-marigold dark:active:bg-white/10";
const option =
  "min-h-[48px] flex-1 rounded-2xl bg-neutral-100 px-3 text-[16px] font-semibold text-neutral-900 active:bg-neutral-200 disabled:opacity-50 dark:bg-white/10 dark:text-white dark:active:bg-white/20";

// One to-do filling the screen, to act on: Done, or Later (tomorrow, next week, a date). A swipe to
// the left or right steps to the next or the one before; a swipe down goes back to the view.
export default function TodoCard({
  todo,
  index,
  total,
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
}: {
  todo: Todo;
  /** Where this to-do stands among the open ones, from 0. */
  index: number;
  total: number;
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
}) {
  const [later, setLater] = useState(false);
  const today = localToday();
  const swipe = useSwipe({ onLeft: onNext, onRight: onPrev, onDown: onBack });
  const overdue = bucketOf(todo.dueDate, today) === "overdue";
  const moved = movedWords(todo.movedCount);
  const c = todo.contact;
  const who = c ? (c.company ? `${c.name} · ${c.company}` : c.name) : null;

  return (
    <div {...swipe} className="-mx-1 flex flex-col gap-3 overflow-x-clip px-1">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] rounded-xl px-2 text-[16px] font-medium text-ms-blue active:bg-neutral-100 dark:text-ms-marigold dark:active:bg-white/10"
        >
          ‹ To do
        </button>
        <span className="px-2 text-[14px] tabular-nums text-neutral-500 dark:text-neutral-400">{`${index + 1} of ${total}`}</span>
      </div>

      <article
        key={todo.id}
        aria-label={todo.title}
        className={`${card} flex min-h-[46dvh] flex-col justify-between gap-6 p-5 ${
          from === "right" ? "motion-safe:animate-ms-in-right" : from === "left" ? "motion-safe:animate-ms-in-left" : ""
        }`}
      >
        <div className="flex flex-col gap-3">
          <p className={`text-[14px] font-semibold ${overdue ? "text-red-700 dark:text-red-300" : "text-neutral-500 dark:text-neutral-400"}`}>
            {[dueWords(todo, today), moved].filter(Boolean).join(" · ")}
          </p>
          <h2 className="break-words text-[26px] font-semibold leading-tight text-neutral-900 dark:text-white">{todo.title}</h2>
          {who && onOpenContact ? (
            <button
              type="button"
              onClick={onOpenContact}
              className="-mx-2 min-h-[44px] self-start break-words rounded-xl px-2 text-left text-[17px] font-medium text-ms-blue active:bg-neutral-100 dark:text-ms-marigold dark:active:bg-white/10"
            >
              {who}
            </button>
          ) : who ? (
            <p className="break-words text-[17px] text-neutral-600 dark:text-neutral-300">{who}</p>
          ) : null}
        </div>

        <div className="flex flex-col gap-3">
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
                aria-expanded={false}
                onClick={() => setLater(true)}
                className={`${big} bg-neutral-100 text-neutral-900 active:bg-neutral-200 dark:bg-white/10 dark:text-white dark:active:bg-white/20`}
              >
                Later
              </button>
            </div>
          )}
          <div className="flex justify-center gap-2">
            {later ? (
              <button type="button" className={quiet} onClick={() => setLater(false)}>
                Cancel
              </button>
            ) : null}
            {!later && c && onPrepare ? (
              <button type="button" disabled={disabled} className={quiet} onClick={onPrepare}>
                Prepare me
              </button>
            ) : null}
            {later ? null : (
              <button type="button" className={quiet} onClick={onEdit}>
                Edit
              </button>
            )}
          </div>
        </div>
      </article>
    </div>
  );
}
