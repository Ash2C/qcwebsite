// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import { openPicker } from "./picker";
import SendFolder from "./SendFolder";

vi.mock("../api", () => ({ loadSendFolder: vi.fn(), drivePicker: vi.fn(), addDriveFiles: vi.fn(), disconnectDrive: vi.fn() }));
vi.mock("./picker", () => ({ openPicker: vi.fn() }));
const m = vi.mocked(api);
const pick = vi.mocked(openPicker);

const DRAGGED = "Files dragged into Drive directly do not show here.";
const PICKER = { token: "ya29.FAKE", folderId: "send", apiKey: "KEY", appId: "1234" };
const file = (name: string, day = "2025-12-28") => ({ id: name, name, mimeType: "application/pdf", size: 1, modifiedTime: `${day}T12:00:00.000Z`, url: "" });
const ready = (...names: string[]) => ({ status: 200, body: { state: "ready" as const, files: names.map((n) => file(n)), more: false } });
const unauthorized = vi.fn();
let clock = 0;

const view = (over: Partial<React.ComponentProps<typeof SendFolder>> = {}) => <SendFolder estateKey="traxo" shown unsaved={false} onUnauthorized={unauthorized} {...over} />;
async function show(over: Partial<React.ComponentProps<typeof SendFolder>> = {}) {
  const page = render(view(over));
  await act(async () => {});
  clock += 1000;
  return page;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const quick = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const tap = (name: string | RegExp) => ((clock += 1000), quick(name));

beforeEach(() => {
  vi.resetAllMocks();
  clock += 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  m.loadSendFolder.mockResolvedValue(ready("Deck.pdf", "Terms.pdf"));
  m.drivePicker.mockResolvedValue({ status: 200, body: PICKER });
  m.disconnectDrive.mockResolvedValue({ status: 200, body: { state: "connect" } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("what it shows", () => {
  it("nothing at all while it loads, when Drive is off, and when that is not known", async () => {
    for (const reply of [{ status: 200, body: { state: "off" as const } }, { status: 503, body: { error: "x" } }, { status: 404, body: null }]) {
      m.loadSendFolder.mockResolvedValue(reply);
      const { container, unmount } = render(view());
      expect(container).toBeEmptyDOMElement();
      await act(async () => {});
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    m.loadSendFolder.mockRejectedValue(new Error("offline"));
    expect((await show()).container).toBeEmptyDOMElement();
  });

  it("loads as the page opens, and waits for the To Dos to show", async () => {
    const { container, rerender } = await show({ shown: false });
    expect(m.loadSendFolder).toHaveBeenCalledWith("traxo");
    expect(container).toBeEmptyDOMElement();
    rerender(view());
    expect(button("Ready to send · 2")).toBeInTheDocument();
    expect(m.loadSendFolder).toHaveBeenCalledTimes(1);
  });

  it("one closed line; opened, the files with their dates, Add files, the line on dragged files and Disconnect", async () => {
    await show();
    expect(screen.queryByText("Deck.pdf")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await tap("Ready to send · 2");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Deck.pdf28 Dec 2025", "Terms.pdf28 Dec 2025"]);
    expect(button("Add files")).toBeEnabled();
    expect(screen.getByText(DRAGGED)).toBeInTheDocument();
    expect(button("Disconnect")).toBeInTheDocument();
    expect(screen.queryByText("Showing the first 200 files.")).not.toBeInTheDocument();
    await tap("Ready to send · 2");
    expect(screen.queryByText("Deck.pdf")).not.toBeInTheDocument();
  });

  it("says when not all files show", async () => {
    m.loadSendFolder.mockResolvedValue({ status: 200, body: { state: "ready", files: [file("Deck.pdf")], more: true } });
    await show();
    await tap(/^Ready to send/);
    expect(screen.getByText("Showing the first 200 files.")).toBeInTheDocument();
  });

  it("when Drive cannot be reached says so once opened, and tries again", async () => {
    m.loadSendFolder.mockResolvedValueOnce({ status: 502, body: { error: "Google Drive could not be reached. Try again." } });
    await show();
    await tap("Ready to send");
    expect(screen.getByRole("alert")).toHaveTextContent("Google Drive could not be reached. Try again.");
    await tap("Try again");
    expect(button("Ready to send · 2")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a 401 goes to the sign-in", async () => {
    m.loadSendFolder.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
    expect((await show()).container).toBeEmptyDOMElement();
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });
});

describe("connecting", () => {
  const START = "/api/monsoon/drive/start?estate=traxo";
  beforeEach(() => void m.loadSendFolder.mockResolvedValue({ status: 200, body: { state: "connect" } }));

  it("is one line that goes to the start route for this CRM", async () => {
    await show();
    expect(screen.getByRole("link", { name: "Connect Google Drive" })).toHaveAttribute("href", START);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("asks first while something is typed or selected", async () => {
    await show({ unsaved: true });
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    await tap("Connect Google Drive");
    expect(screen.getByText("Unsaved text on this page will be lost.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Connect" })).toHaveAttribute("href", START);
    await tap("Stay");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(button("Connect Google Drive")).toBeInTheDocument();
  });
});

describe("adding files", () => {
  const add = async () => {
    await tap(/^Ready to send/);
    await tap("Add files");
  };

  it("opens Google's window with a fresh token, copies what was picked and reads the folder again", async () => {
    await show();
    pick.mockResolvedValue({ uploaded: ["u"], picked: ["p", "q"], names: { u: "New.pdf", p: "One.pdf", q: "Two.pdf" } });
    m.addDriveFiles.mockResolvedValue({ status: 200, body: { copied: ["One.pdf", "Two.pdf"], already: [], failed: [] } });
    m.loadSendFolder.mockResolvedValue(ready("New.pdf", "One.pdf", "Two.pdf", "Deck.pdf"));
    await add();
    expect(pick).toHaveBeenCalledWith(PICKER, expect.any(AbortSignal));
    expect(m.addDriveFiles).toHaveBeenCalledWith("traxo", ["p", "q"]);
    expect(screen.getByRole("status")).toHaveTextContent("Copied to Ready to send");
    expect(button("Ready to send · 4")).toBeInTheDocument();
  });

  it("only an upload needs no copy; closing without choosing changes nothing", async () => {
    await show();
    pick.mockResolvedValue({ uploaded: [], picked: [], names: {} });
    await add();
    expect(m.loadSendFolder).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    pick.mockResolvedValue({ uploaded: ["u", "z"], picked: [], names: { u: "New.pdf", z: "a.zip" } });
    await tap("Add files");
    expect(m.loadSendFolder).toHaveBeenCalledTimes(2);
    expect(m.addDriveFiles).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("a.zip: Only PDF, PowerPoint, Word, Excel, PNG and JPEG files can be added.");
  });

  it("names every file that was not copied, also when no answer came", async () => {
    await show();
    pick.mockResolvedValue({ uploaded: [], picked: ["p", "q", "r", "s"], names: { p: "One.pdf", q: "Two.pdf", r: "a.zip", s: "x.bak.pdf" } });
    m.addDriveFiles.mockResolvedValueOnce({ status: 200, body: { copied: ["One.pdf"], already: [], failed: [{ id: "q", name: null, reason: "failed" }, { id: "r", name: "a.zip", reason: "type" }, { id: "s", name: "x.bak.pdf", reason: "backup" }] } });
    await add();
    expect(screen.getByRole("status")).toHaveTextContent("Copied to Ready to send");
    expect(screen.getAllByRole("alert").map((p) => p.textContent)).toEqual([
      "Two.pdf was not copied. Upload it from this device instead.",
      "a.zip: Only PDF, PowerPoint, Word, Excel, PNG and JPEG files can be added.",
      "x.bak.pdf: Backup files are not added.",
    ]);
    pick.mockResolvedValue({ uploaded: [], picked: ["p"], names: { p: "One.pdf" } });
    m.addDriveFiles.mockRejectedValue(new Error("timeout"));
    await tap("Add files");
    expect(screen.getByRole("alert")).toHaveTextContent("One.pdf was not copied. Upload it from this device instead.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("a file that is there already is not copied again, and that is said", async () => {
    await show();
    pick.mockResolvedValue({ uploaded: [], picked: ["p"], names: { p: "Deck.pdf" } });
    m.addDriveFiles.mockResolvedValue({ status: 200, body: { copied: [], already: ["Deck.pdf"], failed: [] } });
    await add();
    expect(screen.getByRole("status")).toHaveTextContent("Deck.pdf is already in Ready to send.");
    pick.mockResolvedValue({ uploaded: [], picked: ["p", "q"], names: {} });
    m.addDriveFiles.mockResolvedValue({ status: 200, body: { copied: ["One.pdf"], already: ["Deck.pdf"], failed: [] } });
    await tap("Add files");
    expect(screen.getAllByRole("status").map((p) => p.textContent)).toEqual(["Copied to Ready to send", "Deck.pdf is already in Ready to send."]);
  });

  it("an uploaded backup is told by name, as it will not show", async () => {
    await show();
    pick.mockResolvedValue({ uploaded: ["u"], picked: [], names: { u: "deck.BAK.pdf" } });
    await add();
    expect(screen.getByRole("alert")).toHaveTextContent("deck.BAK.pdf: Backup files are not added.");
  });

  it("copies ten and names the rest as not copied", async () => {
    await show();
    const ids = Array.from({ length: 12 }, (_, i) => `f${i}`);
    pick.mockResolvedValue({ uploaded: [], picked: ids, names: Object.fromEntries(ids.map((id) => [id, `${id}.pdf`])) });
    m.addDriveFiles.mockResolvedValue({ status: 200, body: { copied: ["x"], already: [], failed: [] } });
    await add();
    expect(m.addDriveFiles).toHaveBeenCalledWith("traxo", ids.slice(0, 10));
    expect(screen.getAllByRole("alert").map((p) => p.textContent)).toEqual(["f10.pdf was not copied. Choose up to 10 at a time.", "f11.pdf was not copied. Choose up to 10 at a time."]);
  });

  it("two files of one name each get their line", async () => {
    await show();
    const warned = vi.spyOn(console, "error").mockImplementation(() => {});
    pick.mockResolvedValue({ uploaded: ["a", "b"], picked: [], names: { a: "a.zip", b: "a.zip" } });
    await add();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(warned).not.toHaveBeenCalled();
  });

  describe("leaving the page ends it", () => {
    const chosen = { uploaded: [], picked: ["p"], names: { p: "One.pdf" } };
    function later<T>() {
      let come!: (v: T) => void;
      return { promise: new Promise<T>((r) => (come = r)), come: (v: T) => act(async () => come(v)) };
    }
    it("before the token has come: nothing opens", async () => {
      const token = later<Awaited<ReturnType<typeof api.drivePicker>>>();
      m.drivePicker.mockReturnValue(token.promise);
      const page = await show();
      await add();
      page.unmount();
      await token.come({ status: 200, body: PICKER });
      expect(pick).not.toHaveBeenCalled();
    });

    it("while the window loads or is open: it is told to close, and nothing is copied", async () => {
      const window = later<Awaited<ReturnType<typeof openPicker>>>();
      pick.mockReturnValue(window.promise);
      const page = await show();
      await add();
      const signal = pick.mock.calls[0][1];
      expect(signal.aborted).toBe(false);
      page.unmount();
      expect(signal.aborted).toBe(true);
      await window.come(chosen);
      expect(m.addDriveFiles).not.toHaveBeenCalled();
      expect(m.loadSendFolder).toHaveBeenCalledTimes(1);
    });

    it("also for another CRM in the same place", async () => {
      const token = later<Awaited<ReturnType<typeof api.drivePicker>>>();
      m.drivePicker.mockReturnValue(token.promise);
      const page = await show();
      await add();
      page.rerender(view({ estateKey: "zeroone" }));
      await token.come({ status: 200, body: PICKER });
      expect(pick).not.toHaveBeenCalled();
    });

    it("once a copy was asked for, its answer is ignored", async () => {
      const copy = later<Awaited<ReturnType<typeof api.addDriveFiles>>>();
      pick.mockResolvedValue(chosen);
      m.addDriveFiles.mockReturnValue(copy.promise);
      const page = await show();
      await add();
      page.unmount();
      await copy.come({ status: 401, body: { error: "unauthorized" } });
      expect(unauthorized).not.toHaveBeenCalled();
      expect(m.loadSendFolder).toHaveBeenCalledTimes(1);
    });
  });

  it("when Google's window does not open says so, and the button works again", async () => {
    await show();
    pick.mockRejectedValueOnce(new Error("blocked"));
    await add();
    expect(screen.getByRole("alert")).toHaveTextContent("Google's file window did not open. Try again.");
    expect(button("Add files")).toBeEnabled();
    pick.mockResolvedValue({ uploaded: [], picked: [], names: {} });
    await tap("Add files");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a connection that has ended leads back to Connect; other failures are told", async () => {
    await show();
    m.drivePicker.mockResolvedValueOnce({ status: 502, body: { error: "Google Drive could not be reached. Try again." } });
    await add();
    expect(screen.getByRole("alert")).toHaveTextContent("Google Drive could not be reached. Try again.");
    expect(pick).not.toHaveBeenCalled();
    m.drivePicker.mockResolvedValueOnce({ status: 409, body: { state: "connect" } });
    await tap("Add files");
    expect(screen.getByRole("link", { name: "Connect Google Drive" })).toBeInTheDocument();
  });

  it("the token is kept nowhere", async () => {
    await show();
    const keep = vi.spyOn(Storage.prototype, "setItem");
    pick.mockResolvedValue({ uploaded: ["u"], picked: [], names: { u: "New.pdf" } });
    await add();
    expect(keep).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(PICKER.token);
  });
});

describe("disconnecting", () => {
  it("asks once more in place, and Keep changes nothing", async () => {
    await show();
    await tap(/^Ready to send/);
    await tap("Disconnect");
    await tap("Keep");
    expect(m.disconnectDrive).not.toHaveBeenCalled();
    await tap("Disconnect");
    await tap("Disconnect");
    expect(m.disconnectDrive).toHaveBeenCalledWith("traxo");
    expect(screen.getByRole("status")).toHaveTextContent("Disconnected. Your files stay in Drive.");
    expect(screen.getByRole("link", { name: "Connect Google Drive" })).toBeInTheDocument();
  });

  it("a double tap on Disconnect does not confirm it", async () => {
    await show();
    await tap(/^Ready to send/);
    await tap("Disconnect");
    await quick("Disconnect");
    expect(m.disconnectDrive).not.toHaveBeenCalled();
  });

  it("a failure is told and keeps the folder", async () => {
    await show();
    m.disconnectDrive.mockResolvedValue({ status: 502, body: { error: "Google Drive could not be reached. Try again." } });
    await tap(/^Ready to send/);
    await tap("Disconnect");
    await tap("Disconnect");
    expect(screen.getByRole("alert")).toHaveTextContent("Google Drive could not be reached. Try again.");
    expect(screen.getByText("Deck.pdf")).toBeInTheDocument();
  });
});

describe("a tap meant for what was there before", () => {
  it("does not open the folder that has just appeared under it", async () => {
    let arrive!: (v: ReturnType<typeof ready>) => void;
    m.loadSendFolder.mockReturnValue(new Promise((r) => (arrive = r)));
    await show();
    await act(async () => arrive(ready("Deck.pdf")));
    await quick("Ready to send · 1");
    expect(screen.queryByText("Deck.pdf")).not.toBeInTheDocument();
    await tap("Ready to send · 1");
    expect(screen.getByText("Deck.pdf")).toBeInTheDocument();
  });
});
