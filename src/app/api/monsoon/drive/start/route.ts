// Starts connecting Google Drive for one CRM (?estate=<key>): gives this browser a one-time nonce
// cookie and sends it to Google with a signed state. The state binds the signed-in person, the
// session number they are signed in under and the CRM; none of it is taken from the request but the
// CRM's key, which must be one of the person's own.
import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { SESSION_COOKIE, cookieValue, verifySession } from "@/lib/monsoon/auth";
import { DRIVE_COOKIE_PATH, DRIVE_NONCE_COOKIE, driveAuthUrl, driveConfigured, signDriveState } from "@/lib/monsoon/drive/oauth";
import { isGmailOwner, mailboxFor } from "@/lib/monsoon/gmail/owner";
import { GOOGLE_STATE_SECONDS, newNonce } from "@/lib/monsoon/google";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!driveConfigured()) {
    return NextResponse.json({ error: "Google Drive is not available" }, { status: 503 });
  }

  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;
  // The account was loaded from this same cookie, and only when its session number is the current one.
  const claims = verifySession(cookieValue(request, SESSION_COOKIE));
  if (!claims || claims.customerId !== account.customer.id || claims.personId !== account.person.id) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const estate = account.pipeline(new URL(request.url).searchParams.get("estate"));
  if (!estate) return NextResponse.json({ error: "Unknown estate" }, { status: 400 });

  const nonce = newNonce();
  const state = signDriveState({
    nonce,
    customerId: claims.customerId,
    personId: claims.personId,
    sessionNo: claims.sessionNo,
    pipelineKey: estate.key,
  });
  const mailbox = isGmailOwner(account) ? mailboxFor(estate.key)?.address : undefined;
  const response = new NextResponse(null, {
    status: 302,
    headers: { Location: driveAuthUrl(state, mailbox), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
  // Lax, so it comes back on the top-level return from Google; scoped to the Drive routes.
  response.cookies.set(DRIVE_NONCE_COOKIE, nonce, {
    path: DRIVE_COOKIE_PATH,
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge: GOOGLE_STATE_SECONDS,
  });
  return response;
}
