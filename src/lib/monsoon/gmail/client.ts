import { GMAIL_API_BASE, GMAIL_ENDPOINTS, GMAIL_TOKEN_URL } from "./owner";
import { plainText } from "./mail";

// The only code that talks to Google. Every URL is built by gmailUrl(), which refuses any path
// that is not in GMAIL_ENDPOINTS. Fixed hosts, redirect "error", a timeout on every call, no retries.

export type GmailError = "token_rejected" | "busy" | "not_found" | "failed";

/** Carries a code only: never a response body, token or address. */
export class GmailFailure extends Error {
  readonly code: GmailError;
  constructor(code: GmailError) {
    super(code);
    this.name = "GmailFailure";
    this.code = code;
  }
}

export type GmailHeaderName = "from" | "to" | "cc" | "date" | "subject" | "message-id";
export type GmailMessage = {
  id: string;
  threadId: string;
  headers: Record<GmailHeaderName, string>;
  text: string;
  /** Gmail label ids, e.g. "DRAFT", "SENT", "INBOX". */
  labelIds: string[];
  /** When Gmail received the message, epoch ms; 0 when missing. */
  internalDate: number;
};

const HEADER_NAMES: GmailHeaderName[] = ["from", "to", "cc", "date", "subject", "message-id"];
const DRAFTS = "users/me/drafts";

/** Exported for client.test.ts only; nothing else imports it. */
export function gmailUrl(template: string, params: Record<string, string> = {}, query?: URLSearchParams): string {
  if (!GMAIL_ENDPOINTS.includes(template)) throw new GmailFailure("failed");
  const path = template.replace(/\{(\w+)\}/g, (_, k: string) => {
    if (typeof params[k] !== "string" || !params[k]) throw new GmailFailure("failed");
    return encodeURIComponent(params[k]);
  });
  const qs = query?.toString();
  return `${GMAIL_API_BASE}/${path}${qs ? `?${qs}` : ""}`;
}

function codeForStatus(status: number): GmailError {
  if (status === 401) return "token_rejected";
  if (status === 404) return "not_found";
  if (status === 429 || status >= 500) return "busy";
  return "failed";
}

async function send(url: string, init: RequestInit, timeoutMs: number, fetchFn: typeof fetch): Promise<Response> {
  try {
    return await fetchFn(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new GmailFailure("busy"); // timeout, abort, network
  }
}

async function json(res: Response): Promise<Record<string, unknown>> {
  try {
    const v: unknown = await res.json();
    if (v && typeof v === "object") return v as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new GmailFailure("failed");
}

type CallOpts = { params?: Record<string, string>; query?: URLSearchParams; body?: unknown };

/** Exported for client.test.ts only; nothing else imports it. */
export async function call(
  token: string,
  template: string,
  opts: CallOpts,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<Record<string, unknown>> {
  const url = gmailUrl(template, opts.params, opts.query);
  const post = opts.body !== undefined;
  // Writes exist for exactly one thing: creating a draft. Drafts are never read or listed.
  if (post !== (template === DRAFTS)) throw new GmailFailure("failed");
  const res = await send(
    url,
    {
      method: post ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(post ? { "Content-Type": "application/json" } : {}),
      },
      ...(post ? { body: JSON.stringify(opts.body) } : {}),
    },
    timeoutMs,
    fetchFn,
  );
  if (!res.ok) throw new GmailFailure(codeForStatus(res.status));
  return json(res);
}

export async function refreshAccessToken(
  refreshToken: string,
  client: { id: string; secret: string },
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (!client.id || !client.secret) throw new GmailFailure("failed");
  const res = await send(
    GMAIL_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: client.id,
        client_secret: client.secret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    },
    timeoutMs,
    fetchFn,
  );
  if (!res.ok) {
    let code: unknown;
    try {
      code = ((await res.json()) as { error?: unknown }).error;
    } catch {
      code = undefined;
    }
    if (code === "invalid_grant") throw new GmailFailure("token_rejected");
    throw new GmailFailure(res.status === 429 || res.status >= 500 ? "busy" : "failed");
  }
  const token = (await json(res)).access_token;
  if (typeof token !== "string" || !token) throw new GmailFailure("failed");
  return token;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

export async function getProfile(
  token: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ emailAddress: string; historyId: string }> {
  const r = await call(token, "users/me/profile", {}, timeoutMs, fetchFn);
  const emailAddress = str(r.emailAddress);
  const historyId = str(r.historyId);
  if (!emailAddress || !historyId) throw new GmailFailure("failed");
  return { emailAddress, historyId };
}

export async function listHistory(
  token: string,
  startHistoryId: string,
  pageToken: string | undefined,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ messageIds: string[]; historyId: string; nextPageToken?: string }> {
  const query = new URLSearchParams({ startHistoryId, historyTypes: "messageAdded" });
  if (pageToken) query.set("pageToken", pageToken);
  const r = await call(token, "users/me/history", { query }, timeoutMs, fetchFn);
  const ids = new Set<string>();
  const history = Array.isArray(r.history) ? (r.history as { messagesAdded?: { message?: { id?: unknown } }[] }[]) : [];
  for (const h of history)
    for (const m of h.messagesAdded ?? []) if (typeof m.message?.id === "string") ids.add(m.message.id);
  const nextPageToken = str(r.nextPageToken);
  return { messageIds: [...ids], historyId: str(r.historyId), ...(nextPageToken ? { nextPageToken } : {}) };
}

export async function listMessages(
  token: string,
  q: string,
  pageToken: string | undefined,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ ids: string[]; threadIdsById: Record<string, string>; nextPageToken?: string }> {
  const query = new URLSearchParams({ q, maxResults: "100" });
  if (pageToken) query.set("pageToken", pageToken);
  const r = await call(token, "users/me/messages", { query }, timeoutMs, fetchFn);
  const ids: string[] = [];
  const threadIdsById: Record<string, string> = {};
  for (const m of Array.isArray(r.messages) ? (r.messages as { id?: unknown; threadId?: unknown }[]) : []) {
    if (typeof m.id !== "string") continue;
    ids.push(m.id);
    threadIdsById[m.id] = str(m.threadId);
  }
  const nextPageToken = str(r.nextPageToken);
  return { ids, threadIdsById, ...(nextPageToken ? { nextPageToken } : {}) };
}

function toMessage(raw: Record<string, unknown>, withText: boolean): GmailMessage {
  const payload = (raw.payload ?? {}) as { headers?: { name?: unknown; value?: unknown }[] };
  const headers = Object.fromEntries(HEADER_NAMES.map((n) => [n, ""])) as Record<GmailHeaderName, string>;
  for (const h of payload.headers ?? []) {
    const name = str(h.name).toLowerCase() as GmailHeaderName;
    if (HEADER_NAMES.includes(name) && !headers[name]) headers[name] = str(h.value);
  }
  const labelIds = Array.isArray(raw.labelIds) ? raw.labelIds.filter((l): l is string => typeof l === "string") : [];
  // Gmail sends internalDate as a string of epoch milliseconds.
  const internalDate = Number(str(raw.internalDate) || raw.internalDate);
  return {
    id: str(raw.id),
    threadId: str(raw.threadId),
    headers,
    text: withText ? plainText(raw.payload) : "",
    labelIds,
    internalDate: Number.isFinite(internalDate) && internalDate > 0 ? Math.floor(internalDate) : 0,
  };
}

export async function getMessage(
  token: string,
  id: string,
  format: "metadata" | "full",
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<GmailMessage> {
  const query = new URLSearchParams({ format });
  if (format === "metadata") for (const h of HEADER_NAMES) query.append("metadataHeaders", h);
  const r = await call(token, "users/me/messages/{id}", { params: { id }, query }, timeoutMs, fetchFn);
  return toMessage(r, format === "full");
}

export async function getThread(
  token: string,
  threadId: string,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<GmailMessage[]> {
  const r = await call(
    token,
    "users/me/threads/{id}",
    { params: { id: threadId }, query: new URLSearchParams({ format: "full" }) },
    timeoutMs,
    fetchFn,
  );
  const messages = Array.isArray(r.messages) ? (r.messages as Record<string, unknown>[]) : [];
  return messages.map((m) => toMessage(m, true));
}

export async function createDraft(
  token: string,
  raw: string,
  threadId: string | undefined,
  timeoutMs: number,
  fetchFn: typeof fetch = fetch,
): Promise<{ draftId: string; messageId: string }> {
  const r = await call(
    token,
    DRAFTS,
    { body: { message: { raw, ...(threadId ? { threadId } : {}) } } },
    timeoutMs,
    fetchFn,
  );
  const draftId = str(r.id);
  const messageId = str((r.message as { id?: unknown } | undefined)?.id);
  if (!draftId) throw new GmailFailure("failed");
  return { draftId, messageId };
}

/** The mailbox's own Gmail web view, by address, so a browser signed in to several opens the right one. */
export function mailboxUrl(mailbox: string): string {
  return `https://mail.google.com/mail/u/${encodeURIComponent(mailbox)}/`;
}

export function threadUrl(mailbox: string, threadId: string): string {
  return `${mailboxUrl(mailbox)}#all/${threadId}`;
}

export function draftsUrl(mailbox: string): string {
  return `${mailboxUrl(mailbox)}#drafts`;
}
