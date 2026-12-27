import { NextResponse } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  PENDING_COOKIE,
  consentBinding,
  consentMatches,
  bearer,
  clearPendingCookie,
  hashSecret,
  newSecret,
  oauthError,
  pkceMatches,
  setPendingCookie,
  signPending,
  todayIn,
  validZone,
  verifyPending,
  type Pending,
} from "./oauth";

beforeAll(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
});
afterAll(() => {
  vi.unstubAllEnvs();
});

const RFC_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const RFC_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

const PENDING: Pending = {
  clientId: "client-1",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  state: "abc.def~ghi",
  challenge: RFC_CHALLENGE,
};

describe("secrets", () => {
  it("makes a fresh 32-byte base64url secret", () => {
    const a = newSecret();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newSecret()).not.toBe(a);
  });

  it("hashes to SHA-256 hex", () => {
    expect(hashSecret("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("pkceMatches", () => {
  it("matches the RFC 7636 example", () => {
    expect(pkceMatches(RFC_VERIFIER, RFC_CHALLENGE)).toBe(true);
    expect(pkceMatches("short", RFC_CHALLENGE)).toBe(false);
  });

  it("refuses another verifier, another challenge and a verifier out of shape", () => {
    expect(pkceMatches("a".repeat(43), RFC_CHALLENGE)).toBe(false);
    expect(pkceMatches(RFC_VERIFIER, "")).toBe(false);
    expect(pkceMatches(RFC_VERIFIER, `${RFC_CHALLENGE}=`)).toBe(false);
    // Right hash, but outside 43-128 characters or the allowed set.
    for (const verifier of ["a".repeat(42), "a".repeat(129), `${"a".repeat(43)}+`]) {
      const challenge = Buffer.from(hashSecret(verifier), "hex").toString("base64url");
      expect(pkceMatches(verifier, challenge)).toBe(false);
    }
    for (const verifier of ["a".repeat(43), "a".repeat(128), `${"a".repeat(39)}.~_-`]) {
      const challenge = Buffer.from(hashSecret(verifier), "hex").toString("base64url");
      expect(pkceMatches(verifier, challenge)).toBe(true);
    }
  });
});

describe("pending request", () => {
  const T = Date.parse("2026-12-27T12:00:00Z");

  it("a pending request survives 599 s and not 601 s, and not a changed byte", () => {
    const value = signPending(PENDING, T);
    expect(verifyPending(value, T + 599_000)).toEqual(PENDING);
    expect(verifyPending(value, T + 601_000)).toBeNull();
    for (let i = 0; i < value.length; i++) {
      const changed = value.slice(0, i) + (value[i] === "0" ? "1" : "0") + value.slice(i + 1);
      expect(verifyPending(changed, T)).toBeNull();
    }
  });

  it("allows a signer whose clock is up to 30 seconds ahead", () => {
    expect(verifyPending(signPending(PENDING, T + 30_000), T)).toEqual(PENDING);
    expect(verifyPending(signPending(PENDING, T + 32_000), T)).toBeNull();
  });

  it("refuses a missing value and one signed with a different secret", () => {
    expect(verifyPending(undefined, T)).toBeNull();
    expect(verifyPending("", T)).toBeNull();
    vi.stubEnv("MONSOON_SESSION_SECRET", "o".repeat(32));
    const other = signPending(PENDING, T);
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
    expect(verifyPending(other, T)).toBeNull();
  });

  it("does nothing without a secret", () => {
    const value = signPending(PENDING, T);
    vi.stubEnv("MONSOON_SESSION_SECRET", "");
    expect(() => signPending(PENDING, T)).toThrow();
    expect(verifyPending(value, T)).toBeNull();
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
  });

  it("round-trips any state up to 2,000 characters, and no state", () => {
    for (const state of [null, "", 'a.b|c~d "e" \\ \u0000\n é 雨 🌧 \ud800', "x".repeat(2000)]) {
      const pending = { ...PENDING, state };
      expect(verifyPending(signPending(pending, T), T)).toEqual(pending);
    }
  });

  it("refuses to sign a state over 2,000 characters", () => {
    expect(() => signPending({ ...PENDING, state: "x".repeat(2001) }, T)).toThrow();
  });
});

describe("consent binding", () => {
  const PERSON = "7c3e1f2a-1b2c-4d5e-8f90-a1b2c3d4e5f6";

  it("matches only the same pending value and person", () => {
    const binding = consentBinding("pending-a", PERSON);
    expect(binding).toMatch(/^[0-9a-f]{64}$/);
    expect(consentMatches(binding, "pending-a", PERSON)).toBe(true);
    expect(consentMatches(binding, "pending-b", PERSON)).toBe(false);
    expect(consentMatches(binding, "pending-a", PERSON.replace("7", "8"))).toBe(false);
    for (const junk of [undefined, null, 7, "", "0".repeat(64), binding.slice(1), `${binding}0`, "é".repeat(64)]) {
      expect(consentMatches(junk, "pending-a", PERSON)).toBe(false);
    }
  });

  it("is not the pending signature, and needs the secret", () => {
    const value = signPending(PENDING);
    const [body, signature] = value.split(".");
    expect(consentBinding(body, "")).not.toBe(signature);
    const binding = consentBinding(value, PERSON);
    vi.stubEnv("MONSOON_SESSION_SECRET", "o".repeat(32));
    expect(consentMatches(binding, value, PERSON)).toBe(false);
    vi.stubEnv("MONSOON_SESSION_SECRET", "");
    expect(() => consentBinding(value, PERSON)).toThrow();
    expect(consentMatches(binding, value, PERSON)).toBe(false);
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
  });
});

describe("pending cookie", () => {
  it("is set httpOnly, secure, lax, on every path, for ten minutes", () => {
    const response = new NextResponse();
    setPendingCookie(response, "value");
    expect(PENDING_COOKIE).toBe("monsoon_connect");
    expect(response.cookies.get(PENDING_COOKIE)).toMatchObject({
      value: "value",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 600,
    });
  });

  it("is cleared", () => {
    const response = new NextResponse();
    clearPendingCookie(response);
    expect(response.cookies.get(PENDING_COOKIE)).toMatchObject({ value: "", path: "/", maxAge: 0 });
  });
});

describe("time zone", () => {
  it("todayIn uses the zone", () => {
    const t = Date.parse("2026-12-27T20:30:00Z");
    expect(todayIn("Asia/Taipei", t)).toEqual({ today: "2026-12-28", offsetMinutes: 480 });
    expect(todayIn("America/New_York", t)).toEqual({ today: "2026-12-27", offsetMinutes: -300 });
    expect(todayIn(null, t)).toEqual({ today: "2026-12-27", offsetMinutes: 0 });
  });

  it("todayIn gives whole minutes mid-second and at midnight", () => {
    expect(todayIn("Asia/Kolkata", Date.parse("2026-12-27T18:30:00.999Z"))).toEqual({
      today: "2026-12-28",
      offsetMinutes: 330,
    });
  });

  it("validZone refuses junk", () => {
    expect(validZone("Mars/Base")).toBeNull();
    expect(validZone("Asia/Taipei")).toBe("Asia/Taipei");
    for (const junk of [undefined, null, 8, "", "a".repeat(65)]) expect(validZone(junk)).toBeNull();
  });
});

describe("HTTP helpers", () => {
  it("oauthError is uncached JSON", async () => {
    const response = oauthError("invalid_grant");
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "invalid_grant" });
    expect(oauthError("invalid_client", 401).status).toBe(401);
  });

  it("bearer reads only a Bearer header", () => {
    const read = (authorization?: string) =>
      bearer(new Request("https://quantcloud.com/api/mcp", { headers: authorization ? { authorization } : {} }));
    expect(read("Bearer abc")).toBe("abc");
    expect(read("Basic abc")).toBeNull();
    expect(read()).toBeNull();
    expect(read("Bearer ")).toBeNull();
  });
});
