"use client";

import React, { useEffect, useLayoutEffect, useRef, type Ref } from "react";
import { RateButtons } from "./AskPanel";
import MonsoonLoader from "./MonsoonLoader";
import type { useVoiceAsk } from "./useVoiceAsk";

const MAX_CHIPS = 3;
const NOT_HEARD = "I did not catch that. Tap and try again.";
const MIC_BLOCKED = "Monsoon is not allowed to use the microphone. Type your question instead.";

// Whole class names, so Tailwind sees each one. The strip sits just above the pill row, or, while the
// window is minimised, just above its bar (which itself sits above the pill row).
const STRIP_BOTTOM = {
  low: "bottom-[calc(5.5rem+env(safe-area-inset-bottom))]",
  raised: "bottom-[calc(9.5rem+env(safe-area-inset-bottom))]",
};

const ICON = { "aria-hidden": true, width: 22, height: 22, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" } as const;

// The bottom bar: one row across the foot of the screen, on its own strip so what scrolls behind it stays readable.
const BAR =
  "fixed inset-x-0 bottom-0 z-10 flex items-center justify-center gap-1 border-t border-black/5 bg-ms-paper/95 px-2 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur dark:border-white/10 dark:bg-ms-night/95";

/** The bar itself, for the phone layout on a device without the voice pill. */
export function BottomBar({ children }: { children: React.ReactNode }) {
  return (
    <nav aria-label="Main" className={BAR}>
      {children}
    </nav>
  );
}

const NAV_ICONS = {
  todo: <path d="M4 7h16M4 12h16M4 17h10" />,
  contacts: (
    <g fill="currentColor" stroke="none">
      <circle cx="6" cy="6.5" r="2.2" />
      <circle cx="12" cy="6.5" r="2.2" />
      <circle cx="18" cy="6.5" r="2.2" />
      <circle cx="9" cy="13" r="2.2" />
      <circle cx="15" cy="13" r="2.2" />
      <circle cx="12" cy="19.5" r="2.2" />
    </g>
  ),
  add: <path d="M12 5v14M5 12h14" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
};

/** One button of the bottom bar: an icon over its name. `on` marks the screen in use. */
export function NavButton({
  icon,
  text,
  label,
  on,
  disabled,
  onClick,
  expanded,
}: {
  icon: keyof typeof NAV_ICONS;
  text: string;
  /** The accessible name when it says more than the text under the icon. */
  label?: string;
  on?: boolean;
  disabled?: boolean;
  onClick(): void;
  /** For a button that opens a menu. */
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      {...(on === undefined ? {} : { "aria-pressed": on })}
      {...(expanded === undefined ? {} : { "aria-expanded": expanded, "aria-haspopup": "menu" as const })}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-[52px] w-[58px] min-w-[46px] shrink flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium active:bg-neutral-200/70 disabled:opacity-40 dark:active:bg-white/10 ${
        on ? "text-ms-blue dark:text-ms-marigold" : "text-neutral-600 dark:text-neutral-300"
      }`}
    >
      <svg {...ICON}>{NAV_ICONS[icon]}</svg>
      {text}
    </button>
  );
}

/**
 * Voice Ask on a phone: the pill row at the bottom centre (where the Ask button is on a computer) and
 * the caption strip just above it. It only draws; useVoiceAsk does the listening and speaking.
 */
export default function VoicePill({
  voice,
  disabled,
  buttonRef,
  onKeyboard,
  onRate,
  rating,
  chips,
  raised = false,
  left,
  right,
  onStripHeight,
}: {
  voice: ReturnType<typeof useVoiceAsk>;
  /** The page or Ask is busy: nothing new starts, but listening and speaking can still be stopped. */
  disabled: boolean;
  buttonRef: Ref<HTMLButtonElement>;
  /** Opens the window with the box focused. */
  onKeyboard(): void;
  onRate(r: "up" | "down"): void;
  rating: "up" | "down" | null;
  /** Contacts the spoken answer named; at most three show. */
  chips: { key: string; name: string; onOpen(): void }[];
  /** The window is minimised: its bar is above the pill row, so the strip goes above the bar. */
  raised?: boolean;
  /** What sits either side of Ask while nothing is being asked: the tabs, then Add and Search. */
  left?: React.ReactNode;
  right?: React.ReactNode;
  /** The strip's height in px while it shows, 0 once it goes, so the Undo bar can sit above it. */
  onStripHeight?(px: number): void;
}) {
  const { phase, heard, caption, notice, secondsLeft, canReplay } = voice;
  const shownChips = canReplay ? chips.slice(0, MAX_CHIPS) : [];
  const noticeText = notice === "not_heard" ? NOT_HEARD : notice === "mic_blocked" ? MIC_BLOCKED : null;
  // The last spoken answer can be rated and replayed from the strip, so the bar keeps its tabs.
  const showStrip = phase === "listening" || phase === "thinking" || caption !== "" || noticeText !== null || shownChips.length > 0 || canReplay;

  const stripRef = useRef<HTMLDivElement>(null);
  const reportRef = useRef(onStripHeight);
  reportRef.current = onStripHeight;
  useLayoutEffect(() => {
    reportRef.current?.(showStrip ? (stripRef.current?.offsetHeight ?? 0) : 0);
  });
  useEffect(() => {
    // A turned phone rewraps the strip.
    const onResize = () => reportRef.current?.(stripRef.current?.offsetHeight ?? 0);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      reportRef.current?.(0);
    };
  }, []);

  const label =
    phase === "listening"
      ? "Stop listening and ask"
      : phase === "thinking"
        ? "Thinking"
        : phase === "speaking"
          ? "Stop the answer"
          : "Ask Monsoon";
  const colours =
    phase === "listening"
      ? "bg-red-600 text-white active:bg-red-700"
      : "bg-ms-blue text-white active:bg-ms-blue-deep disabled:bg-neutral-400 disabled:text-white dark:bg-ms-marigold dark:text-ms-on-marigold dark:active:bg-ms-marigold-deep dark:disabled:bg-neutral-700 dark:disabled:text-neutral-400";

  return (
    <>
      {showStrip ? (
        <div className={`pointer-events-none fixed inset-x-0 ${raised ? STRIP_BOTTOM.raised : STRIP_BOTTOM.low} z-10 flex justify-center px-4`}>
          <div
            ref={stripRef}
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex max-h-[7.5rem] w-full max-w-md flex-col gap-2 overflow-y-auto rounded-2xl bg-black/75 px-4 py-3 text-white shadow-lg backdrop-blur-sm"
          >
            {phase === "listening" ? (
              <p className="text-[17px] leading-snug">
                <span className="block text-[13px] font-semibold text-white/70">{`Listening · ${secondsLeft}s`}</span>
                <span className={heard ? "font-medium" : "text-white/60"}>{heard || "Ask about your CRM…"}</span>
              </p>
            ) : phase === "thinking" ? (
              <p className="text-[17px] leading-snug">
                <span className="block text-[13px] font-semibold text-white/70">You asked</span>
                <span className="font-medium">{heard}</span>
              </p>
            ) : caption ? (
              <p className="text-[17px] font-medium leading-snug">{caption}</p>
            ) : noticeText ? (
              <p className="text-[16px] leading-snug">{noticeText}</p>
            ) : null}
            {shownChips.length > 0 ? (
              <div role="group" aria-label="Contacts mentioned" className="flex flex-wrap gap-2">
                {shownChips.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    disabled={disabled}
                    onClick={c.onOpen}
                    className="min-h-[44px] max-w-full break-words rounded-full bg-white/15 px-4 text-[16px] font-semibold text-white active:bg-white/25 disabled:opacity-50"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            ) : null}
            {canReplay ? (
              <div className="flex items-center justify-end gap-2">
                <div className="rounded-xl bg-white/90 dark:bg-ms-night-soft/90">
                  <RateButtons rating={rating} onRate={onRate} size="sm" />
                </div>
                <button
                  type="button"
                  aria-label="Replay the answer"
                  disabled={disabled}
                  onClick={voice.replay}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-white active:bg-white/25 disabled:opacity-50"
                >
                  <svg {...ICON}>
                    <path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4" />
                  </svg>
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <nav aria-label="Main" className={BAR}>
        {phase === "idle" ? left : null}
        <button
          type="button"
          ref={buttonRef}
          aria-label={label}
          // Thinking: the question is on its way. Busy: nothing new starts, but a listen or an answer can still be stopped.
          disabled={phase === "thinking" || (phase === "idle" && disabled)}
          // Idle, the pill opens the typed question; the microphone beside it starts a spoken one. Once one
          // is under way the pill is its stop button.
          onClick={phase === "idle" ? onKeyboard : voice.onPill}
          style={{ WebkitTouchCallout: "none", touchAction: "manipulation" }}
          className={`mx-1 flex min-h-[52px] min-w-[96px] max-w-[280px] flex-1 select-none items-center justify-center gap-2 rounded-full px-4 text-[18px] font-semibold shadow-md shadow-black/25 ${colours}`}
        >
          {phase === "listening" ? (
            <>
              <span aria-hidden="true" className="relative flex h-3 w-3">
                <span className="absolute inline-flex h-full w-full rounded-full bg-white/70 motion-safe:animate-ping" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-white" />
              </span>
              Tap when done
            </>
          ) : phase === "thinking" ? (
            <>
              <MonsoonLoader className="h-7 w-7" />
              Thinking
            </>
          ) : phase === "speaking" ? (
            <>
              <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
                <rect x="2" y="2" width="12" height="12" rx="2" fill="currentColor" />
              </svg>
              Stop
            </>
          ) : (
            <>
              <svg {...ICON} width={24} height={24}>
                <path d="M4 5.5h16v10.5H10.5L6 20v-4H4z" />
              </svg>
              Ask
            </>
          )}
        </button>
        {phase === "idle" ? right : null}
      </nav>
    </>
  );
}
