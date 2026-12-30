import type { ClientBase } from "pg";
import { decryptSecret, encryptSecret } from "../accounts/crypto";

export type DriveOwner = { customerId: string; personId: string };

export type DriveLink = {
  personId: string;
  pipelineKey: string;
  refreshToken: string;
  /** The Google account that agreed. */
  accountEmail: string;
  /** The Monsoon folder and the folder inside it, once made. */
  monsoonFolderId: string | null;
  sendFolderId: string | null;
  setAt: Date;
};

// Per person and pipeline, so a ciphertext copied to another row will not decrypt.
const field = (who: DriveOwner, pipelineKey: string) => `drive:${who.personId}:${pipelineKey}`;

/**
 * The link, or null without one. `current` is false, and nothing is loaded, when the customer or person
 * is not active, the session number is not the current one, or the CRM is not the customer's: a session
 * may still be accepted elsewhere for a moment after a reset (see requireAccount).
 */
export async function loadDriveLink(
  db: ClientBase,
  who: DriveOwner & { sessionNo: number },
  pipelineKey: string,
): Promise<{ current: boolean; link: DriveLink | null }> {
  const r = await db.query(
    `SELECT d.refresh_token_enc, d.account_email, d.monsoon_folder_id, d.send_folder_id, d.set_at
       FROM people p JOIN customers c ON c.id = p.customer_id
       LEFT JOIN drive_link d ON d.person_id = p.id AND d.pipeline_key = $4
      WHERE p.id = $1 AND p.customer_id = $2 AND p.session_no = $3 AND p.status = 'active' AND c.status = 'active'
        AND EXISTS (SELECT 1 FROM pipelines WHERE customer_id = $2 AND key = $4)`,
    [who.personId, who.customerId, who.sessionNo, pipelineKey],
  );
  if (r.rowCount === 0) return { current: false, link: null };
  const row = r.rows[0];
  if (row.refresh_token_enc === null) return { current: true, link: null };
  const link = {
    personId: who.personId,
    pipelineKey,
    refreshToken: decryptSecret(row.refresh_token_enc, who.customerId, field(who, pipelineKey)),
    accountEmail: row.account_email,
    monsoonFolderId: row.monsoon_folder_id,
    sendFolderId: row.send_folder_id,
    setAt: row.set_at,
  };
  return { current: true, link };
}

/**
 * Stores a new token, unless the seat has changed: false, and nothing stored, when the customer or
 * person is no longer active, the session number is no longer the current one, or the CRM is not the
 * customer's. Both rows stay locked until the token is in, so a reset, suspension or `forget` comes
 * before the check or after the write (and then removes the link). Locks: customer, person, link;
 * the admin tool takes them in the same order.
 * The folders are kept for the same Google account and forgotten for another: they are in its Drive.
 */
export async function saveDriveLink(
  db: ClientBase,
  who: DriveOwner & { sessionNo: number },
  pipelineKey: string,
  grant: { refreshToken: string; accountEmail: string },
): Promise<boolean> {
  const enc = encryptSecret(grant.refreshToken, who.customerId, field(who, pipelineKey));
  await db.query("BEGIN");
  try {
    const customer = await db.query("SELECT 1 FROM customers WHERE id = $1 AND status = 'active' FOR SHARE", [who.customerId]);
    const person = await db.query(
      `SELECT 1 FROM people WHERE id = $1 AND customer_id = $2 AND status = 'active' AND session_no = $3
          AND EXISTS (SELECT 1 FROM pipelines WHERE customer_id = $2 AND key = $4) FOR SHARE`,
      [who.personId, who.customerId, who.sessionNo, pipelineKey],
    );
    const current = customer.rowCount === 1 && person.rowCount === 1;
    if (current) {
      await db.query(
        `INSERT INTO drive_link AS d (person_id, pipeline_key, refresh_token_enc, account_email)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (person_id, pipeline_key) DO UPDATE
           SET refresh_token_enc = EXCLUDED.refresh_token_enc, account_email = EXCLUDED.account_email, set_at = now(),
               monsoon_folder_id = CASE WHEN lower(d.account_email) = lower(EXCLUDED.account_email) THEN d.monsoon_folder_id END,
               send_folder_id = CASE WHEN lower(d.account_email) = lower(EXCLUDED.account_email) THEN d.send_folder_id END`,
        [who.personId, pipelineKey, enc, grant.accountEmail],
      );
    }
    await db.query("COMMIT");
    return current;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

/**
 * Removes the link, and nothing in Drive. One statement checks the seat as loadDriveLink does and
 * removes the row; it reads no token, so a link that cannot be decrypted goes too. `current` is false,
 * and nothing removed, when the session is not the current one. The admin tool has none: it passes null,
 * which asks only that the person is this customer's.
 */
export async function clearDriveLink(
  db: ClientBase,
  who: DriveOwner & { sessionNo: number | null },
  pipelineKey: string,
): Promise<{ current: boolean; removed: boolean }> {
  const r = await db.query(
    `WITH seat AS (
       SELECT p.id FROM people p JOIN customers c ON c.id = p.customer_id
        WHERE p.id = $1 AND p.customer_id = $2 AND ($4::int IS NULL OR (
          p.session_no = $4 AND p.status = 'active' AND c.status = 'active'
          AND EXISTS (SELECT 1 FROM pipelines WHERE customer_id = $2 AND key = $3)))
     ), gone AS (
       DELETE FROM drive_link WHERE person_id IN (SELECT id FROM seat) AND pipeline_key = $3 RETURNING 1
     )
     SELECT EXISTS (SELECT 1 FROM seat) AS current, EXISTS (SELECT 1 FROM gone) AS removed`,
    [who.personId, who.customerId, pipelineKey, who.sessionNo],
  );
  return r.rows[0];
}
