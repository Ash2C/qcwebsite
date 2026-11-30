import type { ClientBase } from "pg";
import { decryptSecret, encryptSecret } from "../accounts/crypto";
import { GMAIL_CUSTOMER, GMAIL_OWNER_KEY, mailboxFor } from "./owner";

export type GmailOwner = { customerId: string; personId: string };

export type GmailLinkError = "token_rejected" | "busy" | "failed";

export type GmailLink = {
  pipelineKey: string;
  refreshToken: string;
  mailbox: string;
  historyId: string | null;
  /** Time-mode watermark: the next run lists mail after this. Null when history mode is current. */
  syncAfter: Date | null;
  lastRunAt: Date | null;
  lastOkAt: Date | null;
  lastError: string | null;
};

const COLUMNS = "pipeline_key, refresh_token_enc, mailbox, history_id, sync_after, last_run_at, last_ok_at, last_error";

// Per person and pipeline, so a ciphertext copied to another row will not decrypt.
const field = (owner: GmailOwner, pipelineKey: string) => `gmail:${owner.personId}:${pipelineKey}`;

function toLink(owner: GmailOwner, r: Record<string, unknown>): GmailLink {
  const key = r.pipeline_key as string;
  return {
    pipelineKey: key,
    refreshToken: decryptSecret(r.refresh_token_enc as string, owner.customerId, field(owner, key)),
    mailbox: r.mailbox as string,
    historyId: (r.history_id as string | null) ?? null,
    syncAfter: (r.sync_after as Date | null) ?? null,
    lastRunAt: (r.last_run_at as Date | null) ?? null,
    lastOkAt: (r.last_ok_at as Date | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
  };
}

/** The active quantcloud customer's active VF person, or null. */
export async function findOwner(db: ClientBase): Promise<GmailOwner | null> {
  const r = await db.query(
    `SELECT c.id AS customer_id, p.id AS person_id
       FROM customers c JOIN people p ON p.customer_id = c.id
      WHERE c.code = $1 AND c.status = 'active' AND p.owner_key = $2 AND p.status = 'active'`,
    [GMAIL_CUSTOMER, GMAIL_OWNER_KEY],
  );
  return r.rowCount === 1 ? { customerId: r.rows[0].customer_id, personId: r.rows[0].person_id } : null;
}

export async function loadLink(db: ClientBase, owner: GmailOwner, pipelineKey: string): Promise<GmailLink | null> {
  const r = await db.query(
    `SELECT ${COLUMNS} FROM gmail_link WHERE person_id = $1 AND pipeline_key = $2 AND refresh_token_enc IS NOT NULL`,
    [owner.personId, pipelineKey],
  );
  return r.rowCount === 0 ? null : toLink(owner, r.rows[0]);
}

/** Every row with a token, for the sync job. */
export async function listLinks(db: ClientBase, owner: GmailOwner): Promise<GmailLink[]> {
  const r = await db.query(
    `SELECT ${COLUMNS} FROM gmail_link WHERE person_id = $1 AND refresh_token_enc IS NOT NULL ORDER BY pipeline_key`,
    [owner.personId],
  );
  return r.rows.map((row) => toLink(owner, row));
}

/** Store a new token for a pipeline. The address comes from the pipeline's configured mailbox only. */
export async function saveToken(db: ClientBase, owner: GmailOwner, pipelineKey: string, refreshToken: string): Promise<void> {
  const mailbox = mailboxFor(pipelineKey);
  if (!mailbox) throw new Error(`No Gmail mailbox is configured for pipeline "${pipelineKey}"`);
  const enc = encryptSecret(refreshToken, owner.customerId, field(owner, pipelineKey));
  await db.query(
    `INSERT INTO gmail_link (person_id, pipeline_key, refresh_token_enc, mailbox)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (person_id, pipeline_key) DO UPDATE
       SET refresh_token_enc = EXCLUDED.refresh_token_enc, mailbox = EXCLUDED.mailbox,
           history_id = NULL, sync_after = NULL, last_error = NULL, set_at = now()`,
    [owner.personId, pipelineKey, enc, mailbox.address],
  );
}

/** Remove the token. Returns whether one existed. */
export async function clearToken(db: ClientBase, owner: GmailOwner, pipelineKey: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE gmail_link SET refresh_token_enc = NULL, history_id = NULL, sync_after = NULL
      WHERE person_id = $1 AND pipeline_key = $2 AND refresh_token_enc IS NOT NULL`,
    [owner.personId, pipelineKey],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function recordRun(
  db: ClientBase,
  owner: GmailOwner,
  pipelineKey: string,
  r: { historyId?: string; ok: boolean; error?: GmailLinkError; syncAfter?: Date | null; keepCursor?: boolean },
): Promise<void> {
  // syncAfter: undefined leaves the watermark as it is, null clears it, a Date sets it (ok runs only).
  // keepCursor: an ok run that must not move the sync state (a manual backfill on a link that already
  // has one): only last_run_at and last_error change; history_id, sync_after and last_ok_at stay.
  const advance = r.ok && !r.keepCursor;
  await db.query(
    `UPDATE gmail_link
        SET last_run_at = now(),
            last_ok_at = CASE WHEN $8::boolean THEN now() ELSE last_ok_at END,
            history_id = CASE WHEN $8::boolean AND $4::text IS NOT NULL THEN $4::text ELSE history_id END,
            sync_after = CASE WHEN $8::boolean AND $6::boolean THEN $7::timestamptz ELSE sync_after END,
            last_error = CASE WHEN $3::boolean THEN NULL ELSE $5::text END
      WHERE person_id = $1 AND pipeline_key = $2`,
    [
      owner.personId,
      pipelineKey,
      r.ok,
      r.historyId ?? null,
      r.ok ? null : (r.error ?? "failed"),
      r.syncAfter !== undefined,
      r.syncAfter ?? null,
      advance,
    ],
  );
}

/**
 * Takes the pipeline's sync lease for `ms` milliseconds. False when another run holds an unexpired
 * lease. A row lease, not a database lock, because pipeline databases sit behind a transaction pooler.
 */
export async function acquireLease(db: ClientBase, owner: GmailOwner, pipelineKey: string, ms: number): Promise<boolean> {
  const r = await db.query(
    `UPDATE gmail_link SET lease_until = now() + $3::integer * interval '1 millisecond'
      WHERE person_id = $1 AND pipeline_key = $2 AND (lease_until IS NULL OR lease_until < now())
      RETURNING 1`,
    [owner.personId, pipelineKey, ms],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Gives the lease back. Call only after acquireLease returned true. */
export async function releaseLease(db: ClientBase, owner: GmailOwner, pipelineKey: string): Promise<void> {
  await db.query(`UPDATE gmail_link SET lease_until = NULL WHERE person_id = $1 AND pipeline_key = $2`, [
    owner.personId,
    pipelineKey,
  ]);
}
