import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
vi.mock("@/lib/monsoon/accounts/store", () => ({ withAccountsDb: vi.fn(async (fn: (db: unknown) => unknown) => fn("accounts db")) }));
vi.mock("@/lib/monsoon/drive/link", () => ({ loadDriveLink: vi.fn(), clearDriveLink: vi.fn() }));
vi.mock("@/lib/monsoon/accounts/profile", () => ({ loadAskContext: vi.fn(async () => null) }));
vi.mock("@/lib/monsoon/research-subject", () => ({ readSubject: vi.fn() }));
vi.mock("@/lib/monsoon/drive/folder", async (original) => ({ ...(await original<object>()), ensureFolders: vi.fn() }));
import { withAccountsDb } from "@/lib/monsoon/accounts/store";
import type { Account } from "@/lib/monsoon/accounts/account";
import { signSession } from "@/lib/monsoon/auth";
import { ensureFolders } from "@/lib/monsoon/drive/folder";
import { clearDriveLink, loadDriveLink } from "@/lib/monsoon/drive/link";
import { readSubject } from "@/lib/monsoon/research-subject";
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { DRIVE_FOLDER, fakeDrive, type FakeItem } from "@/lib/monsoon/testing/drive";
import { GET, POST } from "./route";

const WHO = { customerId: "00000000-0000-4000-8000-000000000001", personId: "00000000-0000-4000-8000-000000000002" };
const LINK = { ...WHO, pipelineKey: "traxo", refreshToken: "1//0gDRIVE", accountEmail: "a@b.co", monsoonFolderId: "monsoon", sendFolderId: "send", setAt: new Date() };
const FILE_ONLY = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.file";
const AGAIN = "Google Drive could not be reached. Try again.";
const cookie = (claims: object = {}) => `monsoon_session=${signSession({ ...WHO, sessionNo: 7, ...claims })}`;
const get = (query = "?estate=traxo", c = cookie()) => new Request(`https://x.example/api/monsoon/drive/files${query}`, { headers: { cookie: c } });
const post = (body: unknown, c = cookie()) =>
  new Request("https://x.example/api/monsoon/drive/files", { method: "POST", headers: { cookie: c }, body: typeof body === "string" ? body : JSON.stringify(body) });
const act = (action: string, over: object = {}) => POST(post({ estate: "traxo", action, ...over }));

let account: Account;
let drive: ReturnType<typeof fakeDrive>;
let token: () => Response;
let logged: ReturnType<typeof vi.spyOn>;
const refreshes: string[] = [];
const file = (id: string, parent = "send", over: Partial<FakeItem> = {}): FakeItem => ({ id, name: `${id}.pdf`, parent, ...over });
const reply = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
  vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_ID", "1234-fake.apps.googleusercontent.com");
  vi.stubEnv("MONSOON_GOOGLE_CLIENT_SECRET", "FAKE-client-secret-000000");
  vi.stubEnv("MONSOON_DRIVE_REDIRECT_URI", "https://quantcloud.com/api/monsoon/drive/callback");
  vi.stubEnv("MONSOON_PICKER_KEY", "FAKE-picker-key");
  account = signInAs(fakeAccount({ pipelines: [{ key: "traxo", label: "Traxo", defaultRole: "investor", connected: true }] }));
  vi.mocked(loadDriveLink).mockReset().mockResolvedValue({ current: true, link: LINK });
  vi.mocked(clearDriveLink).mockReset().mockResolvedValue({ current: true, removed: true });
  vi.mocked(ensureFolders).mockReset().mockResolvedValue({ monsoonId: "monsoon", sendId: "send" });
  vi.mocked(withAccountsDb).mockClear();
  drive = fakeDrive([{ id: "send", name: "Ready to send", parent: "monsoon", mimeType: DRIVE_FOLDER }, file("a"), file("outside", "monsoon"), file("mine", "root")]);
  token = reply({ access_token: "ya29.DRIVE", scope: FILE_ONLY });
  refreshes.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (u: string | URL | Request, i?: RequestInit) => {
    if (!String(u).startsWith("https://oauth2.googleapis.com/token")) return drive.fetchFn(u, i);
    refreshes.push(new URLSearchParams(i?.body as string).get("refresh_token") ?? "");
    return token();
  }));
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  // Whatever happened: no token, file name or text of Google's in a log.
  expect(JSON.stringify(logged.mock.calls)).not.toMatch(/ya29|1\/\/0g|SECRET|\.pdf|FAKE/);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("off", () => {
  it("answers off, and asks no database and no Google, while a setting is missing", async () => {
    for (const name of ["MONSOON_PICKER_KEY", "MONSOON_DRIVE_REDIRECT_URI", "MONSOON_GOOGLE_CLIENT_ID"]) {
      const before = process.env[name] as string;
      vi.stubEnv(name, "");
      const res = await GET(get());
      expect([res.status, await res.json()], name).toEqual([200, { state: "off" }]);
      expect((await act("picker")).status).toBe(503);
      vi.stubEnv(name, before);
    }
    expect(withAccountsDb).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("who may ask", () => {
  const all = () => [GET(get()), act("picker"), act("add", { picked: ["mine"] }), act("disconnect")];
  it("needs a signed-in person whose own session cookie it is", async () => {
    expect((await GET(get("?estate=traxo", cookie({ personId: "00000000-0000-4000-8000-000000000009" })))).status).toBe(401);
    signOut();
    for (const res of await Promise.all(all())) expect(res.status).toBe(401);
    expect(withAccountsDb).not.toHaveBeenCalled();
  });

  it("answers 401 to every action once the database says the session is not the current one", async () => {
    vi.mocked(loadDriveLink).mockResolvedValue({ current: false, link: null });
    vi.mocked(clearDriveLink).mockResolvedValue({ current: false, removed: false });
    for (const res of await Promise.all(all())) expect(res.status).toBe(401);
    expect(vi.mocked(loadDriveLink).mock.calls).toEqual(Array(3).fill(["accounts db", { ...WHO, sessionNo: 7 }, "traxo"]));
    expect(vi.mocked(clearDriveLink).mock.calls).toEqual([["accounts db", { ...WHO, sessionNo: 7 }, "traxo"]]);
    expect(account.record).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a CRM that is not theirs, a bad body and an unknown action", async () => {
    for (const q of ["", "?estate=zeroone"]) expect((await GET(get(q))).status).toBe(400);
    for (const body of ["{", "[]", { action: "picker" }, { estate: "zeroone", action: "picker" }, { estate: "traxo", action: "share" }]) {
      expect((await POST(post(body))).status, JSON.stringify(body)).toBe(400);
    }
    expect((await POST(post({ estate: "traxo", action: "picker", x: "x".repeat(10_000) }))).status).toBe(413);
    expect(withAccountsDb).not.toHaveBeenCalled();
  });
});

describe("GET", () => {
  it("lists what is in Ready to send", async () => {
    const res = await GET(get());
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ state: "ready", files: [{ id: "a", name: "a.pdf" }], more: false });
    expect(JSON.stringify(body)).not.toMatch(/ya29|1\/\/0g|FAKE/);
    expect(refreshes).toEqual(["1//0gDRIVE"]);
    expect(account.record).not.toHaveBeenCalled();
  });

  it("says connect without a link, and when Google has ended it; the row stays", async () => {
    token = reply({ error: "invalid_grant" }, 400);
    expect(await (await GET(get())).json()).toEqual({ state: "connect" });
    expect(clearDriveLink).not.toHaveBeenCalled();
    vi.mocked(loadDriveLink).mockResolvedValue({ current: true, link: null });
    vi.mocked(fetch).mockClear();
    expect(await (await GET(get())).json()).toEqual({ state: "connect" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says plainly that Drive could not be reached for anything else", async () => {
    token = reply({ error: "SECRET" }, 500);
    const res = await GET(get());
    expect([res.status, await res.json()]).toEqual([502, { error: AGAIN }]);
    token = reply({ access_token: "ya29.DRIVE", scope: FILE_ONLY });
    vi.mocked(ensureFolders).mockRejectedValue(new Error("SECRET 1//0g deck.pdf"));
    expect((await GET(get())).status).toBe(502);
    expect(logged).toHaveBeenCalled();
  });
});

describe("the Picker's token", () => {
  it("comes from the Drive connection, with the folder, the key and the app's number, and is not kept anywhere", async () => {
    const res = await act("picker");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ token: "ya29.DRIVE", folderId: "send", apiKey: "FAKE-picker-key", appId: "1234" });
    expect(refreshes).toEqual(["1//0gDRIVE"]);
    expect(logged).not.toHaveBeenCalled();
  });

  it("is given only when its scopes are known and file-only", async () => {
    for (const scope of [undefined, `${FILE_ONLY} https://www.googleapis.com/auth/drive`, `${FILE_ONLY} https://www.googleapis.com/auth/gmail.readonly`]) {
      token = reply({ access_token: "ya29.DRIVE", scope });
      const res = await act("picker");
      expect([res.status, await res.json()], String(scope)).toEqual([502, { error: AGAIN }]);
    }
  });

  it("asks to connect again when the connection has ended", async () => {
    token = reply({ error: "invalid_grant" }, 400);
    const res = await act("picker");
    expect([res.status, await res.json()]).toEqual([409, { state: "connect" }]);
  });
});

describe("adding", () => {
  it("copies the picked files and records one row", async () => {
    const res = await act("add", { picked: ["mine", "a", "unseen"] });
    expect(await res.json()).toEqual({ copied: ["mine.pdf"], already: ["a.pdf"], failed: [{ id: "unseen", name: null, reason: "failed" }] });
    expect(vi.mocked(account.record).mock.calls).toEqual([["drive_add", "traxo"]]);
  });

  it("takes one to ten files", async () => {
    for (const picked of [undefined, [], "a", [1], Array(11).fill("a"), ["x".repeat(201)]]) expect((await act("add", { picked })).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("disconnecting", () => {
  it("removes the link only and records one row", async () => {
    const res = await act("disconnect");
    expect([res.status, await res.json()]).toEqual([200, { state: "connect" }]);
    expect(clearDriveLink).toHaveBeenCalledWith("accounts db", { ...WHO, sessionNo: 7 }, "traxo");
    expect(vi.mocked(account.record).mock.calls).toEqual([["drive_disconnect", "traxo"]]);
    expect(loadDriveLink).not.toHaveBeenCalled(); // so a link that cannot be read can go too
    expect(fetch).not.toHaveBeenCalled();
  });

  it("without a link it is done already", async () => {
    vi.mocked(clearDriveLink).mockResolvedValue({ current: true, removed: false });
    expect((await act("disconnect")).status).toBe(200);
    expect(account.record).not.toHaveBeenCalled();
  });
});

describe("whose", () => {
  const JOE = "aaaaaaaa-1111-4111-8111-111111111111";
  const query = vi.fn();
  const whose = async (over: object = {}) => {
    const res = await act("whose", { personId: JOE, name: "Intro Falcon.pdf", ...over });
    return [res.status, await res.json()];
  };
  beforeEach(() => {
    query.mockReset().mockImplementation(async (sql: string) => ({ rows: /FROM orgs/.test(sql) ? [{ name: "Joe Marlowe" }, { name: "Falcon Group" }] : [] }));
    account = signInAs(fakeAccount({ db: { query }, pipelines: [{ key: "traxo", label: "Traxo", defaultRole: "investor", connected: true }] }));
    vi.mocked(readSubject).mockReset().mockResolvedValue({ ok: true, subject: { name: "Joe Marlowe", company: null } } as never);
  });

  it("says whether a file's name belongs to another contact of this CRM", async () => {
    expect(await whose()).toEqual([200, { foreign: true }]);
    expect(await whose({ name: "Intro Marlowe.pdf" })).toEqual([200, { foreign: false }]);
    vi.mocked(readSubject).mockResolvedValue({ ok: true, subject: { name: "Sara Haddad", company: "Falcon Group" } } as never);
    expect(await whose()).toEqual([200, { foreign: false }]);
    expect(vi.mocked(readSubject).mock.calls[0][1]).toEqual({ personId: JOE });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("knows nothing about someone who is not in the CRM, and says so when it cannot be read", async () => {
    vi.mocked(readSubject).mockResolvedValue({ ok: false, reason: "missing" });
    expect(await whose({ name: "Intro Marlowe.pdf" })).toEqual([200, { foreign: true }]);
    query.mockRejectedValue(new Error("SECRET"));
    expect((await whose())[0]).toBe(502);
  });

  it("needs a person, a name and the current session", async () => {
    expect((await whose({ personId: 5 }))[0]).toBe(400);
    expect((await whose({ name: undefined }))[0]).toBe(400);
    vi.mocked(loadDriveLink).mockResolvedValue({ current: false, link: null });
    expect((await whose())[0]).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});
