import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { hashAddress } from "@/lib/monsoon/accounts/crypto";
import { findClient } from "@/lib/monsoon/connector/store";
import { makeAccountsTestDb } from "@/lib/monsoon/testing/db";
import { POST } from "./route";

const db = makeAccountsTestDb();
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

function post(body: unknown, address = "203.0.113.7"): Request {
  return new Request("http://localhost/api/monsoon/connector/register", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json", "x-real-ip": address },
  });
}

describe.skipIf(!db.available)("POST /api/monsoon/connector/register", { timeout: 20_000 }, () => {
  let client: Client;

  beforeAll(async () => {
    await db.reset();
    client = await db.connect();
  });
  afterAll(async () => {
    await client?.end();
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "on");
    vi.stubEnv("MONSOON_MASTER_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", db.url());
    await client.query("TRUNCATE connector_clients, sign_in_attempts CASCADE");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const clients = async () => (await client.query("SELECT count(*)::int AS n FROM connector_clients")).rows[0].n as number;

  it("register accepts the first allowed redirect", async () => {
    const res = await POST(post({ client_name: "  Claude  ", redirect_uris: [REDIRECT] }));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({
      client_id: expect.any(String),
      client_name: "Claude",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    expect(await findClient(body.client_id)).toEqual({ id: body.client_id, name: "Claude", redirectUris: [REDIRECT] });
  });

  it("names a nameless app 'Chat app' and cuts a long name to 100 characters", async () => {
    for (const client_name of [undefined, "   ", 7]) {
      const res = await POST(post({ client_name, redirect_uris: [REDIRECT] }));
      expect((await res.json()).client_name).toBe("Chat app");
    }
    const res = await POST(post({ client_name: "a\u0000" + "b".repeat(200), redirect_uris: [REDIRECT] }));
    expect(res.status).toBe(201);
    expect((await res.json()).client_name).toBe("a" + "b".repeat(99));
  });

  it("strips invisible format characters from the name", async () => {
    // A right-to-left override, a zero-width space and joiner, an isolate and a byte-order mark.
    const res = await POST(post({ client_name: "\u202eCla\u200bu\u200dde\u2066\ufeff", redirect_uris: [REDIRECT] }));
    expect((await res.json()).client_name).toBe("Claude");
  });

  it("register refuses https://evil.example/cb", async () => {
    const res = await POST(post({ redirect_uris: ["https://evil.example/cb"] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_redirect_uri" });
    expect(await clients()).toBe(0);
  });

  it("refuses a missing, empty, oversized or partly foreign list of redirects", async () => {
    const long = `http://localhost:8080/${"a".repeat(479)}`;
    expect(long.length).toBe(501);
    for (const redirect_uris of [
      undefined,
      REDIRECT,
      [],
      [7],
      Array.from({ length: 6 }, () => REDIRECT),
      [REDIRECT, "https://evil.example/cb"],
      [long],
    ]) {
      const res = await POST(post({ redirect_uris }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_redirect_uri" });
    }
    expect((await POST(post({ redirect_uris: [long.slice(0, 500)] }))).status).toBe(201);
    expect(await clients()).toBe(1);
  });

  it("refuses a body that is not JSON or is over 10,000 bytes", async () => {
    const bad = await POST(post("{"));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_client_metadata" });
    const big = await POST(post({ redirect_uris: [REDIRECT], pad: "x".repeat(10_000) }));
    expect(big.status).toBe(413);
    expect(await clients()).toBe(0);
  });

  it("allows 20 registrations an hour from one address", async () => {
    const body = { redirect_uris: [REDIRECT] };
    const first = await Promise.all(Array.from({ length: 20 }, () => POST(post(body))));
    expect(first.map((r) => r.status)).toEqual(Array(20).fill(201));
    const over = await POST(post(body));
    expect(over.status).toBe(429);
    expect(await clients()).toBe(20);
    expect((await POST(post(body, "198.51.100.1"))).status).toBe(201);
    const rows = await client.query(
      "SELECT DISTINCT code FROM sign_in_attempts WHERE address_hash = $1",
      [hashAddress("203.0.113.7")],
    );
    expect(rows.rows).toEqual([{ code: "connector:register" }]);
    // A refusal does not extend the limit: an hour on, the address may register again.
    await client.query("UPDATE sign_in_attempts SET at = now() - interval '61 minutes' WHERE ok = false");
    expect((await POST(post(body))).status).toBe(201);
  });

  it("allows 200 registrations an hour from all addresses together", async () => {
    await client.query(
      `INSERT INTO sign_in_attempts (code, address_hash, ok)
       SELECT 'connector:register', 'elsewhere-' || n, false FROM generate_series(1, 199) n`,
    );
    const body = { redirect_uris: [REDIRECT] };
    expect((await POST(post(body))).status).toBe(201);
    const over = await POST(post(body, "198.51.100.1"));
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ error: "too_many_requests" });
    expect(await clients()).toBe(1);
  });

  it("answers server_error and logs no message when the database cannot be reached", async () => {
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await POST(post({ redirect_uris: [REDIRECT] }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_error" });
    expect(log.mock.calls.flat().join(" ")).not.toContain("127.0.0.1");
  });
});
