"use client";

import type { ShownContact } from "@/lib/monsoon/ask/show";
import { refTarget } from "./AskPanel";
import type { ContactTarget } from "./ContactsPanel";
import { shortDay, stageLabel } from "./labels";
import { card } from "./styles";

const small =
  "min-h-[40px] shrink-0 rounded-xl bg-neutral-100 px-3 text-[14px] font-semibold text-ms-blue active:bg-neutral-200 disabled:opacity-50 dark:bg-white/10 dark:text-ms-marigold dark:active:bg-white/20";

/**
 * The contacts an Ask answer put in the left pane (desktop layout), in place of the search list:
 * a bar saying what was asked, then each contact with its stage, last touch and the reason Ask gave.
 * Names, companies, stages and dates are the CRM's; the title and the reasons are Ask's words, shown
 * as plain text. It is a snapshot of that answer, replaced by the next one or closed with the bar.
 */
export default function AskList({
  title,
  contacts,
  onOpen,
  onAddTodo,
  onClose,
  disabled = false,
}: {
  title: string;
  contacts: ShownContact[];
  onOpen(target: ContactTarget): void;
  /** Absent for a CRM without to-dos: then there is no Add to-do button. */
  onAddTodo?: (contact: ShownContact) => void;
  onClose(): void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 rounded-2xl bg-ms-blue/10 py-1 pl-4 pr-1 dark:bg-ms-marigold/10">
        <p role="status" className="min-w-0 flex-1 break-words text-[15px] font-medium text-neutral-900 dark:text-white">
          <span className="font-semibold text-ms-blue dark:text-ms-marigold">From Ask:</span>
          {` ${title} · ${contacts.length}`}
        </p>
        <button
          type="button"
          aria-label="Back to all contacts"
          onClick={onClose}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl text-neutral-600 active:bg-black/10 dark:text-neutral-300 dark:active:bg-white/10"
        >
          ×
        </button>
      </div>
      <ul className={`${card} divide-y divide-black/5 overflow-hidden dark:divide-white/10`}>
        {contacts.map((c) => {
          const who = c.ref.kind === "company" && !c.ref.personId ? "Company" : c.ref.company;
          const touch = c.lastActionAt ? `last touch ${shortDay(c.lastActionAt)}` : "no touch yet";
          return (
            <li key={c.ref.personId ?? c.ref.memberId} className="flex items-center gap-3 px-4 py-3">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{c.ref.name}</span>
                  <span className="rounded-full bg-ms-blue/10 px-2 py-0.5 text-[12px] font-semibold text-ms-blue dark:bg-ms-marigold/15 dark:text-ms-marigold">
                    {stageLabel(c.stage)}
                  </span>
                </p>
                <p className="break-words text-[14px] text-neutral-600 dark:text-neutral-300">{[who, touch].filter(Boolean).join(" · ")}</p>
                {c.reason ? <p className="break-words text-[13px] text-neutral-500 dark:text-neutral-400">{c.reason}</p> : null}
              </div>
              {onAddTodo ? (
                <button type="button" aria-label={`Add a to-do for ${c.ref.name}`} disabled={disabled} onClick={() => onAddTodo(c)} className={small}>
                  Add to-do
                </button>
              ) : null}
              <button type="button" aria-label={`Open ${c.ref.name}`} disabled={disabled} onClick={() => onOpen(refTarget(c.ref))} className={small}>
                Open
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
