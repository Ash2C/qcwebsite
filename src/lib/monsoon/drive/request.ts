// What the routes that read "Ready to send" share: whose request it is, the connection behind it, and
// the names foreignName compares a file's name with.
import type { ClientBase } from "pg";
import type { Account, PipelineInfo } from "../accounts/account";
import { loadAskContext } from "../accounts/profile";
import { withAccountsDb } from "../accounts/store";
import { readOnly } from "../ask/queries";
import { SESSION_COOKIE, cookieValue, verifySession, type SessionClaims } from "../auth";
import { loadDriveLink, type DriveLink } from "./link";
import { driveAccessToken, driveConfigured } from "./oauth";

const TOKEN_MS = 8_000;
const NAMES_MS = 3_000;

/** Off, without a look at the database, until every setting is there. */
export const driveOn = (): boolean => driveConfigured() && !!process.env.MONSOON_PICKER_KEY;

/** The claims of the session the account was loaded from. */
export function claimsOf(request: Request, account: Account): SessionClaims | null {
  const claims = verifySession(cookieValue(request, SESSION_COOKIE));
  return claims && claims.customerId === account.customer.id && claims.personId === account.person.id ? claims : null;
}

export type OpenDrive = { token: string; fileOnly: boolean; link: DriveLink };

/** A working connection, or why there is none: "connect" without one, or when it has ended. The database checks the session. */
export async function openDrive(who: SessionClaims, pipelineKey: string): Promise<OpenDrive | "connect" | "unauthorized" | "failed"> {
  const { current, link } = await withAccountsDb((db) => loadDriveLink(db, who, pipelineKey));
  if (!current) return "unauthorized";
  if (!link) return "connect";
  const access = await driveAccessToken(link.refreshToken, TOKEN_MS);
  if (!access.ok) return access.reason === "ended" ? "connect" : "failed";
  return { token: access.token, fileOnly: access.fileOnly, link };
}

/** The names of all people and companies in this CRM. */
export async function crmNames(db: ClientBase): Promise<string[]> {
  const r = await readOnly(db, () => db.query<{ name: string }>("SELECT name FROM people UNION SELECT name FROM orgs"), { timeoutMs: NAMES_MS });
  return r.rows.map((row) => row.name).filter(Boolean);
}

/** The user's own name and company, which may stand in the name of any file. Never rejects. */
export async function ownNames(account: Account, estate: PipelineInfo): Promise<string[]> {
  const who = { customerId: account.customer.id, personId: account.person.id };
  const context = await loadAskContext(who, estate.key, { timeoutMs: NAMES_MS }).catch(() => null);
  return [account.person.name, account.customer.name, estate.label, context?.page.work.company ?? ""];
}
