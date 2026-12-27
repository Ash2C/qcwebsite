// Where a chat app sends the person to ask for access. An unknown app or address gets a plain 400
// and is never redirected to; any other fault goes back to the app. A good request is held in a
// signed cookie and the person moves on to the consent page. That last answer is a 200 page, not a
// 302: the session cookie is SameSite strict and the person arrives here from another site.
import { NextResponse } from "next/server";
import { RESOURCE, connectorOn } from "@/lib/monsoon/connector/config";
import { setPendingCookie, signPending } from "@/lib/monsoon/connector/oauth";
import { backToApp } from "@/lib/monsoon/connector/redirect";
import { findClient } from "@/lib/monsoon/connector/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The limits keep the pending cookie under the browser's 4 KB.
const MAX_FIELD = 500;
const MAX_STATE = 1000;
const PRINTABLE = /^[\x20-\x7e]*$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function plain(error: string, status: number): Response {
  return new Response(error, { status, headers: { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
}

function consentPage(): NextResponse {
  const href = "/monsoon/connect";
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">` +
    `<meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${href}">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Monsoon</title></head>` +
    `<body><p><a href="${href}">Continue to Monsoon</a></p></body></html>`;
  return new NextResponse(html, { status: 200, headers: { ...HEADERS, "Content-Type": "text/html; charset=utf-8" } });
}

export async function GET(request: Request) {
  if (!connectorOn()) return new Response(null, { status: 404 });

  const query = new URL(request.url).searchParams;
  const clientId = query.get("client_id") ?? "";
  const redirectUri = query.get("redirect_uri") ?? "";
  if (clientId.length > MAX_FIELD || redirectUri.length > MAX_FIELD) return plain("invalid_request", 400);

  let client: Awaited<ReturnType<typeof findClient>>;
  try {
    client = await findClient(clientId);
  } catch (err) {
    console.error(`monsoon: connector authorize failed (${err instanceof Error ? err.name : "Error"})`);
    return plain("server_error", 500);
  }
  if (!client || !client.redirectUris.includes(redirectUri)) return plain("invalid_request", 400);

  const state = query.get("state");
  const challenge = query.get("code_challenge") ?? "";
  const resource = query.get("resource");
  const sound =
    query.get("response_type") === "code" &&
    query.get("code_challenge_method") === "S256" &&
    CHALLENGE.test(challenge) &&
    (resource === null || resource === RESOURCE()) &&
    (state === null || (state.length <= MAX_STATE && PRINTABLE.test(state)));
  if (!sound) {
    const location = backToApp(redirectUri, { error: "invalid_request" }, state);
    return new Response(null, { status: 302, headers: { ...HEADERS, Location: location } });
  }

  const response = consentPage();
  setPendingCookie(response, signPending({ clientId: client.id, redirectUri, state, challenge }));
  return response;
}
