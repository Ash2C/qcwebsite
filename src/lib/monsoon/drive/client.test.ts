import { describe, expect, it, vi } from "vitest";
import { DriveFailure, copyInto, createFolder, downloadFile, folderExists, listFolder, readItem } from "./client";

const TOKEN = "ya29.FAKE-access";
const FOLDER = "application/vnd.google-apps.folder";
const FILE = {
  id: "file-1",
  name: "deck.pdf",
  mimeType: "application/pdf",
  size: "2048",
  modifiedTime: "2026-12-28T10:00:00.000Z",
  webViewLink: "https://drive.google.com/file/d/file-1/view",
};
const AS_FILE = {
  id: "file-1",
  name: "deck.pdf",
  mimeType: "application/pdf",
  size: 2048,
  modifiedTime: "2026-12-28T10:00:00.000Z",
  url: "https://drive.google.com/file/d/file-1/view",
};

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const refusal = (status: number, reason: string) =>
  reply({ error: { code: status, message: "SECRET google text", errors: [{ domain: "usageLimits", reason }] } }, status);
/** A fake Google: answers the calls in order, the last answer again after that. */
function google(...answers: (() => Response)[]) {
  let n = 0;
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answers[Math.min(n++, answers.length - 1)]());
}
type Google = ReturnType<typeof google>;
const sent = (f: Google, i = 0) => {
  const [url, init] = f.mock.calls[i] as [string, RequestInit];
  return { url: new URL(url), init, body: init.body ? JSON.parse(init.body as string) : undefined };
};
const code = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DriveFailure);
  expect(String(err)).not.toContain("SECRET");
  return (err as DriveFailure).code;
};

const CALLS: [string, (f: typeof fetch, ms?: number) => Promise<unknown>][] = [
  ["createFolder", (f, ms = 5000) => createFolder(TOKEN, "Monsoon", null, ms, f)],
  ["folderExists", (f, ms = 5000) => folderExists(TOKEN, "fold-1", ms, f)],
  ["readItem", (f, ms = 5000) => readItem(TOKEN, "file-1", ms, f)],
  ["listFolder", (f, ms = 5000) => listFolder(TOKEN, "fold-1", ms, f)],
  ["copyInto", (f, ms = 5000) => copyInto(TOKEN, "file-0", "fold-1", ms, f)],
  ["downloadFile", (f, ms = 5000) => downloadFile(TOKEN, "file-1", 100, ms, f)],
];

describe("every Drive call", () => {
  it.each(CALLS)("%s goes to the fixed host with the token, no redirect and a timeout", async (_name, run) => {
    const f = google(() => reply({ ...FILE, files: [] }));
    await run(f).catch(() => undefined);
    expect(f.mock.calls.length).toBeGreaterThan(0);
    for (let i = 0; i < f.mock.calls.length; i++) {
      const { url, init } = sent(f, i);
      expect(url.origin).toBe("https://www.googleapis.com");
      expect(url.pathname).toMatch(/^\/drive\/v3\/files(\/|$)/);
      expect(url.href).not.toContain(TOKEN);
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
      expect(["GET", "POST"]).toContain(init.method);
    }
  });

  it.each(CALLS)("%s gives up after its timeout", async (_name, run) => {
    const hangs = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("SECRET abort")))),
    );
    expect(await code(run(hangs as unknown as typeof fetch, 10))).toBe("failed");
  });

  it.each(CALLS)("%s turns Google's answers into a code only, with no retry", async (name, run) => {
    for (const [answer, want] of [
      [() => refusal(401, "authError"), "token_rejected"],
      [() => refusal(403, "rateLimitExceeded"), "busy"],
      [() => refusal(403, "userRateLimitExceeded"), "busy"],
      [() => refusal(429, "rateLimitExceeded"), "busy"],
      [() => refusal(403, "insufficientFilePermissions"), "failed"],
      [() => new Response("not json", { status: 403 }), "failed"],
      [() => refusal(500, "backendError"), "failed"],
      [() => refusal(400, "badRequest"), "failed"],
    ] as const) {
      const f = google(answer);
      expect(await code(run(f)), want).toBe(want);
      expect(f).toHaveBeenCalledTimes(1);
    }
    if (name !== "folderExists" && name !== "readItem") expect(await code(run(google(() => refusal(404, "notFound"))))).toBe("not_found");
  });

  it("an id that is not a Drive id never reaches Google", async () => {
    const f = google(() => reply(FILE));
    for (const id of ["", "x' or name contains 'a", "..", "a/b", "a?alt=media", "a\\", "a b"]) {
      expect(await code(folderExists(TOKEN, id, 5000, f))).toBe("failed");
      expect(await code(readItem(TOKEN, id, 5000, f))).toBe("failed");
      expect(await code(listFolder(TOKEN, id, 5000, f))).toBe("failed");
      expect(await code(copyInto(TOKEN, id, "fold-1", 5000, f))).toBe("failed");
      expect(await code(copyInto(TOKEN, "file-1", id, 5000, f))).toBe("failed");
      expect(await code(downloadFile(TOKEN, id, 100, 5000, f))).toBe("failed");
      expect(await code(createFolder(TOKEN, "Monsoon", id, 5000, f))).toBe("failed");
    }
    expect(f).not.toHaveBeenCalled();
  });
});

describe("createFolder", () => {
  it("creates in the root without a parent, and inside one with it", async () => {
    const f = google(() => reply({ id: "new-1" }));
    expect(await createFolder(TOKEN, "Monsoon", null, 5000, f)).toBe("new-1");
    expect(await createFolder(TOKEN, "Ready to send", "fold-1", 5000, f)).toBe("new-1");
    expect(sent(f, 0).init.method).toBe("POST");
    expect(sent(f, 0).url.pathname).toBe("/drive/v3/files");
    expect(sent(f, 0).body).toEqual({ name: "Monsoon", mimeType: FOLDER });
    expect(sent(f, 1).body).toEqual({ name: "Ready to send", mimeType: FOLDER, parents: ["fold-1"] });
  });

  it("a quote in a name stays in the body and changes no query", async () => {
    const f = google(() => reply({ id: "new-1" }));
    await createFolder(TOKEN, "it's' or trashed = true", null, 5000, f);
    expect(sent(f).url.search).toBe("?fields=id");
    expect(sent(f).body.name).toBe("it's' or trashed = true");
  });

  it("an answer without an id is a failure", async () => {
    expect(await code(createFolder(TOKEN, "Monsoon", null, 5000, google(() => reply({}))))).toBe("failed");
  });
});

describe("folderExists", () => {
  it("is true only for a folder that is not in the bin", async () => {
    const ask = (body: unknown, status = 200) => folderExists(TOKEN, "fold-1", 5000, google(() => reply(body, status)));
    expect(await ask({ mimeType: FOLDER, trashed: false })).toBe(true);
    expect(await ask({ mimeType: FOLDER, trashed: true })).toBe(false);
    expect(await ask({ mimeType: "application/pdf", trashed: false })).toBe(false);
    expect(await ask({}, 404)).toBe(false);
  });
});

describe("readItem", () => {
  it("gives the item with where it is, and null when it is not there", async () => {
    const ask = (body: unknown, status = 200) => readItem(TOKEN, "file-1", 5000, google(() => reply(body, status)));
    expect(await ask({ ...FILE, parents: ["fold-1"], trashed: true })).toEqual({ file: AS_FILE, parents: ["fold-1"], trashed: true });
    expect(await ask(FILE)).toEqual({ file: AS_FILE, parents: [], trashed: false }); // no parent it may see
    expect(await ask({}, 404)).toBeNull();
  });
});

describe("listFolder", () => {
  it("asks for what is directly in the folder and not in the bin, and splits files from folders", async () => {
    const f = google(() => reply({ files: [FILE, { id: "sub-1", name: "Old", mimeType: FOLDER }] }));
    expect(await listFolder(TOKEN, "fold-1", 5000, f)).toEqual({ files: [AS_FILE], folders: [{ id: "sub-1", name: "Old" }], more: false });
    expect(sent(f).init.method).toBe("GET");
    expect(sent(f).url.searchParams.get("q")).toBe("'fold-1' in parents and trashed = false");
  });

  it("reads every page", async () => {
    const f = google(
      () => reply({ files: [FILE], nextPageToken: "p2" }),
      () => reply({ files: [{ ...FILE, id: "file-2" }] }),
    );
    expect((await listFolder(TOKEN, "fold-1", 5000, f)).files.map((x) => x.id)).toEqual(["file-1", "file-2"]);
    expect(sent(f, 0).url.searchParams.get("pageToken")).toBeNull();
    expect(sent(f, 1).url.searchParams.get("pageToken")).toBe("p2");
  });
});

describe("listFolder's limits", () => {
  it("stops at ten pages, and says that there is more", async () => {
    const f = google(() => reply({ files: [FILE], nextPageToken: "more" }));
    const read = await listFolder(TOKEN, "fold-1", 5000, f);
    expect(read.files).toHaveLength(10);
    expect(read.more).toBe(true);
    expect(f).toHaveBeenCalledTimes(10);
  });

  it("has one deadline for all pages", async () => {
    const f = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return reply({ files: [FILE], nextPageToken: "more" });
    });
    expect(await code(listFolder(TOKEN, "fold-1", 100, f))).toBe("failed");
    expect(f.mock.calls.length).toBeLessThan(5);
  });
});

describe("copyInto", () => {
  it("makes a copy with the same name in that folder, and only reads the original", async () => {
    const f = google(
      () => reply({ name: "deck.pdf" }),
      () => reply(FILE),
    );
    expect(await copyInto(TOKEN, "file-0", "fold-1", 5000, f)).toEqual(AS_FILE);
    expect(f).toHaveBeenCalledTimes(2);
    expect(sent(f, 0).init.method).toBe("GET");
    expect(sent(f, 0).url.pathname).toBe("/drive/v3/files/file-0");
    expect(sent(f, 1).init.method).toBe("POST");
    expect(sent(f, 1).url.pathname).toBe("/drive/v3/files/file-0/copy");
    expect(sent(f, 1).body).toEqual({ name: "deck.pdf", parents: ["fold-1"] });
  });
});

describe("downloadFile", () => {
  /** A body of ten-byte pieces that counts how many were taken. */
  function pieces(count: number) {
    const seen = { taken: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          if (seen.taken === count) return c.close();
          seen.taken++;
          c.enqueue(new Uint8Array(10).fill(seen.taken));
        },
        cancel() {
          seen.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    return { body, seen };
  }

  it("returns the bytes, up to exactly the limit", async () => {
    const f = google(() => new Response(pieces(3).body));
    const got = await downloadFile(TOKEN, "file-1", 30, 5000, f);
    expect(got).toEqual(Buffer.concat([1, 2, 3].map((n) => Buffer.alloc(10, n))));
    expect(sent(f).url.pathname).toBe("/drive/v3/files/file-1");
    expect(sent(f).url.search).toBe("?alt=media");
  });

  it("stops reading once the limit is passed", async () => {
    const { body, seen } = pieces(1000);
    expect(await code(downloadFile(TOKEN, "file-1", 25, 5000, google(() => new Response(body))))).toBe("too_large");
    expect(seen).toEqual({ taken: 3, cancelled: true });
  });

  it("reads nothing when Google already says it is too large", async () => {
    const { body, seen } = pieces(1000);
    const f = google(() => new Response(body, { headers: { "Content-Length": "10000" } }));
    expect(await code(downloadFile(TOKEN, "file-1", 25, 5000, f))).toBe("too_large");
    expect(seen).toEqual({ taken: 0, cancelled: true });
  });

  it("a connection lost halfway is a failure", async () => {
    const body = new ReadableStream({
      pull(c) {
        c.error(new Error("SECRET reset"));
      },
    });
    expect(await code(downloadFile(TOKEN, "file-1", 25, 5000, google(() => new Response(body))))).toBe("failed");
  });
});
