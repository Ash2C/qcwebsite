import { describe, expect, it, vi } from "vitest";
import { handleRpc } from "./rpc";
import type { McpTool } from "./tools";

const TOOL: McpTool = {
  name: "list_pipelines",
  description: "d",
  inputSchema: { type: "object" },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

function deps() {
  return {
    listTools: () => [TOOL],
    callTool: vi.fn(async () => ({ text: "out", isError: false })),
  };
}

const send = (message: unknown, d = deps()) => handleRpc(JSON.stringify(message), d);
const ask = (method: string, params?: unknown) => send({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) });
const result = (value: unknown) => ({ status: 200, json: { jsonrpc: "2.0", id: 1, result: value } });
const failure = (code: number, id: unknown = 1) => ({ status: 200, json: { jsonrpc: "2.0", id, error: { code, message: expect.any(String) } } });

describe("handleRpc", () => {
  it("answers -32700 to what is not JSON", async () => {
    expect(await handleRpc("not json", deps())).toEqual(failure(-32700, null));
    expect(await handleRpc("", deps())).toEqual(failure(-32700, null));
  });

  it("answers -32600 to a batch and to anything that is not a request", async () => {
    for (const message of [[], [{ jsonrpc: "2.0", id: 1, method: "ping" }], 5, "text", null, {}]) {
      expect(await send(message)).toEqual(failure(-32600, null));
    }
    expect(await send({ jsonrpc: "1.0", id: 1, method: "ping" })).toEqual(failure(-32600, null));
    expect(await send({ jsonrpc: "2.0", id: 1, method: 5 })).toEqual(failure(-32600, null));
    expect(await send({ jsonrpc: "2.0", id: { a: 1 }, method: "ping" })).toEqual(failure(-32600, null));
  });

  it("answers -32601 to a method it does not serve", async () => {
    expect(await ask("resources/list")).toEqual(failure(-32601));
    expect(await ask("constructor")).toEqual(failure(-32601));
  });

  it("answers a notification with 202 and no body, running nothing", async () => {
    expect(await send({ jsonrpc: "2.0", method: "notifications/initialized" })).toEqual({ status: 202 });
    const d = deps();
    expect(await send({ jsonrpc: "2.0", method: "tools/call", params: { name: "find_contacts" } }, d)).toEqual({ status: 202 });
    expect(d.callTool).not.toHaveBeenCalled();
  });

  const hello = (protocolVersion: string) => ({
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: "monsoon", version: "1.0.0" },
    instructions: "Read-only access to the signed-in person's Monsoon CRM. Call list_pipelines first.",
  });

  it("initialize with 2025-06-18 echoes it", async () => {
    expect(await ask("initialize", { protocolVersion: "2025-06-18" })).toEqual(result(hello("2025-06-18")));
  });

  it("initialize with 1999-01-01, or none, answers the newest", async () => {
    expect(await ask("initialize", { protocolVersion: "1999-01-01" })).toEqual(result(hello("2025-11-25")));
    expect(await ask("initialize")).toEqual(result(hello("2025-11-25")));
  });

  it("answers ping and tools/list", async () => {
    expect(await ask("ping")).toEqual(result({}));
    expect(await ask("tools/list")).toEqual(result({ tools: [TOOL] }));
  });

  it("calls a tool with its arguments and wraps the text", async () => {
    const d = deps();
    const params = { name: "find_contacts", arguments: { query: "Sam" } };
    expect(await send({ jsonrpc: "2.0", id: "a", method: "tools/call", params }, d)).toEqual({
      status: 200,
      json: { jsonrpc: "2.0", id: "a", result: { content: [{ type: "text", text: "out" }], isError: false } },
    });
    expect(d.callTool).toHaveBeenCalledWith("find_contacts", { query: "Sam" });
  });

  it("answers -32602 to tools/call without a name or with arguments that are not an object", async () => {
    for (const params of [undefined, {}, { name: 5 }, { name: "find_contacts", arguments: "x" }, { name: "find_contacts", arguments: [1] }]) {
      expect(await ask("tools/call", params)).toEqual(failure(-32602));
    }
  });
});
