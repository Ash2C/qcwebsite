// Connecting Google Drive: the signed `state`, the consent address and the exchange of the code for
// a refresh token, and that for access tokens. Uses the sign-in client (../google) with a return address of its own. Separate
// from signing in and from Gmail: neither is changed by it. Nothing here logs.
import { createHmac, timingSafeEqual } from "node:crypto";
import { accountsConfigured } from "../auth";
import { AUTH_URL, GOOGLE_STATE_SECONDS, TOKEN_URL, fixedRedirect, googleIdentity, redeemGoogleCode } from "../google";

/** File-only access: Monsoon sees the files it made and the ones the person chose, nothing else. */
export const DRIVE_SCOPES: readonly string[] = ["openid", "email", "https://www.googleapis.com/auth/drive.file"];
const DRIVE_FILE = DRIVE_SCOPES[2];
/** What a token that goes to the browser may cover: who the person is, and file-only access. */
const HARMLESS = new Set([
  ...DRIVE_SCOPES,
  "profile",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);
const ANY_DRIVE = /^https:\/\/www\.googleapis\.com\/auth\/drive\b/;

export const DRIVE_NONCE_COOKIE = "monsoon_d";
/** The nonce cookie is sent only to the Drive routes. */
export const DRIVE_COOKIE_PATH = "/api/monsoon/drive";

const MIN_SECRET = 32;
const STATE_PREFIX = "drive-state:";
const STATE_VERSION = "d1";
const NONCE = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_NO = /^[1-9]\d{0,9}$/;
const PIPELINE_KEY = /^[a-z0-9-]{2,32}$/;
const MAX_STATE = 400;

/** Who is connecting which CRM, and the session number they were signed in under when they started. */
export type DriveState = { nonce: string; customerId: string; personId: string; sessionNo: number; pipelineKey: string };
export type DriveGrant = { ok: true; email: string; refreshToken: string } | { ok: false; reason: "not_granted" | "too_broad" | "failed" };

const secret = () => process.env.MONSOON_SESSION_SECRET ?? "";
const redirectUri = () => fixedRedirect(process.env.MONSOON_DRIVE_REDIRECT_URI);

/** True with the accounts settings, the sign-in client and Drive's return address. Otherwise Drive is off. */
export function driveConfigured(): boolean {
  return (
    accountsConfigured() &&
    !!process.env.MONSOON_GOOGLE_CLIENT_ID &&
    !!process.env.MONSOON_GOOGLE_CLIENT_SECRET &&
    redirectUri() !== null
  );
}

function stateHmac(payload: string): string {
  return createHmac("sha256", secret()).update(STATE_PREFIX + payload).digest("hex");
}

/** `d1.<nonce>.<expiry>.<customer~person~session number~CRM>.<hmac>`; good for ten minutes. Throws on a malformed payload. */
export function signDriveState(s: DriveState, nowMs: number = Date.now()): string {
  if (secret().length < MIN_SECRET) throw new Error("Monsoon is not configured");
  if (
    !NONCE.test(s.nonce) ||
    !UUID.test(s.customerId) ||
    !UUID.test(s.personId) ||
    !SESSION_NO.test(String(s.sessionNo)) ||
    !PIPELINE_KEY.test(s.pipelineKey)
  ) {
    throw new Error("malformed state");
  }
  const expiry = Math.floor(nowMs / 1000) + GOOGLE_STATE_SECONDS;
  const body = `${STATE_VERSION}.${s.nonce}.${expiry}.${s.customerId}~${s.personId}~${s.sessionNo}~${s.pipelineKey}`;
  return `${body}.${stateHmac(body)}`;
}

/** The state's payload, or null for anything not signed here, tampered with, or older than ten minutes. */
export function verifyDriveState(state: string | null | undefined, nowMs: number = Date.now()): DriveState | null {
  if (typeof state !== "string" || state.length > MAX_STATE || secret().length < MIN_SECRET) return null;
  const parts = state.split(".");
  if (parts.length !== 5) return null;
  const [version, nonce, expiry, who, signature] = parts;
  if (version !== STATE_VERSION || !NONCE.test(nonce) || !/^\d{1,12}$/.test(expiry) || !/^[0-9a-f]{64}$/.test(signature)) return null;
  if (!timingSafeEqual(Buffer.from(stateHmac(parts.slice(0, 4).join(".")), "hex"), Buffer.from(signature, "hex"))) return null;
  const left = Number(expiry) * 1000 - nowMs;
  if (left <= 0 || left > GOOGLE_STATE_SECONDS * 1000) return null;
  const [customerId, personId, sessionNo, pipelineKey] = who.split("~");
  return { nonce, customerId, personId, sessionNo: Number(sessionNo), pipelineKey };
}

/** Where the browser is sent to agree. `hint` is the address to sign in with, when the CRM has one. Call only when `driveConfigured()`. */
export function driveAuthUrl(state: string, hint?: string): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", process.env.MONSOON_GOOGLE_CLIENT_ID ?? "");
  url.searchParams.set("redirect_uri", redirectUri() ?? "");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", DRIVE_SCOPES.join(" "));
  // Google gives a refresh token only for offline access, and again only when asked for consent.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", state);
  if (hint) url.searchParams.set("login_hint", hint);
  return url.toString();
}

/**
 * Exchanges the code for the Google account's verified address and a refresh token. "not_granted"
 * when drive.file was not (the person can leave its box unticked), "too_broad" when anything more in
 * Drive was, "failed" for everything else. Never rejects.
 */
export async function exchangeDriveCode(code: string, fetchFn: typeof fetch = fetch): Promise<DriveGrant> {
  try {
    const reply = await redeemGoogleCode(code, redirectUri(), fetchFn);
    if (!reply) return { ok: false, reason: "failed" };
    const google = googleIdentity(reply);
    if (!google.ok) return { ok: false, reason: "failed" };
    const drive = String(reply.scope ?? "").split(" ").filter((s) => ANY_DRIVE.test(s));
    if (drive.some((s) => s !== DRIVE_FILE)) return { ok: false, reason: "too_broad" };
    if (drive.length === 0) return { ok: false, reason: "not_granted" };
    if (typeof reply.refresh_token !== "string" || !reply.refresh_token) return { ok: false, reason: "failed" };
    return { ok: true, email: google.email, refreshToken: reply.refresh_token };
  } catch {
    // Timeout, network, a refused redirect or a reply that is not what Google sends. Dropped unread.
    return { ok: false, reason: "failed" };
  }
}

/** `fileOnly`: Google named the token's scopes, and they are file-only. "ended": the person has to connect again. */
export type DriveAccess = { ok: true; token: string; fileOnly: boolean } | { ok: false; reason: "ended" | "failed" };

/** A short-lived access token for a stored refresh token. A token that can do more than file-only access is a failure. Never rejects. */
export async function driveAccessToken(refreshToken: string, timeoutMs: number, fetchFn: typeof fetch = fetch): Promise<DriveAccess> {
  try {
    const res = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        client_id: process.env.MONSOON_GOOGLE_CLIENT_ID ?? "",
        client_secret: process.env.MONSOON_GOOGLE_CLIENT_SECRET ?? "",
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const reply = (await res.json()) as Record<string, unknown> | null;
    if (!res.ok) return { ok: false, reason: reply?.error === "invalid_grant" ? "ended" : "failed" };
    if (typeof reply?.access_token !== "string" || !reply.access_token) return { ok: false, reason: "failed" };
    const scopes = typeof reply.scope === "string" ? reply.scope.split(" ") : null;
    const fileOnly = scopes !== null && scopes.includes(DRIVE_FILE) && scopes.every((s) => HARMLESS.has(s));
    if (scopes !== null && !fileOnly) return { ok: false, reason: "failed" };
    return { ok: true, token: reply.access_token, fileOnly };
  } catch {
    return { ok: false, reason: "failed" }; // timeout, network, a refused redirect or an unreadable reply
  }
}
