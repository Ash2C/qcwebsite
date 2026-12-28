import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { makeAccountsTestDb } from "../testing/db";
import { overLimit, requireConnector, unauthorized } from "./access";
import { hashSecret } from "./oauth";
import { createGrant, redeemCode, registerClient, revokeGrant, setAccess } from "./store";

const db = makeAccountsTestDb();
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const TOKEN = "live-access-token";

const request = (token: string | null = TOKEN) =>
  new Request("https://internal.invalid/api/mcp", {
    method: "POST",
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });

describe.skipIf(!db.available)("connector account check", () => {
  let client: Client;
  let cid: string;
  let ann: string;
  let grantId: string;

  beforeAll(async () => {
    await db.reset();
    client = await db.connect();
  });
  afterAll(async () => {
    await client?.end();
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 1).toString("base64"));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", db.url());
    vi.stubEnv("MONSOON_CONNECTOR", "on");
    vi.stubEnv("MONSOON_CONNECTOR_ORIGIN", "https://example.test");
    await client.query("TRUNCATE connector_clients, activity, people, customers CASCADE");
    cid = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    ann = (
      await client.query(
        "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'Ann', 'AN', 'h') RETURNING id",
        [cid],
      )
    ).rows[0].id;
    const app = (await registerClient("Claude", [REDIRECT])).id;
    await setAccess(ann, true);
    await createGrant({
      customerId: cid,
      personId: ann,
      clientId: app,
      sessionNo: 1,
      timeZone: "Asia/Taipei",
      codeHash: "code",
      challenge: "challenge",
      redirectUri: REDIRECT,
    });
    await redeemCode("code", { accessHash: hashSecret(TOKEN), refreshHash: "r" });
    grantId = (await client.query("SELECT id FROM connector_grants")).rows[0].id;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function status(req: Request = request()): Promise<number> {
    const r = await requireConnector(req);
    return r.ok ? 200 : r.response.status;
  }

  /** Accepted, then refused once `change` has happened, with no cache cleared in between. */
  async function refusedAfter(change: () => Promise<unknown>): Promise<void> {
    expect(await status()).toBe(200);
    await change();
    expect(await status()).toBe(401);
  }

  it("a live token gives the account and Taipei's date", async () => {
    // Only the clock of this process: the token's expiry is judged by the database's own.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T20:00:00Z") });
    const r = await requireConnector(request());
    if (!r.ok) throw new Error(`refused: ${r.response.status}`);
    expect(r.caller.account.person).toEqual({ id: ann, name: "Ann", ownerKey: "AN" });
    expect(r.caller.account.customer.id).toBe(cid);
    expect(r.caller.grant).toMatchObject({ id: grantId, clientName: "Claude", personId: ann });
    expect(r.caller).toMatchObject({ today: "2026-03-02", offsetMinutes: 480, nowMs: Date.parse("2026-03-01T20:00:00Z") });
  });

  it("notes that the grant was used", async () => {
    expect(await status()).toBe(200);
    await vi.waitFor(async () => {
      const row = await client.query("SELECT last_used_at FROM connector_grants");
      expect(row.rows[0].last_used_at).not.toBeNull();
    });
  });

  it("refuses no token and an unknown token", async () => {
    expect(await status(request(null))).toBe(401);
    expect(await status(request("some-other-token"))).toBe(401);
  });

  it("session_no bumped → 401", async () => {
    await refusedAfter(() => client.query("UPDATE people SET session_no = session_no + 1"));
  });

  it("person suspended → 401", async () => {
    await refusedAfter(() => client.query("UPDATE people SET status = 'suspended'"));
  });

  it("customer suspended → 401", async () => {
    await refusedAfter(() => client.query("UPDATE customers SET status = 'suspended'"));
  });

  it("connector_access removed → 401", async () => {
    await refusedAfter(() => setAccess(ann, false));
  });

  it("access off with the grant still live → 401", async () => {
    await refusedAfter(() => client.query("UPDATE connector_access SET enabled = false"));
  });

  it("grant revoked → 401", async () => {
    await refusedAfter(async () => expect(await revokeGrant(grantId, ann)).toBe(true));
  });

  it("access token expired → 401", async () => {
    await refusedAfter(() => client.query("UPDATE connector_grants SET access_expires = now() - interval '1 second'"));
  });

  it("switch off → 404", async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "");
    expect(await status()).toBe(404);
    expect(await status(request(null))).toBe(404);
  });

  it("an unreachable accounts database → 502, logging no message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgres://u:secret@127.0.0.1:1/accounts");
    expect(await status()).toBe(502);
    expect(log).toHaveBeenCalledWith("monsoon: connector account lookup failed", "Error", "ECONNREFUSED");
  });

  it("the 401 carries the resource_metadata header", async () => {
    const expected = 'Bearer resource_metadata="https://example.test/.well-known/oauth-protected-resource"';
    expect(unauthorized().status).toBe(401);
    expect(unauthorized().headers.get("WWW-Authenticate")).toBe(expected);
    const r = await requireConnector(request(null));
    if (r.ok) throw new Error("accepted");
    expect(r.response.headers.get("WWW-Authenticate")).toBe(expected);
  });

  const calls = (n: number, ago: string) =>
    client.query(
      `INSERT INTO activity (customer_id, person_id, action, at)
       SELECT $1, $2, 'connector', now() - $3::interval FROM generate_series(1, $4)`,
      [cid, ann, ago, n],
    );

  it("overLimit is true at 60 calls in the last minute", async () => {
    await calls(59, "1 second");
    await calls(5, "2 minutes");
    expect(await overLimit(ann)).toBe(false);
    await calls(1, "1 second");
    expect(await overLimit(ann)).toBe(true);
  });

  it("overLimit is true at 2,000 calls in the last 24 hours", async () => {
    await calls(1999, "1 hour");
    await calls(5, "25 hours");
    expect(await overLimit(ann)).toBe(false);
    await calls(1, "1 hour");
    expect(await overLimit(ann)).toBe(true);
  });
});
