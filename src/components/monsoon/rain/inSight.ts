"use client";

// Where something is on the screen. The only place of "Make it Rain" that looks at layout.
import { useEffect, useState, type RefObject } from "react";

/** What an element's scroll margin at the top leaves free below the phone's safe area. */
const GAP = 16;

/**
 * Whether the top of this element can be seen: not scrolled out of the page or of a pane that scrolls, nor under
 * what covers the top and bottom of the screen, which the element gives as its scroll margins.
 */
export function isInSight(el: Element | null): boolean {
  if (!el) return false;
  const { top } = el.getBoundingClientRect();
  const { scrollMarginTop, scrollMarginBottom } = getComputedStyle(el);
  const above = Math.max((parseFloat(scrollMarginTop) || 0) - GAP, 0);
  const below = parseFloat(scrollMarginBottom) || 0;
  if (top < above || top >= window.innerHeight - below) return false;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const pane = p.getBoundingClientRect();
    if (top < pane.top || top >= pane.bottom) return false;
  }
  return true;
}

/** Whether nothing of the element is on screen, followed while `watch` is on. False where the browser cannot tell. */
export function useOffScreen(ref: RefObject<Element | null>, watch: boolean): boolean {
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (!watch || !ref.current || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setOff(!entries[entries.length - 1].isIntersecting));
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      setOff(false);
    };
  }, [ref, watch]);
  return off;
}
