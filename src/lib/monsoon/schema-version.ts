// A CRM's schema version, asked for once per connection instead of once per check.
//
// The version only ever goes up, so a connection that has seen version N can answer "at least N or
// lower" without asking again: each question saved is a round trip to a CRM that may be an ocean
// away. A version too low is never trusted from memory (the CRM may have been updated since), and a
// failed read remembers nothing.
import type { ClientBase } from "pg";

const seen = new WeakMap<ClientBase, number>();

/**
 * True when the CRM is at schema version `wanted` or later. False only when it is below it or the
 * version table itself is missing (42P01); any other error is the caller's to handle.
 */
export async function schemaAtLeast(db: ClientBase, wanted: number): Promise<boolean> {
  if ((seen.get(db) ?? 0) >= wanted) return true;
  try {
    const r = await db.query("SELECT coalesce(max(version), 0)::int AS v FROM schema_migrations");
    const version = Number(r.rows[0]?.v ?? 0);
    if (Number.isFinite(version)) seen.set(db, version);
    return version >= wanted;
  } catch (err) {
    if ((err as { code?: unknown })?.code === "42P01") return false;
    throw err;
  }
}
