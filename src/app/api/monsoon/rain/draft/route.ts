import { NextResponse } from "next/server";
import { requireAccount, type Account } from "@/lib/monsoon/accounts/account";
import { readJson } from "@/lib/monsoon/body";
import { DriveFailure, downloadFile, type DriveFile } from "@/lib/monsoon/drive/client";
import { fileInFolder } from "@/lib/monsoon/drive/folder";
import { claimsOf, driveOn, openDrive } from "@/lib/monsoon/drive/request";
import { MAX_BODY as MAX_TEXT, MAX_SUBJECT, type SavedDraft } from "@/lib/monsoon/gmail/ask-tools";
import type { Attachment } from "@/lib/monsoon/gmail/mail";
import { gmailAsk, gmailSetup } from "@/lib/monsoon/gmail/setup";
import { checkFile, draftAddress, readFile, TOO_BIG } from "@/lib/monsoon/rain/draft";
import { openSealed } from "@/lib/monsoon/rain/seal";
import { MAX_DRIVE_FILE } from "@/lib/monsoon/rain/types";
import { resolveToday } from "@/lib/monsoon/today";
import { todosReady } from "@/lib/monsoon/todos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 4_400_000; // a 3 MB file in base64, and the rest
const SAVE_BY_MS = 50_000; // of the route's 60 seconds
const DRIVE_BY_MS = 28_000; // leaves the CRM read 7 seconds
const GMAIL_MS = 15_000; // a Drive file is not sent to Gmail with less time than this
const MAX_ID = 200;
const NOT_READY = "To do is being set up for this CRM.";
const EXPIRED = "This result has expired. Start it again.";
const NOT_CONNECTED = "Gmail is not connected for this CRM. Open it in Mail instead, or connect Gmail.";

const ENDED = "Google Drive is no longer connected. Connect it again or add a file.";
const NO_REACH = "Google Drive could not be reached. Try again.";
const TOO_SLOW = "Google Drive took too long. Try again.";
const GONE = "This file is no longer in Ready to send. Choose another.";
const FILE_CHANGED = "This file changed since. Check it and approve again.";
const TOO_LARGE = "Use a link for a larger file";
const TOO_LONG = "This took too long. Try again.";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const bad = (error: string) => fail(error, 400);

/** The file as the user saw it when they approved. */
type Approved = { id: string; modifiedTime: string; name: string | null };

function approvedFile(v: unknown): Approved | null {
  if (typeof v !== "object" || v === null) return null;
  const { id, modifiedTime, name } = v as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || id.length > MAX_ID || typeof modifiedTime !== "string" || modifiedTime === "") return null;
  return { id, modifiedTime, name: typeof name === "string" ? name : null };
}

/**
 * The approved file from the user's Ready to send, exactly as they saw it, or the answer to give instead.
 * That says with `file` that it is about the file: the file as it is now when it changed, else null.
 */
async function fromDrive(request: Request, account: Account, estate: string, approved: Approved, deadline: number): Promise<Attachment | Response> {
  const refuse = (error: string, status: number, file: DriveFile | null = null) => NextResponse.json({ error, file }, { status });
  if (!driveOn()) return refuse(ENDED, 409);
  const who = claimsOf(request, account);
  if (!who) return fail("unauthorized", 401);
  // A moment more than the timer below, so that one speaks first.
  const left = () => deadline + 500 - Date.now();
  const read = async (): Promise<Attachment | Response> => {
    const drive = await openDrive(who, estate);
    if (drive === "unauthorized") return fail("unauthorized", 401);
    if (drive === "connect") return refuse(ENDED, 409);
    if (drive === "failed") return refuse(NO_REACH, 502);
    const { token, link } = drive;
    const asApproved = async (name: string | null): Promise<DriveFile | Response> => {
      const now = link.sendFolderId === null ? null : await fileInFolder(token, link.sendFolderId, approved.id, left());
      if (now === null) return refuse(GONE, 403);
      return now.modifiedTime !== approved.modifiedTime || (name !== null && now.name !== name) ? refuse(FILE_CHANGED, 409, now) : now;
    };
    const file = await asApproved(approved.name);
    if (file instanceof Response) return file;
    if (file.size > MAX_DRIVE_FILE) return refuse(TOO_LARGE, 409);
    const data = await downloadFile(token, file.id, MAX_DRIVE_FILE, left());
    // Asked again: what arrived may be a version saved since the first answer.
    const after = await asApproved(file.name);
    if (after instanceof Response) return after;
    const checked = checkFile(file.name, data);
    return checked.ok ? checked.file : refuse(checked.error, 409);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<Response>((resolve) => (timer = setTimeout(() => resolve(refuse(TOO_SLOW, 502)), deadline - Date.now())));
    return await Promise.race([read(), slow]);
  } catch (err) {
    if (err instanceof DriveFailure && err.code === "too_large") return refuse(TOO_LARGE, 409);
    if (err instanceof DriveFailure && err.code === "not_found") return refuse(GONE, 403);
    // Name and code only: a message can carry connection details, a token or the file's name.
    console.error("monsoon: rain draft could not read Drive", err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
    return refuse(NO_REACH, 502);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Saves one approved email as a draft in the user's own Gmail, in their final words and with the file
 * they added or approved from Ready to send. Who it goes to and which thread it answers come from the
 * sealed result and the CRM, never from the request; a reply takes its thread's subject, so the answer
 * gives the subject used. The CRM is only read and the to-do stays open: a draft is not a sent email.
 */
export async function POST(request: Request) {
  const nowMs = Date.now();
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response.status === 413 ? fail(TOO_BIG, 413) : read.response; // only a file makes it that large
  if (typeof read.body !== "object" || read.body === null || Array.isArray(read.body)) return bad("Invalid body");
  const b = read.body as Record<string, unknown>;
  const estate = account.pipeline(b.estate);
  if (!estate) return bad("Unknown estate");
  const sealed = openSealed(b.sealed, { customer: account.customer.id, estate: estate.key }, nowMs);
  if (sealed === null) return fail(EXPIRED, 403);
  const { result } = sealed;
  if (result.kind !== "message" || result.channel !== "email" || result.to === null) return bad("This is not an email to a contact.");
  const email = { ...result, to: result.to };

  const { subject, body } = b;
  if (typeof subject !== "string") return bad("Invalid subject");
  if (subject.trim() === "" && email.threadId === null) return bad("Add a subject.");
  if (subject.length > MAX_SUBJECT) return bad(`The subject is too long (limit ${MAX_SUBJECT} characters).`);
  if (typeof body !== "string" || body.trim() === "") return bad("The email has no text.");
  if (body.length > MAX_TEXT) return bad(`The email is too long (limit ${MAX_TEXT} characters).`);
  const files: Attachment[] = [];
  if (b.file !== undefined && b.file !== null) {
    const added = readFile(b.file);
    if (!added.ok) return bad(added.error);
    files.push(added.file);
  }
  let approved: Approved | null = null;
  if (b.driveFile !== undefined && b.driveFile !== null) {
    approved = approvedFile(b.driveFile);
    if (approved === null) return bad("Invalid file");
    if (files.length > 0) return bad("Only one file can go along.");
  }

  const gmail = await gmailSetup(account, estate.key);
  if (gmail === null) return fail(NOT_CONNECTED, 409);
  if (approved) {
    // Before the CRM is opened: its connection is not held during a download.
    const file = await fromDrive(request, account, estate.key, approved, nowMs + DRIVE_BY_MS);
    if (file instanceof Response) return file;
    files.push(file);
  }
  let saved: SavedDraft | { error: string; unavailable?: true };
  try {
    const viewer = await account.viewer();
    saved = await account.withDb(estate.key, async (db) => {
      if (!(await todosReady(db))) return { error: NOT_READY };
      const to = await draftAddress(db, sealed, email, viewer, resolveToday(b.today, nowMs));
      if (!to.ok) return { error: to.error };
      const draft = { to: to.address, subject, body, replyTo: email.threadId };
      const left = SAVE_BY_MS - (Date.now() - nowMs);
      // Cut off during the upload, nobody could tell whether the draft was saved.
      if (approved && left < GMAIL_MS) return { error: TOO_LONG, unavailable: true };
      return gmailAsk(gmail, db).saveDraft(draft, files, left);
    });
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(`monsoon: rain draft could not read ${estate.key}`, err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
    return fail(`Could not reach the ${estate.label} CRM`, 502);
  }
  if ("error" in saved) return fail(saved.error, saved.unavailable ? 502 : 409);
  await account.record("gmail", estate.key);
  return NextResponse.json({ link: saved.link, subject: saved.subject });
}
