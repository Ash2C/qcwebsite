import { randomBytes } from "node:crypto";
import type { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, hashToken, newToken } from "@/lib/monsoon/accounts/crypto";
import { makeAccountsTestDb } from "@/lib/monsoon/testing/db";

const h = vi.hoisted(() => ({ refresh: vi.fn(), profile: vi.fn() }));
vi.mock("@/lib/monsoon/gmail/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/monsoon/gmail/client")>();
  return { ...actual, refreshAccessToken: h.refresh, getProfile: h.profile };
});
import { GmailFailure } from "@/lib/monsoon/gmail/client";
import { POST } from "./route";

const accounts = makeAccountsTestDb();
const RT = "1//refresh-token-SECRET-value";

function post(body: unknown): Request {
  return new Request("http://localhost/api/monsoon/gmail/connect", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe.skipIf(!accounts.available)("POST /api/monsoon/gmail/connect", { timeout: 30_000 }, () => {
  let client: Client;
  let cid: string;
  let pid: string;
  let token: string;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const bodies: string[] = [];

  async function link(opts: { purpose?: string; expires?: string; used?: boolean; attempts?: number; customer?: string } = {}) {
    const t = newToken();
    await client.query(
      `INSERT INTO setup_links (customer_id, token_hash, purpose, expires_at, used_at, attempts)
       VALUES ($1, $2, $3, now() + $4::interval, $5, $6)`,
      [opts.customer ?? cid, hashToken(t), opts.purpose ?? "gmail", opts.expires ?? "10 minutes", opts.used ? new Date() : null, opts.attempts ?? 0],
    );
    return t;
  }
  const body = (extra: Record<string, unknown> = {}) => ({ token, pipelineKey: "zeroone", refreshToken: RT, ...extra });
  async function send(b: unknown) {
    const res = await POST(post(b));
    const text = await res.text();
    bodies.push(text);
    return { status: res.status, json: JSON.parse(text) as Record<string, unknown> };
  }
  async function stored() {
    const g = (await client.query("SELECT pipeline_key, mailbox, refresh_token_enc FROM gmail_link")).rows;
    const l = (await client.query("SELECT used_at FROM setup_links WHERE token_hash = $1", [hashToken(token)])).rows[0];
    const a = (await client.query("SELECT action, pipeline_key, person_id FROM activity ORDER BY id")).rows;
    return { gmail: g, usedAt: l?.used_at ?? null, activity: a };
  }

  beforeAll(async () => {
    await accounts.reset();
    client = await accounts.connect();
  });
  afterAll(async () => {
    await client?.end();
    for (const b of bodies) expect(b).not.toContain(RT);
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_MASTER_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", accounts.url());
    vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_ZEROONE", "cid");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_ZEROONE", "csecret");
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.refresh.mockReset();
    h.profile.mockReset();
    h.refresh.mockResolvedValue("access-1");
    h.profile.mockResolvedValue({ emailAddress: "vincent@01.co", historyId: "1" });

    await client.query("TRUNCATE gmail_link, activity, setup_links, pipelines, people, customers, sign_in_attempts CASCADE");
    cid = (await client.query("INSERT INTO customers (code, name) VALUES ('quantcloud', 'Quantcloud') RETURNING id")).rows[0].id;
    pid = (await client.query("INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'Vincent', 'VF', 'h') RETURNING id", [cid])).rows[0].id;
    token = await link();
  });
  afterEach(() => {
    for (const call of errorSpy.mock.calls) expect(call.map(String).join(" ")).not.toContain(RT);
    errorSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("stores the token encrypted for the owner, consumes the link, records gmail", async () => {
    const { status, json } = await send(body());
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true, address: "vincent@01.co" });
    expect(h.refresh).toHaveBeenCalledWith(RT, { id: "cid", secret: "csecret" }, expect.any(Number));
    const s = await stored();
    expect(s.usedAt).not.toBeNull();
    expect(s.gmail).toHaveLength(1);
    expect(s.gmail[0]).toMatchObject({ pipeline_key: "zeroone", mailbox: "vincent@01.co" });
    expect(s.gmail[0].refresh_token_enc).not.toContain(RT);
    expect(decryptSecret(s.gmail[0].refresh_token_enc, cid, `gmail:${pid}:zeroone`)).toBe(RT);
    expect(s.activity).toEqual([{ action: "gmail", pipeline_key: "zeroone", person_id: pid }]);
    expect((await send(body())).status).toBe(410);
  });

  it("422 gmail_wrong_account stores nothing and leaves the link unused", async () => {
    h.profile.mockResolvedValue({ emailAddress: "other@01.co", historyId: "1" });
    const { status, json } = await send(body());
    expect(status).toBe(422);
    expect(json.failure).toBe("gmail_wrong_account");
    const s = await stored();
    expect(s.gmail).toEqual([]);
    expect(s.usedAt).toBeNull();
    expect(s.activity).toEqual([]);
  });

  it("422 for a pipeline with no mailbox or no OAuth client, before calling Google", async () => {
    expect((await send(body({ pipelineKey: "traxo" }))).status).toBe(422);
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_ZEROONE", "");
    expect((await send(body())).status).toBe(422);
    expect(h.refresh).not.toHaveBeenCalled();
    expect((await stored()).gmail).toEqual([]);
  });

  it("Google busy is 503, a rejected token 422, anything else 502; nothing is stored", async () => {
    h.refresh.mockRejectedValueOnce(new GmailFailure("busy"));
    expect((await send(body())).status).toBe(503);
    h.refresh.mockRejectedValueOnce(new GmailFailure("token_rejected"));
    expect((await send(body())).status).toBe(422);
    h.profile.mockRejectedValueOnce(new GmailFailure("failed"));
    expect((await send(body())).status).toBe(502);
    const s = await stored();
    expect(s.gmail).toEqual([]);
    expect(s.usedAt).toBeNull();
  });

  it("400 for a bad body, 410 for a token Monsoon never issued", async () => {
    for (const b of ["not json", [], { ...body(), refreshToken: 5 }, { ...body(), refreshToken: "  " }, { ...body(), pipelineKey: "Bad Key" }, { token, pipelineKey: "zeroone" }]) {
      expect((await send(b)).status).toBe(400);
    }
    expect((await send(body({ token: "short" }))).status).toBe(410);
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it("410 for a link that is used, expired, another purpose, or another customer's; 429 after too many attempts", async () => {
    const other = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    for (const opts of [{ used: true }, { expires: "-1 minute" }, { purpose: "key" }, { purpose: "host" }, { customer: other }]) {
      token = await link(opts);
      expect((await send(body())).status).toBe(410);
    }
    token = await link({ attempts: 10 });
    expect((await send(body())).status).toBe(429);
    expect(h.refresh).not.toHaveBeenCalled();
    expect((await stored()).gmail).toEqual([]);
  });

  it("500 when Monsoon is not configured", async () => {
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "");
    expect((await send(body())).status).toBe(500);
  });
});
