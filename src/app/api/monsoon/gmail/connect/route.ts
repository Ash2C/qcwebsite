// One-time Gmail connect. The admin tool runs the consent on the operator's machine and posts the refresh
// token here with a 'gmail' setup link; this route checks the signed-in address, encrypts and stores the token.
// Tokens are never logged or returned: log lines carry the error class name only.
import { accountsConfigured } from "@/lib/monsoon/auth";
import { hashToken } from "@/lib/monsoon/accounts/crypto";
import { SETUP_EXPIRED, SETUP_MAX_ATTEMPTS, SETUP_TOKEN } from "@/lib/monsoon/accounts/setup-link";
import { withAccountsDb } from "@/lib/monsoon/accounts/store";
import { readJson } from "@/lib/monsoon/body";
import { getProfile, GmailFailure, refreshAccessToken } from "@/lib/monsoon/gmail/client";
import { findOwner, saveToken } from "@/lib/monsoon/gmail/link";
import { GMAIL_CUSTOMER, mailboxFor, oauthClientFor } from "@/lib/monsoon/gmail/owner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 4096;
const GOOGLE_TIMEOUT_MS = 15_000;
const KEY_RE = /^[a-z0-9-]{2,32}$/;

function reply(body: Record<string, unknown>, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
const invalid = () => reply({ error: "Invalid request" }, 400);
const expired = () => reply({ error: SETUP_EXPIRED }, 410);

function logError(where: string, err: unknown): void {
  const code = (err as { code?: unknown })?.code;
  console.error(`monsoon: gmail connect ${where} failed`, err instanceof Error ? err.name : "error", typeof code === "string" ? code.slice(0, 16) : "");
}

type Claimed = { id: string; customerId: string } | "expired" | "too_many";

/** Counts this attempt first, in its own statement, so failed checks still use one up. */
async function claimAttempt(tokenHash: string): Promise<Claimed> {
  return withAccountsDb(async (db) => {
    const r = await db.query(
      `UPDATE setup_links l SET attempts = attempts + 1
        WHERE l.token_hash = $1 AND l.purpose = 'gmail' AND l.used_at IS NULL AND l.expires_at > now() AND l.attempts < $2
          AND l.customer_id = (SELECT id FROM customers WHERE code = $3)
        RETURNING l.id, l.customer_id`,
      [tokenHash, SETUP_MAX_ATTEMPTS, GMAIL_CUSTOMER],
    );
    if (r.rowCount === 1) return { id: r.rows[0].id, customerId: r.rows[0].customer_id };
    const spent = await db.query(
      "SELECT 1 FROM setup_links WHERE token_hash = $1 AND purpose = 'gmail' AND used_at IS NULL AND expires_at > now() AND attempts >= $2",
      [tokenHash, SETUP_MAX_ATTEMPTS],
    );
    return spent.rowCount ? "too_many" : "expired";
  });
}

/** One transaction: the link is consumed first, so two racing submissions cannot both store. */
async function store(link: { id: string; customerId: string }, pipelineKey: string, refreshToken: string): Promise<"ok" | "used" | "no_owner"> {
  return withAccountsDb(async (db) => {
    await db.query("BEGIN");
    try {
      const owner = await findOwner(db);
      if (!owner || owner.customerId !== link.customerId) {
        await db.query("ROLLBACK");
        return "no_owner";
      }
      const used = await db.query(
        "UPDATE setup_links SET used_at = now() WHERE id = $1 AND used_at IS NULL AND expires_at > now() RETURNING id",
        [link.id],
      );
      if (used.rowCount !== 1) {
        await db.query("ROLLBACK");
        return "used";
      }
      await saveToken(db, owner, pipelineKey, refreshToken);
      await db.query("INSERT INTO activity (customer_id, person_id, pipeline_key, action) VALUES ($1, $2, $3, 'gmail')", [
        link.customerId,
        owner.personId,
        pipelineKey,
      ]);
      await db.query("COMMIT");
      return "ok";
    } catch (err) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw err;
    }
  });
}

export async function POST(request: Request): Promise<Response> {
  if (!accountsConfigured()) return reply({ error: "Monsoon is not configured" }, 500);

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return invalid();
  const b = read.body as Record<string, unknown> | null;
  if (typeof b !== "object" || b === null || Array.isArray(b)) return invalid();
  const { token, pipelineKey, refreshToken } = b;
  if (typeof token !== "string" || typeof pipelineKey !== "string" || typeof refreshToken !== "string") return invalid();
  if (!KEY_RE.test(pipelineKey) || refreshToken.trim() === "") return invalid();
  // Not a token Monsoon could have issued: no database lookup.
  if (!SETUP_TOKEN.test(token)) return expired();

  let link: Claimed;
  try {
    link = await claimAttempt(hashToken(token));
  } catch (err) {
    logError("lookup", err);
    return reply({ error: "Could not reach the accounts database" }, 502);
  }
  if (link === "expired") return expired();
  if (link === "too_many") return reply({ error: "Too many attempts. Ask for a new setup link." }, 429);

  const mailbox = mailboxFor(pipelineKey);
  if (!mailbox) return reply({ error: `No mailbox is configured for ${pipelineKey}.`, failure: "gmail_no_mailbox" }, 422);
  const client = oauthClientFor(mailbox);
  if (!client) return reply({ error: `No OAuth client is configured for ${pipelineKey}.`, failure: "gmail_no_client" }, 422);

  let address: string;
  try {
    const access = await refreshAccessToken(refreshToken, client, GOOGLE_TIMEOUT_MS);
    address = (await getProfile(access, GOOGLE_TIMEOUT_MS)).emailAddress;
  } catch (err) {
    logError("google", err);
    const code = err instanceof GmailFailure ? err.code : "failed";
    if (code === "busy") return reply({ error: "Google is busy. Try again shortly.", failure: "gmail_busy" }, 503);
    if (code === "token_rejected") return reply({ error: "Google rejected the token.", failure: "gmail_token_rejected" }, 422);
    return reply({ error: "Could not check the Google account.", failure: "gmail_failed" }, 502);
  }
  if (address !== mailbox.address) {
    return reply({ error: "Signed in as another account.", failure: "gmail_wrong_account" }, 422);
  }

  let saved: Awaited<ReturnType<typeof store>>;
  try {
    saved = await store(link, pipelineKey, refreshToken);
  } catch (err) {
    logError("store", err);
    return reply({ error: "Could not reach the accounts database" }, 502);
  }
  if (saved === "used") return expired();
  if (saved === "no_owner") return reply({ error: "The Gmail owner is not set up.", failure: "gmail_no_owner" }, 422);
  return reply({ ok: true, address: mailbox.address }, 200);
}
