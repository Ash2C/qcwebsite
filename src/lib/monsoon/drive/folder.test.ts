import { describe, expect, it, vi } from "vitest";
import { DRIVE_FOLDER as FOLDER, fakeDrive, type FakeItem } from "../testing/drive";
import { DriveFailure } from "./client";
import { copyPicked, fileInFolder, listSendable, MAX_FILES } from "./folder";

const T = "ya29.FAKE";
const folder = (id: string, parent: string): FakeItem => ({ id, name: id, parent, mimeType: FOLDER });
const file = (id: string, parent = "send", over: Partial<FakeItem> = {}): FakeItem => ({ id, name: `${id}.pdf`, parent, ...over });
/** Ready to send with four levels of folders below it. */
const TREE = [folder("monsoon", "root"), folder("send", "monsoon"), folder("l1", "send"), folder("l2", "l1"), folder("l3", "l2"), folder("l4", "l3")];
const names = async (items: FakeItem[]) => (await listSendable(T, "send", 5000, fakeDrive(items).fetchFn)).files.map((f) => f.id);

describe("listSendable", () => {
  it("covers Ready to send and three levels below it, and nothing elsewhere in Monsoon", async () => {
    const files = [file("a"), file("b", "l1"), file("c", "l2"), file("d", "l3"), file("deep", "l4"), file("outside", "monsoon"), file("top", "root")];
    expect((await names([...TREE, ...files])).sort()).toEqual(["a", "b", "c", "d"]);
  });

  it("leaves out Google's own types, shortcuts, backups and types not on the upload list", async () => {
    const google = (kind: string) => ({ mimeType: `application/vnd.google-apps.${kind}` });
    expect(
      await names([
        ...TREE, file("ok"), file("doc", "send", google("document")), file("slides", "send", google("presentation")), file("short", "send", google("shortcut")),
        file("old", "send", { name: "deck.bak.pdf" }), file("old2", "send", { name: "deck.BAK.2.pdf" }),
        file("zip", "send", { name: "a.zip" }), file("bare", "send", { name: "deck" }), file("binned", "send", { trashed: true }),
      ]),
    ).toEqual(["ok"]);
  });

  it("puts the newest first and stops at 200, with a sign", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => file(`f${i}`, i % 2 ? "send" : "l1", { modifiedTime: new Date(1e12 + i * 1000).toISOString() }));
    const few = await listSendable(T, "send", 5000, fakeDrive([...TREE, ...many(3)]).fetchFn);
    expect(few.files.map((f) => f.id)).toEqual(["f2", "f1", "f0"]);
    expect(few.more).toBe(false);
    const cut = await listSendable(T, "send", 5000, fakeDrive([...TREE, ...many(MAX_FILES + 5)]).fetchFn);
    expect(cut.files).toHaveLength(200);
    expect(cut.files[0].id).toBe("f204");
    expect(cut.more).toBe(true);
  });

  it("passes on that Google's list was cut short", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ files: [], nextPageToken: "more" })));
    expect(await listSendable(T, "send", 5000, f)).toEqual({ files: [], more: true });
  });

  it("fails as a whole when a folder cannot be read or the time is up, never half a list", async () => {
    const drive = fakeDrive([...TREE, file("a")]);
    const f = vi.fn(async (u: string | URL | Request, i?: RequestInit) => (String(u).includes("l2") ? new Response("{}", { status: 500 }) : drive.fetchFn(u, i)));
    await expect(listSendable(T, "send", 5000, f)).rejects.toBeInstanceOf(DriveFailure);
    const slow = vi.fn(async (u: string | URL | Request, i?: RequestInit) => (await new Promise((r) => setTimeout(r, 40)), drive.fetchFn(u, i)));
    await expect(listSendable(T, "send", 60, slow)).rejects.toBeInstanceOf(DriveFailure);
  });
});

describe("fileInFolder", () => {
  const drive = () => fakeDrive([...TREE, file("a"), file("d", "l3"), file("deep", "l4"), file("outside", "monsoon"), file("lost", "unseen"), file("binned", "send", { trashed: true }), file("zip", "send", { name: "a.zip" })]);
  it("gives a file in Ready to send or up to three levels below it", async () => {
    expect(await fileInFolder(T, "send", "a", 5000, drive().fetchFn)).toEqual({
      id: "a", name: "a.pdf", mimeType: "application/pdf", size: 10, modifiedTime: "2026-12-28T10:00:00.000Z", url: "https://drive.google.com/file/d/a/view",
    });
    expect(await fileInFolder(T, "send", "d", 5000, drive().fetchFn)).toMatchObject({ id: "d" });
  });
  it("gives null for one that is readable but elsewhere, and for one that is not there or would not be listed", async () => {
    for (const id of ["outside", "deep", "lost", "binned", "zip", "l1", "nothing"]) expect(await fileInFolder(T, "send", id, 5000, drive().fetchFn), id).toBeNull();
  });
});

describe("copyPicked", () => {
  it("copies into Ready to send, once each, and leaves alone what is already there", async () => {
    const drive = fakeDrive([...TREE, file("x", "root"), file("in", "l1")]);
    expect(await copyPicked(T, "send", ["x", "x", "in"], 5000, drive.fetchFn)).toEqual({ copied: ["x.pdf"], already: ["in.pdf"], failed: [] });
    expect(drive.calls("POST")).toBe(1);
    expect(drive.items.at(-1)).toMatchObject({ name: "x.pdf", parent: "send" });
    expect(drive.items.find((i) => i.id === "x")?.parent).toBe("root");
  });

  it("names what fails or is not allowed, and the rest still goes through", async () => {
    const drive = fakeDrive([
      ...TREE, file("x", "root"), file("bad", "root", { copyFails: true }), file("zip", "root", { name: "a.zip" }),
      file("doc", "root", { name: "Notes.pdf", mimeType: "application/vnd.google-apps.document" }), folder("dir", "root"),
      file("old", "root", { name: "deck.bak.pdf" }),
    ]);
    expect(await copyPicked(T, "send", ["bad", "zip", "doc", "dir", "unseen", "a/b", "old", "x"], 5000, drive.fetchFn)).toEqual({
      copied: ["x.pdf"],
      already: [],
      failed: [
        { id: "bad", name: "bad.pdf", reason: "failed" }, { id: "zip", name: "a.zip", reason: "type" }, { id: "doc", name: "Notes.pdf", reason: "type" },
        { id: "dir", name: "dir", reason: "type" }, { id: "unseen", name: null, reason: "failed" }, { id: "a/b", name: null, reason: "failed" },
        { id: "old", name: "deck.bak.pdf", reason: "backup" },
      ],
    });
  });
});
