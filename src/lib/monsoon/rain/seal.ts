// A "Make it Rain" result is sealed by the server (HMAC-SHA256 with the session secret) so the browser
// can hold it for days; only a result that comes back unaltered, to the same customer and CRM, opens.
import { timingSafeEqual } from "node:crypto";
import { hmacHex, type Binding } from "../ask/proposal";
import type { Sealed } from "./types";

export const RESULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Not the proposal prefix: a proposal's signature must never pass as a seal.
const PREFIX = "monsoon-rain-v1:";

export function sealResult(x: Omit<Sealed, "seal">): Sealed {
  // The browser hands it back as JSON, which drops an undefined property: what is signed is what JSON keeps.
  const body = JSON.parse(JSON.stringify(x)) as typeof x;
  return { ...body, seal: hmacHex(PREFIX, body) };
}

const isString = (v: unknown): v is string => typeof v === "string";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The sealed result, or null for anything altered, expired, someone else's or not one at all. */
export function openSealed(x: unknown, bind: Binding, nowMs: number): Sealed | null {
  try {
    if (!isObject(x)) return null;
    const { seal, ...rest } = x;
    if (!isString(seal) || !/^[0-9a-f]{64}$/.test(seal)) return null;
    if (!isString(rest.customer) || !isString(rest.estate) || !isString(rest.todoId) || !isString(rest.title)) return null;
    if (rest.memberId !== null && !isString(rest.memberId)) return null;
    if (rest.personId !== null && !isString(rest.personId)) return null;
    const place = rest.personPlace;
    if (place !== null && !(isObject(place) && [place.orgId, place.memberId].every((v) => v === null || isString(v)))) return null;
    if (!isObject(rest.result) || typeof rest.expires !== "number" || !Number.isFinite(rest.expires)) return null;
    if (!timingSafeEqual(Buffer.from(hmacHex(PREFIX, rest), "hex"), Buffer.from(seal, "hex"))) return null;
    if (rest.customer !== bind.customer || rest.estate !== bind.estate || rest.expires <= nowMs) return null;
    return x as Sealed;
  } catch {
    return null;
  }
}
