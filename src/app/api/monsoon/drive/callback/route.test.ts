import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The account module is the real one: whether the session is still current is decided there.
const store = { loadAccountRows: vi.fn(), evictAccount: vi.fn() };
vi.mock("@/lib/monsoon/accounts/store", async (original) => ({
  ...(await original<typeof import("@/lib/monsoon/accounts/store")>()),
  loadAccountRows: (...a: unknown[]) => store.loadAccountRows(...a),
  evictAccount: (...a: unknown[]) => store.evictAccount(...a),
  withAccountsDb: (fn: (db: unknown) => unknown) => fn("DB"),
}));
const saveDriveLink = vi.fn();
vi.mock("@/lib/monsoon/drive/link", () => ({ saveDriveLink: (...a: unknown[]) => saveDriveLink(...a) }));

import { signDriveState } from "@/lib/monsoon/drive/oauth";
import { newNonce, signState } from "@/lib/monsoon/google";
import { GET } from "./route";

const CLIENT_ID = "1234-fake.apps.googleusercontent.com";
const WHO = {
  customerId: "0b9d2a47-6a3e-4c1f-9d55-2f7a3c1e8b10",
  personId: "7c3e1f2a-1b2c-4d5e-8f90-a1b2c3d4e5f6",
  sessionNo: 7,
  pipelineKey: "traxo",
};
const TOKEN = "1//0gFAKE-refresh";
const CODE = "4/FAKE-google-code";
const GRANTED = "https://www.googleapis.com/auth/drive.file openid https://www.googleapis.com/auth/userinfo.email";

type Person = { sessionNo: number; status: string; ownerKey: string };
function rows(over: Partial<Person> = {}, code = "quantcloud") {
  return {
    customer: { id: WHO.customerId, code, name: "Q", status: "active", model: "claude-haiku-5-5", claudeKeyEnc: null, keyPersonId: null },
    person: { id: WHO.personId, customerId: WHO.customerId, displayName: "Vincent", ownerKey: "VF", sessionNo: 7, status: "active", ...over },
    pipelines: ["traxo", "main"].map((key) => ({ id: key, key, label: key, defaultRole: "investor", dbUrlEnc: null, sharedSchema: null })),
  };
}
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** A fake Google token address. */
function google(o: { email?: string; scope?: string; refresh?: string; status?: number } = {}) {
  const claims = {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    sub: "109876543210987654321",
    email: o.email ?? "Vincent@TraxoCapital.com",
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const body = { access_token: "ya29.FAKE", refresh_token: o.refresh ?? TOKEN, scope: o.scope ?? GRANTED, id_token: `${b64({})}.${b64(claims)}.c2ln`, error_description: "SECRET google text" };
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status: o.status ?? 200 }));
  vi.stubGlobal("fetch", f);
  return f;
}

type Opts = { state?: string; cookie?: string | null; query?: Record<string, string>; who?: Partial<typeof WHO> };
/** As the browser really comes back from Google: with the nonce cookie, without the SameSite strict session. */
function callback(o: Opts = {}): Request {
  const nonce = newNonce();
  const cookie = o.cookie === undefined ? nonce : o.cookie;
  const q = new URLSearchParams({ state: o.state ?? signDriveState({ nonce, ...WHO, ...o.who }), ...(o.query ?? { code: CODE }) });
  return new Request(`http://internal-host.example/api/monsoon/drive/callback?${q}`, { headers: cookie ? { cookie: `monsoon_d=${cookie}` } : {} });
}

async function pageOf(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  expect(res.headers.get("location")).toBeNull();
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  // The nonce is used up, whatever the answer.
  expect(res.headers.getSetCookie()).toEqual([expect.stringMatching(/^monsoon_d=;.*Path=\/api\/monsoon\/drive;.*Max-Age=0/)]);
  const html = await res.text();
  expect(html).toContain('<a href="/monsoon">');
  for (const hidden of ["SECRET", TOKEN, CODE, "ya29", "<script"]) expect(html).not.toContain(hidden);
  return html;
}
/** A page that says what to do, stays put, and stored nothing. */
async function expectRefused(o: Opts, text: string) {
  const html = await pageOf(await GET(callback(o)));
  expect(html).toContain(text);
  expect(html).not.toContain("http-equiv");
  expect(saveDriveLink).not.toHaveBeenCalled();
}
const AGAIN = "Go back to Monsoon and connect Google Drive again.";

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
  vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_ID", CLIENT_ID);
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_SECRET", "FAKE-client-secret-000000");
  vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", "https://quantcloud.com/api/monsoon/drive/callback");
  store.loadAccountRows.mockReset().mockResolvedValue(rows());
  store.evictAccount.mockReset();
  saveDriveLink.mockReset().mockResolvedValue(true);
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  google();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/monsoon/drive/callback", () => {
  it("answers 503 while Drive is off", async () => {
    vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", "");
    expect((await GET(callback())).status).toBe(503);
  });

  it("stores the link for the person and CRM in the state, and moves on to Monsoon", async () => {
    const html = await pageOf(await GET(callback()));
    expect(html).toContain('<meta http-equiv="refresh" content="0;url=/monsoon">');
    expect(saveDriveLink.mock.calls).toEqual([
      ["DB", { customerId: WHO.customerId, personId: WHO.personId, sessionNo: 7 }, "traxo", { refreshToken: TOKEN, accountEmail: "Vincent@TraxoCapital.com" }],
    ]);
    // Read from the database, not from a cached row that may predate a reset.
    expect(store.evictAccount).toHaveBeenCalledWith(WHO.customerId, WHO.personId);
  });

  it("a bad state or another browser's nonce stores nothing and never calls Google", async () => {
    const f = google();
    const nonce = newNonce();
    await expectRefused({ state: "made-up" }, AGAIN);
    await expectRefused({ state: signState({ nonce }), cookie: nonce }, AGAIN);
    await expectRefused({ state: signDriveState({ nonce, ...WHO }, Date.now() - 601_000), cookie: nonce }, AGAIN);
    await expectRefused({ cookie: newNonce() }, AGAIN);
    await expectRefused({ cookie: null }, AGAIN);
    expect(f).not.toHaveBeenCalled();
  });

  it("saying no at Google stores nothing", async () => {
    const f = google();
    await expectRefused({ query: { error: "access_denied" } }, AGAIN);
    expect(f).not.toHaveBeenCalled();
  });

  it("an old session number, or a suspended or missing person, stores nothing", async () => {
    for (const found of [rows({ sessionNo: 8 }), rows({ status: "suspended" }), null]) {
      store.loadAccountRows.mockResolvedValue(found);
      await expectRefused({}, "Sign in to Monsoon again");
    }
  });

  it("a seat reset between the check and the save shows the sign-in page, and does not move on", async () => {
    saveDriveLink.mockResolvedValue(false);
    const html = await pageOf(await GET(callback()));
    expect(html).toContain("Sign in to Monsoon again");
    expect(html).not.toContain("http-equiv");
  });

  it("a CRM that is no longer the person's own stores nothing", async () => {
    await expectRefused({ who: { pipelineKey: "zeroone" } }, "Sign in to Monsoon again");
  });

  it("another Google account is refused where the CRM has the person's mailbox", async () => {
    google({ email: "vincent@01.co" });
    await expectRefused({}, "Sign in as vincent@traxocapital.com.");
  });

  it("any Google account will do for a CRM without a mailbox, or another customer's CRM of the same key", async () => {
    google({ email: "gil@example.com" });
    await pageOf(await GET(callback({ who: { pipelineKey: "main" } })));
    store.loadAccountRows.mockResolvedValue(rows({}, "acme-co"));
    await pageOf(await GET(callback()));
    expect(saveDriveLink.mock.calls.map((c) => [c[2], (c[3] as { accountEmail: string }).accountEmail])).toEqual([
      ["main", "gil@example.com"],
      ["traxo", "gil@example.com"],
    ]);
  });

  it("without drive.file granted nothing is stored", async () => {
    google({ scope: "openid https://www.googleapis.com/auth/userinfo.email" });
    await expectRefused({}, "tick the box for Google Drive");
  });

  it("a grant broader than file-only gets its own sentence, not the one about the box", async () => {
    google({ scope: `${GRANTED} https://www.googleapis.com/auth/drive` });
    await expectRefused({}, "more access to your Drive than it needs");
    expect(await (await GET(callback())).text()).not.toContain("tick the box");
  });

  it("a refusal by Google, or no refresh token, stores nothing", async () => {
    google({ status: 400 });
    await expectRefused({}, AGAIN);
    google({ refresh: "" });
    await expectRefused({}, AGAIN);
  });

  it("a failed save says so and logs the error's name only", async () => {
    saveDriveLink.mockRejectedValue(new Error(`SECRET ${TOKEN}`));
    expect(await pageOf(await GET(callback()))).toContain(AGAIN);
    expect(logged.mock.calls).toEqual([["monsoon: Drive callback failed", "Error"]]);
  });
});
