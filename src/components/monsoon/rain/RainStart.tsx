"use client";

import { useEffect, useRef, useState } from "react";
import { MAX_PER_PRESS } from "@/lib/monsoon/rain/types";
import { loadClaudeKey } from "../api";
import { useAskPage } from "../askPage";
import { primaryButton, secondaryButton } from "../styles";
import { ABOVE, type AskFootprint } from "../UndoBar";
import { attempt } from "./rainSession";
import { muted } from "./rainStyles";
import { useSettling } from "./useSettling";

/** The bar's ground: the page's own, across its margins and down behind whatever is at the bottom (see ABOVE), so no row shows there. */
const ground = "before:absolute before:-inset-x-4 before:-top-2 before:-z-10 before:bg-ms-paper dark:before:bg-ms-night";
const DOWN: Record<AskFootprint, string> = {
  pill: "before:bottom-[calc(-6rem-env(safe-area-inset-bottom)-var(--ask-strip,0px))]",
  bar: "before:bottom-[calc(-10rem-env(safe-area-inset-bottom)-var(--ask-strip,0px))]",
  window: "before:bottom-[calc(-1*min(62dvh,580px)-1.5rem-env(safe-area-inset-bottom)-var(--ask-strip,0px))]",
  pane: "before:-bottom-4",
};

/** The same heights as a scroll margin, for the card's place: isInSight reads there what is covered. */
export const COVERED: Record<AskFootprint, string> = {
  pill: "scroll-mb-[calc(6rem+env(safe-area-inset-bottom)+var(--ask-strip,0px))]",
  bar: "scroll-mb-[calc(10rem+env(safe-area-inset-bottom)+var(--ask-strip,0px))]",
  window: "scroll-mb-[calc(min(62dvh,580px)+1.5rem+env(safe-area-inset-bottom)+var(--ask-strip,0px))]",
  pane: "",
};

/** The AI uses left on a live trial, read again whenever the page has finished using some; null without a trial. */
function useUsesLeft(settled: boolean, onUnauthorized: () => void): number | null {
  const [left, setLeft] = useState<number | null>(null);
  const noTrial = useRef(false);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;
  useEffect(() => {
    if (!settled || noTrial.current) return;
    let live = true;
    void attempt(() => loadClaudeKey()).then((reply) => {
      if (!live) return;
      if (reply?.status === 401) return unauthorized.current();
      const key = reply?.status === 200 && "key" in reply.body ? reply.body.key : null;
      if (!key) return;
      noTrial.current = key.status !== "trial";
      setLeft(key.status === "trial" ? (key.usesLeft ?? null) : null);
    });
    return () => {
      live = false;
    };
  }, [settled]);
  return left;
}

// The one button that starts work. Once something is selected, or a result waits out of sight, it stays in view above the bottom bar,
// as the list can be long.
export default function RainStart({ count, uses, ready, settled, onReady, onStart, onUnauthorized }: {
  count: number;
  /** AI uses it takes to do them. */
  uses: number;
  /** Results to approve that are not on screen. */
  ready: number;
  /** Nothing is using the AI now. */
  settled: boolean;
  /** Shows them. */
  onReady(): void;
  onStart(): void;
  onUnauthorized(): void;
}) {
  const { above } = useAskPage();
  // Scrolling to the card and away changes this bar only: a tap on the card itself must count.
  const guard = useSettling("bar", String(ready > 0), true);
  const left = useUsesLeft(settled, onUnauthorized);
  const lines = [
    count > MAX_PER_PRESS ? `Up to ${MAX_PER_PRESS} at a time` : null,
    left !== null && left < uses ? `${left} AI ${left === 1 ? "use" : "uses"} left` : null,
  ].filter((line) => line !== null);
  return (
    <div onClickCapture={guard} className={`flex flex-col gap-1 ${count > 0 || ready > 0 ? `sticky z-[5] -translate-y-[var(--ask-strip,0px)] ${ABOVE[above]} ${ground} ${DOWN[above]}` : ""}`}>
      {lines.map((line) => (
        <p key={line} role="status" className={`${muted} text-center`}>{line}</p>
      ))}
      <div className="flex gap-2">
        {ready > 0 ? (
          <div className="flex shrink-0">
            <button type="button" className={`${secondaryButton} whitespace-nowrap`} onClick={onReady}>{`${ready} ready`}</button>
          </div>
        ) : null}
        <button type="button" className={primaryButton} disabled={count === 0} onClick={onStart}>
          {count > 0 ? `Make it Rain · ${count}` : "Make it Rain"}
        </button>
      </div>
    </div>
  );
}
