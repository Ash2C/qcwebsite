"use client";

import { useEffect, useState } from "react";

// The part of the screen the person can actually see, for phones.
//
// On an iPhone home-screen app, iOS can let `position: fixed` bars scroll along with the page, and
// opening the keyboard pans the whole page, which can push the field being typed in off the top. So
// Monsoon's page does not scroll the document at all: the Shell is a fixed scroller sized to the
// visible area (the --vv-top and --vv-height set here), and the Ask button sits outside it.

/** The keyboard counts as open when it takes more than this much of the screen. */
export const KEYBOARD_MIN_PX = 120;

function isEditable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLInputElement) {
    return !el.readOnly && !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"].includes(el.type);
  }
  return false;
}

/**
 * Keeps --vv-top and --vv-height on <html> equal to the visible area and reports whether the
 * on-screen keyboard is open. When the keyboard opens or the area changes, the field being typed in
 * is brought back into view inside the Shell's scroller. Does nothing where visualViewport is missing.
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
        root.style.setProperty("--vv-top", `${vv.offsetTop}px`);
        root.style.setProperty("--vv-height", `${vv.height}px`);
        const open = root.clientHeight - vv.height > KEYBOARD_MIN_PX && isEditable(document.activeElement);
        setKeyboard(open);
        if (open) (document.activeElement as HTMLElement).scrollIntoView?.({ block: "nearest" });
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    // The keyboard can close without a resize reaching us first (a tap outside the field).
    document.addEventListener("focusout", update);
    document.addEventListener("focusin", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      document.removeEventListener("focusout", update);
      document.removeEventListener("focusin", update);
      root.style.removeProperty("--vv-top");
      root.style.removeProperty("--vv-height");
    };
  }, []);
  return { keyboard };
}
