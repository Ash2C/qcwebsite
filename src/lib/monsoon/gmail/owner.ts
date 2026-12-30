// The one owner of the Gmail feature. These are literals on purpose: nothing from a request,
// a header or a database row may choose whose mailbox is read or where a draft is saved.
export const GMAIL_CUSTOMER = "quantcloud";
export const GMAIL_OWNER_KEY = "VF";

// One mailbox per pipeline: mail from one mailbox must never reach another pipeline.
export type GmailMailbox = { pipelineKey: string; address: string; internalDomains: readonly string[] };
export const GMAIL_MAILBOXES: readonly GmailMailbox[] = [
  { pipelineKey: "zeroone", address: "vincent@01.co", internalDomains: ["01.co"] },
  { pipelineKey: "traxo", address: "vincent@traxocapital.com", internalDomains: ["traxocapital.com"] },
];

/** The mailbox for a pipeline key. Exact match, no case folding. */
export function mailboxFor(pipelineKey: string): GmailMailbox | undefined {
  return GMAIL_MAILBOXES.find((m) => m.pipelineKey === pipelineKey);
}

// Read mail, and save drafts. Nothing else is ever requested.
export const GMAIL_SCOPES: readonly string[] = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
];

export const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1";
export const GMAIL_TOKEN_URL = "https://oauth2.googleapis.com/token";

// Every Gmail path the client may call, relative to GMAIL_API_BASE. The client builds its URLs
// from these only; no-send.test.ts checks that no other path appears in client.ts.
export const GMAIL_ENDPOINTS: readonly string[] = [
  "users/me/profile",
  "users/me/history",
  "users/me/messages",
  "users/me/messages/{id}",
  "users/me/threads/{id}",
  "users/me/drafts",
];

// The one upload address: for creating a draft that has a file. Not in the list above on purpose, as
// only uploadDraft in client.ts may use it (client.test.ts checks).
export const GMAIL_DRAFT_UPLOAD_URL = "https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart";

/**
 * The OAuth client for a mailbox. Each mailbox has its own (a Workspace-internal client cannot
 * sign in users of another Workspace). Env GMAIL_OAUTH_CLIENT_ID_<PIPELINEKEY> and
 * GMAIL_OAUTH_CLIENT_SECRET_<PIPELINEKEY>; null when either is missing.
 */
export function oauthClientFor(
  mailbox: GmailMailbox,
  env: Record<string, string | undefined> = process.env,
): { id: string; secret: string } | null {
  const suffix = mailbox.pipelineKey.toUpperCase();
  const id = env[`GMAIL_OAUTH_CLIENT_ID_${suffix}`];
  const secret = env[`GMAIL_OAUTH_CLIENT_SECRET_${suffix}`];
  return id && secret ? { id, secret } : null;
}

/** True only for the quantcloud customer's VF person. Exact match, no case folding. */
export function isGmailOwner(a: { customer: { code: string }; person: { ownerKey: string } }): boolean {
  return a.customer.code === GMAIL_CUSTOMER && a.person.ownerKey === GMAIL_OWNER_KEY;
}
