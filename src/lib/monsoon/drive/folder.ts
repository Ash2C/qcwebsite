// Monsoon's own folder in the person's Drive: "Monsoon" with "Ready to send" in it. Make it Rain uses
// only what is in "Ready to send", and copies picked files into it.
import { withAccountsDb } from "../accounts/store";
import { fileEnding, isBackupName } from "../rain/types";
import { copyInto, createFolder, DriveFailure, folderExists, listFolder, readItem, type DriveFile } from "./client";
import type { DriveLink } from "./link";

export const MONSOON_FOLDER = "Monsoon";
export const SEND_FOLDER = "Ready to send";
export const MAX_FILES = 200;
const LEVELS = 3; // of folders below Ready to send
const FOLDERS_MS = 10_000; // the link's row is locked that long at most
const COPIES_AT_ONCE = 3;

const GOOGLE_TYPE = /^application\/vnd\.google-apps/; // Docs, Slides, folders, shortcuts

const allowed = (file: DriveFile) => fileEnding(file.name) !== null && !GOOGLE_TYPE.test(file.mimeType);
/** Of a type that can go along with a message, and not a working copy. */
export const sendable = (file: DriveFile) => allowed(file) && !isBackupName(file.name);

/**
 * The ids of the two folders. Stored ids are used while the folders are there; a missing one is looked
 * for by name, as Monsoon may have made it before, and else made. The link's row and the Google account
 * stay locked meanwhile, so two calls at once never make two, also from two CRMs that share one Drive.
 * One deadline for all of it, waiting for the locks included.
 */
export async function ensureFolders(
  token: string,
  link: DriveLink,
  remainingMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ monsoonId: string; sendId: string }> {
  const deadline = Date.now() + Math.min(remainingMs, FOLDERS_MS);
  const left = () => deadline - Date.now();
  // File-only access shows no folders but Monsoon's own.
  const findOrMake = async (name: string, parentId: string | null): Promise<string> => {
    const { folders } = await listFolder(token, parentId ?? "root", left(), fetchFn);
    return folders.find((f) => f.name === name)?.id ?? createFolder(token, name, parentId, left(), fetchFn);
  };
  const where = [link.personId, link.pipelineKey];
  return withAccountsDb(async (db) => {
    const waitAtMost = () => db.query("SELECT set_config('lock_timeout', $1, true)", [`${Math.max(1, left())}ms`]); // this transaction only
    await db.query("BEGIN");
    try {
      await waitAtMost();
      const locked = await db.query(
        `SELECT monsoon_folder_id, send_folder_id FROM drive_link
          WHERE person_id = $1 AND pipeline_key = $2 AND lower(account_email) = lower($3) FOR UPDATE`,
        [...where, link.accountEmail],
      );
      if (locked.rowCount === 0) throw new DriveFailure("failed"); // disconnected, or another Drive by now
      await waitAtMost();
      await db.query("SELECT pg_advisory_xact_lock(hashtext('monsoon drive folders'), hashtext(lower($1)))", [link.accountEmail]);
      const stored = locked.rows[0] as { monsoon_folder_id: string | null; send_folder_id: string | null };
      const [monsoonThere, send] = await Promise.all([
        stored.monsoon_folder_id !== null && folderExists(token, stored.monsoon_folder_id, left(), fetchFn),
        stored.send_folder_id !== null && readItem(token, stored.send_folder_id, left(), fetchFn),
      ]);
      const monsoonId = stored.monsoon_folder_id !== null && monsoonThere ? stored.monsoon_folder_id : await findOrMake(MONSOON_FOLDER, null);
      const sendId = send && !send.trashed && send.parents.includes(monsoonId) ? send.file.id : await findOrMake(SEND_FOLDER, monsoonId);
      if (monsoonId !== stored.monsoon_folder_id || sendId !== stored.send_folder_id) {
        await db.query("UPDATE drive_link SET monsoon_folder_id = $3, send_folder_id = $4 WHERE person_id = $1 AND pipeline_key = $2", [...where, monsoonId, sendId]);
      }
      await db.query("COMMIT");
      return { monsoonId, sendId };
    } catch (err) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  });
}

/** The files that can go along with a message, newest first, from Ready to send and three levels below it. `more`: not all are shown. */
export async function listSendable(
  token: string,
  sendFolderId: string,
  remainingMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ files: DriveFile[]; more: boolean }> {
  const deadline = Date.now() + remainingMs;
  const files: DriveFile[] = [];
  let more = false;
  let level = [sendFolderId];
  for (let depth = 0; depth <= LEVELS && level.length > 0; depth++) {
    const lists = await Promise.all(level.map((id) => listFolder(token, id, deadline - Date.now(), fetchFn)));
    files.push(...lists.flatMap((list) => list.files.filter(sendable)));
    more ||= lists.some((list) => list.more);
    level = lists.flatMap((list) => list.folders.map((f) => f.id));
  }
  files.sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
  return { files: files.slice(0, MAX_FILES), more: more || files.length >= MAX_FILES };
}

/** Whether something with these parents is in Ready to send, at most three levels down. */
async function isInside(token: string, sendFolderId: string, parents: string[], left: () => number, fetchFn: typeof fetch): Promise<boolean> {
  for (let depth = 0; ; depth++) {
    const parent = parents.at(0); // Drive gives an item one parent
    if (parent === sendFolderId) return true;
    if (!parent || depth === LEVELS) return false;
    parents = (await readItem(token, parent, left(), fetchFn))?.parents ?? [];
  }
}

/** The file, if it is one that listSendable would show; null for any other, also when the token can read it. */
export async function fileInFolder(
  token: string,
  sendFolderId: string,
  fileId: string,
  remainingMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<DriveFile | null> {
  const deadline = Date.now() + remainingMs;
  const left = () => deadline - Date.now();
  const item = await readItem(token, fileId, left(), fetchFn);
  if (!item || item.trashed || !sendable(item.file)) return null;
  return (await isInside(token, sendFolderId, item.parents, left, fetchFn)) ? item.file : null;
}

/** What the browser is told about the folder. */
export type SendFolderReply = { state: "off" } | { state: "connect" } | { state: "ready"; files: DriveFile[]; more: boolean };

/** `name` is null when Monsoon cannot see the file. "type": not a type that can be sent; "backup": Ready to send would not show it. */
export type NotCopied = { id: string; name: string | null; reason: "type" | "backup" | "failed" };
/** By name. `already`: was in Ready to send, so not copied again. */
export type Picked = { copied: string[]; already: string[]; failed: NotCopied[] };

/** Copies picked files into Ready to send. One that fails does not stop the others. */
export async function copyPicked(
  token: string,
  sendFolderId: string,
  picked: string[],
  remainingMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<Picked> {
  const deadline = Date.now() + remainingMs;
  const left = () => deadline - Date.now();
  const done: Picked = { copied: [], already: [], failed: [] };
  const one = async (id: string): Promise<() => void> => {
    let name: string | null = null;
    const fail = (reason: NotCopied["reason"]) => () => void done.failed.push({ id, name, reason });
    try {
      const item = await readItem(token, id, left(), fetchFn);
      if (!item || item.trashed) return fail("failed");
      const { file } = item;
      name = file.name;
      if (!allowed(file)) return fail("type");
      if (isBackupName(file.name)) return fail("backup");
      if (await isInside(token, sendFolderId, item.parents, left, fetchFn)) return () => void done.already.push(file.name);
      await copyInto(token, id, sendFolderId, left(), fetchFn);
      return () => void done.copied.push(file.name);
    } catch {
      return fail("failed"); // told by name; Google's reason is not shown
    }
  };
  const ids = [...new Set(picked)];
  for (let i = 0; i < ids.length; i += COPIES_AT_ONCE) {
    for (const note of await Promise.all(ids.slice(i, i + COPIES_AT_ONCE).map(one))) note(); // in the order picked
  }
  return done;
}
