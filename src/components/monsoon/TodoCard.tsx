"use client";

import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { Todo } from "./api";
import RunBar, { CloseButton } from "./RunBar";
import { sentOutcome } from "./sendLinks";
import { card, primaryButton } from "./styles";
import { addDays, bucketOf, formatDay, localToday } from "./todoDates";
import TodoHelp from "./TodoHelp";
import { useSwipe } from "./useSwipe";
import { useTodoHelp } from "./useTodoHelp";

/** What Help me do it needs from the screen that shows the card. Without it the card has no Help button. */
export type TodoCardHelp = {
  estateKey: string;
  /** The CRM's Gmail address, when it has one: a drafted email opens in the Gmail app. */
  mailbox?: string;
  /** The words for a request that failed (shown in `notices`), or null to clear them. */
  onProblem(text: string | null): void;
  onUnauthorized(): void;
};
const NO_HELP: TodoCardHelp = { estateKey: "", onProblem: () => {}, onUnauthorized: () => {} };

/** When the to-do is due, in a few words. */
function dueWords(todo: Todo, today: string): string {
  if (!todo.dueDate) return "No date";
  const bucket = bucketOf(todo.dueDate, today);
  if (bucket === "overdue") return `Overdue · ${formatDay(todo.dueDate)}`;
  if (bucket === "today") return "Due today";
  return `Due ${formatDay(todo.dueDate)}`;
}

const movedWords = (n: number) => (n < 2 ? "" : n === 2 ? "moved twice" : `moved ${n} times`);

const big = "min-h-[60px] flex-1 rounded-2xl px-4 text-[19px] font-semibold disabled:opacity-50";
const quiet =
  "min-h-[44px] rounded-xl px-3 text-[16px] font-medium text-ms-blue active:bg-neutral-100 disabled:opacity-50 dark:text-ms-marigold dark:active:bg-white/10";
const option =
  "min-h-[52px] flex-1 rounded-2xl bg-neutral-200/80 px-3 text-[17px] font-semibold text-neutral-900 active:bg-neutral-300 disabled:opacity-50 dark:bg-white/10 dark:text-white dark:active:bg-white/20";
const laterTone = "bg-neutral-200/80 text-neutral-900 active:bg-neutral-300 dark:bg-white/10 dark:text-white dark:active:bg-white/20";
// Done and Later at the size of a pointer's button, for the card that stands in the page.
const plainDone = `${primaryButton} !min-h-[44px] !w-auto`;
const plainLater = `min-h-[44px] rounded-2xl px-6 text-[17px] font-semibold disabled:opacity-50 ${laterTone}`;
const step =
  "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-neutral-500 active:bg-neutral-200/70 disabled:opacity-30 dark:text-neutral-300 dark:active:bg-white/10";

/** Previous or Next, drawn as an arrow. */
function StepButton({ label, path, disabled, onClick }: { label: string; path: string; disabled: boolean; onClick(): void }) {
  return (
    <button type="button" aria-label={label} disabled={disabled} onClick={onClick} className={step}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={path} />
      </svg>
    </button>
  );
}

// One to-do filling the whole screen, to act on: Done, or Later (tomorrow, next week, a date), and
// Help me do it, which drafts the message the to-do asks for and opens it ready to send. It is a
// layer over the page (the top row and the bottom bar are under it), so the page itself is not
// changed and comes back as it was. A swipe to the left or right steps to the next or the one
// before; a swipe down, or the cross, goes back to the view.
// With `inline` (the desktop layout) it is an ordinary card in the page instead: arrows step, the
// cross closes it, and Ask has its own place on the screen.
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
  help,
  notices,
  undo,
  children,
  inline = false,
  takeFocus,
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
  /** With an outcome when a drafted message was opened first ("Sent, done"): tick and outcome are one write. */
  onDone(outcome?: string): void;
  onLater(dueDate: string, words: string): void;
  onNext(): void;
  onPrev(): void;
  onBack(): void;
  onEdit(): void;
  onOpenContact?(): void;
  /** The fuller briefing in Ask, offered under the points Help me do it gives for a call or a meeting. */
  onPrepare?(): void;
  help?: TodoCardHelp;
  /** Opens Ask over the card. */
  onAsk?(): void;
  /** What the last write said (a failure, a notice), shown at the top of the card. */
  notices?: ReactNode;
  /** The Undo bar for the card just acted on: just above Done and Later, or with `inline` at the card's foot. */
  undo?: ReactNode;
  /** What stands over the card: the what-happened sheet. */
  children?: ReactNode;
  /** The card stands in the page, not over it. */
  inline?: boolean;
  /** With `inline`: true when focus was in the card this one replaces. Read once, then cleared. */
  takeFocus?: MutableRefObject<boolean>;
}) {
  const [later, setLater] = useState(false);
  // The day in Later's date box, saved only by its own button: an iPhone fills an empty box with
  // today, and reports it as a change, the moment the calendar opens.
  const [picked, setPicked] = useState("");
  const today = localToday();
  const layer = useRef<HTMLDivElement>(null);
  const section = useRef<HTMLElement>(null);
  // The card is keyed by its to-do, so this runs as it opens and as it changes: in the page it may be
  // below the fold.
  useEffect(() => {
    if (!inline) return;
    if (takeFocus?.current) {
      takeFocus.current = false;
      section.current?.focus({ preventScroll: true });
    }
    section.current?.scrollIntoView?.({ block: "nearest" });
  }, [inline, takeFocus]);
  // In the page the Undo bar arrives at the card's foot after the write: bring it on screen too.
  const hasUndo = !!undo;
  const hadUndo = useRef(hasUndo);
  useEffect(() => {
    if (inline && hasUndo && !hadUndo.current) section.current?.scrollIntoView?.({ block: "nearest" });
    hadUndo.current = hasUndo;
  }, [inline, hasUndo]);
  // The layer scrolls on its own (a very long to-do): a swipe down goes back only from its top.
  const swipe = useSwipe({ onLeft: onNext, onRight: onPrev, onDown: onBack, atTop: () => (layer.current?.scrollTop ?? 0) <= 0 });
  const overdue = bucketOf(todo.dueDate, today) === "overdue";
  const canMove = /^\d{4}-\d{2}-\d{2}$/.test(picked) && picked > today;
  const moved = movedWords(todo.movedCount);
  const c = todo.contact;
  const who = c ? (c.company ? `${c.name} · ${c.company}` : c.name) : null;
  // The card is keyed by its to-do, so the answer goes when the card does and stays while the user is in Mail.
  const helper = useTodoHelp({ ...(help ?? NO_HELP), todoId: todo.id });
  const helped = helper.state;
  const answer = helped.status === "ready" ? helped.help : null;
  // The button gives way to its answer; after "nothing I can do" it stays, for another try.
  const offerHelp = !!help && (helped.status === "idle" || answer?.kind === "none");
  // A message handed to Mail or WhatsApp: Done then records it. Handing over is not sending, so the user says so.
  const sent = answer?.kind === "message" && helped.status === "ready" && helped.sentVia ? sentOutcome(answer, helped.sentVia) : undefined;

  const place = <span className="text-[14px] tabular-nums text-neutral-500 dark:text-neutral-400">{`${index + 1} of ${total}`}</span>;
  const close = <CloseButton label="Back to To do" onClick={onBack} />;
  const body = (
    <article
      // In the page the section around it carries the name.
      aria-label={inline ? undefined : todo.title}
      className={`${inline ? "flex flex-col gap-4 pt-3" : "flex flex-1 flex-col gap-6 pt-6"} ${
        from === "right" ? "motion-safe:animate-ms-in-right" : from === "left" ? "motion-safe:animate-ms-in-left" : ""
      }`}
    >
      <div className="flex flex-col gap-4">
        <p className={`text-[15px] font-semibold ${overdue ? "text-red-700 dark:text-red-300" : "text-neutral-500 dark:text-neutral-400"}`}>
          {[dueWords(todo, today), moved].filter(Boolean).join(" · ")}
        </p>
        <h2 className={`break-words ${inline ? "text-[22px]" : "text-[34px]"} font-semibold leading-[1.15] text-neutral-900 dark:text-white`}>{todo.title}</h2>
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

      <TodoHelp
        state={helped}
        mailbox={help?.mailbox}
        onAsk={helper.ask}
        onSent={helper.markSent}
        onFullBriefing={c && onPrepare ? onPrepare : undefined}
      />

      <div className="mt-auto flex flex-col gap-3">
        {inline ? null : undo}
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
                value={picked}
                onChange={(e) => setPicked(e.target.value)}
                className="min-h-[44px] min-w-0 bg-transparent text-[16px] text-neutral-900 focus:outline-none dark:text-white dark:[color-scheme:dark]"
              />
            </label>
          </div>
        ) : (
          <div className="flex gap-3">
            <button type="button" disabled={disabled} onClick={() => onDone(sent)} className={inline ? plainDone : `${primaryButton} ${big} !w-auto`}>
              {sent ? "Sent, done" : "Done"}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setLater(true)}
              className={inline ? plainLater : `${big} ${laterTone}`}
            >
              Later
            </button>
          </div>
        )}
        <div className="flex min-h-[48px] items-center justify-between gap-2">
          <div className="-ml-3 flex gap-1">
            {later ? (
              <>
                <button
                  type="button"
                  className={quiet}
                  onClick={() => {
                    setLater(false);
                    setPicked("");
                  }}
                >
                  Cancel
                </button>
                {/* In this row, so the date box does not move under its open calendar. iPhones ignore `min`. */}
                {canMove ? (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onLater(picked, formatDay(picked))}
                    aria-label={`Move to ${formatDay(picked)}`}
                    className={`${primaryButton} !min-h-[44px] !w-auto`}
                  >
                    Move
                  </button>
                ) : null}
              </>
            ) : (
              <>
                {offerHelp ? (
                  <button type="button" disabled={disabled} className={quiet} onClick={() => helper.ask()}>
                    Help me do it
                  </button>
                ) : null}
                <button type="button" className={quiet} onClick={onEdit}>
                  Edit
                </button>
              </>
            )}
          </div>
          {onAsk && !inline ? (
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
        {/* In the page it comes last, so Done and Later do not move under the pointer when it appears. */}
        {inline ? undo : null}
      </div>
    </article>
  );

  if (inline) {
    return (
      <section ref={section} tabIndex={-1} aria-label={todo.title} data-todo-card className={`${card} flex flex-col p-5 outline-none`}>
        <div className="flex items-center justify-between">
          <div className="-ml-2 flex items-center gap-1">
            <StepButton label="Previous to-do" path="M15 6l-6 6 6 6" disabled={index === 0} onClick={onPrev} />
            {place}
            <StepButton label="Next to-do" path="M9 6l6 6-6 6" disabled={index === total - 1} onClick={onNext} />
          </div>
          {close}
        </div>
        {notices}
        {body}
        {children}
      </section>
    );
  }

  return (
    <div
      ref={layer}
      {...swipe}
      data-full-bleed
      className="fixed inset-0 z-[15] flex flex-col overflow-y-auto overscroll-contain bg-ms-paper px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))] dark:bg-ms-night"
    >
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col">
        <RunBar index={run.index} count={run.count} />
        <div className="flex items-center justify-between">
          {place}
          {close}
        </div>
        {notices}

        {body}
      </div>
      {children}
    </div>
  );
}
