"use client";

import { useState } from "react";
import { dayLabel } from "@/lib/monsoon/ask/describe";
import type { Sealed } from "@/lib/monsoon/rain/types";
import type { TodoTarget } from "../api";
import { useAskPage, useReportBusy } from "../askPage";
import { copyText, sentOutcome } from "../sendLinks";
import { card, chip, secondaryButton } from "../styles";
import { addDays, localToday } from "../todoDates";
import { contactTarget, succeeded, writeFailure, writeTodo, type TodoReply } from "../todoWrites";
import { OUTCOME_NOT_RECORDED } from "../useTodoActions";
import { cardMemory, mayHaveSaved, serverWords, type Around, type CardState } from "./cardMemory";
import { NOT_COPIED, wholeText, type MessageResult } from "./RainMessage";
import type { Handed, RainRow } from "./rainState";
import { alertText, muted, quiet } from "./rainStyles";
import { useSettling } from "./useSettling";

type WaitingCard = CardState & {
  step: "send" | "follow" | "over"; // follow: the to-do is done, and a follow-up is offered
  target: TodoTarget | null; // who the follow-up is for
  open: boolean; // shown with its full text
};
const cards = cardMemory<WaitingCard>({ busy: false, problem: null, step: "send", target: null, open: false });

const HOW: Record<Handed["via"], string> = { gmail: "Gmail draft", email: "email", whatsapp: "WhatsApp", linkedin: "LinkedIn", share: "copied text" };
const DAYS: [string, number][] = [["3 days", 3], ["1 week", 7], ["2 weeks", 14]];
const MAX_TITLE = 300; // the longest a to-do may be
const CHECK_TODOS = "Check your To Dos before trying again.";
// The to-do route's words for a contact it cannot file a to-do under; it then wrote nothing.
const NOT_ON_PIPELINE = "That contact is not on this pipeline yet.";

type Props = Around & {
  /**
   * All rows of the run: it picks the ones waiting itself. A row that "Sent" just closed still gets its
   * follow-up offered here, so do not leave the closed ones out.
   */
  rows: RainRow[];
  estate: { key: string };
  /** The to-do is ticked off. */
  onSent(id: string): void;
  /** The CRM's to-dos changed: read them again. */
  onChanged(): void;
  onUnauthorized(): void;
};
type Waiting = { row: RainRow; sealed: Sealed; result: MessageResult; handed: Handed };

function waitingOf(row: RainRow): Waiting | null {
  const { sealed, handed, phase } = row;
  if (!sealed || !handed || sealed.result.kind !== "message") return null;
  const { step } = cards.of(sealed);
  const shown = step === "follow" || (step === "send" && phase === "to_send");
  return shown ? { row, sealed, result: sealed.result, handed } : null;
}

/** The words for a write that failed: only a refusal proves that nothing was saved. */
const failure = (reply: TodoReply): string => (reply === null || mayHaveSaved(reply) ? CHECK_TODOS : writeFailure(reply.status, reply.body));

/** Ticks off the to-do with what was sent. Only then is a follow-up offered. */
async function markSent({ row, sealed, result, handed }: Waiting, p: Props): Promise<void> {
  const outcome = sentOutcome({ to: result.to, subject: handed.subject, body: handed.body }, handed.via === "gmail" ? "email" : handed.via);
  const reply = await writeTodo(p.estate.key, { action: "complete", id: row.todoId, outcome });
  if (reply?.status === 401) return p.onUnauthorized();
  if (!succeeded(reply) || !reply?.body || !("todo" in reply.body)) {
    cards.put(sealed, { problem: failure(reply) });
    if (reply?.status === 404) p.onChanged();
    return;
  }
  const { status, todo } = reply.body;
  const target = result.found && result.to ? { personId: result.to.personId } : todo.contact ? contactTarget(todo.contact) : null;
  // Already done with these very words: an earlier Sent whose reply was lost.
  const lost = status === "already" && todo.outcome !== outcome;
  cards.put(sealed, { step: "follow", target, problem: lost ? OUTCOME_NOT_RECORDED : null });
  p.onSent(row.todoId);
  p.onChanged();
}

/** `when`: a number of days from today, or the later To Do the direction asked for. */
async function followUp({ row, sealed, result }: Waiting, when: number | { title: string; dueDate: string }, p: Props): Promise<void> {
  const { target } = cards.of(sealed);
  const { title, dueDate } =
    typeof when === "number"
      ? { title: (result.to ? `Follow up with ${result.to.name}` : `Follow up: ${row.title}`).slice(0, MAX_TITLE), dueDate: addDays(localToday(), when) }
      : when;
  const add = (to: TodoTarget | null): Promise<TodoReply> =>
    writeTodo(p.estate.key, { action: "add", title, dueDate, ...(to ? { target: to } : {}), source: "next" });
  let reply = await add(target);
  // A person Monsoon found may not be in this pipeline: the follow-up then has no contact.
  if (result.found && reply?.status === 400 && serverWords(reply) === NOT_ON_PIPELINE) reply = await add(null);
  if (reply?.status === 401) return p.onUnauthorized();
  if (!succeeded(reply)) return cards.put(sealed, { problem: failure(reply) });
  cards.put(sealed, { step: "over" });
  p.onChanged();
}

// Messages that were approved and wait for the user to send them. The to-do stays open until "Sent".
export default function RainWaiting(p: Props) {
  cards.useCards();
  const { askBusy } = useAskPage();
  const waiting = p.rows.map(waitingOf).filter((w) => w !== null);
  useReportBusy(waiting.some((w) => cards.of(w.sealed).busy));
  // All that brings another button under the finger: a row that comes, goes, opens or closes, its next step, its words.
  const shown = ({ row, sealed }: Waiting) => {
    const { step, open, busy, problem } = cards.of(sealed);
    return `${row.todoId} ${step} ${open} ${busy} ${problem !== null}`;
  };
  const guard = useSettling("waiting", waiting.map(shown).join(" "));
  if (waiting.length === 0) return null;
  return (
    <section aria-label="Waiting for you to send" onClickCapture={guard} className="flex min-w-0 flex-col gap-2">
      <h3 className="text-[15px] font-semibold text-neutral-500 dark:text-neutral-400">Waiting for you to send</h3>
      <ul className="flex flex-col gap-2">
        {waiting.map((w) => (
          <WaitingRow key={w.row.todoId} w={w} p={p} askBusy={askBusy} />
        ))}
      </ul>
    </section>
  );
}

const isGmail = (link: string | null): link is string => link !== null && link.startsWith("https://mail.google.com/");

function WaitingRow({ w, p, askBusy }: { w: Waiting; p: Props; askBusy: boolean }) {
  const { row, sealed, result, handed } = w;
  const { busy, problem, step, open } = cards.of(sealed);
  const [copied, setCopied] = useState<boolean | null>(null); // null: not asked
  const off = busy || askBusy; // one write at a time, Ask's included
  const name = result.to?.name ?? row.title;
  // Its day can have passed while the message waited.
  const later = result.later && result.later.dueDate >= localToday() ? result.later : null;
  const subject = handed.subject?.trim(); // in full when open; a body shows in full below it
  return (
    <li aria-label={row.title} className={`${card} flex min-w-0 flex-col gap-2 px-4 py-3`}>
      <div className="min-w-0">
        <p className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{`${name} · ${HOW[handed.via]}`}</p>
        <button type="button" aria-expanded={open} className={`${muted} min-h-[44px] w-full text-left ${open && subject ? "break-words" : "truncate"}`} onClick={() => cards.put(sealed, { open: !open })}>
          {subject || handed.body}
        </button>
        {open ? (
          <>
            <p className="whitespace-pre-wrap break-words text-[17px] text-neutral-900 dark:text-white">{handed.body}</p>
            <button type="button" className={`${quiet} -ml-3`} onClick={async () => setCopied(await copyText(wholeText(handed)))}>
              Copy the text
            </button>
            {copied === null ? null : <p role={copied ? "status" : "alert"} className={copied ? muted : alertText}>{copied ? "Copied." : NOT_COPIED}</p>}
          </>
        ) : null}
      </div>
      {problem ? <p role="alert" className={alertText}>{problem}</p> : null}
      {step === "send" ? (
        <div className="flex gap-2">
          {isGmail(handed.link) ? (
            <a href={handed.link} target="_blank" rel="noopener noreferrer" className={`${secondaryButton} flex items-center justify-center no-underline`}>
              Open draft
            </a>
          ) : null}
          <button type="button" className={secondaryButton} disabled={off} onClick={() => void cards.run(sealed, p, () => markSent(w, p))}>
            Sent
          </button>
        </div>
      ) : (
        <div role="group" aria-label={`Follow up with ${name}`} className="flex flex-wrap items-center gap-2">
          <span className={`${muted} min-w-0 break-words`}>{later ? later.title : "Follow up?"}</span>
          {later ? (
            <button type="button" className={chip(false)} disabled={off} onClick={() => void cards.run(sealed, p, () => followUp(w, later, p))}>
              {dayLabel(later.dueDate)}
            </button>
          ) : null}
          <button type="button" className={chip(false)} disabled={busy} onClick={() => cards.put(sealed, { step: "over" })}>
            None
          </button>
          {DAYS.map(([label, days]) => (
            <button key={label} type="button" className={chip(false)} disabled={off} onClick={() => void cards.run(sealed, p, () => followUp(w, later ? { title: later.title, dueDate: addDays(localToday(), days) } : days, p))}>
              {label}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}
