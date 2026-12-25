/** A run with more stops than this shows one bar that fills, not a segment for each. */
const SEGMENTS_MAX = 12;

// Where a full-screen card stands in its run (a stretch of to-dos, a stage's contacts): a segment
// for each stop, or one bar that fills when there are many.
export default function RunBar({ index, count }: { index: number; count: number }) {
  return (
    <div aria-hidden="true" data-run className="flex gap-1">
      {count <= SEGMENTS_MAX ? (
        Array.from({ length: count }, (_, i) => (
          <span
            key={i}
            className={`h-[3px] flex-1 rounded-full ${
              i < index ? "bg-ms-blue dark:bg-ms-marigold" : i === index ? "bg-neutral-900 dark:bg-white" : "bg-neutral-300 dark:bg-white/20"
            }`}
          />
        ))
      ) : (
        <span className="h-[3px] flex-1 overflow-hidden rounded-full bg-neutral-300 dark:bg-white/20">
          <span className="block h-full rounded-full bg-ms-blue dark:bg-ms-marigold" style={{ width: `${Math.round(((index + 1) / count) * 100)}%` }} />
        </span>
      )}
    </div>
  );
}

/** The cross at the top right of a full-screen card. */
export function CloseButton({ label, onClick, disabled = false }: { label: string; onClick(): void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="-mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-neutral-500 active:bg-neutral-200/70 disabled:opacity-40 dark:text-neutral-300 dark:active:bg-white/10"
    >
      <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}
