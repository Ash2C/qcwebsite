import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeAccountsTestDb } from "../testing/db";
import {
  callsSince,
  createGrant,
  findClient,
  grantForAccess,
  hasAccess,
  listGrants,
  recordCall,
  redeemCode,
  registerClient,
  reserveCall,
  revokeGrant,
  rotate,
  setAccess,
  touchGrant,
} from "./store";

const db = makeAccountsTestDb();
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

describe.skipIf(!db.available)("connector store", () => {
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
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", db.url());
    await client.query("TRUNCATE connector_clients, activity, people, customers CASCADE");
    cid = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    const person = async (name: string, owner: string): Promise<string> =>
      (
        await client.query(
          "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, $2, $3, 'h') RETURNING id",
          [cid, name, owner],
        )
      ).rows[0].id;
    ann = await person("Ann", "AN");
    bob = await person("Bob", "BO");
    app = (await registerClient("Claude", [REDIRECT])).id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const grant = (code: string, personId = ann, clientId = app) =>
    createGrant({
      customerId: cid,
      personId,
      clientId,
      sessionNo: 1,
      timeZone: "Asia/Taipei",
      codeHash: code,
      challenge: `challenge-${code}`,
      redirectUri: REDIRECT,
    });
  /** A grant whose code has been redeemed, with access hash `a-<n>` and refresh hash `r-<n>`. */
  async function connected(n: string, personId = ann, clientId = app): Promise<string> {
    await grant(`code-${n}`, personId, clientId);
    expect(await redeemCode(`code-${n}`, { accessHash: `a-${n}`, refreshHash: `r-${n}` })).not.toBeNull();
    return (await grantForAccess(`a-${n}`))!.id;
  }

  it("schema is at version 13 and re-runs cleanly", async () => {
    await connected("1");
    await recordCall({ customerId: cid, personId: ann, pipelineKey: null, action: "connector_connect", tool: null, app: "Claude" });
    await recordCall({ customerId: cid, personId: ann, pipelineKey: null, action: "connector_disconnect", tool: null, app: "Claude" });
    await recordCall({ customerId: cid, personId: ann, pipelineKey: "main", action: "connector", tool: "find_contacts", app: "Claude" });
    const sql = readFileSync(join(__dirname, "..", "accounts", "schema.sql"), "utf8");
    await client.query(sql);
    await client.query(sql);
    expect((await client.query("SELECT max(version)::int AS v FROM accounts_migrations")).rows[0].v).toBe(13);
    expect((await client.query("SELECT count(*)::int AS n FROM activity")).rows[0].n).toBe(3);
    // The activity lists only: ai_usage has an action list of its own.
    const lists = (sql.match(/action IN \([^)]*\)/g) ?? []).filter((l) => l.includes("'sign_in'"));
    expect(lists).toHaveLength(6);
    for (const list of lists) {
      for (const action of ["'connector'", "'connector_connect'", "'connector_disconnect'"]) expect(list).toContain(action);
    }
  });

  it("registers a client and finds it, and finds nothing for an unknown or malformed id", async () => {
    expect(await findClient(app)).toEqual({ id: app, name: "Claude", redirectUris: [REDIRECT] });
    expect(await findClient("00000000-0000-0000-0000-000000000000")).toBeNull();
    expect(await findClient("not-a-uuid")).toBeNull();
  });

  it("access is off until set, and setting it twice is harmless", async () => {
    expect(await hasAccess(ann)).toBe(false);
    await setAccess(ann, true);
    await setAccess(ann, true);
    expect(await hasAccess(ann)).toBe(true);
    expect(await hasAccess(bob)).toBe(false);
    await setAccess(ann, false);
    expect(await hasAccess(ann)).toBe(false);
    expect(await hasAccess("not-a-uuid")).toBe(false);
  });

  it("access turned on again after off is true, and the earlier grants stay revoked", async () => {
    await setAccess(ann, true);
    await connected("1");
    await client.query("UPDATE connector_access SET enabled_at = now() - interval '1 day'");
    await setAccess(ann, false);
    expect((await client.query("SELECT enabled FROM connector_access")).rows).toEqual([{ enabled: false }]);
    await setAccess(ann, true);
    expect(await hasAccess(ann)).toBe(true);
    const row = await client.query("SELECT enabled_at > now() - interval '1 minute' AS fresh FROM connector_access");
    expect(row.rows).toEqual([{ fresh: true }]);
    expect(await grantForAccess("a-1")).toBeNull();
    expect(await rotate("r-1", { accessHash: "a2", refreshHash: "r2" })).toBeNull();
  });

  it("turning access off for a person who never had it does nothing and does not throw", async () => {
    await expect(setAccess(bob, false)).resolves.toBeUndefined();
    expect(await hasAccess(bob)).toBe(false);
    expect((await client.query("SELECT count(*)::int AS n FROM connector_access")).rows[0].n).toBe(0);
  });

  it("an access table made without the enabled column gains it, on for the people already in it", async () => {
    await setAccess(ann, true);
    await client.query("ALTER TABLE connector_access DROP COLUMN enabled");
    await client.query(readFileSync(join(__dirname, "..", "accounts", "schema.sql"), "utf8"));
    expect(await hasAccess(ann)).toBe(true);
  });

  it("a code redeems once", async () => {
    await grant("c1");
    expect(await redeemCode("c1", { accessHash: "a1", refreshHash: "r1" })).toEqual({
      challenge: "challenge-c1",
      redirectUri: REDIRECT,
      clientId: app,
    });
    expect(await grantForAccess("a1")).toEqual({
      id: expect.any(String),
      customerId: cid,
      personId: ann,
      clientId: app,
      clientName: "Claude",
      sessionNo: 1,
      timeZone: "Asia/Taipei",
      createdAt: expect.any(Date),
      lastUsedAt: null,
    });
    const left = await client.query("SELECT extract(epoch FROM access_expires - now())::float AS s FROM connector_grants");
    expect(left.rows[0].s).toBeGreaterThan(3590);
    expect(left.rows[0].s).toBeLessThanOrEqual(3600);
    expect(await redeemCode("c1", { accessHash: "a2", refreshHash: "r2" })).toBeNull();
    expect(await grantForAccess("a1")).toBeNull();
    expect(await grantForAccess("a2")).toBeNull();
    expect(await redeemCode("no-such-code", { accessHash: "a3", refreshHash: "r3" })).toBeNull();
  });

  it("two redeems at once give at most one answer, and the grant ends revoked", async () => {
    await grant("c1");
    const out = await Promise.all([
      redeemCode("c1", { accessHash: "a1", refreshHash: "r1" }),
      redeemCode("c1", { accessHash: "a2", refreshHash: "r2" }),
    ]);
    expect(out.filter((o) => o !== null)).toHaveLength(1);
    expect(await grantForAccess("a1")).toBeNull();
    expect(await grantForAccess("a2")).toBeNull();
  });

  it("an expired code does not redeem", async () => {
    await grant("c1");
    const life = await client.query("SELECT extract(epoch FROM expires_at - now())::float AS s FROM connector_codes");
    expect(life.rows[0].s).toBeGreaterThan(50);
    expect(life.rows[0].s).toBeLessThanOrEqual(60);
    await client.query("UPDATE connector_codes SET expires_at = now() - interval '1 second'");
    expect(await redeemCode("c1", { accessHash: "a1", refreshHash: "r1" })).toBeNull();
    expect(await grantForAccess("a1")).toBeNull();
    // Too late is not reuse: the grant is left as it was.
    expect((await client.query("SELECT revoked_at FROM connector_grants")).rows[0].revoked_at).toBeNull();
  });

  it("the code of a revoked grant does not redeem", async () => {
    await grant("c1");
    await client.query("UPDATE connector_grants SET revoked_at = now()");
    expect(await redeemCode("c1", { accessHash: "a1", refreshHash: "r1" })).toBeNull();
    expect((await client.query("SELECT access_hash FROM connector_grants")).rows[0].access_hash).toBeNull();
  });

  it("an expired access token finds no grant", async () => {
    await connected("1");
    await client.query("UPDATE connector_grants SET access_expires = now() - interval '1 second'");
    expect(await grantForAccess("a-1")).toBeNull();
  });

  it("rotate moves on, and the old token revokes", async () => {
    await connected("1");
    await client.query("UPDATE connector_grants SET access_expires = now() - interval '1 second'");
    expect(await rotate("r-1", { accessHash: "a2", refreshHash: "r2" })).toEqual({ clientId: app });
    expect(await grantForAccess("a-1")).toBeNull();
    expect(await grantForAccess("a2")).not.toBeNull();
    expect(await rotate("r-1", { accessHash: "a3", refreshHash: "r3" })).toBe("reused");
    expect(await grantForAccess("a2")).toBeNull();
    expect(await grantForAccess("a3")).toBeNull();
    expect(await rotate("r2", { accessHash: "a4", refreshHash: "r4" })).toBeNull();
    expect(await rotate("never-issued", { accessHash: "a5", refreshHash: "r5" })).toBeNull();
  });

  it("two rotations of one token at once: one moves on, the other is reuse", async () => {
    await connected("1");
    const out = await Promise.all([
      rotate("r-1", { accessHash: "a2", refreshHash: "r2" }),
      rotate("r-1", { accessHash: "a3", refreshHash: "r3" }),
    ]);
    expect(out.filter((o) => o === "reused")).toHaveLength(1);
    expect(out.filter((o) => typeof o === "object" && o !== null)).toHaveLength(1);
    expect(await grantForAccess("a2")).toBeNull();
    expect(await grantForAccess("a3")).toBeNull();
  });

  it("rotate refuses and revokes a grant made before the person's sessions were ended", async () => {
    await connected("1");
    await connected("2", bob);
    await client.query("UPDATE people SET session_no = session_no + 1 WHERE id = $1", [ann]);
    expect(await rotate("r-1", { accessHash: "a9", refreshHash: "r9" })).toBeNull();
    const revoked = await client.query("SELECT revoked_at IS NOT NULL AS revoked FROM connector_grants WHERE person_id = $1", [ann]);
    expect(revoked.rows).toEqual([{ revoked: true }]);
    expect((await client.query("SELECT count(*)::int AS n FROM connector_old_refresh")).rows[0].n).toBe(0);
    expect(await rotate("r-2", { accessHash: "a8", refreshHash: "r8" })).toEqual({ clientId: app });
  });

  it("listGrants leaves out a grant made before the person's sessions were ended", async () => {
    await connected("1");
    await client.query("UPDATE people SET session_no = session_no + 1 WHERE id = $1", [ann]);
    expect(await listGrants(ann)).toEqual([]);
  });

  it("a new grant for the same person and client revokes the earlier one", async () => {
    const other = (await registerClient("ChatGPT", [REDIRECT])).id;
    await connected("1");
    await connected("2", ann, other);
    await connected("3", bob);
    await connected("4");
    expect(await grantForAccess("a-1")).toBeNull();
    expect(await rotate("r-1", { accessHash: "x", refreshHash: "y" })).toBeNull();
    for (const a of ["a-2", "a-3", "a-4"]) expect(await grantForAccess(a)).not.toBeNull();
  });

  it("two new grants at once leave only one live", async () => {
    await Promise.all([grant("c1"), grant("c2")]);
    const live = await client.query("SELECT count(*)::int AS n FROM connector_grants WHERE revoked_at IS NULL");
    expect(live.rows[0].n).toBe(1);
  });

  it("a grant that cannot be made leaves the earlier one live", async () => {
    await connected("1");
    await expect(grant("code-1")).rejects.toMatchObject({ code: "23505" });
    expect(await grantForAccess("a-1")).not.toBeNull();
    expect((await client.query("SELECT count(*)::int AS n FROM connector_grants")).rows[0].n).toBe(1);
  });

  it("touchGrant stamps the last use", async () => {
    const id = await connected("1");
    await touchGrant(id);
    expect((await grantForAccess("a-1"))!.lastUsedAt).toBeInstanceOf(Date);
    await expect(touchGrant("not-a-uuid")).resolves.toBeUndefined();
  });

  it("listGrants gives a person's live grants that have tokens, newest first", async () => {
    const other = (await registerClient("ChatGPT", [REDIRECT])).id;
    const first = await connected("1");
    const second = await connected("2", ann, other);
    await connected("3", bob);
    // Never redeemed: no tokens.
    await grant("pending", ann, (await registerClient("Inspector", [REDIRECT])).id);
    // An expired access token is still a connection: it can be refreshed.
    await client.query("UPDATE connector_grants SET access_expires = now() - interval '1 second'");
    const list = await listGrants(ann);
    expect(list.map((g) => [g.id, g.clientName])).toEqual([[second, "ChatGPT"], [first, "Claude"]]);
    expect(await listGrants("not-a-uuid")).toEqual([]);
  });

  it("setAccess(false) revokes that person's grants only", async () => {
    await setAccess(ann, true);
    await connected("1");
    await grant("pending", ann, (await registerClient("ChatGPT", [REDIRECT])).id);
    await connected("2", bob);
    await setAccess(ann, false);
    expect(await grantForAccess("a-1")).toBeNull();
    expect(await redeemCode("pending", { accessHash: "a9", refreshHash: "r9" })).toBeNull();
    expect(await grantForAccess("a-2")).not.toBeNull();
  });

  it("revokeGrant revokes a person's own grant and refuses another person's", async () => {
    const id = await connected("1");
    expect(await revokeGrant(id, bob)).toBe(false);
    expect(await grantForAccess("a-1")).not.toBeNull();
    expect(await revokeGrant("not-a-uuid", ann)).toBe(false);
    expect(await revokeGrant(id, "not-a-uuid")).toBe(false);
    expect(await revokeGrant(id, ann)).toBe(true);
    expect(await grantForAccess("a-1")).toBeNull();
    expect(await revokeGrant(id, ann)).toBe(false);
  });

  it("recordCall writes tool and app", async () => {
    await recordCall({ customerId: cid, personId: ann, pipelineKey: "main", action: "connector", tool: "find_contacts", app: "Claude" });
    const r = await client.query("SELECT customer_id, person_id, pipeline_key, action, tool, app FROM activity");
    expect(r.rows).toEqual([
      { customer_id: cid, person_id: ann, pipeline_key: "main", action: "connector", tool: "find_contacts", app: "Claude" },
    ]);
  });

  it("recordCall never throws, and logs the error class only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      recordCall({ customerId: "not-a-uuid", personId: ann, pipelineKey: null, action: "connector", tool: "find_contacts", app: "Claude" }),
    ).resolves.toBeUndefined();
    expect(log.mock.calls).toEqual([["monsoon: recordCall failed (DatabaseError)"]]);
  });

  it("callsSince counts only that person's connector rows inside the window", async () => {
    const call = (personId: string, action: "connector" | "connector_connect" | "connector_disconnect") =>
      recordCall({ customerId: cid, personId, pipelineKey: null, action, tool: null, app: null });
    await call(ann, "connector");
    await call(ann, "connector");
    await call(ann, "connector_connect");
    await call(ann, "connector_disconnect");
    await call(bob, "connector");
    await client.query("INSERT INTO activity (customer_id, person_id, action) VALUES ($1, $2, 'ask')", [cid, ann]);
    await client.query("INSERT INTO activity (customer_id, person_id, action, at) VALUES ($1, $2, 'connector', now() - interval '1 hour')", [cid, ann]);
    expect(await callsSince(ann, 60)).toBe(2);
    expect(await callsSince(ann, 86_400)).toBe(3);
    expect(await callsSince("not-a-uuid", 60)).toBe(0);
  });

  const reserve = (personId = ann) =>
    reserveCall({ customerId: cid, personId, pipelineKey: "main", tool: "find_contacts", app: "Claude" });
  const earlier = (n: number, ago: string) =>
    client.query(
      `INSERT INTO activity (customer_id, person_id, action, at)
       SELECT $1, $2, 'connector', now() - $3::interval FROM generate_series(1, $4)`,
      [cid, ann, ago, n],
    );
  const rows = async () => (await client.query("SELECT count(*)::int AS n FROM activity")).rows[0].n;

  it("reserveCall under the limit writes one connector row and says yes", async () => {
    await earlier(59, "1 second");
    await earlier(5, "2 minutes");
    expect(await reserve()).toBe(true);
    const r = await client.query("SELECT customer_id, person_id, pipeline_key, action, tool, app FROM activity WHERE tool IS NOT NULL");
    expect(r.rows).toEqual([
      { customer_id: cid, person_id: ann, pipeline_key: "main", action: "connector", tool: "find_contacts", app: "Claude" },
    ]);
  });

  it("reserveCall at 60 in the last minute refuses and writes nothing, for that person only", async () => {
    await earlier(60, "1 second");
    expect(await reserve()).toBe(false);
    expect(await rows()).toBe(60);
    expect(await reserve(bob)).toBe(true);
  });

  it("reserveCall at 2,000 in 24 hours refuses and writes nothing", async () => {
    await earlier(1999, "1 hour");
    await earlier(5, "25 hours");
    expect(await reserve()).toBe(true);
    expect(await reserve()).toBe(false);
    expect(await rows()).toBe(2005);
  });

  it("reserveCall at once never passes the limit", async () => {
    await earlier(57, "1 second");
    const out = await Promise.all(Array.from({ length: 8 }, () => reserve()));
    expect(out.filter(Boolean)).toHaveLength(3);
    expect(await rows()).toBe(60);
  });
});
