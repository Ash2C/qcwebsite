// The token endpoint: a chat app trades a code, or its refresh token, for new tokens. Public
// clients only, so PKCE and the client id and redirect the grant began with are the checks.
import { readText } from "@/lib/monsoon/body";
import { ACCESS_SECONDS, connectorOn } from "@/lib/monsoon/connector/config";
import { hashSecret, newSecret, oauthError, pkceMatches } from "@/lib/monsoon/connector/oauth";
import { grantForAccess, redeemCode, revokeGrant, rotate } from "@/lib/monsoon/connector/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 10_000;
const MAX_FIELD = 1000;
const FORM = "application/x-www-form-urlencoded";

function mint() {
  const access = newSecret();
  const refresh = newSecret();
  return { access, refresh, hashes: { accessHash: hashSecret(access), refreshHash: hashSecret(refresh) } };
}

function issued(tokens: { access: string; refresh: string }): Response {
  return Response.json(
    { access_token: tokens.access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: tokens.refresh },
    { headers: { "Cache-Control": "no-store" } },
  );
}

// The store sets the new tokens before the request can be compared with the grant. They were never
// sent to anyone, but the grant must not stay connected.
async function refuseAndRevoke(accessHash: string): Promise<Response> {
  const grant = await grantForAccess(accessHash);
  if (grant) await revokeGrant(grant.id, grant.personId);
  return oauthError("invalid_grant");
}

async function exchangeCode(form: URLSearchParams): Promise<Response> {
  const code = form.get("code");
  const verifier = form.get("code_verifier");
  const clientId = form.get("client_id");
  const redirectUri = form.get("redirect_uri");
  if (!code || !verifier || !clientId || !redirectUri) return oauthError("invalid_request");

  const tokens = mint();
  const redeemed = await redeemCode(hashSecret(code), tokens.hashes);
  if (!redeemed) return oauthError("invalid_grant");
  const matches =
    redeemed.clientId === clientId &&
    redeemed.redirectUri === redirectUri &&
    pkceMatches(verifier, redeemed.challenge);
  return matches ? issued(tokens) : refuseAndRevoke(tokens.hashes.accessHash);
}

async function refreshTokens(form: URLSearchParams): Promise<Response> {
  const refreshToken = form.get("refresh_token");
  const clientId = form.get("client_id");
  if (!refreshToken || !clientId) return oauthError("invalid_request");

  const tokens = mint();
  const moved = await rotate(hashSecret(refreshToken), tokens.hashes);
  if (moved === null || moved === "reused") return oauthError("invalid_grant");
  return moved.clientId === clientId ? issued(tokens) : refuseAndRevoke(tokens.hashes.accessHash);
}

export async function POST(request: Request) {
  if (!connectorOn()) return new Response(null, { status: 404 });

  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== FORM) return oauthError("invalid_request");
  const read = await readText(request, MAX_BODY);
  if (!read.ok) return oauthError("invalid_request", read.response.status);
  const form = new URLSearchParams(read.text);
  if ([...form.values()].some((value) => value.length > MAX_FIELD)) return oauthError("invalid_request");

  const grantType = form.get("grant_type");
  if (!grantType) return oauthError("invalid_request");
  try {
    if (grantType === "authorization_code") return await exchangeCode(form);
    if (grantType === "refresh_token") return await refreshTokens(form);
    return oauthError("unsupported_grant_type");
  } catch (err) {
    console.error(`monsoon: connector token failed (${err instanceof Error ? err.name : "Error"})`);
    return oauthError("server_error", 500);
  }
}
