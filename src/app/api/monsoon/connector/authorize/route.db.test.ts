import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { verifyPending } from "@/lib/monsoon/connector/oauth";
import { registerClient } from "@/lib/monsoon/connector/store";
import { makeAccountsTestDb } from "@/lib/monsoon/testing/db";
import { GET } from "./route";

const db = makeAccountsTestDb();
const ORIGIN = "https://quantcloud.com";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const CHALLENGE = "c".repeat(43);

describe.skipIf(!db.available)("GET /api/monsoon/connector/authorize", { timeout: 20_000 }, () => {
  let client: Client;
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
    await client.query("TRUNCATE connector_clients CASCADE");
    app = (await registerClient("Claude", [REDIRECT])).id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  /** A valid request, with fields changed, or left out when null. */
  function authorize(over: Record<string, string | null> = {}) {
    const fields: Record<string, string | null> = {
      response_type: "code",
      client_id: app,
      redirect_uri: REDIRECT,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      state: "st 1&2",
      ...over,
    };
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) if (value !== null) query.set(key, value);
    return GET(new Request(`http://internal-host.example/api/monsoon/connector/authorize?${query}`));
  }

  async function plain400(res: Response): Promise<void> {
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  }

  function sentBack(res: Response, state: string | null = "st 1&2"): void {
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.getSetCookie()).toEqual([]);
    const url = new URL(res.headers.get("location") ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      error: "invalid_request",
      ...(state === null ? {} : { state }),
      iss: ORIGIN,
    });
  }

  const pendingFrom = (res: Response) => {
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("monsoon_connect=")) ?? "";
    return { cookie, pending: verifyPending(/^monsoon_connect=([^;]*)/.exec(cookie)?.[1]) };
  };

  it("answers 404 when the connector is off", async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "off");
    const res = await authorize();
    expect(res.status).toBe(404);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("unknown client → 400 and no Location", async () => {
    await plain400(await authorize({ client_id: "00000000-0000-4000-8000-000000000000" }));
    await plain400(await authorize({ client_id: "nonsense" }));
    await plain400(await authorize({ client_id: null }));
    await plain400(await authorize({ client_id: "x".repeat(501) }));
  });

  it("unregistered redirect → 400 and no Location", async () => {
    await plain400(await authorize({ redirect_uri: "https://evil.example/cb" }));
    await plain400(await authorize({ redirect_uri: `${REDIRECT}/` }));
    await plain400(await authorize({ redirect_uri: null }));
    await plain400(await authorize({ redirect_uri: `http://localhost/${"x".repeat(500)}` }));
  });

  it("method plain → redirect with error=invalid_request and the state", async () => {
    sentBack(await authorize({ code_challenge_method: "plain" }));
  });

  it("sends back every other fault the same way", async () => {
    sentBack(await authorize({ code_challenge_method: null }));
    sentBack(await authorize({ response_type: "token" }));
    sentBack(await authorize({ response_type: null }));
    sentBack(await authorize({ code_challenge: null }));
    for (const bad of ["c".repeat(42), "c".repeat(44), `${"c".repeat(42)}=`, `${"c".repeat(42)}+`]) {
      sentBack(await authorize({ code_challenge: bad }));
    }
    sentBack(await authorize({ resource: "https://evil.example/api/mcp" }));
    sentBack(await authorize({ response_type: "token", state: null }), null);
  });

  it("refuses a state too long or outside printable ASCII", async () => {
    for (const state of ["s".repeat(1001), "a\nb", "café", "a\u0000b"]) sentBack(await authorize({ state }), state);
  });

  it("valid → 200, sets monsoon_connect, body points at /monsoon/connect", async () => {
    const res = await authorize({ resource: `${ORIGIN}/api/mcp` });
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('<meta http-equiv="refresh" content="0;url=/monsoon/connect">');
    expect(html).not.toContain("<script");
    const { cookie, pending } = pendingFrom(res);
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(pending).toEqual({ clientId: app, redirectUri: REDIRECT, state: "st 1&2", challenge: CHALLENGE });
  });

  it("keeps the largest accepted request under the browser's cookie limit", async () => {
    const redirect = `http://localhost/${"p".repeat(483)}`;
    expect(redirect).toHaveLength(500);
    const id = (await registerClient("Local", [redirect])).id;
    const res = await authorize({ client_id: id, redirect_uri: redirect, state: '"'.repeat(1000) });
    expect(res.status).toBe(200);
    const { cookie, pending } = pendingFrom(res);
    expect(cookie.length).toBeLessThan(4096);
    expect(pending?.state).toBe('"'.repeat(1000));
  });

  it("works without a state", async () => {
    const res = await authorize({ state: null });
    expect(res.status).toBe(200);
    expect(pendingFrom(res).pending?.state).toBeNull();
  });
});
