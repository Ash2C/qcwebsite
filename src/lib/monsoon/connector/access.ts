// The check every MCP request passes: a live bearer token, and behind it a customer and person who
// may still connect. The account is read from the database each time, so a change bites at once.
import { buildAccount, type Account } from "../accounts/account";
import { evictAccount, loadAccountRows } from "../accounts/store";
import { ORIGIN, PER_DAY, PER_MINUTE, connectorOn } from "./config";
import { bearer, hashSecret, todayIn, validZone } from "./oauth";
import { callsSince, grantForAccess, hasAccess, touchGrant, type Grant } from "./store";

export type ConnectorCaller = {
  account: Account;
  grant: Grant;
  /** The date (`YYYY-MM-DD`) in the time zone saved at consent; UTC with none. */
  today: string;
  /** Minutes that zone is ahead of UTC, as in Ask's ToolContext. */
  offsetMinutes: number;
  nowMs: number;
};

type Checked = { ok: true; caller: ConnectorCaller } | { ok: false; response: Response };

export function unauthorized(): Response {
  return Response.json(
    { error: "unauthorized" },
    {
      status: 401,
      headers: { "WWW-Authenticate": `Bearer resource_metadata="${ORIGIN()}/.well-known/oauth-protected-resource"` },
    },
  );
}

export async function requireConnector(request: Request): Promise<Checked> {
  if (!connectorOn()) return { ok: false, response: new Response(null, { status: 404 }) };
  const token = bearer(request);
  if (token === null) return { ok: false, response: unauthorized() };
  try {
    const grant = await grantForAccess(hashSecret(token));
    if (grant === null) return { ok: false, response: unauthorized() };
    // Never the cached row: a reset or suspension may have been made on another server instance.
    evictAccount(grant.customerId, grant.personId);
    const rows = await loadAccountRows(grant.customerId, grant.personId);
    if (
      rows === null ||
      rows.customer.status !== "active" ||
      rows.person.status !== "active" ||
      rows.person.sessionNo !== grant.sessionNo ||
      !(await hasAccess(rows.person.id))
    ) {
      return { ok: false, response: unauthorized() };
    }
    // Not waited for, and only a note of use: its failure must not fail the request.
    void touchGrant(grant.id).catch(() => {});
    const nowMs = Date.now();
    return {
      ok: true,
      caller: { account: buildAccount(rows), grant, ...todayIn(validZone(grant.timeZone), nowMs), nowMs },
    };
  } catch (err) {
    // Name and code only: the message can carry connection details.
    console.error(
      "monsoon: connector account lookup failed",
      err instanceof Error ? err.name : "error",
      (err as { code?: string })?.code ?? "",
    );
    return { ok: false, response: Response.json({ error: "Could not reach the accounts database" }, { status: 502 }) };
  }
}

/** True once the person has used up the minute's or the day's tool calls. */
export async function overLimit(personId: string): Promise<boolean> {
  return (await callsSince(personId, 60)) >= PER_MINUTE || (await callsSince(personId, 86_400)) >= PER_DAY;
}
