import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// next/font only runs inside the Next build; stand it in with a fixed class name.
vi.mock("next/font/google", () => ({
  Figtree: () => ({ className: "font-figtree" }),
  Gloock: () => ({ variable: "font-gloock-var" }),
}));

import MonsoonLayout, { metadata, viewport } from "./layout";

describe("monsoon layout", () => {
  it("overrides the inherited social previews with a bare Monsoon card", () => {
    expect(metadata.openGraph).toMatchObject({ title: "Monsoon" });
    expect(metadata.openGraph?.description).toBeUndefined();
    expect(metadata.openGraph?.images).toBeUndefined();
    expect(metadata.twitter).toMatchObject({ card: "summary", title: "Monsoon" });
    expect((metadata.twitter as { description?: string }).description).toBeUndefined();
  });

  it("sets light and dark theme colours", () => {
    expect(viewport.themeColor).toEqual([
      { media: "(prefers-color-scheme: light)", color: "#F1F2EE" },
      { media: "(prefers-color-scheme: dark)", color: "#0C1A33" },
    ]);
  });

  it("paints its own background on the outer element and the canvas", () => {
    const html = renderToStaticMarkup(
      <MonsoonLayout>
        <p>x</p>
      </MonsoonLayout>,
    );
    expect(html).toMatch(/^<div class="[^"]*bg-ms-paper[^"]*dark:bg-ms-night[^"]*font-figtree font-gloock-var/);
    expect(html).toContain("html,body{background:#F1F2EE}");
    // Dark follows the device unless the page is marked light, and a dark mark wins on any device.
    expect(html).toContain("html:not([data-theme=light]),html:not([data-theme=light]) body{background:#0C1A33}");
    expect(html).toContain("html[data-theme=dark],html[data-theme=dark] body{background:#0C1A33}");
    expect(html).toContain('localStorage.getItem("monsoon.theme")');
    expect(html).toContain("prefers-color-scheme:dark");
  });
});
