import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listProfilePages = vi.fn();
vi.mock("@/lib/monsoon/contacts", () => ({ listProfilePages: (...a: unknown[]) => listProfilePages(...a) }));
const groupsReady = vi.fn();
const readSwitches = vi.fn();
vi.mock("@/lib/monsoon/groups", async (orig) => ({
  ...(await orig<typeof import("@/lib/monsoon/groups")>()),
  groupsReady: (...a: unknown[]) => groupsReady(...a),
  readSwitches: (...a: unknown[]) => readSwitches(...a),
}));

vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import type { Account } from "@/lib/monsoon/accounts/account";
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { GET } from "./route";

const fakeDb = { fake: true };
const PIPELINES = [
  { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", connected: true },
  { key: "zeroone", label: "Zero One", defaultRole: "investor", connected: true },
];
let withDb: MockInstance<Account["withDb"]>;
const ID = "11111111-1111-4111-8111-111111111111";
const BODY = { pages: [{ kind: "person", name: "Mia Chen" }], next: ID };

const get = (query: string) => new Request(`http://localhost/api/monsoon/contact-pages${query}`);

beforeEach(() => {
  const account = fakeAccount({ pipelines: PIPELINES, db: fakeDb });
  withDb = vi.spyOn(account, "withDb");
  signInAs(account);
  listProfilePages.mockReset().mockResolvedValue(BODY);
  groupsReady.mockReset().mockResolvedValue(false);
  readSwitches.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-13T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("GET /api/monsoon/contact-pages", () => {
  it("answers 401 when signed out and calls nothing", async () => {
    signOut();
    const res = await GET(get("?estate=traxo"));
    expect(res.status).toBe(401);
    expect(withDb).not.toHaveBeenCalled();
    expect(listProfilePages).not.toHaveBeenCalled();
  });

  it("answers 400 for an unknown estate", async () => {
    const res = await GET(get("?estate=qforce"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unknown estate" });
    expect(withDb).not.toHaveBeenCalled();
  });

  it("passes after, limit and today through", async () => {
    const res = await GET(get(`?estate=zeroone&after=${ID}&limit=5&today=2026-11-13`));
    expect(res.status).toBe(200);
    expect(listProfilePages).toHaveBeenCalledTimes(1);
    const [db, today, opts] = listProfilePages.mock.calls[0];
    expect(db).toBe(fakeDb);
    expect(today).toBe("2026-11-13");
    expect(opts).toMatchObject({ after: ID, limit: 5 });
  });

  it("leaves limit out when it is missing or not a positive number, and after null when empty", async () => {
    for (const q of ["", "&limit=abc", "&limit=0", "&limit=-3"]) {
      listProfilePages.mockClear();
      await GET(get(`?estate=traxo&after=${q}`));
      const opts = listProfilePages.mock.calls[0][2];
      expect(opts.after).toBeNull();
      expect(opts).not.toHaveProperty("limit");
    }
  });

  it("sends only the groups switched on for the Contacts list, when the CRM has groups", async () => {
    groupsReady.mockResolvedValue(true);
    readSwitches.mockResolvedValue({
      relationship: { contacts: true },
      intel: { contacts: true },
      audience: { contacts: false },
    });
    await GET(get("?estate=traxo"));
    expect(listProfilePages.mock.calls[0][2].groups).toEqual(["relationship", "intel"]);
  });

  it("answers { pages, next }", async () => {
    const res = await GET(get("?estate=traxo"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(BODY);
  });

  it("answers 502 without leaking details when the lookup throws", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    listProfilePages.mockRejectedValue(Object.assign(new Error("boom postgresql://user:hunter2@db/x Mia Chen"), { code: "08006" }));
    const res = await GET(get("?estate=zeroone"));
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "Could not reach the Zero One CRM" });
    expect(text).not.toContain("hunter2");
    const logged = JSON.stringify(log.mock.calls);
    for (const leak of ["hunter2", "boom", "Mia Chen"]) expect(logged).not.toContain(leak);
    expect(logged).toContain("08006");
  });
});
