/**
 * The switch between the Monsoon view and the list, in the phone's top row and the desktop header.
 * `size` is its size classes, which differ between the two.
 */
export default function ViewSwitch({ on, onToggle, size, title }: { on: boolean; onToggle(): void; size: string; title?: string }) {
  return (
    <button
      type="button"
      aria-label="Monsoon view"
      aria-pressed={on}
      title={title}
      onClick={onToggle}
      className={`flex ${size} items-center justify-center rounded-full ${on ? "text-ms-blue dark:text-ms-marigold" : "text-neutral-500 dark:text-neutral-400"}`}
    >
      {/* The view in use is drawn: dots for the Monsoon view, lines for the list. */}
      <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        {on ? (
          <g fill="currentColor" stroke="none">
            <circle cx="6" cy="6.5" r="2.2" />
            <circle cx="12" cy="6.5" r="2.2" />
            <circle cx="18" cy="6.5" r="2.2" />
            <circle cx="9" cy="13" r="2.2" />
            <circle cx="15" cy="13" r="2.2" />
            <circle cx="12" cy="19.5" r="2.2" />
          </g>
        ) : (
          <path d="M4 7h16M4 12h16M4 17h16" />
        )}
      </svg>
    </button>
  );
}
