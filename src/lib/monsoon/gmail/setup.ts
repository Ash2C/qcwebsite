// The Gmail connection of the pipeline a request is open on, for the Gmail owner only. Shared by Ask
// and "Make it Rain".
import type { Client } from "pg";
import type { Account } from "../accounts/account";
import { withAccountsDb } from "../accounts/store";
import { contactEmails, makeGmailAsk, type GmailAsk } from "./ask-tools";
import { createDraft, getMessage, getThread, listMessages, refreshAccessToken, uploadDraft } from "./client";
import { findOwner, loadLink, type GmailLink } from "./link";
import { isGmailOwner, mailboxFor, oauthClientFor, type GmailMailbox } from "./owner";

// Finding the owner's Gmail link must not eat the time the answer needs either.
const GMAIL_SETUP_MS = 3000;

export type GmailSetup = { link: GmailLink; mailbox: GmailMailbox; oauth: { id: string; secret: string } };

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "timeout" })), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The Gmail link for the pipeline Ask is open on, only for the Gmail owner, or null. Silent on
 * every failure: Ask then simply has no email tools. Logs an error code only.
 */
export async function gmailSetup(account: Account, pipelineKey: string): Promise<GmailSetup | null> {
  if (!isGmailOwner(account)) return null;
  const mailbox = mailboxFor(pipelineKey);
  const oauth = mailbox ? oauthClientFor(mailbox) : null;
  if (!mailbox || !oauth) return null;
  try {
    const link = await within(
      withAccountsDb(async (db) => {
        const owner = await findOwner(db);
        // The signed-in person must be that owner, not just look like them.
        if (!owner || owner.customerId !== account.customer.id || owner.personId !== account.person.id) return null;
        return loadLink(db, owner, pipelineKey);
      }),
      GMAIL_SETUP_MS,
    );
    return link && link.pipelineKey === pipelineKey && link.mailbox === mailbox.address ? { link, mailbox, oauth } : null;
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    console.error("monsoon: ask gmail setup failed", typeof code === "string" && code.length <= 20 ? code : "error");
    return null;
  }
}

/** Ask's email tools for this request: one token refresh and one contact list, both on first use. */
export function gmailAsk(setup: GmailSetup, db: Client): GmailAsk {
  let token: Promise<string> | undefined;
  let allowed: Promise<Set<string>> | undefined;
  return makeGmailAsk({
    token: (timeoutMs) => (token ??= refreshAccessToken(setup.link.refreshToken, setup.oauth, timeoutMs)),
    allowed: () => (allowed ??= contactEmails(db, 5_000)),
    gmail: { listMessages, getMessage, getThread, createDraft, uploadDraft },
    mailbox: setup.mailbox,
  });
}
