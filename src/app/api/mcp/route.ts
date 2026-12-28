// The MCP endpoint chat apps call: one JSON-RPC message per POST, answered as JSON. Every request
// passes requireConnector before its body is read, and every tool call is counted before it runs.
import type { Account } from "@/lib/monsoon/accounts/account";
import { readText } from "@/lib/monsoon/body";
import { requireConnector, type ConnectorCaller } from "@/lib/monsoon/connector/access";
import { ALLOWED_REDIRECTS, ORIGIN, PROTOCOL_VERSIONS, connectorOn } from "@/lib/monsoon/connector/config";
import { handleRpc } from "@/lib/monsoon/connector/rpc";
import { reserveCall } from "@/lib/monsoon/connector/store";
import { callTool, listTools } from "@/lib/monsoon/connector/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 100_000;
// A call's time from the start of the request, short of maxDuration so an answer still goes out.
const BUDGET_MS = 50_000;
const TOO_MANY = "Too many requests. Try again shortly.";
const NO_ANSWER = "Monsoon could not answer. Try again.";

const refused = (text: string) => ({ text, isError: true });
const errorClass = (err: unknown): string => (err instanceof Error ? err.constructor.name : "Error");
const empty = (status: number, headers?: HeadersInit): Response => new Response(null, { status, headers });

/** Browsers send Origin; a chat app's servers need not. Only ours and the chat apps' own pass. */
function originAllowed(origin: string | null): boolean {
  return origin === null || origin === ORIGIN() || ALLOWED_REDIRECTS.some((uri) => new URL(uri).origin === origin);
}

/** The pipeline a call is counted against: the one named if the person has it, else their only one. */
function pipelineKeyOf(account: Account, args: unknown): string | null {
  const connected = account.pipelines.filter((p) => p.connected);
  const wanted = (args as { pipeline?: unknown } | null | undefined)?.pipeline;
  const named = connected.find((p) => p.key === wanted);
  return named?.key ?? (connected.length === 1 ? connected[0].key : null);
}

async function runCall(caller: ConnectorCaller, name: string, args: unknown, startedMs: number) {
  const { account, grant } = caller;
  // The name is the app's own text: only one of ours is written to the log or the activity table.
  const tool = listTools(account).some((t) => t.name === name) ? name : "unknown";
  try {
    const counted = await reserveCall({
      customerId: account.customer.id,
      personId: account.person.id,
      pipelineKey: pipelineKeyOf(account, args),
      tool,
      app: grant.clientName,
    });
    if (!counted) return refused(TOO_MANY);
  } catch (err) {
    console.error("monsoon: connector call not counted", tool, errorClass(err));
    return refused(NO_ANSWER);
  }
  try {
    return await callTool(caller, name, args, () => BUDGET_MS - (Date.now() - startedMs));
  } catch (err) {
    console.error("monsoon: connector tool failed", tool, errorClass(err));
    return refused(NO_ANSWER);
  }
}

export async function POST(request: Request): Promise<Response> {
  const startedMs = Date.now();
  if (!connectorOn()) return empty(404);
  if (!originAllowed(request.headers.get("origin"))) return empty(403);
  const checked = await requireConnector(request);
  if (!checked.ok) return checked.response;
  const { caller } = checked;
  const version = request.headers.get("mcp-protocol-version");
  if (version !== null && !PROTOCOL_VERSIONS.includes(version)) return empty(400);
  const read = await readText(request, MAX_BODY);
  if (!read.ok) return read.response;

  const { status, json } = await handleRpc(read.text, {
    listTools: () => listTools(caller.account),
    callTool: (name, args) => runCall(caller, name, args, startedMs),
  });
  return json === undefined ? empty(status) : Response.json(json, { status, headers: { "Cache-Control": "no-store" } });
}

// No server-to-client stream and no session to end.
function notAllowed(): Response {
  return connectorOn() ? empty(405, { Allow: "POST" }) : empty(404);
}

export async function GET(): Promise<Response> {
  return notAllowed();
}

export async function DELETE(): Promise<Response> {
  return notAllowed();
}
