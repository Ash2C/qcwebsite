// The consent page's answer. Allow mints a code for the request held in the pending cookie; deny
// sends the person back with access_denied. Only our own page may post here (the Origin check), and
// only about the request and person it showed (the binding), since another tab can change either.
import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { SESSION_COOKIE, cookieValue, verifySession } from "@/lib/monsoon/auth";
import { readJson } from "@/lib/monsoon/body";
import { ORIGIN, connectorOn } from "@/lib/monsoon/connector/config";
import {
  PENDING_COOKIE,
  clearPendingCookie,
  consentMatches,
  hashSecret,
  newSecret,
  oauthError,
  validZone,
  verifyPending,
} from "@/lib/monsoon/connector/oauth";
import { backToApp } from "@/lib/monsoon/connector/redirect";
import { createGrant, findClient, hasAccess, recordCall } from "@/lib/monsoon/connector/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 1000;

function backWith(redirect: string): NextResponse {
  const response = NextResponse.json({ redirect }, { headers: { "Cache-Control": "no-store" } });
  clearPendingCookie(response);
  return response;
}

export async function POST(request: Request) {
  if (!connectorOn()) return new Response(null, { status: 404 });
  if (request.headers.get("origin") !== ORIGIN()) return oauthError("access_denied", 403);

  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { customer, person } = auth.account;
  const held = cookieValue(request, PENDING_COOKIE);
  const pending = verifyPending(held);
  if (!held || !pending) return oauthError("invalid_request");

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  const body = typeof read.body === "object" && read.body !== null ? (read.body as Record<string, unknown>) : {};
  // The cookie is kept: the page reads it again and shows what it now holds.
  if (!consentMatches(body.binding, held, person.id)) return oauthError("invalid_request");
  if (body.decision === "deny") return backWith(backToApp(pending.redirectUri, { error: "access_denied" }, pending.state));
  if (body.decision !== "allow") return oauthError("invalid_request");

  try {
    if (!(await hasAccess(person.id))) return oauthError("access_denied", 403);
    const client = await findClient(pending.clientId);
    // requireAccount has just matched this number against the person's current one.
    const claims = verifySession(cookieValue(request, SESSION_COOKIE));
    if (!client || !claims) return oauthError("invalid_request");

    const code = newSecret();
    await createGrant({
      customerId: customer.id,
      personId: person.id,
      clientId: client.id,
      sessionNo: claims.sessionNo,
      timeZone: validZone(body.timeZone),
      codeHash: hashSecret(code),
      challenge: pending.challenge,
      redirectUri: pending.redirectUri,
    });
    await recordCall({
      customerId: customer.id,
      personId: person.id,
      pipelineKey: null,
      action: "connector_connect",
      tool: null,
      app: client.name,
    });
    return backWith(backToApp(pending.redirectUri, { code }, pending.state));
  } catch (err) {
    console.error(`monsoon: connector approve failed (${err instanceof Error ? err.name : "Error"})`);
    return oauthError("server_error", 500);
  }
}
