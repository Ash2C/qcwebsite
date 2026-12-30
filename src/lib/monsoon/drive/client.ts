// The only code that talks to Google Drive. It makes folders, copies files in and reads them, and
// nothing else (drive-limits.test.ts). One fixed address, redirect "error", a timeout on every call, no retries.
const FILES = "https://www.googleapis.com/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
const FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink";
// Ids go into addresses and the folder query, so nothing but a plain id is accepted.
const ID = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_PAGES = 10;
const RATE_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded", "dailyLimitExceeded"]);

export type DriveError = "token_rejected" | "busy" | "not_found" | "too_large" | "failed";

/** Carries a code only: never a response body, token or file name. */
export class DriveFailure extends Error {
  readonly code: DriveError;
  constructor(code: DriveError) {
    super(code);
    this.name = "DriveFailure";
    this.code = code;
  }
}

export type DriveFile = { id: string; name: string; mimeType: string; size: number; modifiedTime: string; url: string };

type Raw = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function fileUrl(id: string, rest: string): string {
  return `${FILES}/${checked(id)}${rest}`;
}

function checked(id: string): string {
  if (!ID.test(id)) throw new DriveFailure("failed");
  return id;
}

async function codeFor(res: Response): Promise<DriveError> {
  if (res.status === 401) return "token_rejected";
  if (res.status === 404) return "not_found";
  if (res.status === 429) return "busy";
  if (res.status !== 403) return "failed";
  // Google answers 403 both for "too fast" and for "not allowed"; only the reason tells them apart.
  const body = (await res.json().catch(() => null)) as { error?: { errors?: { reason?: unknown }[] } } | null;
  const errors = body?.error?.errors;
  return Array.isArray(errors) && errors.some((e) => RATE_REASONS.has(str(e?.reason))) ? "busy" : "failed";
}

/** A GET, or a POST when there is a body. */
async function call(token: string, url: string, body: Raw | null, timeoutMs: number, fetchFn: typeof fetch): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new DriveFailure("failed"); // timeout, network, a refused redirect
  }
  if (!res.ok) throw new DriveFailure(await codeFor(res));
  return res;
}

async function json(answer: Promise<Response>): Promise<Raw> {
  const res = await answer;
  const v: unknown = await res.json().catch(() => null);
  if (typeof v !== "object" || v === null) throw new DriveFailure("failed");
  return v as Raw;
}

function toFile(raw: Raw): DriveFile {
  const id = str(raw.id);
  if (!id) throw new DriveFailure("failed");
  return {
    id,
    name: str(raw.name),
    mimeType: str(raw.mimeType),
    size: Number(raw.size) || 0, // Drive sends the size as a string
    modifiedTime: str(raw.modifiedTime),
    url: str(raw.webViewLink),
  };
}

/** Creates a folder, at the top of the Drive when there is no parent. Returns its id. */
export async function createFolder(
  token: string,
  name: string,
  parentId: string | null,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const body = { name, mimeType: FOLDER, ...(parentId === null ? {} : { parents: [checked(parentId)] }) };
  const id = str((await json(call(token, `${FILES}?fields=id`, body, timeoutMs, fetchFn))).id);
  if (!id) throw new DriveFailure("failed");
  return id;
}

/** True for a folder Monsoon can see that is not in the bin. */
export async function folderExists(token: string, id: string, timeoutMs: number, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await json(call(token, fileUrl(id, "?fields=mimeType,trashed"), null, timeoutMs, fetchFn));
    return r.mimeType === FOLDER && r.trashed !== true;
  } catch (err) {
    if (err instanceof DriveFailure && err.code === "not_found") return false;
    throw err;
  }
}

/** One item with the folder it is in, also from the bin; null when Monsoon cannot see it. */
export async function readItem(
  token: string,
  id: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ file: DriveFile; parents: string[]; trashed: boolean } | null> {
  try {
    const r = await json(call(token, fileUrl(id, `?fields=${FIELDS},parents,trashed`), null, timeoutMs, fetchFn));
    return { file: toFile(r), parents: Array.isArray(r.parents) ? r.parents.map(str) : [], trashed: r.trashed === true };
  } catch (err) {
    if (err instanceof DriveFailure && err.code === "not_found") return null;
    throw err;
  }
}

/** What Monsoon can see directly in a folder, bin excluded: the first ten pages (up to 10,000 items), and whether there are `more`. One timeout for all pages. */
export async function listFolder(
  token: string,
  folderId: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ files: DriveFile[]; folders: { id: string; name: string }[]; more: boolean }> {
  const query = new URLSearchParams({
    q: `'${checked(folderId)}' in parents and trashed = false`,
    fields: `nextPageToken,files(${FIELDS})`,
    pageSize: "1000",
  });
  const files: DriveFile[] = [];
  const folders: { id: string; name: string }[] = [];
  const deadline = Date.now() + timeoutMs;
  for (let page = 1; ; page++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new DriveFailure("failed");
    const r = await json(call(token, `${FILES}?${query}`, null, left, fetchFn));
    for (const raw of Array.isArray(r.files) ? (r.files as Raw[]) : []) {
      const file = toFile(raw);
      if (file.mimeType === FOLDER) folders.push({ id: file.id, name: file.name });
      else files.push(file);
    }
    const next = str(r.nextPageToken);
    if (!next || page === MAX_PAGES) return { files, folders, more: !!next };
    query.set("pageToken", next);
  }
}

/** Copies a file into a folder under its own name. The original is only read. The timeout is per call (two). */
export async function copyInto(
  token: string,
  fileId: string,
  folderId: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<DriveFile> {
  const parents = [checked(folderId)];
  // Google does not document what an unnamed copy is called, so the name is given.
  const name = str((await json(call(token, fileUrl(fileId, "?fields=name"), null, timeoutMs, fetchFn))).name);
  if (!name) throw new DriveFailure("failed");
  return toFile(await json(call(token, fileUrl(fileId, `/copy?fields=${FIELDS}`), { name, parents }, timeoutMs, fetchFn)));
}

/** The file's bytes. Stops reading, with "too_large", as soon as there are more than `maxBytes`. */
export async function downloadFile(
  token: string,
  fileId: string,
  maxBytes: number,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<Buffer> {
  const res = await call(token, fileUrl(fileId, "?alt=media"), null, timeoutMs, fetchFn);
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = Number(res.headers.get("content-length")) || 0;
  try {
    if (size > maxBytes) throw new DriveFailure("too_large");
    size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(parts);
      size += value.byteLength;
      if (size > maxBytes) throw new DriveFailure("too_large");
      parts.push(value);
    }
  } catch (err) {
    void reader.cancel().catch(() => undefined);
    throw err instanceof DriveFailure ? err : new DriveFailure("failed"); // timeout or a lost connection
  }
}
