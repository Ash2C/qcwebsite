"use client";

import { useEffect, useRef, useState } from "react";

// TEMPORARY diagnostic (2026-11-29): shows the screen measurements iOS gives Monsoon and where the Ask
// button sits, to find why the Ask button drifts on the iPhone home-screen app. Hidden unless turned
// on with five quick taps on the Monsoon logo (kept on this phone only). Remove once fixed.

export const READOUT_KEY = "monsoon-viewport-readout";

export function readoutOn(): boolean {
  try {
    return window.localStorage.getItem(READOUT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Five taps within three seconds turn the readout on or off. */
export function useReadoutToggle(): { on: boolean; tap(): void } {
  const [on, setOn] = useState(false);
  const taps = useRef<number[]>([]);
  useEffect(() => setOn(readoutOn()), []);
  return {
    on,
    tap() {
      const now = Date.now();
      taps.current = [...taps.current.filter((t) => now - t < 3000), now];
      if (taps.current.length < 5) return;
      taps.current = [];
      const next = !on;
      try {
        window.localStorage.setItem(READOUT_KEY, next ? "1" : "0");
      } catch {
        // Storage refused: the readout still shows for this visit.
      }
      setOn(next);
    },
  };
}

const n = (v: number | undefined) => (v === undefined ? "–" : Math.round(v * 10) / 10);

export default function ViewportReadout({ askRef }: { askRef: React.RefObject<HTMLElement | null> }) {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const vv = window.visualViewport;
      const root = document.documentElement;
      const ask = askRef.current?.getBoundingClientRect();
      const standalone = (navigator as Navigator & { standalone?: boolean }).standalone;
      setLines([
        `inner ${window.innerWidth}x${window.innerHeight}  client ${root.clientWidth}x${root.clientHeight}  screen ${screen.width}x${screen.height}`,
        `vv h ${n(vv?.height)} top ${n(vv?.offsetTop)} pageTop ${n(vv?.pageTop)} scale ${n(vv?.scale)}`,
        `scrollY ${n(window.scrollY)}  doc h ${root.scrollHeight}  standalone ${String(standalone)}`,
        ask ? `Ask top ${n(ask.top)} bottom ${n(ask.bottom)} (screen bottom ${window.innerHeight})` : "Ask button not on screen",
      ]);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [askRef]);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-2 top-[max(0.5rem,env(safe-area-inset-top))] z-50 rounded-lg bg-black/80 px-2 py-1 font-mono text-[11px] leading-tight text-white"
    >
      {lines.map((l) => (
        <div key={l.slice(0, 8)}>{l}</div>
      ))}
    </div>
  );
}
