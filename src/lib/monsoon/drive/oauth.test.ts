import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "../auth";
import { newNonce, signState, verifyState } from "../google";
import { DRIVE_SCOPES, driveAuthUrl, driveAccessToken, driveConfigured, exchangeDriveCode, signDriveState, verifyDriveState } from "./oauth";

const CLIENT_ID = "1234-fake.apps.googleusercontent.com";
const CLIENT_SECRET = "FAKE-client-secret-000000";
const REDIRECT = "https://quantcloud.com/api/monsoon/drive/callback";
const WHO = {
  customerId: "0b9d2a47-6a3e-4c1f-9d55-2f7a3c1e8b10",
  personId: "7c3e1f2a-1b2c-4d5e-8f90-a1b2c3d4e5f6",
  sessionNo: 7,
  pipelineKey: "traxo",
};
const state = () => ({ nonce: newNonce(), ...WHO });

beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
  vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_ID", CLIENT_ID);
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_SECRET", CLIENT_SECRET);
  vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", REDIRECT);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("settings", () => {
  it("is off while any setting is missing or the redirect address is not https", () => {
    expect(driveConfigured()).toBe(true);
    for (const name of ["MONSOON_GOOGLE_CLIENT_ID", "MONSOON_GOOGLE_CLIENT_SECRET", "MONSOON_DRIVE_REDIRECT_URI", "MONSOON_MASTER_KEY"]) {
      const before = process.env[name] as string;
      vi.stubEnv(name, "");
      expect(driveConfigured(), name).toBe(false);
      vi.stubEnv(name, before);
    }
    vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", "http://quantcloud.com/api/monsoon/drive/callback");
    expect(driveConfigured()).toBe(false);
    vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", "http://localhost:3000/api/monsoon/drive/callback");
    expect(driveConfigured()).toBe(true);
  });
});

describe("the consent address", () => {
  it("asks for exactly the file-only scopes, offline, with consent", () => {
    expect(DRIVE_SCOPES).toEqual(["openid", "email", "https://www.googleapis.com/auth/drive.file"]);
    const url = new URL(driveAuthUrl("STATE"));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: DRIVE_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      state: "STATE",
    });
  });

  it("hints the mailbox address when there is one", () => {
    expect(new URL(driveAuthUrl("STATE", "vincent@traxocapital.com")).searchParams.get("login_hint")).toBe("vincent@traxocapital.com");
  });
});

describe("the state", () => {
  it("round-trips for ten minutes", () => {
    const s = state();
    const now = Date.now();
    const signed = signDriveState(s, now);
    expect(verifyDriveState(signed, now + 599_000)).toEqual(s);
    expect(verifyDriveState(signed, now + 601_000)).toBeNull();
    expect(verifyDriveState(signed, now - 5_000)).toBeNull();
  });

  it("refuses anything changed or made up", () => {
    const signed = signDriveState(state());
    for (const bad of [
      null,
      undefined,
      "",
      "a.b",
      signed.replace("traxo", "zeroone"),
      signed.replace("~7~", "~8~"),
      signed.replace(WHO.personId, WHO.customerId),
      signed.slice(0, -1) + (signed.endsWith("0") ? "1" : "0"),
      signed + ".x",
    ]) {
      expect(verifyDriveState(bad)).toBeNull();
    }
    vi.stubEnv("MONSOON_SESSION_SECRET", "y".repeat(32));
    expect(verifyDriveState(signed)).toBeNull();
  });

  it("a sign-in state, a session and a Drive state never pass as each other", () => {
    const nonce = newNonce();
    expect(verifyDriveState(signState({ nonce }))).toBeNull();
    expect(verifyDriveState(signSession(WHO))).toBeNull();
    expect(verifyState(signDriveState({ nonce, ...WHO }))).toBeNull();
  });

  it("throws on a malformed payload", () => {
    for (const over of [{ nonce: "x" }, { customerId: "x" }, { personId: "x" }, { sessionNo: 0 }, { sessionNo: 1.5 }, { pipelineKey: "a~b" }, { pipelineKey: "A.B" }]) {
      expect(() => signDriveState({ ...state(), ...over })).toThrow();
    }
  });
});

describe("exchanging the code", () => {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const idToken = (over: Record<string, unknown> = {}) =>
    `${b64({ alg: "RS256" })}.${b64({
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      sub: "109876543210987654321",
      email: "Vincent@TraxoCapital.com",
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...over,
    })}.c2ln`;
  // As Google really answers: "email" comes back under its long name.
  const GRANTED = "https://www.googleapis.com/auth/drive.file openid https://www.googleapis.com/auth/userinfo.email";
  const answer = (over: Record<string, unknown> = {}, status = 200) =>
    vi.fn(
      async (_u: string | URL | Request, _i?: RequestInit) =>
        new Response(JSON.stringify({ access_token: "ya29.FAKE", refresh_token: "1//0gFAKE", id_token: idToken(), scope: GRANTED, ...over }), { status }),
    );

  it("posts to Google's fixed token address and returns the address and refresh token", async () => {
    const f = answer();
    expect(await exchangeDriveCode("4/FAKE", f)).toEqual({ ok: true, email: "Vincent@TraxoCapital.com", refreshToken: "1//0gFAKE" });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(new URLSearchParams(init.body as string).get("redirect_uri")).toBe(REDIRECT);
  });

  it("needs drive.file granted, and nothing broader in Drive", async () => {
    for (const scope of [
      "openid https://www.googleapis.com/auth/userinfo.email",
      "",
      undefined,
    ]) {
      expect(await exchangeDriveCode("4/FAKE", answer({ scope })), String(scope)).toEqual({ ok: false, reason: "not_granted" });
    }
    for (const scope of [
      "https://www.googleapis.com/auth/drive.file.other openid",
      `${GRANTED} https://www.googleapis.com/auth/drive`,
      `${GRANTED} https://www.googleapis.com/auth/drive.readonly`,
    ]) {
      expect(await exchangeDriveCode("4/FAKE", answer({ scope })), scope).toEqual({ ok: false, reason: "too_broad" });
    }
  });

  it("fails without a refresh token, a verified address or a good answer", async () => {
    const failed = { ok: false, reason: "failed" };
    expect(await exchangeDriveCode("4/FAKE", answer({ refresh_token: undefined }))).toEqual(failed);
    expect(await exchangeDriveCode("4/FAKE", answer({ id_token: idToken({ email_verified: false }) }))).toEqual(failed);
    expect(await exchangeDriveCode("4/FAKE", answer({ id_token: idToken({ aud: "someone-else" }) }))).toEqual(failed);
    expect(await exchangeDriveCode("4/FAKE", answer({ error: "invalid_grant" }, 400))).toEqual(failed);
    expect(await exchangeDriveCode("4/FAKE", vi.fn(async () => Promise.reject(new Error("net"))))).toEqual(failed);
  });
});

describe("the access token", () => {
  const FILE_ONLY = "https://www.googleapis.com/auth/drive.file openid https://www.googleapis.com/auth/userinfo.email";
  const answer = (body: Record<string, unknown>, status = 200) =>
    vi.fn(async (_u: string | URL | Request, _i?: RequestInit) => new Response(JSON.stringify(body), { status }));

  it("asks Google's fixed token address with the refresh token", async () => {
    const f = answer({ access_token: "ya29.NEW", scope: FILE_ONLY });
    expect(await driveAccessToken("1//0gFAKE", 5000, f)).toEqual({ ok: true, token: "ya29.NEW", fileOnly: true });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: "1//0gFAKE", grant_type: "refresh_token",
    });
  });

  it("accepts who the person is in Google's short and long names", async () => {
    const scope = `${FILE_ONLY} email profile https://www.googleapis.com/auth/userinfo.profile`;
    expect(await driveAccessToken("r", 5000, answer({ access_token: "t", scope }))).toEqual({ ok: true, token: "t", fileOnly: true });
  });

  it("without a scope in the answer it is not known to be file-only", async () => {
    expect(await driveAccessToken("r", 5000, answer({ access_token: "t" }))).toEqual({ ok: true, token: "t", fileOnly: false });
  });

  it("refuses a token that can do more, or that cannot reach files", async () => {
    for (const extra of ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/gmail.readonly"]) {
      expect(await driveAccessToken("r", 5000, answer({ access_token: "t", scope: `${FILE_ONLY} ${extra}` })), extra).toEqual({ ok: false, reason: "failed" });
    }
    expect(await driveAccessToken("r", 5000, answer({ access_token: "t", scope: "openid" }))).toEqual({ ok: false, reason: "failed" });
  });

  it("tells a connection that has ended from every other failure", async () => {
    expect(await driveAccessToken("r", 5000, answer({ error: "invalid_grant" }, 400))).toEqual({ ok: false, reason: "ended" });
    const failed = { ok: false, reason: "failed" };
    expect(await driveAccessToken("r", 5000, answer({ error: "invalid_client" }, 401))).toEqual(failed);
    expect(await driveAccessToken("r", 5000, answer({}, 500))).toEqual(failed);
    expect(await driveAccessToken("r", 5000, answer({}))).toEqual(failed);
    expect(await driveAccessToken("r", 5000, vi.fn(async () => new Response("<html>", { status: 502 })))).toEqual(failed);
    expect(await driveAccessToken("r", 5000, vi.fn(async () => Promise.reject(new Error("net"))))).toEqual(failed);
  });
});
