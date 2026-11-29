"use client";

import UpdateBanner from "./UpdateBanner";

/**
 * The desktop frame (screens 1024px and wider): a header bar, the current panel in a left pane and
 * Ask in a right pane, each scrolling on its own. The phone layout never uses this.
 */
export default function DesktopShell({
  header,
  ask,
  children,
  style,
}: {
  header: React.ReactNode;
  /** The Ask pane's content; null (no usable CRM) gives the left pane the full width. */
  ask: React.ReactNode | null;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <div style={style} className="flex h-dvh flex-col overflow-hidden bg-[#f2f2f7] text-neutral-900 dark:bg-[#07090C] dark:text-white">
      <UpdateBanner />
      {header}
      <div className={`grid min-h-0 flex-1 ${ask === null ? "grid-cols-1" : "grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]"}`}>
        {/* transform-gpu makes this div the containing block for `position: fixed` descendants (the
            Undo bar, the tick sheet): they sit inside the left pane instead of across the whole
            screen. The scroller inside is deliberately not positioned or transformed, so those
            fixed descendants do not scroll with the panel. */}
        <div data-testid="desktop-left" className="relative min-h-0 overflow-hidden transform-gpu">
          <div className="h-full overflow-y-auto">{children}</div>
        </div>
        {ask === null ? null : (
          <aside aria-label="Ask Monsoon" className="flex min-h-0 flex-col border-l border-black/10 dark:border-white/10">
            {ask}
          </aside>
        )}
      </div>
    </div>
  );
}
