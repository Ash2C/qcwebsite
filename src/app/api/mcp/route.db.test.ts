import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { encryptSecret } from "@/lib/monsoon/accounts/crypto";
import { hashSecret } from "@/lib/monsoon/connector/oauth";
import { createGrant, redeemCode, registerClient, setAccess } from "@/lib/monsoon/connector/store";
import * as store from "@/lib/monsoon/connector/store";
import * as tools from "@/lib/monsoon/connector/tools";
import { makeAccountsTestDb, makeTestDb } from "@/lib/monsoon/testing/db";
import { DELETE, GET, POST } from "./route";

vi.mock("@/lib/monsoon/connector/tools", async (original) => {
  const real = await original<typeof import("@/lib/monsoon/connector/tools")>();
  return { ...real, callTool: vi.fn(real.callTool) };
});
vi.mock("@/lib/monsoon/connector/store", async (original) => {
  const real = await original<typeof import("@/lib/monsoon/connector/store")>();
  return { ...real, reserveCall: vi.fn(real.reserveCall) };
});

const accounts = makeAccountsTestDb();
const crm = makeTestDb("mcp");
const otherCrm = makeTestDb("mcpother");
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const TOKEN = "live-access-token";
const LIMIT = "Too many requests. Try again shortly.";
const FAILED = "Monsoon could not answer. Try again.";

type Headers_ = Record<string, string>;
const post = (body: string, headers: Headers_ = {}, token: string | null = TOKEN) =>
  POST(
    new Request("https://internal.invalid/api/mcp", {
      method: "POST",
      body,
      headers: { "Content-Type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...headers },
    }),
  );
const rpc = (method: string, params?: unknown, headers: Headers_ = {}) =>
  post(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), headers);

async function call(name: string, args: unknown = {}): Promise<{ text: string; isError: boolean }> {
  const response = await rpc("tools/call", { name, arguments: args });
  expect(response.status).toBe(200);
  const { result } = await response.json();
  return { text: result.content[0].text, isError: result.isError };
}

describe.skipIf(!accounts.available)("POST /api/mcp", { timeout: 20_000 }, () => {
  let client: Client;
  let db: Client;
  let cid: string;
  let ann: string;
  const member = randomUUID();

  beforeAll(async () => {
    await accounts.reset();
    await crm.reset();
    client = await accounts.connect();
    db = await crm.connect();
    const org = randomUUID();
    const sam = randomUUID();
    await db.query("INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Raffles', 'raffles', 'test')", [org]);
    await db.query("INSERT INTO people (id, org_id, name, name_key, source) VALUES ($1, $2, 'Sam Ortiz', 'sam ortiz', 'test')", [sam, org]);
    await db.query("INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $2, 'investor', 'contacted', 'test')", [member, sam]);
  });
  afterAll(async () => {
    await client?.end();
    await db?.end();
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
    vi.stubEnv("MONSOON_MASTER_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", accounts.url());
    vi.stubEnv("MONSOON_CONNECTOR", "on");
    vi.stubEnv("MONSOON_CONNECTOR_ORIGIN", "https://example.test");
    await client.query("TRUNCATE connector_clients, activity, pipelines, people, customers CASCADE");
    cid = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    ann = (
      await client.query(
        "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'Ann', 'AN', 'h') RETURNING id",
        [cid],
      )
    ).rows[0].id;
    const main = (
      await client.query(
        "INSERT INTO pipelines (customer_id, key, label, default_role) VALUES ($1, 'main', 'Main', 'investor') RETURNING id",
        [cid],
      )
    ).rows[0].id;
    await client.query("UPDATE pipelines SET db_url_enc = $1 WHERE id = $2", [encryptSecret(crm.url(), cid, `pipeline:${main}`), main]);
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
  });
  afterEach(() => {
    vi.mocked(tools.callTool).mockClear();
    vi.mocked(store.reserveCall).mockClear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const activity = async () =>
    (await client.query("SELECT customer_id, person_id, pipeline_key, action, tool, app FROM activity ORDER BY at")).rows;
  const touches = async () => (await db.query("SELECT count(*)::int AS n FROM touches")).rows[0].n;
  const row = (tool: string) => ({ customer_id: cid, person_id: ann, pipeline_key: "main", action: "connector", tool, app: "Claude" });

  it("no token → 401 with WWW-Authenticate, before the body is read", async () => {
    const response = await post("not json", {}, null);
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("https://example.test/.well-known/oauth-protected-resource");
    expect((await post("x".repeat(100_001), {}, "wrong")).status).toBe(401);
  });

  it("GET and DELETE → 405", async () => {
    for (const handler of [GET, DELETE]) {
      const response = await handler();
      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe("POST");
    }
  });

  it("switch off → 404 for every method", async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "");
    expect((await rpc("ping")).status).toBe(404);
    expect((await rpc("ping", undefined, { origin: "https://evil.example" })).status).toBe(404);
    expect((await GET()).status).toBe(404);
  });

  it("Origin https://evil.example → 403; ours and the chat apps' pass", async () => {
    expect((await rpc("ping", undefined, { origin: "https://evil.example" })).status).toBe(403);
    expect((await rpc("ping", undefined, { origin: "null" })).status).toBe(403);
    for (const origin of ["https://example.test", "https://claude.ai", "https://chatgpt.com"]) {
      expect((await rpc("ping", undefined, { origin })).status).toBe(200);
    }
  });

  it("an MCP-Protocol-Version we do not serve → 400, after sign-in", async () => {
    const headers = { "MCP-Protocol-Version": "2026-07-28" };
    expect((await rpc("ping", undefined, headers)).status).toBe(400);
    expect((await post("{}", headers, null)).status).toBe(401);
    expect((await rpc("ping", undefined, { "MCP-Protocol-Version": "2025-03-26" })).status).toBe(200);
  });

  it("a body over 100,000 bytes → 413", async () => {
    expect((await post("x".repeat(100_001))).status).toBe(413);
  });

  it("answers JSON, and a notification with 202 and no body", async () => {
    const ping = await rpc("ping");
    expect(ping.headers.get("Content-Type")).toContain("application/json");
    expect(await ping.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    const note = await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(note.status).toBe(202);
    expect(await note.text()).toBe("");
  });

  it("tools/list returns eleven tools and records no call", async () => {
    const { result } = await (await rpc("tools/list")).json();
    expect(result.tools).toHaveLength(11);
    expect(await activity()).toEqual([]);
  });

  it("tools/call find_contacts returns text and writes one activity row with tool and app and no arguments", async () => {
    const out = await call("find_contacts", { query: "Sam" });
    expect(out.isError).toBe(false);
    expect(out.text).toContain("Sam Ortiz");
    expect(await activity()).toEqual([row("find_contacts")]);
    const whole = (await client.query("SELECT row_to_json(a)::text AS t FROM activity a")).rows[0].t;
    expect(whole).not.toContain("query");
  });

  it("gives the tool what is left of 50 seconds", async () => {
    await call("list_pipelines");
    const remaining = vi.mocked(tools.callTool).mock.calls[0][3]();
    expect(remaining).toBeGreaterThan(30_000);
    expect(remaining).toBeLessThanOrEqual(50_000);
  });

  it("tools/call propose_note → isError and no touches row added", async () => {
    const before = await touches();
    expect(await call("propose_note", { member_id: member, text: "x" })).toEqual({ text: "Unknown tool.", isError: true });
    expect(await touches()).toBe(before);
    // Recorded and counted, but the app's own word for the tool is not kept.
    expect(await activity()).toEqual([row("unknown")]);
  });

  it("records the named pipeline only when it is one of the person's", async () => {
    await call("pipeline_summary", { pipeline: "somewhere private" });
    expect(await activity()).toEqual([row("pipeline_summary")]);
  });

  it("a tool that throws still answers a result with isError, is recorded, and logs no message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(tools.callTool).mockRejectedValueOnce(new TypeError("secret detail"));
    expect(await call("find_contacts", { query: "Sam" })).toEqual({ text: FAILED, isError: true });
    expect(log.mock.calls).toEqual([["monsoon: connector tool failed", "find_contacts", "TypeError"]]);
    expect(await activity()).toEqual([row("find_contacts")]);
  });

  it("the 61st call in a minute is refused with the limit message and the tool is not run", async () => {
    await client.query(
      "INSERT INTO activity (customer_id, person_id, action) SELECT $1, $2, 'connector' FROM generate_series(1, 60)",
      [cid, ann],
    );
    expect(await call("find_contacts", { query: "Sam" })).toEqual({ text: LIMIT, isError: true });
    expect(tools.callTool).not.toHaveBeenCalled();
    expect(await activity()).toHaveLength(60);
  });

  it("calls made at once cannot pass the limit", async () => {
    await client.query(
      "INSERT INTO activity (customer_id, person_id, action) SELECT $1, $2, 'connector' FROM generate_series(1, 58)",
      [cid, ann],
    );
    const out = await Promise.all(Array.from({ length: 6 }, () => call("find_contacts", { query: "Sam" })));
    expect(out.filter((o) => o.text === LIMIT)).toHaveLength(4);
    expect(await activity()).toHaveLength(60);
  });

  it("one customer's token reaches that customer's CRM only, though both have a pipeline key main", async () => {
    await otherCrm.reset();
    const theirs = randomUUID();
    const other = await otherCrm.connect();
    try {
      const org = randomUUID();
      const person = randomUUID();
      await other.query("INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Borealis', 'borealis', 'test')", [org]);
      await other.query("INSERT INTO people (id, org_id, name, name_key, source) VALUES ($1, $2, 'Sam Berg', 'sam berg', 'test')", [person, org]);
      await other.query("INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $2, 'investor', 'contacted', 'test')", [theirs, person]);
    } finally {
      await other.end();
    }
    const beta = (await client.query("INSERT INTO customers (code, name) VALUES ('beta-co', 'Beta') RETURNING id")).rows[0].id;
    const main = (
      await client.query(
        "INSERT INTO pipelines (customer_id, key, label, default_role) VALUES ($1, 'main', 'Main', 'investor') RETURNING id",
        [beta],
      )
    ).rows[0].id;
    await client.query("UPDATE pipelines SET db_url_enc = $1 WHERE id = $2", [encryptSecret(otherCrm.url(), beta, `pipeline:${main}`), main]);

    const found = await call("find_contacts", { query: "Sam", pipeline: "main" });
    expect(found.isError).toBe(false);
    expect(found.text).toContain("Sam Ortiz");
    expect(found.text).not.toContain("Sam Berg");
    const reached = await call("get_contact", { member_id: theirs, pipeline: "main" });
    expect(reached.isError).toBe(true);
    expect(reached.text).toContain("No such contact.");
    expect(reached.text).not.toContain("Berg");
  });

  it("when the call cannot be counted the tool is not run", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(store.reserveCall).mockRejectedValueOnce(new Error("secret detail"));
    expect(await call("find_contacts", { query: "Sam" })).toEqual({ text: FAILED, isError: true });
    expect(tools.callTool).not.toHaveBeenCalled();
    expect(log.mock.calls).toEqual([["monsoon: connector call not counted", "find_contacts", "Error"]]);
  });
});
