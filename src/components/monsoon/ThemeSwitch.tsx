"use client";

import { useEffect, useState } from "react";
import { applyTheme, chooseTheme, deviceTheme, storedTheme, type Theme } from "./theme";

/**
 * The light / dark switch, in the desktop header and at the top of the phone layout. It shows the
 * theme on screen now: the stored choice, or the device's when nothing is stored. Pressing it
 * stores the other one.
 */
export default function ThemeSwitch({
  size = "h-10 w-10",
}: {
  /** The button's box: 40px in the desktop header, 44px (a thumb) on the phone. */
  size?: string;
}) {
  // null until mounted: the server cannot know the device or the stored choice.
  const [theme, setTheme] = useState<Theme | null>(null);

  useEffect(() => {
    const stored = storedTheme();
    applyTheme(stored);
    setTheme(stored ?? deviceTheme());
    if (stored || typeof window.matchMedia !== "function") return;
    // Following the device: keep the switch in step if the device changes while the page is open.
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (!storedTheme()) setTheme(mq.matches ? "dark" : "light");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const dark = theme === "dark";
  const flip = () => {
    const next: Theme = dark ? "light" : "dark";
    chooseTheme(next);
    setTheme(next);
  };

  return (
    <button
      type="button"
      aria-label="Dark mode"
      aria-pressed={dark}
      title={dark ? "Switch to light" : "Switch to dark"}
      disabled={theme === null}
      onClick={flip}
      className={`flex ${size} shrink-0 items-center justify-center rounded-xl text-neutral-700 active:bg-neutral-200 disabled:opacity-40 dark:text-neutral-200 dark:active:bg-white/10`}
    >
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {dark ? (
          // Sun: what pressing brings back.
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" />
          </>
        ) : (
          <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
        )}
      </svg>
    </button>
  );
}
