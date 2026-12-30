"use client";

import { useLayoutEffect, useRef, type MouseEvent } from "react";

const PAUSE_MS = 500;
/** One pause for all places: what changes in one also moves the buttons of the next. */
let until = 0;
/** What each place showed last, and when it went: a page may mount it anew. */
const gone = new Map<string, { key: string; at: number }>();

/**
 * For a place whose buttons appear, move or change meaning: a second, quick tap was meant for what was
 * there before, and must not land on something the user has not seen. `key` says what the buttons mean
 * now ("" when there are none); `place` names the place, one of each on screen. Returns its click guard
 * (onClickCapture), which ignores clicks for a moment after the key changes, not for what is shown
 * first. Nothing is disabled, so nothing looks or sounds switched off.
 *
 * `alone`: the change moves nothing else, so only this place pauses.
 */
export function useSettling(place: string, key: string, alone = false): (e: MouseEvent) => void {
  const mine = useRef(0);
  const last = useRef<string | null>(null);
  // Before the browser paints, so the guard is up when the change can first be tapped.
  useLayoutEffect(() => {
    const now = performance.now(); // the device clock may be set back
    const left = gone.get(place);
    if (last.current === null && left && now - left.at < PAUSE_MS) last.current = left.key;
    if (last.current !== null && last.current !== key) {
      if (alone) mine.current = now + PAUSE_MS;
      else until = now + PAUSE_MS;
    }
    last.current = key;
    return () => void gone.set(place, { key, at: performance.now() });
  }, [place, key, alone]);
  return (e) => {
    if (performance.now() >= (alone ? mine.current : until)) return;
    e.preventDefault();
    e.stopPropagation();
  };
}
