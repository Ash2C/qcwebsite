"use client";

import { useState } from "react";
import { MAX_DIRECTION } from "@/lib/monsoon/rain/types";
import DictatedField from "../DictatedField";
import { card, secondaryButton } from "../styles";
import type { Arranged, Group } from "./arrange";
import { SKIPPED } from "./controls";
import RainGroup, { Chevron } from "./RainGroup";
import { NEEDS_OBJECTIVES, type RainRow } from "./rainState";
import { muted, quiet } from "./rainStyles";
import RainTodo, { type Directing } from "./RainTodo";
import type { Rain } from "./useRain";

/** The run holds the words (see Typing). */
type Typed = { rain: Rain; words: string; onWords(words: string): void };

/** Asked once for all triage that has nothing to judge by. The answer selects those rows and starts nothing. */
export function RainObjectives({ rain, words, onWords }: Typed) {
  if (rain.needsObjectives === null) return null;
  const asking = Object.values(rain.state.rows).filter((row) => row.problem === NEEDS_OBJECTIVES).map((row) => row.todoId);
  return (
    <div className="flex flex-col gap-2">
      <DictatedField label={NEEDS_OBJECTIVES} value={words} max={MAX_DIRECTION} onChange={onWords} />
      <button type="button" className={secondaryButton} disabled={words.trim() === ""} onClick={() => rain.use(asking, words.trim())}>
        Use this
      </button>
    </div>
  );
}

/** One direction for several To Dos. It selects the rows it covers, and starts nothing. */
export function RainBox({ rain, words, onWords }: Typed) {
  const [reading, setReading] = useState(false);
  const { undo } = rain.state;

  async function direct() {
    setReading(true);
    await rain.directMany(words.trim());
    setReading(false);
  }
  return (
    <div className="flex flex-col gap-2">
      <DictatedField label="Say or type what to do with several" value={words} max={MAX_DIRECTION} onChange={onWords} readOnly={reading} />
      <button type="button" className={secondaryButton} disabled={reading || words.trim() === ""} onClick={() => void direct()}>
        {reading ? "Reading…" : "Direct"}
      </button>
      {rain.say || undo ? (
        <div className="flex min-h-[44px] items-center justify-between gap-2">
          <p role="status" className={`${muted} min-w-0 break-words px-1`}>{rain.say}</p>
          {undo ? (
            <button type="button" className={`${quiet} shrink-0`} onClick={rain.undo}>
              Undo
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const list = `${card} divide-y divide-black/5 dark:divide-white/10`;

/** The To Dos to direct: groups first, then by date; skipped ones and "Nothing to do yet" folded at the end. */
export default function RainDirect({ arranged, d, opened, onToggle }: { arranged: Arranged; d: Directing; opened: ReadonlySet<string>; onToggle(key: string): void }) {
  const { groups, sections, waiting, skipped, gone } = arranged;
  const group = (g: Group) => <RainGroup key={g.key} group={g} d={d} open={opened.has(g.key)} onToggle={() => onToggle(g.key)} />;
  const showSkipped = opened.has(SKIPPED);
  return (
    <>
      {groups.map(group)}
      {sections.map(({ bucket, heading, items }) => (
        <section key={bucket} className="flex min-w-0 flex-col gap-2">
          <h3 className="px-1 text-sm font-semibold text-neutral-500 dark:text-neutral-400">{heading}</h3>
          <ul className={list}>
            {items.map((item) => (
              <RainTodo key={item.row.todoId} item={item} d={d} />
            ))}
          </ul>
        </section>
      ))}
      {gone.map((row: RainRow) => (
        <p key={row.todoId} className={`${muted} break-words px-1`}>{`${row.title} · ${row.problem}`}</p>
      ))}
      {skipped.length > 0 ? (
        <section className="flex min-w-0 flex-col gap-2">
          <button type="button" aria-expanded={showSkipped} onClick={() => onToggle(SKIPPED)} className="flex min-h-[44px] items-center gap-2 px-1 text-left text-[15px] font-semibold text-neutral-500 dark:text-neutral-400">
            {`Skipped · ${skipped.length}`}
            <Chevron open={showSkipped} />
          </button>
          {showSkipped ? (
            <ul className={list}>
              {skipped.map((item) => (
                <RainTodo key={item.row.todoId} item={item} d={d} />
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      {waiting ? group(waiting) : null}
    </>
  );
}
