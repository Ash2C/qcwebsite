// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const A = { token: "ya29.FAKE", folderId: "send", apiKey: "KEY", appId: "1234" };
type Pick = { action: string; docs?: object[] };
let openPicker: typeof import("./picker").openPicker;
let calls: [string, ...unknown[]][];
let answer: (d: Pick) => void;
let leave: AbortController;

/** Google's script, as it is once loaded. Every call on a view or the builder is written down. */
function google() {
  const chain = (name: string): unknown =>
    new Proxy({}, {
      get: (_t, prop: string) => (...args: unknown[]) => {
        calls.push([`${name}.${prop}`, ...args]);
        if (prop === "setCallback") answer = args[0] as typeof answer;
        return prop === "build" ? chain("picker") : chain(name);
      },
    });
  const made = (name: string) => function () { return chain(name) as object; };
  vi.stubGlobal("gapi", { load: (_: string, o: { callback(): void }) => o.callback() });
  vi.stubGlobal("google", {
    picker: { DocsUploadView: made("upload"), DocsView: made("drive"), PickerBuilder: made("builder"), Action: { PICKED: "picked", CANCEL: "cancel", ERROR: "error" }, Feature: { MULTISELECT_ENABLED: "multi" } },
  });
}
const script = () => document.querySelector<HTMLScriptElement>("script");
const settle = () => new Promise((r) => setTimeout(r));
async function opened() {
  const result = openPicker(A, leave.signal);
  google();
  script()?.dispatchEvent(new Event("load"));
  await settle();
  return result;
}
const called = (name: string) => calls.filter(([n]) => n === name).map(([, ...args]) => args);

beforeEach(async () => {
  vi.resetModules();
  calls = [];
  leave = new AbortController();
  document.head.innerHTML = "";
  ({ openPicker } = await import("./picker"));
});
afterEach(() => vi.unstubAllGlobals());

describe("openPicker", () => {
  it("loads Google's script on the first use, and once", async () => {
    expect(script()).toBeNull();
    const first = openPicker(A, leave.signal);
    expect(script()?.src).toBe("https://apis.google.com/js/api.js");
    google();
    script()!.dispatchEvent(new Event("load"));
    await settle();
    answer({ action: "cancel" });
    await first;
    const second = openPicker(A, leave.signal);
    await settle();
    answer({ action: "cancel" });
    await second;
    expect(document.querySelectorAll("script")).toHaveLength(1);
  });

  it("offers an upload into the folder and the person's own Drive: files only, up to ten", async () => {
    const open = opened();
    await settle();
    expect(called("upload.setParent")).toEqual([["send"]]);
    expect(called("drive.setIncludeFolders")).toEqual([[false]]);
    expect(called("drive.setSelectFolderEnabled")).toEqual([[false]]);
    expect(called("builder.addView")).toHaveLength(2);
    expect(called("builder.enableFeature")).toEqual([["multi"]]);
    expect(called("builder.setMaxItems")).toEqual([[10]]);
    expect(called("builder.setOAuthToken")).toEqual([[A.token]]);
    expect(called("builder.setDeveloperKey")).toEqual([[A.apiKey]]);
    expect(called("builder.setAppId")).toEqual([[A.appId]]);
    expect(called("builder.setOrigin")).toEqual([[location.origin]]);
    expect(called("picker.setVisible")).toEqual([[true]]);
    expect(calls.some(([n]) => /Drives/.test(n))).toBe(false);
    answer({ action: "cancel" });
    await open;
  });

  it("tells what was uploaded from what was picked, with the names", async () => {
    const open = opened();
    await settle();
    answer({ action: "loaded" });
    answer({ action: "picked", docs: [{ id: "u", name: "New.pdf", isNew: true }, { id: "p", name: "Deck.pdf" }, { id: "in", name: "In.pdf", parentId: "send" }] }); // the last was there already: the server says so
    expect(await open).toEqual({ uploaded: ["u"], picked: ["p", "in"], names: { u: "New.pdf", p: "Deck.pdf", in: "In.pdf" } });
    expect(called("picker.dispose")).toHaveLength(1);
  });

  it("closing it without choosing gives nothing", async () => {
    const open = opened();
    await settle();
    answer({ action: "cancel" });
    expect(await open).toEqual({ uploaded: [], picked: [], names: {} });
  });

  it("asks for a size that fits the window, up to Google's largest", async () => {
    for (const [width, height, size] of [[390, 844, [390, 650]], [1440, 500, [1051, 500]]] as const) {
      vi.stubGlobal("innerWidth", width);
      vi.stubGlobal("innerHeight", height);
      calls = [];
      const open = opened();
      await settle();
      expect(called("builder.setSize")).toEqual([size]);
      answer({ action: "cancel" });
      await open;
    }
  });

  it("left while the script loads, it ends at once and never opens", async () => {
    const open = openPicker(A, leave.signal);
    leave.abort();
    await expect(open).rejects.toThrow();
    google();
    script()!.dispatchEvent(new Event("load"));
    await settle();
    expect(calls).toEqual([]);
  });

  it("left before it starts, it loads nothing", async () => {
    leave.abort();
    await expect(openPicker(A, leave.signal)).rejects.toThrow();
    expect(script()).toBeNull();
  });

  it("left while Google's window is open, the window closes and a late answer counts for nothing", async () => {
    const open = opened();
    await settle();
    leave.abort();
    await expect(open).rejects.toThrow();
    expect(called("picker.setVisible")).toEqual([[true], [false]]);
    expect(called("picker.dispose")).toHaveLength(1);
    answer({ action: "picked", docs: [{ id: "p" }] });
    expect(called("picker.dispose")).toHaveLength(1);
  });

  it("fails when the script does not load or Google's window reports an error, and the next use tries again", async () => {
    const first = openPicker(A, leave.signal);
    script()!.dispatchEvent(new Event("error"));
    await expect(first).rejects.toThrow();
    expect(script()).toBeNull();
    const second = opened();
    await settle();
    expect(called("picker.setVisible")).toEqual([[true]]);
    answer({ action: "error" });
    await expect(second).rejects.toThrow();
  });
});
