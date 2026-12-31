"use client";

import type { ReactNode } from "react";
import { MAX_DIRECTION } from "@/lib/monsoon/rain/types";
import DictatedField from "../DictatedField";
import { chip, secondaryButton } from "../styles";
import { quiet } from "./rainStyles";

/** The one "Say it differently" or "File or link" that is open, and what was typed in each, kept by the page. */
export type Editor = {
  open: string | null;
  words: Record<string, string>;
  toggle(key: string): void;
  /** Opens this one, or none; words stay. */
  show(key: string | null): void;
  type(key: string, words: string): void;
  /** Closes it and forgets its words. */
  finish(key: string): void;
};

// The buttons that direct one To Do or one group: take the plan, say it differently, skip.
export default function RainDirections({ editor, editorKey, name, plan, current, retry, onWords, onSkip, children }: {
  editor: Editor;
  editorKey: string;
  /** Names the To Do or group for a screen reader. */
  name: string;
  /** Taking the plan; null without one. */
  plan: { label: string; on: boolean; onUse(): void } | null;
  /** The direction it has now, to start from. */
  current: string | null;
  retry?(): void;
  onWords(words: string): void;
  onSkip?(): void;
  /** Shown while typing, above the field. */
  children?: ReactNode;
}) {
  const open = editor.open === editorKey;
  const words = editor.words[editorKey] ?? current ?? "";
  const say = plan || current !== null ? "Say it differently" : "Say what to do";
  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        {retry ? (
          <button type="button" aria-label={`Try again: ${name}`} className={chip(false)} onClick={retry}>
            Try again
          </button>
        ) : null}
        {plan ? (
          <button type="button" aria-label={`${plan.label}: ${name}`} aria-pressed={plan.on} className={chip(plan.on)} onClick={plan.onUse}>
            {plan.label}
          </button>
        ) : null}
        <button type="button" aria-label={`${say}: ${name}`} aria-expanded={open} className={chip(!retry && current !== null && !plan?.on)} onClick={() => editor.toggle(editorKey)}>
          {say}
        </button>
        {/* Its empty right side may run into the card's edge, so that a group's three buttons fit one line on an iPhone. */}
        {onSkip ? (
          <button type="button" aria-label={`Skip: ${name}`} className={`${quiet} -mr-3`} onClick={onSkip}>
            Skip
          </button>
        ) : null}
      </div>
      {open ? (
        <>
          {children}
          <DictatedField label="What should happen?" value={words} max={MAX_DIRECTION} onChange={(next) => editor.type(editorKey, next)} autoFocus />
          {/* Blank takes a direction away again. */}
          <button
            type="button"
            className={secondaryButton}
            disabled={words.trim() === "" && current === null}
            onClick={() => {
              onWords(words.trim());
              editor.finish(editorKey);
            }}
          >
            Use this
          </button>
        </>
      ) : null}
    </>
  );
}
