import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadHelpSubject = vi.fn();
vi.mock("@/lib/monsoon/todo-help", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/todo-help")>()),
  loadHelpSubject: (...a: unknown[]) => loadHelpSubject(...a),
}));
const todosReady = vi.fn();
const getTodo = vi.fn();
vi.mock("@/lib/monsoon/todos", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/todos")>()),
  todosReady: (...a: unknown[]) => todosReady(...a),
  getTodo: (...a: unknown[]) => getTodo(...a),
}));
const readSubject = vi.fn();
vi.mock("@/lib/monsoon/research-subject", () => ({ readSubject: (...a: unknown[]) => readSubject(...a) }));
const gmailSetup = vi.fn();
const gmailAsk = vi.fn();
vi.mock("@/lib/monsoon/gmail/setup", () => ({
  gmailSetup: (...a: unknown[]) => gmailSetup(...a),
  gmailAsk: (...a: unknown[]) => gmailAsk(...a),
}));
vi.mock("@/lib/monsoon/accounts/store", () => ({ withAccountsDb: vi.fn(async (fn: (db: unknown) => unknown) => fn("accounts db")) }));
vi.mock("@/lib/monsoon/drive/link", () => ({ loadDriveLink: vi.fn() }));
vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import { withAccountsDb } from "@/lib/monsoon/accounts/store";
import { signSession } from "@/lib/monsoon/auth";
import { loadDriveLink } from "@/lib/monsoon/drive/link";
import { makeGmailAsk, type GmailAskFns } from "@/lib/monsoon/gmail/ask-tools";
import { DraftFailure, GmailFailure } from "@/lib/monsoon/gmail/client";
import { sealResult } from "@/lib/monsoon/rain/seal";
import { MAX_DRIVE_FILE, MAX_UPLOAD, type RainResult, type Sealed } from "@/lib/monsoon/rain/types";
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { DRIVE_FOLDER, fakeDrive, type FakeItem } from "@/lib/monsoon/testing/drive";
import { POST } from "./route";

const ID = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const ANNA = "aaaaaaaa-1111-4111-8111-111111111111";
const BOB = "bbbbbbbb-1111-4111-8111-111111111111";
const ACME = "acacacac-1111-4111-8111-111111111111";
const TITLE = "Send Anna the Q1 deck";
const TODO = { id: ID, title: TITLE, dueDate: null, status: "open", mine: true, contact: { memberId: MEMBER, name: "Acme" } };
const NO_CONTACT = { ...TODO, contact: null };
const person = (id: string, name: string, email: string | null, orgId: string | null = ACME) => ({
  ok: true, subject: { name, email }, person: { id, name }, company: orgId && { id: orgId, name: "Acme" }, logMemberId: MEMBER,
});
const TODO_CHANGED = "This To Do changed since. Nothing was applied.";
const ANNA_CHANGED = "Anna Lee has changed since. Nothing was applied.";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const GMAIL = { link: {}, mailbox: { address: "vincent@01.co" } };
const query = vi.fn();
const FAKE_DB = { query };
const gmail = { listMessages: vi.fn(), getMessage: vi.fn(), getThread: vi.fn(), createDraft: vi.fn(), uploadDraft: vi.fn() };
let account: ReturnType<typeof fakeAccount>;

type Message = Extract<RainResult, { kind: "message" }>;
const message = (over: Partial<Message> = {}): Message => ({
  kind: "message", method: "Drafted an email.", channel: "email", subject: "Q1 deck", body: "Hi", to: { personId: ANNA, name: "Anna Lee" }, found: false, threadId: null, note: null, ...over,
});
const seal = (result: RainResult = message(), over: Partial<Omit<Sealed, "seal">> = {}) =>
  sealResult({
    customer: account.customer.id, estate: "main", todoId: ID, title: TITLE, memberId: MEMBER, personId: ANNA, personPlace: { orgId: ACME, memberId: MEMBER },
    result, expires: Date.now() + 60_000, ...over,
  });
/** A result for Bob, whom a search found: the to-do itself has no contact. */
const sealFound = () => seal(message({ to: { personId: BOB, name: "Bob Tan" }, found: true }), { memberId: null, personId: null, personPlace: null });
const pdf = (over: Record<string, unknown> = {}) => ({ name: "deck.pdf", type: "application/pdf", base64: Buffer.from("%PDF-1.7 deck").toString("base64"), ...over });
const bytes = (...b: number[]) => Buffer.from([...b, 0, 0, 0, 0]).toString("base64");
const req = (body: unknown, raw?: string) =>
  new Request("http://localhost/api/monsoon/rain/draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: raw ?? JSON.stringify(body) });
const valid = (over: Record<string, unknown> = {}) => ({ estate: "main", sealed: seal(), subject: "Q1 deck", body: "Hi Anna,\n\nHere it is.", ...over });
const post = async (body: unknown, raw?: string) => {
  const res = await POST(req(body, raw));
  return { status: res.status, body: await res.json() };
};
const saved = () => {
  const made = [...gmail.createDraft.mock.calls, ...gmail.uploadDraft.mock.calls] as [string, string | Buffer, string | undefined][];
  expect(made).toHaveLength(1);
  const [, message, threadId] = made[0];
  return { mime: (typeof message === "string" ? Buffer.from(message, "base64url") : message).toString("utf8"), threadId };
};

beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
  query.mockReset().mockResolvedValue({ rows: [] });
  todosReady.mockReset().mockResolvedValue(true);
  getTodo.mockReset().mockResolvedValue(TODO);
  loadHelpSubject.mockReset().mockResolvedValue({ recipient: { name: "Anna Lee" }, recipientId: ANNA });
  readSubject.mockReset().mockImplementation(async (_db: unknown, { personId }: { personId: string }) =>
    personId === ANNA ? person(ANNA, "Anna Lee", "anna@acme.com") : person(BOB, "Bob Tan", "bob@forge.com"),
  );
  gmailSetup.mockReset().mockResolvedValue(GMAIL);
  gmail.createDraft.mockReset().mockResolvedValue({ draftId: "d1", messageId: "m9" });
  gmail.uploadDraft.mockReset().mockResolvedValue({ draftId: "d1", messageId: "m9" });
  gmail.getThread.mockReset().mockResolvedValue([
    { id: "m1", threadId: "abc1", headers: { from: "Anna Lee <anna@acme.com>", to: "vincent@01.co", cc: "", date: "", subject: "Deck", "message-id": "<m1@mail>" }, text: "", labelIds: ["INBOX"], internalDate: 0 },
  ]);
  gmailAsk.mockReset().mockImplementation(() =>
    makeGmailAsk({
      token: async () => "tok",
      allowed: async () => new Set(["anna@acme.com", "anna@new.com", "bob@forge.com"]),
      gmail: gmail as unknown as GmailAskFns,
      mailbox: { address: "vincent@01.co", internalDomains: ["01.co"] },
    }),
  );
  account = fakeAccount({ db: FAKE_DB, pipelines: [{ key: "main", label: "Main", defaultRole: "investor", connected: true }, { key: "other", label: "Other", defaultRole: "lp", connected: true }] });
  signInAs(account);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/monsoon/rain/draft", () => {
  it("answers 401 signed out", async () => {
    signOut();
    expect((await post(valid())).status).toBe(401);
    expect(gmailSetup).not.toHaveBeenCalled();
  });

  it("saves the user's own text to the contact's address on file, with the file, and gives the link", async () => {
    const res = await post(valid({ subject: " Q1  deck, as agreed", body: "Hi Anna,\n\n  My own words. ", file: pdf() }));
    expect(res).toEqual({ status: 200, body: { link: "https://mail.google.com/mail/u/vincent%4001.co/#drafts", subject: "Q1  deck, as agreed" } });
    expect(gmail.uploadDraft).toHaveBeenCalledTimes(1);
    const { mime, threadId } = saved();
    expect(threadId).toBeUndefined();
    expect(mime).toContain("To: anna@acme.com\r\nSubject: Q1  deck, as agreed\r\n");
    expect(mime).toContain(Buffer.from("Hi Anna,\r\n\r\n  My own words. ").toString("base64"));
    expect(mime).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(mime).toContain('Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="deck.pdf"');
    expect(mime).not.toMatch(/In-Reply-To/);
    expect(gmailSetup).toHaveBeenCalledWith(account, "main");
    expect(vi.mocked(account.record).mock.calls).toEqual([["gmail", "main"]]);
    expect(account.beginAi).not.toHaveBeenCalled();
  });

  it("leaves the to-do open: the CRM is only read", async () => {
    await post(valid());
    saved();
    const sql = query.mock.calls.map((c) => String(c[0]));
    expect(sql[0]).toMatch(/^BEGIN TRANSACTION READ ONLY/);
    expect(sql.filter((s) => !/^(BEGIN TRANSACTION READ ONLY|COMMIT)/.test(s))).toEqual([]);
  });

  it("ignores an address and a thread in the body", async () => {
    await post(valid({ to: "evil@x.com", address: "evil@x.com", cc: "evil@x.com", threadId: "abc1", replyTo: "abc1" }));
    const { mime, threadId } = saved();
    expect(mime).toContain("To: anna@acme.com\r\n");
    expect(mime).not.toContain("evil@x.com");
    expect(threadId).toBeUndefined();
    expect(gmail.getThread).not.toHaveBeenCalled();
  });

  it("goes to the address on file now", async () => {
    readSubject.mockResolvedValue(person(ANNA, "Anna Lee", "anna@new.com"));
    await post(valid());
    expect(saved().mime).toContain("To: anna@new.com\r\n");
  });

  it("goes to the found person named in the seal", async () => {
    getTodo.mockResolvedValue(NO_CONTACT);
    loadHelpSubject.mockResolvedValue({ recipient: null, recipientId: null });
    expect((await post(valid({ sealed: sealFound() }))).status).toBe(200);
    expect(readSubject).toHaveBeenCalledWith(FAKE_DB, { personId: BOB });
    expect(saved().mime).toContain("To: bob@forge.com\r\n");
  });

  it.each(["Re: Deck", "Another subject", ""])("replies in the sealed thread under its subject, whatever the body says (%j)", async (subject) => {
    const res = await post(valid({ sealed: seal(message({ threadId: "abc1" })), subject }));
    expect(res.body).toEqual({ link: "https://mail.google.com/mail/u/vincent%4001.co/#all/abc1", subject: "Re: Deck" });
    const { mime, threadId } = saved();
    expect(threadId).toBe("abc1");
    expect(mime).toContain("Subject: Re: Deck\r\nIn-Reply-To: <m1@mail>\r\n");
  });

  it("logs a failure in the thread that is not Gmail's, and saves nothing", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    gmail.getThread.mockRejectedValue(new TypeError("secret Anna Lee"));
    expect((await post(valid({ sealed: seal(message({ threadId: "abc1" })) }))).status).toBe(502);
    expect(logged.mock.calls).toEqual([["monsoon: rain draft could not read main", "TypeError", ""]]);
    expect(gmail.createDraft).not.toHaveBeenCalled();
  });

  it("409 when the thread cannot be read, saving nothing", async () => {
    gmail.getThread.mockRejectedValue(new GmailFailure("busy"));
    const res = await post(valid({ sealed: seal(message({ threadId: "abc1" })) }));
    expect(res).toEqual({ status: 409, body: { error: "Could not read the email thread. Try again." } });
    expect(gmail.createDraft).not.toHaveBeenCalled();
    expect(account.record).not.toHaveBeenCalled();
  });

  it("a line break in the subject cannot add a header", async () => {
    await post(valid({ subject: "Hi\r\nBcc: evil@x.com" }));
    expect(saved().mime).toContain("Subject: Hi Bcc: evil@x.com\r\n");
  });

  it.each<[string, () => unknown]>([
    ["no sealed result", () => undefined],
    ["an altered result", () => ({ ...seal(), result: message({ to: { personId: BOB, name: "Anna Lee" } }) })],
    ["an expired result", () => seal(message(), { expires: Date.now() - 1 })],
    ["another customer's result", () => seal(message(), { customer: "00000000-0000-4000-8000-000000000009" })],
    ["another CRM's result", () => seal(message(), { estate: "other" })],
  ])("403 on %s", async (_n, sealed) => {
    expect((await post(valid({ sealed: sealed() }))).status).toBe(403);
    expect(gmailSetup).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown, string?]>([
    ["malformed JSON", () => null, "{nope"],
    ["a body that is not an object", () => [1]],
    ["an unknown estate", () => valid({ estate: "nope" })],
    ["a WhatsApp message", () => valid({ sealed: seal(message({ channel: "whatsapp" })) })],
    ["a message with no channel", () => valid({ sealed: seal(message({ channel: null })) })],
    ["a message to nobody", () => valid({ sealed: seal(message({ to: null })) })],
    ["points", () => valid({ sealed: seal({ kind: "points", method: "m", points: ["Ask"] }) })],
    ["no subject", () => valid({ subject: undefined })],
    ["a blank subject", () => valid({ subject: " " })],
    ["a long subject", () => valid({ subject: "x".repeat(301) })],
    ["no text", () => valid({ body: undefined })],
    ["a blank text", () => valid({ body: " \n " })],
    ["a long text", () => valid({ body: "x".repeat(20_001) })],
    ["a file that is not an object", () => valid({ file: "deck.pdf" })],
    ["a file without a name", () => valid({ file: pdf({ name: " " }) })],
    ["a file with a long name", () => valid({ file: pdf({ name: `${"x".repeat(200)}.pdf` }) })],
    ["a file over 3 MB", () => valid({ file: pdf({ base64: Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(MAX_UPLOAD - 4)]).toString("base64") }) })],
    ["an empty file", () => valid({ file: pdf({ base64: "" }) })],
    ["base64 with other characters", () => valid({ file: pdf({ base64: `${pdf().base64.slice(0, -4)}!@#$` }) })],
    ["base64 with its end missing", () => valid({ file: pdf({ base64: pdf().base64.slice(0, -3) }) })],
    ["a type not allowed", () => valid({ file: pdf({ name: "deck.zip", type: "application/zip", base64: bytes(0x50, 0x4b, 3, 4) }) })],
    ["a page named as a PDF", () => valid({ file: pdf({ base64: Buffer.from("<html>").toString("base64") }) })],
    ["a PDF named as another type", () => valid({ file: pdf({ name: "deck.exe" }) })],
    ["a name with no ending", () => valid({ file: pdf({ name: "pdf" }) })],
  ])("400 on %s", async (_n, body, raw) => {
    const res = await post(body(), raw);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    expect(gmailSetup).not.toHaveBeenCalled();
    expect(gmail.createDraft).not.toHaveBeenCalled();
  });

  it("413 on a body over the cap", async () => {
    expect(await post(valid({ x: "x".repeat(4_400_000) }))).toEqual({ status: 413, body: { error: "Files can be up to 3 MB." } });
  });

  it("says what to do about a blank subject", async () => {
    expect((await post(valid({ subject: "" }))).body).toEqual({ error: "Add a subject." });
  });

  it("takes a file of exactly 3 MB", async () => {
    const data = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(MAX_UPLOAD - 5)]);
    expect((await post(valid({ file: pdf({ base64: data.toString("base64") }) }))).status).toBe(200);
  });

  it.each([
    ["old.ppt", "application/vnd.ms-powerpoint", bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)],
    ["Deck.PPTX", PPTX, bytes(0x50, 0x4b, 3, 4)],
    ["a.doc", "application/msword", bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)],
    ["a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes(0x50, 0x4b, 3, 4)],
    ["a.xls", "application/vnd.ms-excel", bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)],
    ["a.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes(0x50, 0x4b, 3, 4)],
    ["a.png", "image/png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)],
    ["a.jpg", "image/jpeg", bytes(0xff, 0xd8, 0xff)],
    ["a.jpeg", "image/jpeg", bytes(0xff, 0xd8, 0xff)],
  ])("attaches %s", async (name, type, base64) => {
    expect((await post(valid({ file: { name, type, base64 } }))).status).toBe(200);
    expect(saved().mime).toContain(`Content-Type: ${type}\r\nContent-Disposition: attachment; filename="${name}"`);
  });

  it.each(["", "text/html", 5, undefined])("gives the file the type of its name, whatever the browser states (%j)", async (type) => {
    await post(valid({ file: { name: "deck.pptx", type, base64: bytes(0x50, 0x4b, 3, 4) } }));
    expect(saved().mime).toContain(`Content-Type: ${PPTX}\r\n`);
  });

  it.each<[string, () => void, string]>([
    ["the to-do is gone", () => getTodo.mockResolvedValue(null), TODO_CHANGED],
    ["the to-do is someone else's", () => getTodo.mockResolvedValue({ ...TODO, mine: false }), TODO_CHANGED],
    ["the to-do is no longer open", () => loadHelpSubject.mockResolvedValue(null), TODO_CHANGED],
    ["its title changed", () => getTodo.mockResolvedValue({ ...TODO, title: "Call Anna" }), TODO_CHANGED],
    ["it is for someone else now", () => loadHelpSubject.mockResolvedValue({ recipient: { name: "Bob Tan" }, recipientId: BOB }), TODO_CHANGED],
    ["the contact is at another company", () => readSubject.mockResolvedValue(person(ANNA, "Anna Lee", "anna@acme.com", BOB)), ANNA_CHANGED],
    ["the contact is gone", () => readSubject.mockResolvedValue({ ok: false, reason: "missing" }), ANNA_CHANGED],
    ["the contact has no email", () => readSubject.mockResolvedValue(person(ANNA, "Anna Lee", null)), "No email on file for Anna Lee."],
    ["the contact has two emails in the field", () => readSubject.mockResolvedValue(person(ANNA, "Anna Lee", "anna@acme.com, evil@x.com")), "The email on file for Anna Lee is not one plain address. Correct it in the CRM."],
    ["the contact's email is only spaces", () => readSubject.mockResolvedValue(person(ANNA, "Anna Lee", "  ")), "No email on file for Anna Lee."],
    ["the contact is not one Gmail may be used for", () => readSubject.mockResolvedValue(person(ANNA, "Anna Lee", "anna@01.co")), "That address is not a contact in this CRM."],
    ["Gmail is not connected", () => gmailSetup.mockResolvedValue(null), "Gmail is not connected for this CRM. Open it in Mail instead, or connect Gmail."],
    ["the CRM has no to-dos yet", () => todosReady.mockResolvedValue(false), "To do is being set up for this CRM."],
  ])("409 when %s, saving nothing", async (_n, change, error) => {
    change();
    expect(await post(valid())).toEqual({ status: 409, body: { error } });
    expect(gmail.createDraft).not.toHaveBeenCalled();
    expect(account.record).not.toHaveBeenCalled();
  });

  it("409 when the message is not to the to-do's own contact and was not found by a search", async () => {
    const sealed = seal(message({ to: { personId: BOB, name: "Bob Tan" } }));
    expect((await post(valid({ sealed }))).status).toBe(409);
    expect(gmail.createDraft).not.toHaveBeenCalled();
  });

  it("409 when the found person is no longer in the CRM, or the to-do has a contact by now", async () => {
    const sealed = sealFound();
    expect((await post(valid({ sealed }))).body).toEqual({ error: TODO_CHANGED });
    getTodo.mockResolvedValue(NO_CONTACT);
    loadHelpSubject.mockResolvedValue({ recipient: null, recipientId: null });
    readSubject.mockResolvedValue({ ok: false, reason: "missing" });
    expect(await post(valid({ sealed }))).toEqual({ status: 409, body: { error: "Bob Tan has changed since. Nothing was applied." } });
    expect(gmail.createDraft).not.toHaveBeenCalled();
  });

  it("502 when Gmail does not answer, after one try, with nothing recorded", async () => {
    gmail.createDraft.mockRejectedValue(new DraftFailure("unconfirmed", "busy"));
    const res = await post(valid());
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/Look in your Gmail drafts/);
    expect(gmail.createDraft).toHaveBeenCalledTimes(1);
    expect(account.record).not.toHaveBeenCalled();
  });

  it("502 when the CRM fails, logging the error's name and code only", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    getTodo.mockRejectedValue(Object.assign(new Error("secret Anna Lee"), { code: "57014" }));
    expect(await post(valid())).toEqual({ status: 502, body: { error: "Could not reach the Main CRM" } });
    expect(logged.mock.calls).toEqual([["monsoon: rain draft could not read main", "Error", "57014"]]);
  });
});

describe("with a file from Ready to send", () => {
  const WHO = { customerId: "00000000-0000-4000-8000-000000000001", personId: "00000000-0000-4000-8000-000000000002" };
  const LINK = { ...WHO, pipelineKey: "main", refreshToken: "1//0gDRIVE", accountEmail: "a@b.co", monsoonFolderId: "monsoon", sendFolderId: "send", setAt: new Date() };
  const THEN = "2026-12-28T10:00:00.000Z";
  const GONE = "This file is no longer in Ready to send. Choose another.";
  const ENDED = "Google Drive is no longer connected. Connect it again or add a file.";
  const PDF = Buffer.from("%PDF-1.7 from Drive");
  const wanted = (over: object = {}) => ({ id: "deck", modifiedTime: THEN, ...over });
  let drive: ReturnType<typeof fakeDrive>;
  let logged: ReturnType<typeof vi.spyOn>;
  const deck = (over: Partial<FakeItem>) => Object.assign(drive.items[1], over);
  const draft = async (over: Record<string, unknown> = {}) => {
    const r = req(valid({ driveFile: wanted(), ...over }));
    r.headers.set("cookie", `monsoon_session=${signSession({ ...WHO, sessionNo: 7 })}`);
    const res = await POST(r);
    return { status: res.status, body: await res.json() };
  };
  const nothing = () => {
    expect(gmail.createDraft).not.toHaveBeenCalled();
    expect(gmail.uploadDraft).not.toHaveBeenCalled();
    expect(account.record).not.toHaveBeenCalled();
  };
  const downloads = () => drive.fetchFn.mock.calls.filter(([u]) => String(u).includes("alt=media")).length;

  beforeEach(() => {
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
    vi.stubEnv("MONSOON_GOOGLE_CLIENT_ID", "1234-fake.apps.googleusercontent.com");
    vi.stubEnv("MONSOON_GOOGLE_CLIENT_SECRET", "FAKE-client-secret-000000");
    vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", "https://quantcloud.com/api/monsoon/drive/callback");
    vi.stubEnv("MONSOON_PICKER_KEY", "FAKE-picker-key");
    vi.mocked(withAccountsDb).mockClear();
    vi.mocked(loadDriveLink).mockReset().mockResolvedValue({ current: true, link: LINK });
    drive = fakeDrive([
      { id: "send", name: "Ready to send", parent: "monsoon", mimeType: DRIVE_FOLDER },
      { id: "deck", name: "Drive deck.pdf", parent: "send", content: PDF },
      { id: "outside", name: "Payslip.pdf", parent: "monsoon", content: PDF },
    ]);
    vi.stubGlobal("fetch", vi.fn(async (u: string | URL | Request, i?: RequestInit) =>
      String(u).startsWith("https://oauth2.googleapis.com/token") ? new Response(JSON.stringify({ access_token: "ya29.DRIVE" })) : drive.fetchFn(u, i),
    ));
    logged = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/ya29|1\/\/0g|SECRET|\.pdf|FAKE|Anna/);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("attaches the bytes under the Drive name, with our type for it, to the contact on file", async () => {
    deck({ mimeType: "text/html" });
    expect((await draft()).status).toBe(200);
    const { mime } = saved();
    expect(mime).toContain("To: anna@acme.com\r\n");
    expect(mime).toContain('Content-Type: application/pdf\r\nContent-Disposition: attachment; filename="Drive deck.pdf"');
    expect(mime).toContain(PDF.toString("base64"));
    expect(drive.calls("POST")).toBe(0);
    expect(vi.mocked(loadDriveLink).mock.calls).toEqual([["accounts db", { ...WHO, sessionNo: 7 }, "main"]]);
  });

  it("takes a file of 10 MB", async () => {
    deck({ content: Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(MAX_DRIVE_FILE - 5)]) });
    expect((await draft()).status).toBe(200);
    expect(saved().mime.length).toBeGreaterThan((MAX_DRIVE_FILE * 4) / 3);
  });

  it("does not hold the CRM connection while it asks Drive", async () => {
    let open = false;
    vi.spyOn(account, "withDb").mockImplementation(async (_key, fn) => {
      open = true;
      return fn(FAKE_DB as never).finally(() => (open = false));
    });
    const ask = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((u, i) => {
      expect(open).toBe(false);
      return ask(u, i);
    });
    expect((await draft()).status).toBe(200);
  });

  it.each<[string, () => void, object]>([
    ["outside Ready to send", () => {}, { id: "outside" }],
    ["that is gone", () => void drive.items.splice(1, 1), {}],
    ["in the bin", () => void deck({ trashed: true }), {}],
  ])("403 on a file %s", async (_n, change, over) => {
    change();
    expect(await draft({ driveFile: wanted(over) })).toEqual({ status: 403, body: { error: GONE, file: null } });
    expect(downloads()).toBe(0);
    nothing();
  });

  it.each<[string, Partial<FakeItem>, object]>([
    ["changed", { modifiedTime: "2026-12-29T08:00:00.000Z" }, {}],
    ["renamed", { name: "Falcon deck.pdf" }, { name: "Drive deck.pdf" }],
  ])("409 with the file as it is now when it was %s since", async (_n, change, over) => {
    deck(change);
    const { status, body } = await draft({ driveFile: wanted(over) });
    expect(status).toBe(409);
    expect(body).toMatchObject({ error: "This file changed since. Check it and approve again.", file: { id: "deck", name: "Drive deck.pdf", modifiedTime: THEN, ...change } });
    expect(downloads()).toBe(0);
    nothing();
  });

  it.each<[string, Partial<FakeItem>, number, string]>([
    ["changed", { modifiedTime: "2026-12-29T08:00:00.000Z", content: Buffer.from("%PDF-1.7 new") }, 409, "This file changed since. Check it and approve again."],
    ["renamed", { name: "Falcon deck.pdf" }, 409, "This file changed since. Check it and approve again."],
    ["moved out", { parent: "monsoon" }, 403, GONE],
    ["binned", { trashed: true }, 403, GONE],
  ])("refuses a file %s while it was downloaded", async (_n, change, status, error) => {
    const ask = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (u, i) => {
      if (String(u).includes("alt=media")) deck(change);
      return ask(u, i);
    });
    const reply = await draft({ driveFile: wanted({ name: "Drive deck.pdf" }) });
    expect(reply).toMatchObject({ status, body: { error, file: status === 409 ? { id: "deck", modifiedTime: THEN, name: "Drive deck.pdf", ...(({ content: _c, ...rest }) => rest)(change) } : null } });
    expect(downloads()).toBe(1);
    nothing();
  });

  it("409 over the limit, by the size Drive states and by what arrives", async () => {
    const refusal = { status: 409, body: { error: "Use a link for a larger file", file: null } };
    deck({ size: MAX_DRIVE_FILE + 1 });
    expect(await draft()).toEqual(refusal);
    expect(downloads()).toBe(0);
    deck({ size: 5, content: Buffer.alloc(MAX_DRIVE_FILE + 1) });
    expect(await draft()).toEqual(refusal);
    nothing();
  });

  it("checks the content as it does for an uploaded file", async () => {
    deck({ content: Buffer.from("<html>") });
    expect(await draft()).toEqual({ status: 409, body: { error: "This file is not what its name says. Choose another file.", file: null } });
    nothing();
  });

  it.each<[string, () => void]>([
    ["there is no connection", () => vi.mocked(loadDriveLink).mockResolvedValue({ current: true, link: null })],
    ["it has ended", () => vi.mocked(fetch).mockImplementation(async () => new Response('{"error":"invalid_grant"}', { status: 400 }))],
    ["Drive is off", () => vi.stubEnv("MONSOON_PICKER_KEY", "")],
  ])("409 when %s", async (_n, change) => {
    change();
    expect(await draft()).toEqual({ status: 409, body: { error: ENDED, file: null } });
    nothing();
  });

  it("401 when the database says the session is not the current one", async () => {
    vi.mocked(loadDriveLink).mockResolvedValue({ current: false, link: null });
    expect((await draft()).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
    nothing();
  });

  it("502 when Google fails, with the name and code only in the log", async () => {
    const ask = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((u, i) => (String(u).includes("/files/") ? Promise.reject(new Error("SECRET")) : ask(u, i)));
    expect(await draft()).toEqual({ status: 502, body: { error: "Google Drive could not be reached. Try again.", file: null } });
    expect(logged.mock.calls).toEqual([["monsoon: rain draft could not read Drive", "DriveFailure", "failed"]]);
    nothing();
  });

  it("says so when the download is slow, and leaves Gmail its time", async () => {
    vi.useFakeTimers();
    const ask = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((u, i) => (String(u).includes("alt=media") ? new Promise(() => {}) : ask(u, i)));
    const reply = draft();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await reply).toEqual({ status: 502, body: { error: "Google Drive took too long. Try again.", file: null } });
    nothing();
  });

  it("saves nothing when a slow CRM leaves Gmail less than 15 seconds; the approval can be tried again", async () => {
    const real = Date.now;
    let later = 0;
    vi.spyOn(Date, "now").mockImplementation(() => real() + later);
    const crmTakes = (ms: number) => {
      later = 0;
      todosReady.mockImplementation(async () => ((later = ms), true));
    };
    crmTakes(36_000);
    expect(await draft()).toEqual({ status: 502, body: { error: "This took too long. Try again." } });
    nothing();
    crmTakes(34_000);
    expect((await draft()).status).toBe(200);
  });

  it.each<[string, Record<string, unknown>]>([
    ["both kinds of file", { file: pdf() }],
    ["a Drive file that is not an object", { driveFile: "deck" }],
    ["a Drive file without an id", { driveFile: { modifiedTime: THEN } }],
    ["a Drive file without its time", { driveFile: { id: "deck" } }],
  ])("400 on %s", async (_n, over) => {
    expect((await draft(over)).status).toBe(400);
    expect(withAccountsDb).not.toHaveBeenCalled();
    nothing();
  });
});
