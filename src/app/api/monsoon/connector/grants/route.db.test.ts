import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { signSession } from "@/lib/monsoon/auth";
import { createGrant, grantForAccess, listGrants, redeemCode, registerClient, setAccess } from "@/lib/monsoon/connector/store";
import { makeAccountsTestDb } from "@/lib/monsoon/testing/db";
import { DELETE, GET } from "./route";

const db = makeAccountsTestDb();
const ORIGIN = "https://quantcloud.com";
const URL_ = "http://internal-host.example/api/monsoon/connector/grants";

describe.skipIf(!db.available)("/api/monsoon/connector/grants", { timeout: 20_000 }, () => {
  let client: Client;
  let cid: string;
  let ann: string;
  let bob: string;
  let app: string;

  beforeAll(async () => {
    await db.reset();
    client = await db.connect();
  });
  afterAll(async () => {
    await client?.end();
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "on");
    vi.stubEnv("MONSOON_CONNECTOR_ORIGIN", ORIGIN);
    vi.stubEnv("MONSOON_MASTER_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", db.url());
    await client.query("TRUNCATE connector_clients, activity, people, customers CASCADE");
    cid = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    const person = async (name: string, owner: string): Promise<string> =>
      (
        await client.query(
          "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash, session_no) VALUES ($1, $2, $3, 'h', 1) RETURNING id",
          [cid, name, owner],
        )
      ).rows[0].id;
    ann = await person("Ann", "AN");
    bob = await person("Bob", "BO");
    app = (await registerClient("Claude", ["https://claude.ai/api/mcp/auth_callback"])).id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  /** A live connection of the person's; returns its id. Its access token hash is `access-<code>`. */
  async function connect(personId: string, code: string): Promise<string> {
    await setAccess(personId, true);
    await createGrant({
      customerId: cid,
      personId,
      clientId: app,
      sessionNo: 1,
      timeZone: "Asia/Taipei",
      codeHash: code,
      challenge: "c",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
    });
    await redeemCode(code, { accessHash: `access-${code}`, refreshHash: `refresh-${code}` });
    return (await listGrants(personId))[0].id;
  }

  type Opts = { session?: string | null; origin?: string | null };
  function headers({ session = ann, origin = ORIGIN }: Opts): Record<string, string> {
    return {
      ...(session === null ? {} : { cookie: `monsoon_session=${signSession({ customerId: cid, personId: session, sessionNo: 1 })}` }),
      ...(origin === null ? {} : { origin }),
    };
  }
  const list = (o: Opts = {}) => GET(new Request(URL_, { headers: headers(o) }));
  const remove = (id: unknown, o: Opts = {}) =>
    DELETE(new Request(URL_, { method: "DELETE", headers: headers(o), body: JSON.stringify({ id }) }));
  const disconnects = async () =>
    (await client.query("SELECT person_id, tool, app, pipeline_key FROM activity WHERE action = 'connector_disconnect'")).rows;

  it("GET is empty and not enabled without connector_access", async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ enabled: false, address: "quantcloud.com/api/mcp", apps: [] });
  });

  it("GET lists the person's live grant and not another person's", async () => {
    const id = await connect(ann, "a");
    await connect(bob, "b");
    // 18:00 UTC is already the next day in the grant's zone.
    await client.query("UPDATE connector_grants SET created_at = '2026-12-05T18:00:00Z' WHERE id = $1", [id]);
    expect(await (await list()).json()).toEqual({
      enabled: true,
      address: "quantcloud.com/api/mcp",
      apps: [{ id, name: "Claude", connectedOn: "2026-12-06" }],
    });
  });

  it("GET leaves out an app connected before the person was suspended and resumed", async () => {
    await connect(ann, "a");
    // Suspending ends the person's sessions; resuming does not bring the old number back.
    await client.query("UPDATE people SET session_no = 2 WHERE id = $1", [ann]);
    const session = signSession({ customerId: cid, personId: ann, sessionNo: 2 });
    const res = await GET(new Request(URL_, { headers: { cookie: `monsoon_session=${session}` } }));
    expect(res.status).toBe(200);
    expect((await res.json()).apps).toEqual([]);
  });

  it("DELETE revokes it and the access token stops resolving", async () => {
    const id = await connect(ann, "a");
    expect(await grantForAccess("access-a")).not.toBeNull();
    const res = await remove(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await grantForAccess("access-a")).toBeNull();
    expect(await disconnects()).toEqual([{ person_id: ann, tool: null, app: "Claude", pipeline_key: null }]);
  });

  it("DELETE of another person's grant → 404", async () => {
    const theirs = await connect(bob, "b");
    expect((await remove(theirs)).status).toBe(404);
    expect((await remove("not-an-id")).status).toBe(404);
    expect((await remove(7)).status).toBe(404);
    expect(await grantForAccess("access-b")).not.toBeNull();
    expect(await disconnects()).toEqual([]);
  });

  it("DELETE from another origin, or none → 403 and nothing changes", async () => {
    const id = await connect(ann, "a");
    expect((await remove(id, { origin: "https://evil.example" })).status).toBe(403);
    expect((await remove(id, { origin: null })).status).toBe(403);
    expect(await grantForAccess("access-a")).not.toBeNull();
  });

  it("without a session → 401", async () => {
    const id = await connect(ann, "a");
    expect((await list({ session: null })).status).toBe(401);
    expect((await remove(id, { session: null })).status).toBe(401);
    expect(await grantForAccess("access-a")).not.toBeNull();
  });

  it("with the switch off both answer 404", async () => {
    const id = await connect(ann, "a");
    vi.stubEnv("MONSOON_CONNECTOR", "off");
    expect((await list()).status).toBe(404);
    expect((await remove(id)).status).toBe(404);
    expect(await grantForAccess("access-a")).not.toBeNull();
  });
});
