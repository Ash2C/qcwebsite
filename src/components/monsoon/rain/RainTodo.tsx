"use client";

import type { DriveFile } from "../api";
import { nameOf, whenWords, whoOf, type Item } from "./arrange";
import { directable, fileKey, onPlan, suggested, takesMaterial } from "./controls";
import FileOrLink from "./FileOrLink";
import RainDirections, { type Editor } from "./RainDirections";
import { NEEDS_OBJECTIVES, type GroupMode, type RainRow } from "./rainState";
import { alertText, muted } from "./rainStyles";
import type { Rain } from "./useRain";

/** What the list needs from the page. */
export type Directing = {
  rain: Rain;
  editor: Editor;
  today: string;
  /** What is in Ready to send; null without it. */
  files: DriveFile[] | null;
  /** Takes the plans of these rows as their directions, with the files suggested; or takes them back when they are on. */
  usePlans(key: string, rows: RainRow[], on: boolean, group: GroupMode): void;
};

const STATES: Partial<Record<RainRow["phase"], string>> = { queued: "Waiting", working: "Working…", ready: "Ready" };

// One To Do: who it is about, what will be done, and the buttons to direct it.
export default function RainTodo({ item, d, groupText }: { item: Item; d: Directing; /** What its group shows already, so it is not said again. */ groupText?: string }) {
  const { row, todo } = item;
  const { rain } = d;
  const who = whoOf(item);
  const name = nameOf(item);
  const files = fileKey(row.todoId);
  const adding = d.editor.open === files;
  const when = whenWords(todo?.dueDate ?? null, d.today);
  const text = row.direction ?? row.plan?.plan ?? null;
  const state = STATES[row.phase];
  const failed = row.phase === "failed";
  return (
    <li className="flex min-w-0 flex-col gap-2 px-3 py-3">
      <div className="min-w-0">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{who ?? row.title}</p>
          {state || when ? (
            <span className={`shrink-0 text-[15px] ${!state && when?.late ? "font-medium text-red-700 dark:text-red-300" : "text-neutral-500 dark:text-neutral-400"}`}>
              {state ?? when?.words}
            </span>
          ) : null}
        </div>
        {who && !row.plan ? <p className={`${muted} break-words`}>{row.title}</p> : null}
        {text && text !== groupText ? (
          <p className={row.direction === null ? `${muted} break-words` : "break-words text-[15px] font-medium text-neutral-900 dark:text-white"}>{text}</p>
        ) : null}
      </div>
      {failed && row.problem ? (
        // The question itself is asked once, at the top.
        row.problem === NEEDS_OBJECTIVES ? <p className={muted}>Waiting for your answer above.</p> : <p role="alert" className={alertText}>{row.problem}</p>
      ) : null}
      {directable(row) || row.phase === "skipped" ? (
        <RainDirections
          editor={d.editor}
          editorKey={row.todoId}
          name={name}
          plan={row.plan && !failed ? { label: "Use plan", on: onPlan(row), onUse: () => d.usePlans(row.todoId, [row], onPlan(row), false) } : null}
          current={row.direction}
          retry={failed ? () => rain.retry(row.todoId) : undefined}
          onWords={(words) => rain.use([row.todoId], words)}
          onSkip={row.phase === "skipped" ? undefined : () => {
            d.editor.show(null);
            rain.skip([row.todoId]);
          }}
        >
          {who && row.plan ? <p className={`${muted} break-words`}>{row.title}</p> : null}
        </RainDirections>
      ) : null}
      {/* One that is open stays, whatever a plan that arrives says: a file may be on its way. */}
      {takesMaterial(row) || (adding && directable(row)) ? (
        <FileOrLink name={name} material={row.material} prominent={row.plan?.needsFile} open={adding} onOpen={(next) => d.editor.show(next ? files : null)} onAttach={(m) => rain.attach([row.todoId], m)} files={d.files} suggestion={suggested(row, d.files)} />
      ) : null}
    </li>
  );
}
