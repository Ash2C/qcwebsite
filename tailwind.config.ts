import type { Config } from "tailwindcss";

const config: Config = {
  // dark: applies when the device is dark and the page is not marked light, or when the page is
  // marked dark. The mark is data-theme on <html>, set by the Monsoon light / dark switch
  // (src/components/monsoon/theme.ts). Pages without a mark follow the device as before.
  darkMode: [
    "variant",
    ["@media (prefers-color-scheme: dark) { &:not([data-theme='light'] *) }", "&:is([data-theme='dark'] *)"],
  ],
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        "qc-ink": "#08090B",
        "qc-ink-deep": "#040506",
        "qc-ink-soft": "#101216",
        "qc-line": "#1B1E24",
        "qc-cyan": "#6AE6FF",
        "qc-cyan-dim": "#3FB8D4",
        "qc-text": "#E6E8EC",
        "qc-text-dim": "#9BA1AD",
        "qc-text-muted": "#5A6170",
        // Monsoon app, Marigold on night blue (quantcloudos/brain/brand.md). The app's colours live
        // here only: components use these names, never a hex value.
        "ms-night": "#0C1A33", // dark ground
        "ms-night-soft": "#142848", // dark cards and fields
        "ms-night-line": "#26406B", // dark lines and selected fills
        "ms-marigold": "#F5B83D", // the accent on dark
        "ms-marigold-deep": "#D99F25", // pressed marigold
        "ms-on-marigold": "#2B1D00", // text on marigold
        "ms-paper": "#F1F2EE", // light ground
        "ms-blue": "#14315F", // buttons and links on light
        "ms-blue-deep": "#0F2749", // pressed blue
      },
      // Monsoon view: a contact that changed stage drops into place and leaves a ripple.
      keyframes: {
        "ms-drop": { "0%": { transform: "translateY(-36px)", opacity: "0" }, "70%": { transform: "translateY(0)", opacity: "1" } },
        // Going back to the Monsoon view from a contact, and opening a contact from it.
        "ms-in-left": { "0%": { transform: "translateX(-28%)", opacity: "0" } },
        "ms-in-right": { "0%": { transform: "translateX(28%)", opacity: "0" } },
        "ms-ripple": { "0%, 55%": { transform: "scale(0.6)", opacity: "0" }, "60%": { opacity: "0.9" }, "100%": { transform: "scale(2.6)", opacity: "0" } },
      },
      animation: {
        "ms-drop": "ms-drop 0.4s cubic-bezier(0.3, 0, 0.6, 1) both",
        "ms-ripple": "ms-ripple 0.9s ease-out both",
        "ms-in-left": "ms-in-left 0.22s ease-out",
        "ms-in-right": "ms-in-right 0.22s ease-out",
      },
      fontFamily: {
        sans: ["var(--font-inter)", "system-ui", "sans-serif"],
        mono: ["var(--font-jetbrains)", "monospace"],
        display: ["var(--font-gloock)", "Georgia", "serif"],
      },
      letterSpacing: {
        nav: "0.08em",
        wider: "0.16em",
        widest: "0.24em",
      },
      maxWidth: {
        content: "1200px",
        reading: "720px",
      },
    },
  },
  plugins: [],
};

export default config;
