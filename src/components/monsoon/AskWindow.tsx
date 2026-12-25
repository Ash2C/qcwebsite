"use client";

import { useEffect, useRef, type ReactNode } from "react";

const ICON_BTN =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ms-blue disabled:opacity-50 dark:text-ms-marigold";

// Ask as a floating window over a live page: not modal, no backdrop, no scroll lock, no focus trap.
// Expanded it sits at the very bottom; minimised only its header bar shows, above the pill row.
export default function AskWindow({
  busy,
  collapsed,
  onCollapsed,
  onClose,
  looking,
  hasConversation,
  sound,
  onSpeak,
  children,
}: {
  busy: boolean;
  collapsed: boolean;
  onCollapsed: (next: boolean) => void;
  onClose: () => void;
  /** "Looking at …" line; null hides it. */
  looking: string | null;
  /** True when the conversation has at least one turn (picks the minimised hint). */
  hasConversation: boolean;
  /** Sound toggle; null hides the button (computers). */
  sound: { on: boolean; onToggle: () => void } | null;
  /** Starts a spoken question (the window steps aside for it); absent on a computer. */
  onSpeak?: () => void;
  children: ReactNode;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const rootRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape that ends an input-method composition is not a request to close. Nor is one meant for a
      // modal sheet on the live page (the what-happened sheet): that sheet closes, Ask stays.
      if (e.key !== "Escape" || e.isComposing || busyRef.current) return;
      if (e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      // Only an Escape pressed in the window, or with nothing focused: one pressed in a field on the
      // page (the Contacts search, say) belongs to that field and leaves Ask and the focus alone.
      const active = document.activeElement;
      const onNothing = !active || active === document.body;
      if (!onNothing && !rootRef.current?.contains(active)) return;
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Minimising hides the conversation. Focus left in it (or dropped to the page body) goes to the bar,
  // never to a hidden element. The check waits a tick, so a page that moves focus itself (a profile
  // just opened) keeps it.
  useEffect(() => {
    if (!collapsed) return;
    const timer = setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body || contentRef.current?.contains(active)) headerRef.current?.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(timer);
  }, [collapsed]);

  // A quick swipe down on the open window closes it (while Ask is busy it minimises instead, as Close
  // is locked then). Not when it starts in the conversation scrolled away from its top (that is
  // scrolling) or in a text box, and not on the minimised bar.
  const downFrom = useRef<{ x: number; y: number; at: number } | null>(null);
  const swipeDown = {
    onTouchStart(e: React.TouchEvent) {
      const t = e.touches[0];
      const target = e.target as Element;
      const inBox = !!target.closest?.("input, textarea, select, [contenteditable='true']");
      const scrolled = !!contentRef.current?.contains(target) && contentRef.current.scrollTop > 0;
      downFrom.current = !collapsed && e.touches.length === 1 && t && !inBox && !scrolled ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
    },
    onTouchEnd(e: React.TouchEvent) {
      const s = downFrom.current;
      downFrom.current = null;
      const t = e.changedTouches[0];
      if (!s || !t) return;
      const dy = t.clientY - s.y;
      if (dy < 70 || dy < 2 * Math.abs(t.clientX - s.x) || Date.now() - s.at > 700) return;
      if (busy) onCollapsed(true);
      else onClose();
    },
    onTouchCancel() {
      downFrom.current = null;
    },
  };

  const hint = collapsed ? (hasConversation ? "Tap to return to your conversation" : "Tap to ask a question") : looking;

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 z-20 flex justify-center px-3 ${
        collapsed ? "bottom-[calc(5.5rem+env(safe-area-inset-bottom))]" : "bottom-0"
      }`}
    >
      <div
        ref={rootRef}
        role="dialog"
        aria-label="Ask"
        {...swipeDown}
        className={`pointer-events-auto flex w-full max-w-md flex-col rounded-2xl bg-ms-paper text-neutral-900 shadow-2xl ring-1 ring-black/10 motion-safe:animate-[ask-sheet-up_180ms_ease-out] dark:bg-ms-night dark:text-white dark:ring-white/15 ${
          collapsed ? "" : "h-[min(62dvh,580px)] pb-[env(safe-area-inset-bottom)]"
        }`}
      >
        <div className="flex items-center gap-1 px-2 pt-1">
          <button
            ref={headerRef}
            type="button"
            aria-expanded={!collapsed}
            onClick={() => onCollapsed(!collapsed)}
            className="flex min-h-[44px] min-w-0 flex-1 flex-col justify-center rounded-xl px-2 text-left"
          >
            <span className="text-[19px] font-semibold leading-tight">Ask</span>
            {hint ? <span className="truncate text-[13px] text-neutral-600 dark:text-neutral-400">{hint}</span> : null}
          </button>
          {onSpeak && !collapsed ? (
            <button type="button" aria-label="Ask by voice" disabled={busy} onClick={onSpeak} className={ICON_BTN}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
              </svg>
            </button>
          ) : null}
          {sound ? (
            <button
              type="button"
              aria-label={sound.on ? "Turn spoken answers off" : "Turn spoken answers on"}
              aria-pressed={sound.on}
              onClick={sound.onToggle}
              className={ICON_BTN}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M11 5 6 9H3v6h3l5 4z" />
                {sound.on ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /> : <path d="m16 9 5 6M21 9l-5 6" />}
              </svg>
            </button>
          ) : null}
          <button
            type="button"
            aria-label={collapsed ? "Expand Ask" : "Minimise Ask and keep reading"}
            onClick={() => onCollapsed(!collapsed)}
            className={ICON_BTN}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={collapsed ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
            </svg>
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="min-h-[44px] shrink-0 rounded-xl px-3 text-[17px] font-medium text-ms-blue disabled:opacity-50 dark:text-ms-marigold"
          >
            Close
          </button>
        </div>
        {/* Kept mounted when minimised so in-flight confirmations and dictation survive; hidden removes it from view, focus and the accessibility tree. */}
        <div
          ref={contentRef}
          hidden={collapsed}
          className={collapsed ? "hidden" : "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 pt-2"}
        >
          {children}
        </div>
        {collapsed ? <div className="h-1" /> : null}
      </div>
    </div>
  );
}
