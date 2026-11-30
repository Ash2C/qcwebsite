"use client";

import { useEffect, useState } from "react";

/** Screens this wide get the two-pane desktop layout; narrower ones the phone layout. */
export const WIDE_QUERY = "(min-width: 1024px)";

/**
 * True on a screen wide enough for the desktop layout. False until the width is known (the first
 * render is always the phone layout) and wherever matchMedia is missing.
 */
export function useWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(WIDE_QUERY);
    const onChange = (e: { matches: boolean }) => setWide(e.matches);
    setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
}
