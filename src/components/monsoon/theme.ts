// Light or dark, chosen in the app. With no choice stored the app follows the device, as before.
// A choice is kept in this browser only (localStorage) and shown by data-theme on <html>: the
// Tailwind dark: variant (tailwind.config.ts), the page background (app/monsoon/layout.tsx) and
// the loading mark (globals.css) all read that attribute.

export type Theme = "light" | "dark";

export const THEME_KEY = "monsoon.theme";

/** The page ground per theme (the ms-paper and ms-night colours), for the browser's own chrome. */
const GROUND: Record<Theme, string> = { light: "#F1F2EE", dark: "#0C1A33" };

/**
 * Runs in the page before anything paints, so a stored choice never flashes the other theme.
 * Kept as text because it is written into the HTML; it must stay in step with storedTheme and applyTheme.
 */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_KEY}");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;

/** The stored choice, or null when the app follows the device (or storage cannot be read). */
export function storedTheme(): Theme | null {
  try {
    const t = window.localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : null;
  } catch {
    return null;
  }
}

/** What the device asks for; light where it cannot be asked. */
export function deviceTheme(): Theme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Shows a theme on the page: null goes back to following the device. */
export function applyTheme(theme: Theme | null): void {
  const root = document.documentElement;
  if (theme) root.setAttribute("data-theme", theme);
  else root.removeAttribute("data-theme");
  // The browser bar and the iPhone status bar take their colour from these tags, which follow the
  // device; under a choice they all say the chosen ground, and without one they get their own back.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    if (meta.dataset.deviceColor === undefined) meta.dataset.deviceColor = meta.content;
    meta.content = theme ? GROUND[theme] : meta.dataset.deviceColor;
  });
}

/** Stores a choice and shows it. If it cannot be stored it still holds until the page is closed. */
export function chooseTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Private windows and blocked storage: the choice lasts for this visit only.
  }
  applyTheme(theme);
}
