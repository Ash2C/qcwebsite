// The one owner of the Gmail feature. These are literals on purpose: nothing from a request,
// a header or a database row may choose whose mailbox is read or where a draft is saved.
export const GMAIL_CUSTOMER = "quantcloud";
export const GMAIL_OWNER_KEY = "VF";
export const GMAIL_MAILBOX = "vincent@01.co";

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

/** True only for the quantcloud customer's VF person. Exact match, no case folding. */
export function isGmailOwner(a: { customer: { code: string }; person: { ownerKey: string } }): boolean {
  return a.customer.code === GMAIL_CUSTOMER && a.person.ownerKey === GMAIL_OWNER_KEY;
}
