// Where Google sends the browser back after the Drive consent. The state must be one signed here in
// the last ten minutes AND carry the nonce this browser was given at the start. The person is the one
// inside that state: the session cookie is SameSite strict, so the browser does not send it on the
// way back from Google. saveDriveLink checks that the session is still current as it stores the link.
// Every answer is a 200 page: success moves on to Monsoon, a problem says what to do.
import { NextResponse } from "next/server";
import { accountForState } from "@/lib/monsoon/accounts/account";
import { withAccountsDb } from "@/lib/monsoon/accounts/store";
import { cookieValue } from "@/lib/monsoon/auth";
import { saveDriveLink } from "@/lib/monsoon/drive/link";
import { DRIVE_COOKIE_PATH, DRIVE_NONCE_COOKIE, driveConfigured, exchangeDriveCode, verifyDriveState } from "@/lib/monsoon/drive/oauth";
import { isGmailOwner, mailboxFor } from "@/lib/monsoon/gmail/owner";
import { sameNonce } from "@/lib/monsoon/google";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const AGAIN = "Google Drive was not connected. Go back to Monsoon and connect Google Drive again.";
const TICK = "Google Drive was not connected. Go back to Monsoon, connect again and tick the box for Google Drive when Google asks.";
const TOO_BROAD =
  "Google Drive was not connected. Google gave Monsoon more access to your Drive than it needs. Remove Monsoon under third-party connections in your Google Account, then connect again.";
const SIGN_IN = "Google Drive was not connected. Sign in to Monsoon again, then connect Google Drive.";

/** A 200 page that uses up the nonce cookie. With a problem it stays and shows it; without, it moves on to Monsoon. */
function page(problem?: string): NextResponse {
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">` +
    `<meta name="referrer" content="no-referrer">${problem ? "" : `<meta http-equiv="refresh" content="0;url=/monsoon">`}` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><title>Monsoon</title></head>` +
    `<body>${problem ? `<p>${problem}</p>` : ""}<p><a href="/monsoon">${problem ? "Back" : "Continue"} to Monsoon</a></p></body></html>`;
  const response = new NextResponse(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
  response.cookies.set(DRIVE_NONCE_COOKIE, "", { path: DRIVE_COOKIE_PATH, httpOnly: true, secure: true, sameSite: "lax", maxAge: 0 });
  return response;
}

export async function GET(request: Request) {
  if (!driveConfigured()) {
    return NextResponse.json({ error: "Google Drive is not available" }, { status: 503 });
  }

  const query = new URL(request.url).searchParams;
  const state = verifyDriveState(query.get("state"));
  if (!state || !sameNonce(state.nonce, cookieValue(request, DRIVE_NONCE_COOKIE))) return page(AGAIN);
  const code = query.get("code");
  if (!code) return page(AGAIN);

  try {
    const google = await exchangeDriveCode(code);
    if (!google.ok) return page({ not_granted: TICK, too_broad: TOO_BROAD, failed: AGAIN }[google.reason]);

    const account = await accountForState(state);
    const estate = account?.pipeline(state.pipelineKey);
    if (!account || !estate) return page(SIGN_IN);
    // A CRM with this person's own mailbox takes that Google account only.
    const mailbox = isGmailOwner(account) ? mailboxFor(estate.key)?.address : undefined;
    if (mailbox && google.email.toLowerCase() !== mailbox.toLowerCase()) return page(`Sign in as ${mailbox}.`);

    const who = { customerId: account.customer.id, personId: account.person.id, sessionNo: state.sessionNo };
    const grant = { refreshToken: google.refreshToken, accountEmail: google.email };
    const saved = await withAccountsDb((db) => saveDriveLink(db, who, estate.key, grant));
    return saved ? page() : page(SIGN_IN);
  } catch (err) {
    // The class name only: a message can carry connection details, and nothing from Google is logged.
    console.error("monsoon: Drive callback failed", err instanceof Error ? err.name : "error");
    return page(AGAIN);
  }
}
