// What an approved message needs before it leaves Monsoon: who it goes to, by the CRM as it is now, and
// for a Gmail draft the file the user added. Reads only.
import type { ClientBase } from "pg";
import { readOnly } from "../ask/queries";
import type { Attachment } from "../gmail/mail";
import { plainEmail } from "../reach";
import { readSubject, type SubjectRead } from "../research-subject";
import type { Viewer } from "../todos";
import { changedSince, readCurrent } from "./prepare";
import { BAD_TYPE, fileEnding, MAX_FILE_NAME, MAX_UPLOAD, type FileEnding, type RainResult, type Reach, type Sealed } from "./types";
import { linksTo } from "./work";

type Failed = { ok: false; error: string };
const no = (error: string): Failed => ({ ok: false, error });

/** A message to someone. */
export type Addressed = Extract<RainResult, { kind: "message" }> & { to: { personId: string; name: string } };

/**
 * The person the sealed message is to, as on file now: the to-do's own recipient, or the one a search
 * found, whose id the seal vouches for. Refused when the to-do or the contact changed since.
 */
async function recipientNow(db: ClientBase, sealed: Sealed, message: Addressed, viewer: Viewer, today: string): Promise<{ ok: true; person: Extract<SubjectRead, { ok: true }> } | Failed> {
  const current = await readCurrent(db, sealed, viewer, today);
  if (!current.ok) return no(current.stale);
  if (current.moved) return no(current.moved.stale);
  const { personId, name } = message.to;
  const person = message.found ? await readSubject(db, { personId }) : current.person;
  return person?.ok && person.person.id === personId ? { ok: true, person } : no(changedSince(name).stale);
}

/** The links that reach the message's person now, for the browser to open. */
export function currentReach(db: ClientBase, sealed: Sealed, message: Addressed, viewer: Viewer, today: string): Promise<{ ok: true; reach: Omit<Reach, "gmail"> } | Failed> {
  return readOnly(db, async () => {
    const to = await recipientNow(db, sealed, message, viewer, today);
    return to.ok ? { ok: true, reach: linksTo(to.person.subject) } : to;
  });
}

/** The address on file now for the person the sealed email is to. */
export function draftAddress(db: ClientBase, sealed: Sealed, email: Addressed, viewer: Viewer, today: string): Promise<{ ok: true; address: string } | Failed> {
  return readOnly(db, async () => {
    const to = await recipientNow(db, sealed, email, viewer, today);
    if (!to.ok) return to;
    const { person } = to;
    const onFile = person.subject.email?.trim();
    if (!onFile) return no(`No email on file for ${person.person.name}.`);
    const address = plainEmail(onFile);
    return address === null ? no(`The email on file for ${person.person.name} is not one plain address. Correct it in the CRM.`) : { ok: true, address };
  });
}

const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // .doc, .ppt, .xls
const ZIP = [0x50, 0x4b, 0x03, 0x04]; // .docx, .pptx, .xlsx
const JPEG = { type: "image/jpeg", start: [0xff, 0xd8, 0xff] };
const OFFICE = "application/vnd.openxmlformats-officedocument";
/** The type of each file that can go along, with the bytes it starts with. */
const TYPES: Record<FileEnding, { type: string; start: number[] }> = {
  pdf: { type: "application/pdf", start: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // %PDF-
  ppt: { type: "application/vnd.ms-powerpoint", start: OLE },
  pptx: { type: `${OFFICE}.presentationml.presentation`, start: ZIP },
  doc: { type: "application/msword", start: OLE },
  docx: { type: `${OFFICE}.wordprocessingml.document`, start: ZIP },
  xls: { type: "application/vnd.ms-excel", start: OLE },
  xlsx: { type: `${OFFICE}.spreadsheetml.sheet`, start: ZIP },
  png: { type: "image/png", start: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  jpg: JPEG,
  jpeg: JPEG,
};

const BAD_FILE = "Could not read the file. Choose it again.";
const NOT_WHAT_IT_SAYS = "This file is not what its name says. Choose another file.";
export const TOO_BIG = "Files can be up to 3 MB.";

/** A file from the browser or from Drive. The type is ours, by the ending of its name; its first bytes must agree. */
export function checkFile(given: string, data: Buffer): { ok: true; file: Attachment } | Failed {
  const name = given.trim();
  if (name.length > MAX_FILE_NAME) return no(`The file name is too long (limit ${MAX_FILE_NAME} characters).`);
  const ending = fileEnding(name);
  if (ending === null) return no(BAD_TYPE);
  const known = TYPES[ending];
  if (!known.start.every((byte, i) => data[i] === byte)) return no(NOT_WHAT_IT_SAYS);
  return { ok: true, file: { name, type: known.type, data } };
}

/** The file the user added, checked by the ending of its name and its first bytes. The type a browser states is not used. */
export function readFile(value: unknown): { ok: true; file: Attachment } | Failed {
  if (typeof value !== "object" || value === null) return no(BAD_FILE);
  const { name: given, base64 } = value as Record<string, unknown>;
  if (typeof given !== "string" || typeof base64 !== "string") return no(BAD_FILE);
  const data = Buffer.from(base64, "base64");
  // Node skips what is not base64: only a text that comes out the same again was valid.
  if (data.toString("base64") !== base64) return no(BAD_FILE);
  if (data.length > MAX_UPLOAD) return no(TOO_BIG);
  return checkFile(given, data);
}
