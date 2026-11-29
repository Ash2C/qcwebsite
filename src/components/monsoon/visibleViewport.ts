"use client";

import { useEffect, useState } from "react";

// Keeps Monsoon's floating bars (the Ask button, voice pill, caption strip, Undo bar and Ask window) on
// the bottom of the part of the screen the person can see.
//
// On an iPhone home-screen app iOS can let the visible area drift away from the box that
// `position: fixed` is measured against, so a bar pinned to the bottom rides up with the page as it
// scrolls. The page itself scrolls as normal; this only measures the drift (visualViewport against
// the layout viewport) and publishes it as --vv-shift on <html>, which the `monsoon-float` class in
// globals.css applies to every floating bar. Where visualViewport is missing nothing changes.

/** The keyboard counts as open when it takes more than this much of the screen. */
export const KEYBOARD_MIN_PX = 120;
/** Drift smaller than this is rounding, not drift. */
const NOISE_PX = 2;

function isEditable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) {
    return !el.readOnly && !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"].includes(el.type);
  }
  return false;
}

/** How far the bottom of the visible area sits below the bottom fixed bars are pinned to (px). */
export function driftOf(vv: { offsetTop: number; height: number; scale?: number }, layoutHeight: number): number {
  // Pinch-zoomed: the bars should zoom with the page, as they always have.
  if (vv.scale !== undefined && Math.abs(vv.scale - 1) > 0.01) return 0;
  const drift = Math.round(vv.offsetTop + vv.height - layoutHeight);
  return Math.abs(drift) < NOISE_PX ? 0 : drift;
}

/**
 * Publishes --vv-shift and reports whether the on-screen keyboard is open over a field. While it is,
 * the shift is 0 (Ask's own typing behaves as before) and the field being typed in is kept in view.
 */
export function useVisibleViewport(): { keyboard: boolean } {
  const [keyboard, setKeyboard] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const layoutHeight = root.clientHeight;
        const open = layoutHeight - vv.height > KEYBOARD_MIN_PX && isEditable(document.activeElement);
        root.style.setProperty("--vv-shift", `${open ? 0 : driftOf(vv, layoutHeight)}px`);
        setKeyboard(open);
        if (open) (document.activeElement as HTMLElement).scrollIntoView?.({ block: "nearest" });
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    window.addEventListener("scroll", update, { passive: true });
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("scroll", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
      root.style.removeProperty("--vv-shift");
    };
  }, []);
  return { keyboard };
}
