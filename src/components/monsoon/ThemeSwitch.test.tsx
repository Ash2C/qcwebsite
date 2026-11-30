// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ThemeSwitch from "./ThemeSwitch";
import { THEME_KEY, THEME_SCRIPT, applyTheme, storedTheme } from "./theme";

function device(dark: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: dark && query === "(prefers-color-scheme: dark)",
    addEventListener() {},
    removeEventListener() {},
  }));
}
const root = () => document.documentElement;
// This jsdom has no working localStorage; a plain in-memory one stands in, as in the app's other tests.
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  root().removeAttribute("data-theme");
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the light / dark switch", () => {
  it("with nothing stored it shows the device's theme and leaves the page following the device", async () => {
    device(true);
    render(<ThemeSwitch />);
    expect(await screen.findByRole("button", { name: "Dark mode", pressed: true })).toBeEnabled();
    expect(root()).not.toHaveAttribute("data-theme");
    expect(storedTheme()).toBeNull();
  });

  it("pressing it on a light device chooses dark, stores it and marks the page", async () => {
    device(false);
    render(<ThemeSwitch />);
    await userEvent.click(await screen.findByRole("button", { name: "Dark mode", pressed: false }));
    expect(screen.getByRole("button", { name: "Dark mode" })).toHaveAttribute("aria-pressed", "true");
    expect(root()).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("pressing it again goes to light, against a dark device too", async () => {
    device(true);
    render(<ThemeSwitch />);
    await userEvent.click(await screen.findByRole("button", { name: "Dark mode", pressed: true }));
    expect(root()).toHaveAttribute("data-theme", "light");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("light");
    expect(screen.getByRole("button", { name: "Dark mode" })).toHaveAttribute("aria-pressed", "false");
  });

  it("a stored choice wins over the device when the page opens", async () => {
    device(true);
    window.localStorage.setItem(THEME_KEY, "light");
    render(<ThemeSwitch />);
    expect(await screen.findByRole("button", { name: "Dark mode", pressed: false })).toBeEnabled();
    expect(root()).toHaveAttribute("data-theme", "light");
  });

  it("anything else in storage is ignored", () => {
    window.localStorage.setItem(THEME_KEY, "purple");
    expect(storedTheme()).toBeNull();
  });
});

describe("showing a theme on the page", () => {
  it("under a choice the browser-bar colours all say the chosen ground, and get their own back after", () => {
    document.head.innerHTML +=
      '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#F1F2EE"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0C1A33">';
    const metas = () => Array.from(document.head.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')).map((m) => m.content);
    applyTheme("dark");
    expect(metas()).toEqual(["#0C1A33", "#0C1A33"]);
    applyTheme("light");
    expect(metas()).toEqual(["#F1F2EE", "#F1F2EE"]);
    applyTheme(null);
    expect(metas()).toEqual(["#F1F2EE", "#0C1A33"]);
    expect(root()).not.toHaveAttribute("data-theme");
  });

  it("the script written into the page marks it from the stored choice before anything paints", () => {
    window.localStorage.setItem(THEME_KEY, "dark");
    new Function(THEME_SCRIPT)();
    expect(root()).toHaveAttribute("data-theme", "dark");
    root().removeAttribute("data-theme");
    window.localStorage.setItem(THEME_KEY, "nonsense");
    new Function(THEME_SCRIPT)();
    expect(root()).not.toHaveAttribute("data-theme");
  });
});
