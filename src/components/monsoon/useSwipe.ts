import { useLayoutEffect, useRef, type TouchEvent } from "react";

const MIN_PX = 60; // shorter than this is a tap or a wobble
const MAX_MS = 700; // slower than this is a drag, not a swipe
const DOWN_PX = 70; // a swipe down is a little longer, so a short pull on the page is not one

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
 * Touch handlers that call `onLeft` or `onRight` for a quick one-finger sideways swipe, and `onDown`
 * for a quick swipe down that starts with the page at its very top (anywhere else a downward drag
 * is scrolling back up the page; `atTop` says so for a layer that scrolls on its own). A swipe
 * that starts in a text box, while the keyboard is up, or on a row that scrolls sideways is left
 * alone, and so is anything more up-and-down than sideways (that is scrolling the page).
 */
export function useSwipe(on: { onLeft?: () => void; onRight?: () => void; onDown?: () => void; atTop?: () => boolean }) {
  // `atTop` is whether the page was at its very top when the finger came down.
  const start = useRef<{ x: number; y: number; at: number; atTop: boolean } | null>(null);
  return {
    onTouchStart(e: TouchEvent) {
      const t = e.touches[0];
      start.current = e.touches.length === 1 && t && !busy(e.target) ? { x: t.clientX, y: t.clientY, at: Date.now(), atTop: on.atTop ? on.atTop() : window.scrollY <= 0 } : null;
    },
    onTouchEnd(e: TouchEvent) {
      const s = start.current;
      start.current = null;
      const t = e.changedTouches[0];
      if (!s || !t) return;
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Date.now() - s.at > MAX_MS) return;
      if (s.atTop && dy >= DOWN_PX && dy >= 2 * Math.abs(dx)) return on.onDown?.();
      if (Math.abs(dx) < MIN_PX || Math.abs(dx) < 2 * Math.abs(dy)) return;
      (dx < 0 ? on.onLeft : on.onRight)?.();
    },
    onTouchCancel() {
      start.current = null;
    },
  };
}

/**
 * The same swipes, listened for on the whole page and not on one element: the page's own padding
 * and the empty space under a short view count too, so the thumb need not find a line. What stands
 * over the page (the bottom bar, the Ask window, a menu) is outside `main` and keeps its own
 * touches. Nothing is listened for while `active` is false.
 */
export function usePageSwipe(on: Parameters<typeof useSwipe>[0], active = true) {
  const swipe = useSwipe(on);
  const ref = useRef(swipe);
  ref.current = swipe;
  // Listening starts with the view's first paint, not a moment after it: a swipe made at once counts.
  useLayoutEffect(() => {
    if (!active) return;
    const start = (e: globalThis.TouchEvent) => {
      const page = document.querySelector("main");
      if (!page || (e.target instanceof Node && page.contains(e.target))) ref.current.onTouchStart(e as never);
    };
    const end = (e: globalThis.TouchEvent) => ref.current.onTouchEnd(e as never);
    const cancel = () => ref.current.onTouchCancel();
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchend", end, { passive: true });
    document.addEventListener("touchcancel", cancel, { passive: true });
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", cancel);
    };
  }, [active]);
}
