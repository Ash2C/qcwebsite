"use client";

import { useEffect, useState } from "react";

/** The id of AskPanel's question box, which Ctrl+K focuses. */
export const ASK_INPUT_ID = "ask-input";

/**
 * Ask on the desktop layout: always open, in its own pane. The title row, the "Looking at" line, and
 * a scroller around the AskPanel given as children. Ctrl+K (Cmd+K on a Mac) moves the cursor to the
 * question box from anywhere on the page.
 */
export default function AskPane({ looking, children }: { looking: string | null; children: React.ReactNode }) {
  // Known only in the browser; the first render shows the Ctrl form.
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/^Mac/i.test(navigator.platform ?? "")), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      document.getElementById(ASK_INPUT_ID)?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-0.5 border-b border-black/10 px-4 py-3 dark:border-white/10">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold">Ask Monsoon</h2>
          <span aria-hidden="true" className="text-[12px] text-neutral-500 dark:text-neutral-400">
            {mac ? "⌘K" : "Ctrl K"}
          </span>
        </div>
        {looking ? <p className="truncate text-[13px] text-neutral-600 dark:text-neutral-400">{looking}</p> : null}
      </div>
      {/* The same body classes as AskWindow, so AskPanel's sticky question bar and its -mx-4 line up. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pt-2">{children}</div>
    </div>
  );
}
