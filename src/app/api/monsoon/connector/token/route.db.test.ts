import { createHash, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { hashSecret, newSecret } from "@/lib/monsoon/connector/oauth";
import { createGrant, grantForAccess, listGrants, registerClient } from "@/lib/monsoon/connector/store";
import { makeAccountsTestDb } from "@/lib/monsoon/testing/db";
import { POST } from "./route";

const db = makeAccountsTestDb();
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

function post(fields: Record<string, string> | string, type = "application/x-www-form-urlencoded"): Request {
  return new Request("http://localhost/api/monsoon/connector/token", {
    method: "POST",
    body: typeof fields === "string" ? fields : new URLSearchParams(fields).toString(),
    headers: { "Content-Type": type },
  });
}

describe.skipIf(!db.available)("POST /api/monsoon/connector/token", { timeout: 20_000 }, () => {
  let client: Client;
  let ann: string;
  let app: string;
  let other: string;
  let code: string;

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
    await client.query("TRUNCATE connector_clients, activity, people, customers CASCADE");
    const cid = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    ann = (
      await client.query(
        "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'Ann', 'AN', 'h') RETURNING id",
        [cid],
      )
    ).rows[0].id;
    app = (await registerClient("Claude", [REDIRECT])).id;
    other = (await registerClient("Other", [REDIRECT])).id;
    code = newSecret();
    await createGrant({
      customerId: cid,
      personId: ann,
      clientId: app,
      sessionNo: 1,
      timeZone: null,
      codeHash: hashSecret(code),
      challenge: CHALLENGE,
      redirectUri: REDIRECT,
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const exchange = (over: Record<string, string> = {}) =>
    POST(post({ grant_type: "authorization_code", code, code_verifier: VERIFIER, client_id: app, redirect_uri: REDIRECT, ...over }));
  const refresh = (token: string, clientId = app) =>
    POST(post({ grant_type: "refresh_token", refresh_token: token, client_id: clientId }));
  const resolves = async (access: string) => (await grantForAccess(hashSecret(access))) !== null;

  async function tokens(res: Response): Promise<{ access_token: string; refresh_token: string }> {
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({
      access_token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    return body;
  }

  async function refused(res: Response, error = "invalid_grant", status = 400): Promise<void> {
    expect(res.status).toBe(status);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error });
  }

  /** Nothing is left live: no connection listed and the code cannot be tried again. */
  async function revoked(): Promise<void> {
    expect(await listGrants(ann)).toEqual([]);
    await refused(await exchange());
  }

  it("exchanges a code once", async () => {
    const first = await tokens(await exchange());
    expect(await resolves(first.access_token)).toBe(true);
    await refused(await exchange());
    expect(await resolves(first.access_token)).toBe(false);
  });

  it("refuses a wrong verifier", async () => {
    await refused(await exchange({ code_verifier: "w".repeat(43) }));
    await revoked();
  });

  it("refuses another client's code", async () => {
    await refused(await exchange({ client_id: other }));
    await revoked();
  });

  it("refuses a different redirect_uri", async () => {
    await refused(await exchange({ redirect_uri: "http://localhost:3000/cb" }));
    await revoked();
  });

  it("refuses an unknown code", async () => {
    await refused(await exchange({ code: newSecret() }));
  });

  it("refresh rotates; the previous refresh token revokes the grant", async () => {
    const first = await tokens(await exchange());
    const second = await tokens(await refresh(first.refresh_token));
    expect(second.access_token).not.toBe(first.access_token);
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await resolves(first.access_token)).toBe(false);
    expect(await resolves(second.access_token)).toBe(true);
    await refused(await refresh(first.refresh_token));
    expect(await resolves(second.access_token)).toBe(false);
    await refused(await refresh(second.refresh_token));
  });

  it("refuses a refresh after the person's sessions were ended, and revokes the grant", async () => {
    const first = await tokens(await exchange());
    await client.query("UPDATE people SET session_no = session_no + 1 WHERE id = $1", [ann]);
    await refused(await refresh(first.refresh_token));
    const rows = await client.query("SELECT revoked_at IS NOT NULL AS revoked FROM connector_grants");
    expect(rows.rows).toEqual([{ revoked: true }]);
    expect(await resolves(first.access_token)).toBe(false);
  });

  it("refuses an unknown refresh token", async () => {
    await refused(await refresh(newSecret()));
  });

  it("refuses a refresh by another client and revokes the grant", async () => {
    const first = await tokens(await exchange());
    await refused(await refresh(first.refresh_token, other));
    expect(await listGrants(ann)).toEqual([]);
    expect(await resolves(first.access_token)).toBe(false);
    await refused(await refresh(first.refresh_token));
  });

  it("answers unsupported_grant_type and invalid_request", async () => {
    await refused(await POST(post({ grant_type: "client_credentials" })), "unsupported_grant_type");
    await refused(await POST(post({})), "invalid_request");
    for (const missing of ["code", "code_verifier", "client_id", "redirect_uri"]) {
      await refused(await exchange({ [missing]: "" }), "invalid_request");
    }
    await refused(await refresh(""), "invalid_request");
    await refused(await refresh("r", ""), "invalid_request");
    await refused(await POST(post('{"grant_type":"refresh_token"}', "application/json")), "invalid_request");
    // None of these spent the code.
    await tokens(await exchange());
  });

  it("bounds each field at 1,000 characters and the body at 10,000 bytes", async () => {
    await refused(await exchange({ state: "x".repeat(1001) }), "invalid_request");
    await refused(await exchange({ code: "x".repeat(1001) }), "invalid_request");
    await refused(await POST(post(`grant_type=refresh_token&pad=${"x".repeat(10_000)}`)), "invalid_request", 413);
    await tokens(await exchange({ state: "x".repeat(1000) }));
  });

  it("answers server_error and logs no message when the database cannot be reached", async () => {
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await refused(await exchange(), "server_error", 500);
    expect(log.mock.calls.flat().join(" ")).not.toContain("127.0.0.1");
  });
});
