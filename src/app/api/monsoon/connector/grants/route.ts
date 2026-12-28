// The signed-in person's connected chat apps, for Your page: the list, and Disconnect. Disconnect
// changes state on the session cookie's word, so only our own pages may ask (the Origin check).
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { readJson } from "@/lib/monsoon/body";
import { ORIGIN, RESOURCE, connectorOn } from "@/lib/monsoon/connector/config";
import { hasAccess, listGrants, recordCall, revokeGrant } from "@/lib/monsoon/connector/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY = 200;

function reply(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function failed(where: string, err: unknown): Response {
  // Name only: the message can carry connection details.
  console.error(`monsoon: connector grants ${where} failed (${err instanceof Error ? err.name : "Error"})`);
  return reply({ error: "Could not reach the accounts database" }, 502);
}

// The day in the zone the person approved from, as YYYY-MM-DD.
const day = (at: Date, timeZone: string | null): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: timeZone ?? "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export async function GET(request: Request): Promise<Response> {
  if (!connectorOn()) return new Response(null, { status: 404 });
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const personId = auth.account.person.id;
  try {
    const enabled = await hasAccess(personId);
    const grants = enabled ? await listGrants(personId) : [];
    return reply({
      enabled,
      address: RESOURCE().replace(/^https?:\/\//, ""),
      apps: grants.map((g) => ({ id: g.id, name: g.clientName, connectedOn: day(g.createdAt, g.timeZone) })),
    });
  } catch (err) {
    return failed("read", err);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  if (!connectorOn()) return new Response(null, { status: 404 });
  if (request.headers.get("origin") !== ORIGIN()) return reply({ error: "access_denied" }, 403);
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { customer, person } = auth.account;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  const id = (read.body as { id?: unknown } | null)?.id;
  try {
    // Looked up among the person's own connections: it also gives the app's name for the log.
    const grant = (await listGrants(person.id)).find((g) => g.id === id);
    if (!grant || !(await revokeGrant(grant.id, person.id))) return reply({ error: "not_found" }, 404);
    await recordCall({
      customerId: customer.id,
      personId: person.id,
      pipelineKey: null,
      action: "connector_disconnect",
      tool: null,
      app: grant.clientName,
    });
    return reply({ ok: true });
  } catch (err) {
    return failed("write", err);
  }
}
