import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { signSession } from "@/lib/monsoon/auth";
import { DRIVE_SCOPES, verifyDriveState } from "@/lib/monsoon/drive/oauth";
import { GET } from "./route";

const REDIRECT = "https://quantcloud.com/api/monsoon/drive/callback";
const WHO = { customerId: "00000000-0000-4000-8000-000000000001", personId: "00000000-0000-4000-8000-000000000002" };
const PIPELINES = ["traxo", "main"].map((key) => ({ key, label: key, defaultRole: "investor", connected: true }));

const get = (query = "?estate=traxo", claims: { customerId: string; personId: string } | null = WHO) =>
  new Request(`http://internal-host.example/api/monsoon/drive/start${query}`, {
    headers: claims ? { cookie: `monsoon_session=${signSession({ ...claims, sessionNo: 7 })}` } : {},
  });
const address = (res: Response) => new URL(res.headers.get("location") ?? "");
function expectRefused(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("set-cookie")).toBeNull();
  expect(res.headers.get("location")).toBeNull();
}

beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
  vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_ID", "1234-fake.apps.googleusercontent.com");
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_SECRET", "FAKE-client-secret-000000");
  vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", REDIRECT);
  signInAs(fakeAccount({ customer: { code: "quantcloud" }, pipelines: PIPELINES }));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/monsoon/drive/start", () => {
  it("answers 503 while a setting is missing", async () => {
    for (const name of ["MONSOON_GOOGLE_CLIENT_ID", "MONSOON_GOOGLE_CLIENT_SECRET", "MONSOON_DRIVE_REDIRECT_URI"]) {
      const before = process.env[name] as string;
      vi.stubEnv(name, "");
      expectRefused(await GET(get()), 503);
      vi.stubEnv(name, before);
    }
  });

  it("needs a signed-in person whose own session cookie it is", async () => {
    expectRefused(await GET(get("?estate=traxo", null)), 401);
    expectRefused(await GET(get("?estate=traxo", { ...WHO, personId: "00000000-0000-4000-8000-000000000009" })), 401);
    signOut();
    expectRefused(await GET(get()), 401);
  });

  it("refuses a CRM that is not the person's own", async () => {
    for (const q of ["", "?estate=", "?estate=zeroone", "?estate=TRAXO"]) expectRefused(await GET(get(q)), 400);
  });

  it("goes to Google with exactly the Drive scopes, and a state bound to this person, session, CRM and browser", async () => {
    const res = await GET(get("?estate=traxo&personId=evil&redirect_uri=https://evil.example"));
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const cookie = res.headers.get("set-cookie") ?? "";
    const nonce = /monsoon_d=([^;]+)/.exec(cookie)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const part of ["HttpOnly", "Secure", "SameSite=lax", "Max-Age=600", "Path=/api/monsoon/drive"]) {
      expect(cookie.toLowerCase()).toContain(part.toLowerCase());
    }
    const url = address(res);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("scope")).toBe(DRIVE_SCOPES.join(" "));
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("login_hint")).toBe("vincent@traxocapital.com");
    expect(url.href).not.toContain("evil");
    expect(verifyDriveState(url.searchParams.get("state"))).toEqual({ nonce, ...WHO, sessionNo: 7, pipelineKey: "traxo" });
  });

  it("hints no address for a CRM without a mailbox, or for another customer's CRM of the same key", async () => {
    expect(address(await GET(get("?estate=main"))).searchParams.has("login_hint")).toBe(false);
    signInAs(fakeAccount({ customer: { code: "acme-co" }, pipelines: PIPELINES }));
    expect(address(await GET(get())).searchParams.has("login_hint")).toBe(false);
    signInAs(fakeAccount({ customer: { code: "quantcloud" }, person: { ownerKey: "AN" }, pipelines: PIPELINES }));
    expect(address(await GET(get())).searchParams.has("login_hint")).toBe(false);
  });
});
