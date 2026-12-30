"use client";

import { useEffect, useRef, useState } from "react";
import MonsoonLogo from "./MonsoonLogo";
import ThemeSwitch from "./ThemeSwitch";
import ViewSwitch from "./ViewSwitch";

export type Mode = "todo" | "contacts";

const MODES: { mode: Mode; label: string }[] = [
  { mode: "todo", label: "To do" },
  { mode: "contacts", label: "Contacts" },
];

const menuBox =
  "absolute top-full z-30 mt-1 flex min-w-[200px] flex-col rounded-xl bg-white p-1 shadow-lg ring-1 ring-black/10 dark:bg-ms-night-soft dark:ring-white/15";
const menuItem =
  "min-h-[40px] rounded-lg px-3 text-left text-[14px] text-neutral-900 hover:bg-neutral-100 disabled:opacity-40 dark:text-white dark:hover:bg-white/10";

/**
 * A menu under its button: Escape closes it and returns focus to the button, a click outside closes it.
 * The Escape is heard before the page's own listeners and marked as used, so it closes only the menu.
 */
function useMenu() {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onDown = (e: PointerEvent | MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  return { open, setOpen, buttonRef, boxRef };
}

/** The Add button: one choice runs on the click, two or more open a menu. No choices, no button. */
function AddButton({ disabled, choices }: { disabled: boolean; choices: { label: string; disabled: boolean; onSelect(): void }[] }) {
  const { open, setOpen, buttonRef, boxRef } = useMenu();
  // Add going off closes its menu, so it does not come back by itself when Add is on again.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled, setOpen]);
  if (choices.length === 0) return null;
  const asks = choices.length > 1;
  return (
    <div ref={boxRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label="Add"
        {...(asks ? { "aria-haspopup": "menu" as const, "aria-expanded": open } : {})}
        disabled={disabled || (!asks && choices[0].disabled)}
        onClick={() => (asks ? setOpen((v) => !v) : choices[0].onSelect())}
        className="flex min-h-[40px] items-center gap-1.5 rounded-full bg-ms-blue px-4 text-[15px] font-semibold text-white active:bg-ms-blue-deep disabled:opacity-40 dark:bg-ms-marigold dark:text-ms-on-marigold dark:active:bg-ms-marigold-deep"
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M12 5v14M5 12h14" />
        </svg>
        Add
      </button>
      {asks && open && (
        <div role="menu" aria-label="Add" className={`${menuBox} left-0`}>
          {choices.map((c) => (
            <button
              key={c.label}
              type="button"
              role="menuitem"
              disabled={c.disabled}
              onClick={() => {
                setOpen(false);
                c.onSelect();
              }}
              className={menuItem}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The header bar of the desktop layout: the logo, the To do / Contacts switch, the view switch, the Add
 * button, the done-this-week count, the CRM switcher (only with more than one CRM), the light / dark switch, the Claude chip and
 * the person's name with its menu.
 * It holds no state of the app: MonsoonApp says what is current and what is disabled.
 */
export default function DesktopHeader({
  mode,
  onMode,
  modeDisabled,
  viewSwitch,
  add,
  doneWeek = 0,
  estates,
  estateKey,
  onEstate,
  estateDisabled,
  chip,
  personName,
  menu,
  menuDisabled,
}: {
  /** null: no tab is pressed (the capture screen, or a page from the name menu or the Claude chip, is open). */
  mode: Mode | null;
  onMode(m: Mode): void;
  modeDisabled(m: Mode): boolean;
  /** Left out or null where what is shown has no Monsoon view. */
  viewSwitch?: { on: boolean; toggle(): void } | null;
  add: { disabled: boolean; choices: { label: string; disabled: boolean; onSelect(): void }[] };
  /** To-dos done in the last 7 days; drawn only when above 0. */
  doneWeek?: number;
  estates: { key: string; label: string; available: boolean }[];
  estateKey: string | undefined;
  onEstate(key: string): void;
  estateDisabled: boolean;
  /** The ClaudeChip element, built by MonsoonApp. */
  chip: React.ReactNode;
  personName: string | null;
  /** Empty: the name is plain text. */
  menu: { label: string; onSelect(): void }[];
  menuDisabled: boolean;
}) {
  const { open, setOpen, buttonRef: nameRef, boxRef: menuRef } = useMenu();

  return (
    <header className="flex items-center gap-5 border-b border-black/10 px-5 py-2.5 dark:border-white/10">
      <MonsoonLogo className="h-7" />
      <div role="group" aria-label="Mode" className="inline-grid grid-cols-2 gap-1 rounded-xl bg-neutral-200/80 p-1 dark:bg-white/10">
        {MODES.map(({ mode: m, label }) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            disabled={modeDisabled(m)}
            onClick={() => onMode(m)}
            className={`min-h-[40px] rounded-lg px-5 text-[15px] font-semibold disabled:opacity-40 ${
              mode === m
                ? "bg-white text-neutral-900 shadow-sm dark:bg-ms-night-line dark:text-white"
                : "text-neutral-600 dark:text-neutral-300"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {/* The switch's place is kept without it, so Add does not move. */}
      <div data-view-slot className="h-10 w-10 shrink-0">
        {viewSwitch ? <ViewSwitch on={viewSwitch.on} onToggle={viewSwitch.toggle} size="h-10 w-10" title="Monsoon view" /> : null}
      </div>
      <AddButton {...add} />
      {/* After Add, so nothing before it moves when the count comes and goes. */}
      {doneWeek > 0 ? (
        <span data-done-week title={`${doneWeek} done in the last 7 days`} className="px-1 text-[14px] font-semibold tabular-nums text-ms-blue dark:text-ms-marigold">
          {`✓${doneWeek}`}
        </span>
      ) : null}
      <div className="flex-1" />
      {estates.length > 1 && (
        <select
          aria-label="CRM"
          value={estateKey ?? ""}
          disabled={estateDisabled}
          onChange={(e) => onEstate(e.target.value)}
          className="min-h-[40px] rounded-xl bg-white px-3 text-[14px] font-medium text-neutral-900 shadow-sm ring-1 ring-black/5 disabled:opacity-40 dark:bg-ms-night-soft dark:text-white dark:ring-white/10"
        >
          {estates.map((e) => (
            <option key={e.key} value={e.key} disabled={!e.available}>
              {e.available ? e.label : `${e.label} (unavailable)`}
            </option>
          ))}
        </select>
      )}
      <ThemeSwitch />
      {chip}
      {personName === null ? null : menu.length === 0 ? (
        <p className="text-[14px] text-neutral-600 dark:text-neutral-300">{personName}</p>
      ) : (
        <div ref={menuRef} className="relative">
          <button
            ref={nameRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={menuDisabled}
            onClick={() => setOpen((v) => !v)}
            className="flex min-h-[40px] items-center gap-1.5 rounded-xl px-3 text-[14px] font-medium text-neutral-900 active:bg-neutral-200 disabled:opacity-40 dark:text-white dark:active:bg-white/10"
          >
            {personName}
            <span aria-hidden="true" className="text-ms-blue dark:text-ms-marigold">
              ▾
            </span>
          </button>
          {open && (
            <div role="menu" aria-label={personName} className={`${menuBox} right-0`}>
              {menu.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                  className={menuItem}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </header>
  );
}
