// Connector rows in the accounts database: who may connect, the chat apps that registered, their
// grants and codes, and the call log. Takes and keeps token and code hashes only, never the values.
import type { Client, ClientBase } from "pg";
import { withAccountsDb, withAccountsQuick } from "../accounts/store";
import { ACCESS_SECONDS, CODE_SECONDS, PER_DAY, PER_MINUTE } from "./config";

export type Grant = {
  id: string;
  customerId: string;
  personId: string;
  clientId: string;
  clientName: string;
  sessionNo: number;
  timeZone: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
};

type TokenHashes = { accessHash: string; refreshHash: string };

// Ids reach these functions from requests; Postgres would throw on one that is not a UUID.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (value: string) => UUID.test(value);

const query = (sql: string, params: unknown[]) => withAccountsQuick((db) => db.query(sql, params));

const GRANT_SQL = `SELECT g.id, g.customer_id, g.person_id, g.client_id, c.name AS client_name,
       g.session_no, g.time_zone, g.created_at, g.last_used_at
  FROM connector_grants g JOIN connector_clients c ON c.id = g.client_id`;

function toGrant(r: Record<string, unknown>): Grant {
  return {
    id: r.id as string,
    customerId: r.customer_id as string,
    personId: r.person_id as string,
    clientId: r.client_id as string,
    clientName: r.client_name as string,
    sessionNo: r.session_no as number,
    timeZone: (r.time_zone as string | null) ?? null,
    createdAt: r.created_at as Date,
    lastUsedAt: (r.last_used_at as Date | null) ?? null,
  };
}

export async function registerClient(name: string, redirectUris: string[]): Promise<{ id: string }> {
  const r = await query(
    "INSERT INTO connector_clients (id, name, redirect_uris) VALUES (gen_random_uuid(), $1, $2) RETURNING id",
    [name, redirectUris],
  );
  return { id: r.rows[0].id as string };
}

export async function findClient(id: string): Promise<{ id: string; name: string; redirectUris: string[] } | null> {
  if (!isId(id)) return null;
  const r = await query("SELECT id, name, redirect_uris FROM connector_clients WHERE id = $1", [id]);
  const row = r.rows[0];
  return row ? { id: row.id, name: row.name, redirectUris: row.redirect_uris } : null;
}

export async function hasAccess(personId: string): Promise<boolean> {
  if (!isId(personId)) return false;
  const r = await query("SELECT 1 FROM connector_access WHERE person_id = $1 AND enabled", [personId]);
  return r.rowCount === 1;
}

/**
 * Turning access off also revokes every grant of that person, in the same statement.
 * The admin tool passes its own connection `db`; the app passes none.
 */
export async function setAccess(personId: string, on: boolean, db?: ClientBase): Promise<void> {
  if (!isId(personId)) return;
  const sql = on
      ? `INSERT INTO connector_access (person_id) VALUES ($1)
         ON CONFLICT (person_id) DO UPDATE SET enabled = true, enabled_at = now()`
      : `WITH off AS (UPDATE connector_access SET enabled = false WHERE person_id = $1)
         UPDATE connector_grants SET revoked_at = now() WHERE person_id = $1 AND revoked_at IS NULL`;
  await (db ? db.query(sql, [personId]) : query(sql, [personId]));
}

async function inTransaction(db: Client, work: () => Promise<void>): Promise<void> {
  await db.query("BEGIN");
  try {
    await work();
    await db.query("COMMIT");
  } catch (err) {
    try {
      await db.query("ROLLBACK");
    } catch {
      // the connection is closed by withAccountsDb either way
    }
    throw err;
  }
}

/** A new grant and its code. It replaces the person's earlier grants for the same app. */
export async function createGrant(a: {
  customerId: string;
  personId: string;
  clientId: string;
  sessionNo: number;
  timeZone: string | null;
  codeHash: string;
  challenge: string;
  redirectUri: string;
}): Promise<void> {
  await withAccountsDb((db) =>
    inTransaction(db, async () => {
      // One at a time per person: two approvals at once must not both leave a live grant.
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [a.personId]);
      await db.query(
        "UPDATE connector_grants SET revoked_at = now() WHERE person_id = $1 AND client_id = $2 AND revoked_at IS NULL",
        [a.personId, a.clientId],
      );
      const g = await db.query(
        `INSERT INTO connector_grants (id, customer_id, person_id, client_id, session_no, time_zone)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5) RETURNING id`,
        [a.customerId, a.personId, a.clientId, a.sessionNo, a.timeZone],
      );
      await db.query(
        `INSERT INTO connector_codes (code_hash, grant_id, challenge, redirect_uri, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
        [a.codeHash, g.rows[0].id, a.challenge, a.redirectUri, CODE_SECONDS],
      );
    }),
  );
}

/**
 * Spends a code and gives its grant the first tokens. Null when the code is unknown, expired, already
 * spent or its grant is revoked; offering a spent code again also revokes the grant.
 */
export async function redeemCode(
  codeHash: string,
  tokens: TokenHashes,
): Promise<{ challenge: string; redirectUri: string; clientId: string } | null> {
  // One statement: of two requests at once, the second waits on the code row and then matches nothing.
  const r = await query(
    `WITH spent AS (
       UPDATE connector_codes c SET used_at = now()
         FROM connector_grants g
        WHERE c.code_hash = $1 AND c.used_at IS NULL AND c.expires_at > now()
          AND g.id = c.grant_id AND g.revoked_at IS NULL
       RETURNING c.grant_id, c.challenge, c.redirect_uri
     )
     UPDATE connector_grants g
        SET access_hash = $2, refresh_hash = $3, access_expires = now() + make_interval(secs => $4)
       FROM spent
      WHERE g.id = spent.grant_id AND g.revoked_at IS NULL
     RETURNING spent.challenge, spent.redirect_uri, g.client_id`,
    [codeHash, tokens.accessHash, tokens.refreshHash, ACCESS_SECONDS],
  );
  const row = r.rows[0];
  if (row) return { challenge: row.challenge, redirectUri: row.redirect_uri, clientId: row.client_id };
  // A statement of its own, so that it sees a redeem that committed while the one above waited.
  await query(
    `UPDATE connector_grants g SET revoked_at = now()
       FROM connector_codes c
      WHERE c.code_hash = $1 AND c.used_at IS NOT NULL AND g.id = c.grant_id AND g.revoked_at IS NULL`,
    [codeHash],
  );
  return null;
}

/**
 * Swaps a refresh token for new tokens. "reused": an already swapped token came back, so the grant is
 * revoked. Null also for a grant made before the person's sessions were ended (a suspension, a passcode
 * reset) or whose person is gone, and that grant is revoked.
 */
export async function rotate(refreshHash: string, next: TokenHashes): Promise<{ clientId: string } | "reused" | null> {
  // First, so that the statement below never moves such a grant on: access would refuse its tokens,
  // and the app would refresh again, for ever.
  await query(
    `UPDATE connector_grants g SET revoked_at = now()
      WHERE g.refresh_hash = $1 AND g.revoked_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM people p WHERE p.id = g.person_id AND p.session_no = g.session_no)`,
    [refreshHash],
  );
  // One statement, as in redeemCode: only one of two requests at once can move the grant on.
  const moved = await query(
    `WITH moved AS (
       UPDATE connector_grants
          SET access_hash = $2, refresh_hash = $3, access_expires = now() + make_interval(secs => $4)
        WHERE refresh_hash = $1 AND revoked_at IS NULL
       RETURNING id, client_id
     ), kept AS (
       INSERT INTO connector_old_refresh (hash, grant_id) SELECT $1, id FROM moved
     )
     SELECT client_id FROM moved`,
    [refreshHash, next.accessHash, next.refreshHash, ACCESS_SECONDS],
  );
  if (moved.rows[0]) return { clientId: moved.rows[0].client_id };
  const reused = await query(
    `UPDATE connector_grants g SET revoked_at = coalesce(g.revoked_at, now())
       FROM connector_old_refresh o
      WHERE o.hash = $1 AND g.id = o.grant_id`,
    [refreshHash],
  );
  return reused.rowCount ? "reused" : null;
}

export async function grantForAccess(accessHash: string): Promise<Grant | null> {
  const r = await query(`${GRANT_SQL} WHERE g.access_hash = $1 AND g.access_expires > now() AND g.revoked_at IS NULL`, [
    accessHash,
  ]);
  return r.rows[0] ? toGrant(r.rows[0]) : null;
}

export async function touchGrant(id: string): Promise<void> {
  if (!isId(id)) return;
  await query("UPDATE connector_grants SET last_used_at = now() WHERE id = $1", [id]);
}

/**
 * The person's connections: grants that are not revoked, have tokens and were made since the person's
 * sessions were last ended, newest first.
 */
export async function listGrants(personId: string): Promise<Grant[]> {
  if (!isId(personId)) return [];
  const r = await query(
    `${GRANT_SQL} JOIN people p ON p.id = g.person_id AND p.session_no = g.session_no
      WHERE g.person_id = $1 AND g.revoked_at IS NULL AND g.refresh_hash IS NOT NULL
      ORDER BY g.created_at DESC, g.id`,
    [personId],
  );
  return r.rows.map(toGrant);
}

/** False when the grant is not this person's, or is already revoked. */
export async function revokeGrant(id: string, personId: string): Promise<boolean> {
  if (!isId(id) || !isId(personId)) return false;
  const r = await query(
    "UPDATE connector_grants SET revoked_at = now() WHERE id = $1 AND person_id = $2 AND revoked_at IS NULL",
    [id, personId],
  );
  return r.rowCount === 1;
}

/** Never throws; logs the error class name only. */
export async function recordCall(a: {
  customerId: string;
  personId: string;
  pipelineKey: string | null;
  action: "connector" | "connector_connect" | "connector_disconnect";
  tool: string | null;
  app: string | null;
}): Promise<void> {
  try {
    await query("INSERT INTO activity (customer_id, person_id, pipeline_key, action, tool, app) VALUES ($1, $2, $3, $4, $5, $6)", [
      a.customerId,
      a.personId,
      a.pipelineKey,
      a.action,
      a.tool,
      a.app,
    ]);
  } catch (err) {
    console.error(`monsoon: recordCall failed (${err instanceof Error ? err.constructor.name : "Error"})`);
  }
}

/**
 * Counts and records one tool call: writes its 'connector' row only while the person is under both
 * limits, and says whether it did. Never the call's arguments. Throws when the database fails.
 */
export async function reserveCall(a: {
  customerId: string;
  personId: string;
  pipelineKey: string | null;
  tool: string;
  app: string;
}): Promise<boolean> {
  let written = false;
  await withAccountsDb((db) =>
    inTransaction(db, async () => {
      // Held before the count, so calls made at once are counted one after another. Its own name, so
      // that it does not wait on the person's other locks.
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('connector_call:' || $1::text, 0))", [a.personId]);
      const r = await db.query(
        `INSERT INTO activity (customer_id, person_id, pipeline_key, action, tool, app)
         SELECT $1, $2, $3, 'connector', $4, $5
          WHERE (SELECT count(*) FROM activity
                  WHERE person_id = $2 AND action = 'connector' AND at > now() - interval '60 seconds') < $6
            AND (SELECT count(*) FROM activity
                  WHERE person_id = $2 AND action = 'connector' AND at > now() - interval '24 hours') < $7`,
        [a.customerId, a.personId, a.pipelineKey, a.tool, a.app, PER_MINUTE, PER_DAY],
      );
      written = r.rowCount === 1;
    }),
  );
  return written;
}

/** The person's tool calls in the last `seconds` seconds. */
export async function callsSince(personId: string, seconds: number): Promise<number> {
  if (!isId(personId)) return 0;
  const r = await query(
    "SELECT count(*)::int AS n FROM activity WHERE person_id = $1 AND action = 'connector' AND at > now() - make_interval(secs => $2)",
    [personId, seconds],
  );
  return r.rows[0].n as number;
}
