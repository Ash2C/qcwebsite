import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { signSession } from "@/lib/monsoon/auth";
import { consentBinding, hashSecret, signPending } from "@/lib/monsoon/connector/oauth";
import { listGrants, redeemCode, registerClient, setAccess } from "@/lib/monsoon/connector/store";
import { makeAccountsTestDb } from "@/lib/monsoon/testing/db";
import { POST } from "./route";

const db = makeAccountsTestDb();
const ORIGIN = "https://quantcloud.com";
// An address with a query of its own, which the answer must keep.
const REDIRECT = "http://localhost:3000/cb?keep=1";
const CHALLENGE = "c".repeat(43);

describe.skipIf(!db.available)("POST /api/monsoon/connector/approve", { timeout: 20_000 }, () => {
  let client: Client;
  let cid: string;
  let ann: string;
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
    ann = (
      await client.query(
        "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash, session_no) VALUES ($1, 'Ann', 'AN', 'h', 4) RETURNING id",
        [cid],
      )
    ).rows[0].id;
    app = (await registerClient("Claude", [REDIRECT])).id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  type Opts = {
    body?: unknown;
    session?: boolean;
    pending?: boolean;
    origin?: string | null;
    state?: string | null;
    /** What the consent page was drawn from; by default what the request carries. */
    shown?: { pending?: string; personId?: string } | null;
    /** Who is signed in when the button is pressed. */
    as?: { personId: string; sessionNo: number };
  };
  function approve(o: Opts = {}) {
    const { body = { decision: "allow", timeZone: "Asia/Taipei" }, session = true, pending = true, origin = ORIGIN } = o;
    const state = o.state === undefined ? "st 1&2" : o.state;
    const who = o.as ?? { personId: ann, sessionNo: 4 };
    const held = signPending({ clientId: app, redirectUri: REDIRECT, state, challenge: CHALLENGE });
    const cookies: string[] = [];
    if (session) cookies.push(`monsoon_session=${signSession({ customerId: cid, ...who })}`);
    if (pending) cookies.push(`monsoon_connect=${held}`);
    // The consent page sends the binding of what it showed along with the decision.
    let sent = body;
    if (o.shown !== null && typeof body === "object" && body !== null) {
      sent = { binding: consentBinding(o.shown?.pending ?? held, o.shown?.personId ?? ann), ...body };
    }
    return POST(
      new Request("http://internal-host.example/api/monsoon/connector/approve", {
        method: "POST",
        body: typeof sent === "string" ? sent : JSON.stringify(sent),
        headers: {
          "Content-Type": "application/json",
          ...(origin === null ? {} : { origin }),
          ...(cookies.length ? { cookie: cookies.join("; ") } : {}),
        },
      }),
    );
  }

  const grants = async () => (await client.query("SELECT session_no, time_zone FROM connector_grants")).rows;
  const calls = async () => (await client.query("SELECT person_id, action, app, tool, pipeline_key FROM activity")).rows;
  const clearsPending = (res: Response) =>
    expect(res.headers.getSetCookie().find((c) => c.startsWith("monsoon_connect="))).toMatch(/^monsoon_connect=;.*Max-Age=0/);

  async function refused(res: Response, status: number): Promise<void> {
    expect(res.status).toBe(status);
    expect(await grants()).toEqual([]);
    expect(await calls()).toEqual([]);
  }

  async function redirectOf(res: Response): Promise<URL> {
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    clearsPending(res);
    const url = new URL((await res.json()).redirect);
    expect(`${url.origin}${url.pathname}`).toBe("http://localhost:3000/cb");
    return url;
  }

  it("answers 404 when the connector is off", async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "off");
    await refused(await approve(), 404);
  });

  it("no session → 401", async () => {
    await setAccess(ann, true);
    await refused(await approve({ session: false }), 401);
  });

  it("no pending cookie → 400", async () => {
    await setAccess(ann, true);
    await refused(await approve({ pending: false }), 400);
  });

  it("refuses a decision that is neither allow nor deny", async () => {
    await setAccess(ann, true);
    for (const body of [{}, { decision: "yes" }, "not json", "null"]) await refused(await approve({ body }), 400);
  });

  /** Refused with nowhere to go, and the request now held is left for the page to show. */
  async function unbound(res: Response): Promise<void> {
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await res.clone().json()).toEqual({ error: "invalid_request" });
    await refused(res, 400);
  }

  it("refuses a decision without the binding of the page that was shown", async () => {
    await setAccess(ann, true);
    for (const decision of ["allow", "deny"]) {
      await unbound(await approve({ body: { decision }, shown: null }));
      for (const binding of ["", "x", "0".repeat(64), 7, null]) await unbound(await approve({ body: { decision, binding } }));
    }
  });

  it("refuses when another app's request has replaced the one shown", async () => {
    await setAccess(ann, true);
    const other = (await registerClient("Other", [REDIRECT])).id;
    const shown = signPending({ clientId: other, redirectUri: REDIRECT, state: "st 1&2", challenge: CHALLENGE });
    for (const decision of ["allow", "deny"]) await unbound(await approve({ body: { decision }, shown: { pending: shown } }));
  });

  it("refuses when someone else is signed in than the page was shown to", async () => {
    await setAccess(ann, true);
    const bo = (
      await client.query(
        "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'Bo', 'BO', 'h') RETURNING id",
        [cid],
      )
    ).rows[0].id;
    await setAccess(bo, true);
    for (const decision of ["allow", "deny"]) {
      await unbound(await approve({ body: { decision }, as: { personId: bo, sessionNo: 1 } }));
    }
  });

  it("a foreign Origin → 403", async () => {
    await setAccess(ann, true);
    for (const origin of ["https://evil.example", "http://internal-host.example", "null", null]) {
      await refused(await approve({ origin }), 403);
    }
  });

  it("allow without connector_access → 403", async () => {
    await refused(await approve(), 403);
  });

  it("allow → redirect carries code and state, grant exists with the person's session_no and time zone", async () => {
    await setAccess(ann, true);
    const url = await redirectOf(await approve());
    const code = url.searchParams.get("code") ?? "";
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Object.fromEntries(url.searchParams)).toEqual({ keep: "1", code, state: "st 1&2", iss: ORIGIN });
    expect(await grants()).toEqual([{ session_no: 4, time_zone: "Asia/Taipei" }]);
    expect(await calls()).toEqual([{ person_id: ann, action: "connector_connect", app: "Claude", tool: null, pipeline_key: null }]);
    // The code is the one stored, for this challenge and address.
    expect(await redeemCode(hashSecret(code), { accessHash: "a", refreshHash: "r" })).toEqual({
      challenge: CHALLENGE,
      redirectUri: REDIRECT,
      clientId: app,
    });
    expect(await listGrants(ann)).toHaveLength(1);
  });

  it('time zone "Mars/Base" is stored as null', async () => {
    await setAccess(ann, true);
    await redirectOf(await approve({ body: { decision: "allow", timeZone: "Mars/Base" } }));
    expect(await grants()).toEqual([{ session_no: 4, time_zone: null }]);
  });

  it("leaves state out when the app sent none", async () => {
    await setAccess(ann, true);
    const url = await redirectOf(await approve({ state: null }));
    expect(url.searchParams.has("state")).toBe(false);
  });

  it("deny → error=access_denied", async () => {
    const url = await redirectOf(await approve({ body: { decision: "deny" } }));
    expect(Object.fromEntries(url.searchParams)).toEqual({ keep: "1", error: "access_denied", state: "st 1&2", iss: ORIGIN });
    expect(await grants()).toEqual([]);
    expect(await calls()).toEqual([]);
  });
});
