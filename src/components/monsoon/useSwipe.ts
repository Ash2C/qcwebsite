import { useRef, type TouchEvent } from "react";

const MIN_PX = 60; // shorter than this is a tap or a wobble
const MAX_MS = 700; // slower than this is a drag, not a swipe
const HOLD_MS = 250; // a finger that rests this long before it moves is a hold, then a drag
const STILL_PX = 10; // moving less than this is still resting

/** True where a sideways drag already means something: a text box, or a row that scrolls sideways. */
function busy(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable='true']")) return true;
  const typing = document.activeElement;
  if (typing instanceof HTMLInputElement || typing instanceof HTMLTextAreaElement) return true;
  for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const flow = getComputedStyle(el).overflowX;
      if (flow === "auto" || flow === "scroll") return true;
    }
  }
  return false;
}

/**
 * Touch handlers that call `onLeft` or `onRight` for a quick one-finger sideways swipe, and
 * `onHoldRight` when the finger rested first and then dragged to the right (however long the drag
 * took; without `onHoldRight` such a drag is nothing). A swipe
 * that starts in a text box, while the keyboard is up, or on a row that scrolls sideways is left
 * alone, and so is anything more up-and-down than sideways (that is scrolling the page).
 */
export function useSwipe(on: { onLeft?: () => void; onRight?: () => void; onHoldRight?: () => void }) {
  // `movedAt` is when the finger first left the spot it came down on.
  const start = useRef<{ x: number; y: number; at: number; movedAt: number | null } | null>(null);
  return {
    onTouchStart(e: TouchEvent) {
      const t = e.touches[0];
      start.current = e.touches.length === 1 && t && !busy(e.target) ? { x: t.clientX, y: t.clientY, at: Date.now(), movedAt: null } : null;
    },
    onTouchMove(e: TouchEvent) {
      const s = start.current;
      const t = e.touches[0];
      if (s && t && s.movedAt === null && Math.hypot(t.clientX - s.x, t.clientY - s.y) >= STILL_PX) s.movedAt = Date.now();
    },
    onTouchEnd(e: TouchEvent) {
      const s = start.current;
      start.current = null;
      const t = e.changedTouches[0];
      if (!s || !t) return;
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Math.abs(dx) < MIN_PX || Math.abs(dx) < 2 * Math.abs(dy)) return;
      const now = Date.now();
      if ((s.movedAt ?? now) - s.at >= HOLD_MS) {
        if (dx > 0) on.onHoldRight?.();
        return;
      }
      if (now - s.at > MAX_MS) return;
      (dx < 0 ? on.onLeft : on.onRight)?.();
    },
    onTouchCancel() {
      start.current = null;
    },
  };
}
