// Small pure pieces of the connector's sign-in: secrets, the PKCE check, the signed cookie that
// carries a chat app's request across our own sign-in page, the person's date and the bearer header.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextResponse } from "next/server";
import { PENDING_SECONDS } from "./config";

export const PENDING_COOKIE = "monsoon_connect";

const MIN_SECRET = 32;
// Signed over this prefix plus the payload, so it can never pass as a session or a Google state.
const PENDING_PREFIX = "connect.v1.";
const CONSENT_PREFIX = "consent.v1.";
const MAX_STATE = 2000;
const MAX_PENDING = 20_000;
// Another server instance may have signed it, with a clock slightly ahead of this one.
const SKEW_MS = 30_000;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const MAX_ZONE = 64;

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSecret(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** PKCE S256 (RFC 7636): does the verifier hash to the challenge the request began with? */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!VERIFIER.test(verifier)) return false;
  const expected = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const actual = Buffer.from(challenge);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** What the chat app asked for, held in the person's browser while they sign in and consent. */
export type Pending = { clientId: string; redirectUri: string; state: string | null; challenge: string };

function secret(): string {
  return process.env.MONSOON_SESSION_SECRET ?? "";
}

function pendingHmac(body: string): Buffer {
  return createHmac("sha256", secret()).update(PENDING_PREFIX + body).digest();
}

/** `<base64url JSON>.<hmac>`; good for ten minutes. Throws on a state over 2,000 characters. */
export function signPending(p: Pending, nowMs: number = Date.now()): string {
  if (secret().length < MIN_SECRET) throw new Error("Monsoon is not configured");
  if (p.state !== null && p.state.length > MAX_STATE) throw new Error("state too long");
  const { clientId, redirectUri, state, challenge } = p;
  const expiry = Math.floor(nowMs / 1000) + PENDING_SECONDS;
  const body = Buffer.from(JSON.stringify({ clientId, redirectUri, state, challenge, expiry })).toString("base64url");
  return `${body}.${pendingHmac(body).toString("hex")}`;
}

/** The pending request, or null for anything not signed here, tampered with, or older than ten minutes. */
export function verifyPending(value: string | undefined, nowMs: number = Date.now()): Pending | null {
  try {
    if (typeof value !== "string" || value.length > MAX_PENDING || secret().length < MIN_SECRET) return null;
    const parts = value.split(".");
    if (parts.length !== 2) return null;
    const [body, signature] = parts;
    if (!/^[0-9a-f]{64}$/.test(signature)) return null;
    if (!timingSafeEqual(pendingHmac(body), Buffer.from(signature, "hex"))) return null;
    const { expiry, ...pending } = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Pending & {
      expiry: number;
    };
    const left = expiry * 1000 - nowMs;
    if (!(left > 0 && left <= PENDING_SECONDS * 1000 + SKEW_MS)) return null;
    return pending;
  } catch {
    return null;
  }
}

function consentHmac(pendingValue: string, personId: string): Buffer {
  return createHmac("sha256", secret()).update(CONSENT_PREFIX + JSON.stringify([pendingValue, personId])).digest();
}

/**
 * What the consent page was drawn from: the pending cookie's value and who was signed in. The page
 * posts it back, so a request or person swapped in another tab cannot take the press of the button.
 */
export function consentBinding(pendingValue: string, personId: string): string {
  if (secret().length < MIN_SECRET) throw new Error("Monsoon is not configured");
  return consentHmac(pendingValue, personId).toString("hex");
}

export function consentMatches(binding: unknown, pendingValue: string, personId: string): boolean {
  if (typeof binding !== "string" || !/^[0-9a-f]{64}$/.test(binding) || secret().length < MIN_SECRET) return false;
  return timingSafeEqual(consentHmac(pendingValue, personId), Buffer.from(binding, "hex"));
}

// Lax, not strict: the person arrives from the chat app's site.
const COOKIE = { path: "/", httpOnly: true, secure: true, sameSite: "lax" } as const;

export function setPendingCookie(response: NextResponse, value: string): void {
  response.cookies.set(PENDING_COOKIE, value, { ...COOKIE, maxAge: PENDING_SECONDS });
}

export function clearPendingCookie(response: NextResponse): void {
  response.cookies.set(PENDING_COOKIE, "", { ...COOKIE, maxAge: 0 });
}

/** The time-zone name if Intl accepts it, else null. */
export function validZone(tz: unknown): string | null {
  if (typeof tz !== "string" || tz.length > MAX_ZONE) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

/** The date in that zone (`YYYY-MM-DD`) and how many minutes it is ahead of UTC; UTC for null. */
export function todayIn(zone: string | null, nowMs: number): { today: string; offsetMinutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone ?? "UTC",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(nowMs);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const today = `${part("year")}-${part("month")}-${part("day")}`;
  const wall = Date.parse(`${today}T${part("hour")}:${part("minute")}:00Z`);
  return { today, offsetMinutes: Math.round((wall - Math.floor(nowMs / 60_000) * 60_000) / 60_000) };
}

export function oauthError(error: string, status: number = 400): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

/** The token from `Authorization: Bearer <token>`, or null. */
export function bearer(request: Request): string | null {
  return /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}
