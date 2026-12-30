// Accounts database access: customer and person lookups, a 60-second cache of encrypted rows,
// sign-in attempts and activity. Holds no contact data. Nothing here decrypts anything.
import { Client } from "pg";
import type { AiUsageRow } from "../ai-usage";
import { clientConfig } from "../db";
import { poolKey, withReusedConnection } from "../pipelinePool";
import { noted } from "../timing";

export type ActivityAction =
  | "sign_in"
  | "capture"
  | "batch_save"
  | "tidy"
  | "ask"
  | "act_note"
  | "act_stage"
  | "act_details"
  | "act_research"
  | "research"
  | "setup"
  | "replace"
  | "host"
  | "key"
  | "profile"
  | "granola"
  | "google_link"
  | "approve"
  | "speak"
  | "gmail"
  | "connector"
  | "connector_connect"
  | "connector_disconnect"
  | "drive_add"
  | "drive_disconnect";

export type FeedbackKind =
  | "up"
  | "down"
  | "no_speech"
  | "mic_blocked"
  | "unsupported"
  | "replay"
  | "stopped"
  | "typed_instead";

export const FEEDBACK_KINDS: readonly FeedbackKind[] = [
  "up",
  "down",
  "no_speech",
  "mic_blocked",
  "unsupported",
  "replay",
  "stopped",
  "typed_instead",
];

/** Feedback rows one person may add in 24 hours. */
export const FEEDBACK_DAILY_LIMIT = 300;

export type PipelineRow = {
  id: string;
  key: string;
  label: string;
  defaultRole: string;
  position: number;
  dbUrlEnc: string | null;
  /** The client's schema in the shared database; null for a pipeline with a database of its own. */
  sharedSchema: string | null;
};

export type CustomerRow = {
  id: string;
  code: string;
  name: string;
  status: "active" | "suspended";
  model: string;
  claudeKeyEnc: string | null;
  /** The one person who may change the Claude key. */
  keyPersonId: string | null;
  /** The last real Claude result; null when nothing has been recorded since the key was saved. */
  claudeStatus: ClaudeStatus | null;
  claudeCheckedAt: Date | null;
};

export type ClaudeStatus = "ok" | "key_rejected" | "no_credit";

export type PersonRow = {
  id: string;
  customerId: string;
  displayName: string;
  ownerKey: string;
  /** Null for a person who signed up with Google: they cannot use the code screen. */
  passcodeHash: string | null;
  sessionNo: number;
  status: "active" | "suspended";
};

const CACHE_MS = 60_000;

/** One connection per call, always closed. The URL never appears in an error. */
export async function withAccountsDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const url = process.env.MONSOON_ACCOUNTS_DATABASE_URL;
  if (!url) throw new Error("MONSOON_ACCOUNTS_DATABASE_URL is not set");
  const client = new Client(clientConfig(url));
  const start = performance.now();
  try {
    await client.connect();
    return await fn(client);
  } finally {
    // The whole visit to the accounts database, connection included (see timing).
    noted("accounts", performance.now() - start);
    try {
      await client.end();
    } catch {
      // An error while closing must not mask the original outcome.
    }
  }
}

/**
 * For single statements only, never a transaction: the connection is kept for the next call on the
 * same warm server (see pipelinePool), because the accounts database may be far from the server. A
 * call that throws closes its connection. Off under the test runner.
 */
export async function withAccountsQuick<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  if (process.env.VITEST) return withAccountsDb(fn);
  const url = process.env.MONSOON_ACCOUNTS_DATABASE_URL;
  if (!url) throw new Error("MONSOON_ACCOUNTS_DATABASE_URL is not set");
  const deps = {
    async connect() {
      const client = new Client(clientConfig(url));
      try {
        await client.connect();
        return client;
      } catch (err) {
        client.end().catch(() => {});
        throw err;
      }
    },
    now: () => Date.now(),
  };
  const start = performance.now();
  try {
    return await withReusedConnection(poolKey(["accounts", url]), deps, fn);
  } finally {
    noted("accounts", performance.now() - start);
  }
}

export const CUSTOMER_COLUMNS = "id, code, name, status, model, claude_key_enc, key_person_id, claude_status, claude_checked_at";
export const PERSON_COLUMNS = "id, customer_id, display_name, owner_key, passcode_hash, session_no, status";

type Raw = Record<string, unknown>;

export function toCustomer(r: Raw): CustomerRow {
  return {
    id: r.id as string,
    code: r.code as string,
    name: r.name as string,
    status: r.status as CustomerRow["status"],
    model: r.model as string,
    claudeKeyEnc: (r.claude_key_enc as string | null) ?? null,
    keyPersonId: (r.key_person_id as string | null) ?? null,
    claudeStatus: (r.claude_status as ClaudeStatus | null) ?? null,
    claudeCheckedAt: (r.claude_checked_at as Date | null) ?? null,
  };
}

export function toPerson(r: Raw): PersonRow {
  return {
    id: r.id as string,
    customerId: r.customer_id as string,
    displayName: r.display_name as string,
    ownerKey: r.owner_key as string,
    passcodeHash: (r.passcode_hash as string | null) ?? null,
    sessionNo: r.session_no as number,
    status: r.status as PersonRow["status"],
  };
}

function toPipeline(r: Raw): PipelineRow {
  return {
    id: r.id as string,
    key: r.key as string,
    label: r.label as string,
    defaultRole: r.default_role as string,
    position: r.position as number,
    dbUrlEnc: (r.db_url_enc as string | null) ?? null,
    sharedSchema: (r.shared_schema as string | null) ?? null,
  };
}

export async function findCustomerByCode(
  db: Client,
  code: string,
): Promise<{ customer: CustomerRow; people: PersonRow[] } | null> {
  const c = await db.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE code = $1`, [code.toLowerCase()]);
  if (c.rowCount === 0) return null;
  const customer = toCustomer(c.rows[0]);
  const p = await db.query(`SELECT ${PERSON_COLUMNS} FROM people WHERE customer_id = $1 ORDER BY created_at, id`, [
    customer.id,
  ]);
  return { customer, people: p.rows.map(toPerson) };
}

type AccountRows = { customer: CustomerRow; person: PersonRow; pipelines: PipelineRow[] };
const cache = new Map<string, { at: number; value: AccountRows }>();

export function clearAccountCache(): void {
  cache.clear();
}

/** Drops every cached row of one customer (after its Claude key or key status changed). */
export function evictCustomer(customerId: string): void {
  for (const key of cache.keys()) if (key.startsWith(`${customerId}:`)) cache.delete(key);
}

/** Never throws; logs the error class name only. Records the result of a real Claude call. */
export async function recordClaudeStatus(customerId: string, status: ClaudeStatus): Promise<void> {
  try {
    await withAccountsQuick((db) =>
      db.query("UPDATE customers SET claude_status = $2, claude_checked_at = now() WHERE id = $1", [customerId, status]),
    );
    evictCustomer(customerId);
  } catch (err) {
    console.error(`monsoon: recordClaudeStatus failed (${err instanceof Error ? err.constructor.name : "Error"})`);
  }
}

/** Drops one person's cached rows, so the next lookup reads the database (after a fresh sign-in). */
export function evictAccount(customerId: string, personId: string): void {
  cache.delete(`${customerId}:${personId}`);
}

const prefixed = (columns: string, table: string) =>
  columns
    .split(", ")
    .map((column) => `${table}.${column} AS ${table}_${column}`)
    .join(", ");

const ACCOUNT_ROWS_SQL = `SELECT ${prefixed(CUSTOMER_COLUMNS, "c")}, ${prefixed(PERSON_COLUMNS, "p")},
       (SELECT coalesce(json_agg(json_build_object(
                 'id', pl.id, 'key', pl.key, 'label', pl.label, 'default_role', pl.default_role,
                 'position', pl.position, 'db_url_enc', pl.db_url_enc, 'shared_schema', pl.shared_schema)
               ORDER BY pl.position, pl.key), '[]'::json)
          FROM pipelines pl WHERE pl.customer_id = c.id) AS pipelines
  FROM customers c JOIN people p ON p.customer_id = c.id
 WHERE c.id = $1 AND p.id = $2`;

/** The columns of `row` named with `prefix`, without it. */
function unprefixed(row: Raw, prefix: string): Raw {
  const out: Raw = {};
  for (const [name, value] of Object.entries(row)) if (name.startsWith(prefix)) out[name.slice(prefix.length)] = value;
  return out;
}

/** Cached for 60 seconds per customer and person. The cache holds encrypted strings only. */
export async function loadAccountRows(customerId: string, personId: string): Promise<AccountRows | null> {
  const key = `${customerId}:${personId}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  // One statement, so one round trip: the customer, the person and the customer's pipelines.
  const value = await withAccountsQuick(async (db): Promise<AccountRows | null> => {
    const r = await db.query(ACCOUNT_ROWS_SQL, [customerId, personId]);
    if (r.rowCount === 0) return null;
    const row = r.rows[0] as Raw;
    return {
      customer: toCustomer(unprefixed(row, "c_")),
      person: toPerson(unprefixed(row, "p_")),
      pipelines: (row.pipelines as Raw[]).map(toPipeline),
    };
  });
  if (value) cache.set(key, { at: Date.now(), value });
  else cache.delete(key);
  return value;
}

/** Failed attempts since the epoch-millisecond time `sinceMs`: for the pair and for the code alone. */
export async function failuresSince(
  db: Client,
  code: string,
  addressHash: string,
  sinceMs: number,
): Promise<{ pair: number; code: number }> {
  const r = await db.query(
    `SELECT count(*) FILTER (WHERE address_hash = $2)::int AS pair, count(*)::int AS code
       FROM sign_in_attempts
      WHERE code = $1 AND ok = false AND at >= to_timestamp($3::double precision / 1000.0)`,
    [code, addressHash, sinceMs],
  );
  return { pair: r.rows[0].pair, code: r.rows[0].code };
}

async function pruneAttempts(db: Client): Promise<void> {
  await db.query("DELETE FROM sign_in_attempts WHERE at < now() - interval '30 days'");
}

export async function recordAttempt(
  db: Client,
  a: { code: string; personId: string | null; addressHash: string; ok: boolean },
): Promise<void> {
  await db.query("INSERT INTO sign_in_attempts (code, person_id, address_hash, ok) VALUES ($1, $2, $3, $4)", [
    a.code,
    a.personId,
    a.addressHash,
    a.ok,
  ]);
  await pruneAttempts(db);
}

/**
 * Records a provisional failed attempt before anything is checked, so concurrent attempts each see
 * the others when they count. Returns its id; settle it with `settleAttempt`.
 */
export async function beginAttempt(db: Client, a: { code: string; addressHash: string }): Promise<string> {
  const r = await db.query(
    "INSERT INTO sign_in_attempts (code, person_id, address_hash, ok) VALUES ($1, NULL, $2, false) RETURNING id",
    [a.code, a.addressHash],
  );
  await pruneAttempts(db);
  return String(r.rows[0].id);
}

/**
 * Settles a provisional attempt: `true` signed in, `null` refused while locked (kept as a record but
 * not counted, so a locked person does not extend their own lock). A failure stays `false`.
 */
export async function settleAttempt(db: Client, id: string, ok: true | null, personId: string | null = null): Promise<void> {
  await db.query("UPDATE sign_in_attempts SET ok = $2, person_id = $3 WHERE id = $1", [id, ok, personId]);
}

/** The owner keys of a customer's active people: one query. */
export async function activeOwnerKeys(customerId: string): Promise<string[]> {
  return withAccountsQuick(async (db) => {
    const r = await db.query("SELECT owner_key FROM people WHERE customer_id = $1 AND status = 'active'", [customerId]);
    return r.rows.map((row) => row.owner_key as string);
  });
}

/** Never throws; logs the error class name only. */
export async function recordActivity(a: {
  customerId: string;
  personId: string | null;
  pipelineKey: string | null;
  action: ActivityAction;
}): Promise<void> {
  try {
    await withAccountsQuick((db) =>
      db.query("INSERT INTO activity (customer_id, person_id, pipeline_key, action) VALUES ($1, $2, $3, $4)", [
        a.customerId,
        a.personId,
        a.pipelineKey,
        a.action,
      ]),
    );
  } catch (err) {
    console.error(`monsoon: recordActivity failed (${err instanceof Error ? err.constructor.name : "Error"})`);
  }
}

/** The usage log's one write per request (see ai-usage). Throws when it fails; the recorder logs that. */
export async function recordAiUsage(customerId: string, rows: AiUsageRow[]): Promise<void> {
  if (rows.length === 0) return;
  const values: unknown[] = [];
  const tuples = rows.map((r) => {
    const row = [
      customerId, r.action, r.model, r.keySource, r.calls, r.failedCalls,
      r.input, r.cacheWrite, r.cacheRead, r.output, r.webSearches, r.costUsd,
    ];
    const first = values.length + 1;
    values.push(...row);
    return `(${row.map((_, i) => `$${first + i}`).join(", ")})`;
  });
  await withAccountsQuick((db) =>
    db.query(
      `INSERT INTO ai_usage (customer_id, action, model, key_source, calls, failed_calls,
         input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, web_searches, cost_usd)
       VALUES ${tuples.join(", ")}`,
      values,
    ),
  );
}

/** Rows of this action by this person in the last 24 hours. */
export async function activityInLastDay(customerId: string, personId: string, action: ActivityAction): Promise<number> {
  return withAccountsQuick(async (db) => {
    const r = await db.query(
      "SELECT count(*)::int AS n FROM activity WHERE customer_id = $1 AND person_id = $2 AND action = $3 AND at > now() - interval '24 hours'",
      [customerId, personId, action],
    );
    return r.rows[0].n as number;
  });
}

/**
 * Runs a conditional insert for one person with that person's per-person lock held. The lock is taken in its own
 * statement before the insert: under READ COMMITTED the insert then takes a fresh snapshot after any wait, so it sees
 * every row a concurrent request committed. Without that, two requests could both read the count below the limit.
 * Rolls back and releases the connection on any failure.
 */
async function insertUnderPersonLimit(personId: string, sql: string, params: unknown[]): Promise<boolean> {
  return withAccountsDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [personId]);
      const r = await db.query(sql, params);
      await db.query("COMMIT");
      return r.rowCount === 1;
    } catch (err) {
      try {
        await db.query("ROLLBACK");
      } catch {
        // the connection is closed by withAccountsDb either way
      }
      throw err;
    }
  });
}

/** Inserts a 'speak' activity row only while this person has fewer than `limit` in the last 24 hours, serialised per person. True when the row was written. */
export async function reserveSpeak(a: { customerId: string; personId: string; pipelineKey: string | null; limit: number }): Promise<boolean> {
  return insertUnderPersonLimit(
    a.personId,
    `INSERT INTO activity (customer_id, person_id, pipeline_key, action)
     SELECT $1, $2, $3, 'speak'
      WHERE (SELECT count(*) FROM activity
              WHERE customer_id = $1 AND person_id = $2 AND action = 'speak' AND at > now() - interval '24 hours') < $4`,
    [a.customerId, a.personId, a.pipelineKey, a.limit],
  );
}

/** Appends one row; false (and nothing written) once the person has FEEDBACK_DAILY_LIMIT rows in 24 hours. Serialised per person. */
export async function recordFeedback(a: {
  customerId: string;
  personId: string;
  pipelineKey: string | null;
  kind: FeedbackKind;
  mode: "voice" | "typed";
  detail: string | null;
}): Promise<boolean> {
  return insertUnderPersonLimit(
    a.personId,
    `INSERT INTO ask_feedback (customer_id, person_id, pipeline_key, kind, mode, detail)
     SELECT $1, $2, $3, $4, $5, $6
      WHERE (SELECT count(*) FROM ask_feedback
              WHERE customer_id = $1 AND person_id = $2 AND at > now() - interval '24 hours') < $7`,
    [a.customerId, a.personId, a.pipelineKey, a.kind, a.mode, a.detail, FEEDBACK_DAILY_LIMIT],
  );
}
