// The shapes of "Make it Rain", shared by the server and the browser: only type imports here.
import type { DetailChange, Priority, Proposal, SignedProposal } from "../ask/proposal";

export const MAX_PLAN = 100, MAX_DIRECTION = 1000, MAX_CHANGES = 4, MAX_PER_PRESS = 40, AT_ONCE = 3, PLAN_BATCH = 25;
export const MAX_UPLOAD = 3 * 1024 * 1024;
/** A file from Google Drive goes straight from there to Gmail, so it can be larger. */
export const MAX_DRIVE_FILE = 10 * 1024 * 1024;
export const MAX_FILE_NAME = 200, MAX_LINK = 500;
/** Files picked from Google Drive at a time. */
export const MAX_PICKED = 10;

/** The files that can go along with a message, by the ending of their name. */
export const FILE_ENDINGS = ["pdf", "ppt", "pptx", "doc", "docx", "xls", "xlsx", "png", "jpg", "jpeg"] as const;
export type FileEnding = (typeof FILE_ENDINGS)[number];
export const BAD_TYPE = "Only PDF, PowerPoint, Word, Excel, PNG and JPEG files can be added.";
/** The ending of a file's name, or null when such a file cannot be added. */
export function fileEnding(name: string): FileEnding | null {
  const ending = /\.([a-z]+)$/i.exec(name.trim())?.[1].toLowerCase();
  return FILE_ENDINGS.find((known) => known === ending) ?? null;
}
/** A working copy, such as "deck.bak.pdf": never offered to send. */
export const isBackupName = (name: string) => /\.bak\./i.test(name);

export type RainKind = "message" | "change" | "triage" | "research" | "call" | "waiting" | "user_only";
export type RainChannel = "email" | "whatsapp" | "linkedin";
/** `fileId`: the file in Ready to send that Monsoon suggests for it. */
export type RainPlan = { todoId: string; kind: RainKind; plan: string; needsFile: boolean; fileId?: string };

/** Which to-dos one instruction covers, with the direction for each; `say` is shown on screen. */
export type RainDirection = { matches: { todoId: string; direction: string }[]; say: string };
export const NO_MATCH = "I could not tell which To Dos you mean.";

export type ResearchProposal = Extract<Proposal, { kind: "apply_research" }>;

export type PlannedChange =
  | { kind: "add_note"; text: string }
  | { kind: "move_stage"; from: string; to: string }
  | { kind: "set_role"; from: string; to: string }
  | { kind: "set_priority"; from: Priority | null; to: Priority | null }
  | { kind: "update_details"; changes: DetailChange[] }
  | { kind: "add_todo"; title: string; dueDate: string | null }
  | { kind: "move_todo"; from: string | null; to: string | null }
  | { kind: "complete_todo"; outcome: string | null }
  | { kind: "drop_todo" }
  | { kind: "save_research"; proposal: ResearchProposal; summary: string };

export type RainResult =
  | { kind: "message"; method: string; channel: RainChannel | null; subject: string | null; body: string;
      to: { personId: string; name: string } | null; found: boolean; threadId: string | null; note: string | null;
      later?: { title: string; dueDate: string } } // the To Do for what the direction puts on a later day
  | { kind: "changes"; method: string; changes: PlannedChange[]; finding: string | null; sources: string[] }
  | { kind: "points"; method: string; points: string[] }
  | { kind: "cannot"; method: string; changes: PlannedChange[] }; // changes: at most one move_todo

/** The person's company, and the contact they are in the pipeline by: their own, else the company's. */
export type PersonPlace = { orgId: string | null; memberId: string | null };

/**
 * A result the server has signed, so the browser can hold it and hand it back unaltered. `personId` is
 * the to-do's own recipient when it was made and `personPlace` where they stood; null when the to-do had none.
 */
export type Sealed = { customer: string; estate: string; todoId: string; title: string; memberId: string | null;
  personId: string | null; personPlace: PersonPlace | null; result: RainResult; expires: number; seal: string };

/** A result's changes signed for `act`, to be sent in this order; or why none of them can be applied any more. */
export type PreparedChanges = { ok: true; changes: { signed: SignedProposal; label: string }[] } | { ok: false; stale: string };

/** How a message's person can be reached now; or why the result no longer holds. */
export type ReachNow = { ok: true; reach: Omit<Reach, "gmail"> } | { ok: false; stale: string };

/** For the browser's buttons and links, read from the CRM. `gmail`: Gmail is connected for it; `email`: an address is on file. */
export type Reach = { gmail: boolean; email: boolean; whatsapp: string | null; linkedin: string | null; mailto: string | null };
