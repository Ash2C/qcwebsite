import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GmailFailure,
  createDraft,
  getMessage,
  getProfile,
  getThread,
  call,
  gmailUrl,
  listHistory,
  listMessages,
  refreshAccessToken,
  threadUrl,
  draftsUrl,
  uploadDraft,
} from "./client";
import { GMAIL_API_BASE, GMAIL_DRAFT_UPLOAD_URL, GMAIL_ENDPOINTS, GMAIL_TOKEN_URL } from "./owner";

type Call = { url: string; init: RequestInit };
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64url");

function fake(status: number, body: unknown): { fn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const throwing = ((): Promise<Response> => Promise.reject(new Error("net leak-marker"))) as unknown as typeof fetch;

const headersOf = (c: Call): Record<string, string> => c.init.headers as Record<string, string>;
function expectGuarded(c: Call): void {
  expect(c.init.redirect).toBe("error");
  expect(c.init.signal).toBeInstanceOf(AbortSignal);
  expect(headersOf(c).Authorization).toBe("Bearer tok");
  expect(c.url.startsWith(`${GMAIL_API_BASE}/`)).toBe(true);
}

describe("gmailUrl", () => {
  it("builds only allow-listed templates and encodes path params", () => {
    expect(gmailUrl("users/me/messages/{id}", { id: "a/b?c" })).toBe(`${GMAIL_API_BASE}/users/me/messages/a%2Fb%3Fc`);
    for (const t of GMAIL_ENDPOINTS) expect(() => gmailUrl(t, { id: "x" })).not.toThrow();
  });
  it("throws for a template that is not on the list", () => {
    for (const t of ["users/me/messages/{id}/send", "users/me/messages/send", "users/me/labels", "../x"])
      expect(() => gmailUrl(t, { id: "x" }), t).toThrow(GmailFailure);
  });
  it("throws when a path param is missing", () => {
    expect(() => gmailUrl("users/me/messages/{id}", {})).toThrow(GmailFailure);
  });
});

describe("Gmail calls", () => {
  it("getProfile", async () => {
    const { fn, calls } = fake(200, { emailAddress: "me@example.test", historyId: "55" });
    expect(await getProfile("tok", 1000, fn)).toEqual({ emailAddress: "me@example.test", historyId: "55" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${GMAIL_API_BASE}/users/me/profile`);
    expect(calls[0].init.method).toBe("GET");
    expectGuarded(calls[0]);
  });

  it("listHistory asks for messageAdded and dedupes ids", async () => {
    const { fn, calls } = fake(200, {
      historyId: "99",
      nextPageToken: "n2",
      history: [{ messagesAdded: [{ message: { id: "m1" } }, { message: { id: "m2" } }] }, { messagesAdded: [{ message: { id: "m1" } }] }, {}],
    });
    expect(await listHistory("tok", "50", "pg", 1000, fn)).toEqual({ messageIds: ["m1", "m2"], historyId: "99", nextPageToken: "n2" });
    const u = new URL(calls[0].url);
    expect(u.pathname).toBe("/gmail/v1/users/me/history");
    expect(u.searchParams.get("startHistoryId")).toBe("50");
    expect(u.searchParams.get("historyTypes")).toBe("messageAdded");
    expect(u.searchParams.get("pageToken")).toBe("pg");
    expectGuarded(calls[0]);
  });

  it("listMessages returns ids and thread ids", async () => {
    const { fn, calls } = fake(200, { messages: [{ id: "m1", threadId: "t1" }, { id: "m2", threadId: "t2" }] });
    expect(await listMessages("tok", "from:a@x.io", undefined, 1000, fn)).toEqual({
      ids: ["m1", "m2"],
      threadIdsById: { m1: "t1", m2: "t2" },
    });
    const u = new URL(calls[0].url);
    expect(u.pathname).toBe("/gmail/v1/users/me/messages");
    expect(u.searchParams.get("q")).toBe("from:a@x.io");
    expect(u.searchParams.has("pageToken")).toBe(false);
    expectGuarded(calls[0]);
  });

  it("getMessage metadata requests the six headers and returns no text", async () => {
    const { fn, calls } = fake(200, {
      id: "m1",
      threadId: "t1",
      labelIds: ["DRAFT", 7],
      internalDate: "1764493200000",
      payload: { headers: [{ name: "From", value: "a@x.io" }, { name: "Message-ID", value: "<m@x>" }, { name: "X-Other", value: "no" }] },
    });
    const m = await getMessage("tok", "m1", "metadata", 1000, fn);
    expect(m).toEqual({
      id: "m1",
      threadId: "t1",
      headers: { from: "a@x.io", to: "", cc: "", date: "", subject: "", "message-id": "<m@x>" },
      text: "",
      labelIds: ["DRAFT"],
      internalDate: 1764493200000,
    });
    const u = new URL(calls[0].url);
    expect(u.pathname).toBe("/gmail/v1/users/me/messages/m1");
    expect(u.searchParams.get("format")).toBe("metadata");
    expect(u.searchParams.getAll("metadataHeaders")).toEqual(["from", "to", "cc", "date", "subject", "message-id"]);
    expectGuarded(calls[0]);
  });

  it("getMessage full returns plain text", async () => {
    const { fn } = fake(200, { id: "m1", threadId: "t1", payload: { mimeType: "text/plain", body: { data: b64("hello") }, headers: [] } });
    expect((await getMessage("tok", "m1", "full", 1000, fn)).text).toBe("hello");
  });

  it("getThread returns every message", async () => {
    const { fn, calls } = fake(200, {
      messages: [
        { id: "m1", threadId: "t1", payload: { mimeType: "text/plain", body: { data: b64("one") }, headers: [] } },
        { id: "m2", threadId: "t1", payload: { mimeType: "text/plain", body: { data: b64("two") }, headers: [] } },
      ],
    });
    const msgs = await getThread("tok", "t1", 1000, fn);
    expect(msgs.map((m) => m.text)).toEqual(["one", "two"]);
    expect(new URL(calls[0].url).pathname).toBe("/gmail/v1/users/me/threads/t1");
    expectGuarded(calls[0]);
  });

  it("createDraft POSTs { message: { raw, threadId } } to drafts, and only that", async () => {
    const { fn, calls } = fake(200, { id: "d1", message: { id: "m9" } });
    expect(await createDraft("tok", "RAW", "t1", 1000, fn)).toEqual({ draftId: "d1", messageId: "m9" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${GMAIL_API_BASE}/users/me/drafts`);
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ message: { raw: "RAW", threadId: "t1" } });
    expectGuarded(calls[0]);
  });

  it("createDraft omits threadId when none", async () => {
    const { fn, calls } = fake(200, { id: "d1", message: { id: "m9" } });
    await createDraft("tok", "RAW", undefined, 1000, fn);
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ message: { raw: "RAW" } });
  });

  it("every read call is a GET", async () => {
    const { fn, calls } = fake(200, { emailAddress: "a", historyId: "1", messages: [], history: [] });
    await getProfile("tok", 1000, fn);
    await listHistory("tok", "1", undefined, 1000, fn);
    await listMessages("tok", "q", undefined, 1000, fn);
    await getMessage("tok", "m", "full", 1000, fn);
    await getThread("tok", "t", 1000, fn);
    expect(calls.map((c) => c.init.method)).toEqual(["GET", "GET", "GET", "GET", "GET"]);
  });
});

describe("errors", () => {
  const codeOf = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
    } catch (e) {
      expect(e).toBeInstanceOf(GmailFailure);
      return (e as GmailFailure).code;
    }
    return "none";
  };
  it("maps statuses to codes", async () => {
    for (const [status, code] of [[401, "token_rejected"], [404, "not_found"], [429, "busy"], [500, "busy"], [503, "busy"], [400, "failed"], [403, "failed"]] as const)
      expect(await codeOf(getProfile("tok", 1000, fake(status, { error: "x" }).fn)), String(status)).toBe(code);
  });
  it("maps network failure and abort to busy, with a message that is only the code", async () => {
    expect(await codeOf(getProfile("tok", 1000, throwing))).toBe("busy");
    await expect(getProfile("tok", 1000, throwing)).rejects.toThrow(/^busy$/);
  });
  it("maps a malformed success body to failed", async () => {
    const fn = (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch;
    expect(await codeOf(getProfile("tok", 1000, fn))).toBe("failed");
  });
  it("never puts the response body in the error", async () => {
    const err = await getProfile("tok", 1000, fake(400, { error: "leak-marker body" }).fn).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(GmailFailure);
    expect(JSON.stringify(err) + (err as Error).message).not.toMatch(/leak-marker|body/);
  });
});

describe("write guard", () => {
  it("rejects a POST to anything but drafts, and a GET to drafts, without calling out", async () => {
    const { fn, calls } = fake(200, {});
    await expect(call("tok", "users/me/messages", { body: {} }, 1000, fn)).rejects.toMatchObject({ code: "failed" });
    await expect(call("tok", "users/me/messages/{id}", { params: { id: "m1" }, body: {} }, 1000, fn)).rejects.toMatchObject({ code: "failed" });
    await expect(call("tok", "users/me/drafts", {}, 1000, fn)).rejects.toMatchObject({ code: "failed" });
    expect(calls).toHaveLength(0);
  });
  it("allows a POST to drafts", async () => {
    const { fn, calls } = fake(200, { id: "d1" });
    await call("tok", "users/me/drafts", { body: { message: {} } }, 1000, fn);
    expect(calls[0].init.method).toBe("POST");
  });
});

describe("uploadDraft", () => {
  const MIME = Buffer.concat([Buffer.from("Subject: Hi\r\n\r\n"), Buffer.from([0, 255, 13, 10, 128])]);

  it.each([
    ["in a thread", "t1", { message: { threadId: "t1" } }],
    ["on its own", undefined, {}],
  ])("POSTs the draft's data and then the message's own bytes, %s", async (_n, threadId, meta) => {
    const { fn, calls } = fake(200, { id: "d1", message: { id: "m9" } });
    expect(await uploadDraft("tok", MIME, threadId, 1000, fn)).toEqual({ draftId: "d1", messageId: "m9" });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0];
    expect(url).toBe("https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(headersOf(calls[0]).Authorization).toBe("Bearer tok");
    const boundary = /^multipart\/related; boundary=([A-Za-z0-9_]+)$/.exec(headersOf(calls[0])["Content-Type"])![1];
    const expected = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`),
      MIME,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    expect(Buffer.from(init.body as Uint8Array).equals(expected)).toBe(true);
  });

  it("is the only way to an upload address, and there is only the one for drafts", () => {
    expect(GMAIL_DRAFT_UPLOAD_URL).toBe("https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart");
    for (const t of ["upload/gmail/v1/users/me/drafts", "../../upload/gmail/v1/users/me/messages", GMAIL_DRAFT_UPLOAD_URL])
      expect(() => gmailUrl(t), t).toThrow(GmailFailure);
    const sources = readdirSync(__dirname).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    const using = (what: RegExp) => sources.flatMap((f) => (readFileSync(join(__dirname, f), "utf8").match(what) ?? []).map(() => f));
    expect(using(/\/upload\b/g)).toEqual(["owner.ts"]);
    // In client.ts: the import, and the one use inside uploadDraft.
    expect(using(/GMAIL_DRAFT_UPLOAD_URL/g)).toEqual(["client.ts", "client.ts", "owner.ts"]);
    expect(uploadDraft.toString()).toContain("GMAIL_DRAFT_UPLOAD_URL");
  });
});

describe("saving a draft that fails", () => {
  const SAVES: [string, (fn: typeof fetch) => Promise<unknown>][] = [
    ["createDraft", (fn) => createDraft("tok", "RAW", undefined, 1000, fn)],
    ["uploadDraft", (fn) => uploadDraft("tok", Buffer.from("x"), undefined, 1000, fn)],
  ];
  it.each(SAVES)("%s tells a refusal from an answer that leaves it open", async (_n, save) => {
    const failure = (fn: typeof fetch) => save(fn).then(() => null, (e: GmailFailure & { reason?: string }) => [e.code, e.reason]);
    for (const [status, code, reason] of [
      [400, "failed"], [401, "token_rejected"], [403, "failed"], [404, "not_found"], [429, "busy"],
      [413, "failed", "too_large"], [500, "busy", "unconfirmed"], [503, "busy", "unconfirmed"],
    ] as const)
      expect(await failure(fake(status, {}).fn), String(status)).toEqual([code, reason]);
    expect(await failure(throwing)).toEqual(["busy", "unconfirmed"]);
    expect(await failure(fake(200, {}).fn)).toEqual(["failed", "unconfirmed"]);
    const unreadable = (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch;
    expect(await failure(unreadable)).toEqual(["failed", "unconfirmed"]);
  });
});

describe("refreshAccessToken", () => {
  const oc = { id: "cid", secret: "csecret" };
  afterEach(() => vi.unstubAllEnvs());

  it("posts the refresh grant to the token URL and returns the access token", async () => {
    const { fn, calls } = fake(200, { access_token: "at", expires_in: 3599 });
    expect(await refreshAccessToken("rt", oc, 1000, fn)).toBe("at");
    expect(calls[0].url).toBe(GMAIL_TOKEN_URL);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.redirect).toBe("error");
    const form = new URLSearchParams(calls[0].init.body as string);
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("rt");
    expect(form.get("client_id")).toBe("cid");
    expect(form.get("client_secret")).toBe("csecret");
  });
  it("maps invalid_grant to token_rejected", async () => {
    await expect(refreshAccessToken("rt", oc, 1000, fake(400, { error: "invalid_grant" }).fn)).rejects.toMatchObject({ code: "token_rejected" });
  });
  it("maps other failures", async () => {
    await expect(refreshAccessToken("rt", oc, 1000, fake(400, { error: "invalid_client" }).fn)).rejects.toMatchObject({ code: "failed" });
    await expect(refreshAccessToken("rt", oc, 1000, fake(503, {}).fn)).rejects.toMatchObject({ code: "busy" });
    await expect(refreshAccessToken("rt", oc, 1000, throwing)).rejects.toMatchObject({ code: "busy" });
  });
  it("posts the client it is given, not anything from the environment", async () => {
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "global-id");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "global-secret");
    const { fn, calls } = fake(200, { access_token: "at" });
    await refreshAccessToken("rt", { id: "other-id", secret: "other-secret" }, 1000, fn);
    const form = new URLSearchParams(calls[0].init.body as string);
    expect(form.get("client_id")).toBe("other-id");
    expect(form.get("client_secret")).toBe("other-secret");
  });
  it("fails without calling out when the client is empty", async () => {
    const { fn, calls } = fake(200, { access_token: "at" });
    await expect(refreshAccessToken("rt", { id: "", secret: "s" }, 1000, fn)).rejects.toMatchObject({ code: "failed" });
    await expect(refreshAccessToken("rt", { id: "i", secret: "" }, 1000, fn)).rejects.toMatchObject({ code: "failed" });
    expect(calls).toHaveLength(0);
  });
});

describe("threadUrl and draftsUrl", () => {
  it("link to the mailbox by its url-encoded address, not account slot 0", () => {
    expect(threadUrl("vincent@01.co", "abc")).toBe("https://mail.google.com/mail/u/vincent%4001.co/#all/abc");
    expect(draftsUrl("vincent@01.co")).toBe("https://mail.google.com/mail/u/vincent%4001.co/#drafts");
  });
});
