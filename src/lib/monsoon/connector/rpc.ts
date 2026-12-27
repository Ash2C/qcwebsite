// The JSON-RPC side of the MCP endpoint: one message in, one answer out. It knows nothing of HTTP
// requests, accounts or databases; the route gives it the two things it can ask of the tools.
import { PROTOCOL_VERSIONS } from "./config";
import type { McpTool } from "./tools";

export type RpcDeps = {
  listTools(): McpTool[];
  callTool(name: string, args: unknown): Promise<{ text: string; isError: boolean }>;
};

type Answer = { status: number; json?: unknown };
type Id = string | number | null;

const INSTRUCTIONS = "Read-only access to the signed-in person's Monsoon CRM. Call list_pipelines first.";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const result = (id: Id, value: unknown): Answer => ({ status: 200, json: { jsonrpc: "2.0", id, result: value } });
const failure = (id: Id, code: number, message: string): Answer => ({
  status: 200,
  json: { jsonrpc: "2.0", id, error: { code, message } },
});

/** `body` is the request's text. A notification (no `id`) gets 202 and no body, and nothing is run. */
export async function handleRpc(body: unknown, deps: RpcDeps): Promise<Answer> {
  let message: unknown;
  try {
    message = JSON.parse(String(body));
  } catch {
    return failure(null, -32700, "Parse error");
  }
  if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return failure(null, -32600, "Invalid request");
  }
  if (!("id" in message)) return { status: 202 };
  const { id, method } = message;
  if (id !== null && typeof id !== "string" && typeof id !== "number") return failure(null, -32600, "Invalid request");
  const params = isObject(message.params) ? message.params : {};

  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return result(id, {
        protocolVersion: typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "monsoon", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: deps.listTools() });
    case "tools/call": {
      const { name, arguments: args } = params;
      if (typeof name !== "string" || (args !== undefined && args !== null && !isObject(args))) {
        return failure(id, -32602, "Invalid params");
      }
      const { text, isError } = await deps.callTool(name, args);
      return result(id, { content: [{ type: "text", text }], isError });
    }
    default:
      return failure(id, -32601, "Method not found");
  }
}
