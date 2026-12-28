// Dynamic client registration (RFC 7591): a chat app names itself and the addresses it may be
// sent back to. Open to anyone, so the redirect list is the guard, and registrations are limited per address and in total.
import { hashAddress } from "@/lib/monsoon/accounts/crypto";
import { beginAttempt, failuresSince, settleAttempt, withAccountsDb } from "@/lib/monsoon/accounts/store";
import { readJson } from "@/lib/monsoon/body";
import { connectorOn, redirectAllowed } from "@/lib/monsoon/connector/config";
import { oauthError } from "@/lib/monsoon/connector/oauth";
import { registerClient } from "@/lib/monsoon/connector/store";
import { networkAddress } from "@/lib/monsoon/session-cookie";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 10_000;
const MAX_NAME = 100;
const MAX_REDIRECTS = 5;
const MAX_URI = 500;
const PER_HOUR = 20;
// From all addresses together: a caller with many addresses cannot fill the table.
const PER_HOUR_ALL = 200;
const HOUR_MS = 60 * 60 * 1000;
// Counted in sign_in_attempts under a code no company can have (a company code has no colon).
const ATTEMPT_CODE = "connector:register";

function allowedRedirects(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_REDIRECTS &&
    value.every((uri) => typeof uri === "string" && uri.length <= MAX_URI && redirectAllowed(uri))
  );
}

/**
 * The name is shown to the person at consent: no control characters (Postgres also refuses NUL) and
 * no invisible format characters (bidi overrides, zero-width), which could disguise it.
 */
function clientName(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f\p{Cf}]/gu, "").trim() : "";
  return name.slice(0, MAX_NAME) || "Chat app";
}

/** Recorded first and then counted, so parallel registrations cannot all slip under the limit. */
async function underLimit(addressHash: string): Promise<boolean> {
  return withAccountsDb(async (db) => {
    const id = await beginAttempt(db, { code: ATTEMPT_CODE, addressHash });
    const recent = await failuresSince(db, ATTEMPT_CODE, addressHash, Date.now() - HOUR_MS);
    if (recent.pair <= PER_HOUR && recent.code <= PER_HOUR_ALL) return true;
    // A refusal is kept as a record but not counted.
    await settleAttempt(db, id, null);
    return false;
  });
}

export async function POST(request: Request) {
  if (!connectorOn()) return new Response(null, { status: 404 });

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return oauthError("invalid_client_metadata", read.response.status);
  const body = typeof read.body === "object" && read.body !== null ? (read.body as Record<string, unknown>) : {};
  const redirectUris = body.redirect_uris;
  if (!allowedRedirects(redirectUris)) return oauthError("invalid_redirect_uri");
  const name = clientName(body.client_name);

  try {
    if (!(await underLimit(hashAddress(networkAddress(request))))) return oauthError("too_many_requests", 429);
    const { id } = await registerClient(name, redirectUris);
    return Response.json(
      {
        client_id: id,
        client_name: name,
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    console.error(`monsoon: connector register failed (${err instanceof Error ? err.name : "Error"})`);
    return oauthError("server_error", 500);
  }
}
