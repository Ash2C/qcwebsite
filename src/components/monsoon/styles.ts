// Shared class names and the six-field list, used by the single form and the batch review.
// The desktop's own scrolling boxes: a thin scrollbar, drawn dark in the dark theme (Windows draws a
// bright one otherwise).
export const paneScrollbar = "[scrollbar-width:thin] dark:[color-scheme:dark]";
export const card =
  "rounded-2xl bg-white dark:bg-ms-night-soft shadow-sm ring-1 ring-black/5 dark:ring-white/10";
export const fieldInput =
  "block w-full min-h-[44px] bg-transparent px-4 py-2.5 text-[17px] text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-500 focus:outline-none focus-visible:outline-none";
export const fieldLabel =
  "block px-4 pt-2 text-xs font-medium text-neutral-500 dark:text-neutral-400";
export const primaryButton =
  "min-h-[52px] w-full rounded-2xl bg-ms-blue px-6 text-[17px] font-semibold text-white active:bg-ms-blue-deep disabled:bg-neutral-300 disabled:text-neutral-500 dark:bg-ms-marigold dark:text-ms-on-marigold dark:active:bg-ms-marigold-deep dark:disabled:bg-neutral-700 dark:disabled:text-neutral-500";
// A link that looks like the primary button (Sign in with Google): the same colours in light and dark.
export const primaryLink =
  "flex min-h-[52px] w-full items-center justify-center rounded-2xl bg-ms-blue px-6 text-center text-[17px] font-semibold text-white no-underline active:bg-ms-blue-deep dark:bg-ms-marigold dark:text-ms-on-marigold dark:active:bg-ms-marigold-deep";
export const secondaryButton =
  "min-h-[44px] w-full rounded-xl bg-neutral-100 px-4 text-[16px] font-medium text-ms-blue active:bg-neutral-200 disabled:opacity-50 dark:bg-white/10 dark:text-ms-marigold dark:active:bg-white/20";

/** A chip in a row above a list or a view: filled when its filter is on. */
export const chip = (on: boolean) =>
  `flex h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-4 text-[15px] font-semibold ${
    on
      ? "bg-ms-blue text-white dark:bg-ms-marigold dark:text-ms-on-marigold"
      : "bg-neutral-200/80 text-neutral-700 dark:bg-white/10 dark:text-neutral-200"
  }`;

export type FieldKey = "name" | "title" | "org" | "email" | "phone" | "linkedin";

export const FIELD_ROWS: { key: FieldKey; label: string; type?: string; mode?: "email" | "tel" | "url"; auto?: string }[] = [
  { key: "name", label: "Name", auto: "off" },
  { key: "title", label: "Title", auto: "off" },
  { key: "org", label: "Company", auto: "off" },
  { key: "email", label: "Email", type: "email", mode: "email", auto: "off" },
  { key: "phone", label: "Phone", type: "tel", mode: "tel", auto: "off" },
  { key: "linkedin", label: "LinkedIn", type: "url", mode: "url", auto: "off" },
];
