"use client";

import { useEffect, useRef, useState } from "react";
import MonsoonLogo from "./MonsoonLogo";
import ThemeSwitch from "./ThemeSwitch";

export type Mode = "capture" | "todo" | "contacts";

const MODES: { mode: Mode; label: string }[] = [
  { mode: "capture", label: "Capture" },
  { mode: "todo", label: "To do" },
  { mode: "contacts", label: "Contacts" },
];

/**
 * The header bar of the desktop layout: the logo, the Capture / To do / Contacts switch, the CRM
 * switcher (only with more than one CRM), the light / dark switch, the Claude chip and the person's name with its menu.
 * It holds no state of the app: MonsoonApp says what is current and what is disabled.
 */
export default function DesktopHeader({
  mode,
  onMode,
  modeDisabled,
  estates,
  estateKey,
  onEstate,
  estateDisabled,
  chip,
  personName,
  menu,
  menuDisabled,
}: {
  /** null: no tab is pressed (Your page or the Claude key page is open). */
  mode: Mode | null;
  onMode(m: Mode): void;
  modeDisabled(m: Mode): boolean;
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
  const [open, setOpen] = useState(false);
  const nameRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      nameRef.current?.focus();
    };
    const onDown = (e: PointerEvent | MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  return (
    <header className="flex items-center gap-5 border-b border-black/10 px-5 py-2.5 dark:border-white/10">
      <MonsoonLogo className="h-7" />
      <div role="group" aria-label="Mode" className="inline-grid grid-cols-3 gap-1 rounded-xl bg-neutral-200/80 p-1 dark:bg-white/10">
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
            <div
              role="menu"
              aria-label={personName}
              className="absolute right-0 top-full z-30 mt-1 flex min-w-[200px] flex-col rounded-xl bg-white p-1 shadow-lg ring-1 ring-black/10 dark:bg-ms-night-soft dark:ring-white/15"
            >
              {menu.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    item.onSelect();
                  }}
                  className="min-h-[40px] rounded-lg px-3 text-left text-[14px] text-neutral-900 hover:bg-neutral-100 dark:text-white dark:hover:bg-white/10"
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
