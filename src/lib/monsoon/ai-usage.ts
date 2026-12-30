// The usage log: counts what each Claude call used and writes one row per action once the response
// has been sent. It holds counts only, never a prompt, a reply or an error message, and nothing here
// may slow down, change or break the call it counts.
import type Anthropic from "@anthropic-ai/sdk";
import { after } from "next/server";
import { callCost, type CallUsage } from "./ai-prices";

export type AiAction = "read" | "tidy" | "ask" | "research" | "todo_help" | "import_map" | "email_summary";
export type KeySource = "own" | "trial";

/** One action on one model in one request. `calls` includes the failed ones. */
export type AiUsageRow = CallUsage & {
  action: AiAction;
  model: string;
  keySource: KeySource;
  calls: number;
  failedCalls: number;
  /** Null when the model has no price on file. */
  costUsd: number | null;
};

export type AiRecorder = {
  /** Makes this client's messages.create count itself. Returns the same client. */
  wrap(client: Anthropic, action: AiAction, keySource: KeySource): Anthropic;
};

type Create = (params: { model: string }, options?: unknown) => Promise<unknown>;

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function usageOf(reply: unknown): CallUsage {
  const u = ((reply as { usage?: unknown } | null)?.usage ?? {}) as Record<string, unknown>;
  return {
    input: count(u.input_tokens),
    cacheWrite: count(u.cache_creation_input_tokens),
    cacheRead: count(u.cache_read_input_tokens),
    output: count(u.output_tokens),
    webSearches: count((u.server_tool_use as { web_search_requests?: unknown } | null | undefined)?.web_search_requests),
  };
}

/** The error's class name only: a message can carry connection details. */
function logFailure(err: unknown): void {
  console.error(`monsoon: recordAiUsage failed (${err instanceof Error ? err.constructor.name : "Error"})`);
}

/** One per request: every client it wraps adds to the same rows, and they are written together. */
export function aiRecorder(
  write: (rows: AiUsageRow[]) => Promise<void>,
  schedule: (task: () => Promise<void>) => void = (task) => after(task),
): AiRecorder {
  const rows = new Map<string, AiUsageRow>();
  let scheduled = false;

  async function flush(): Promise<void> {
    try {
      await write([...rows.values()]);
    } catch (err) {
      logFailure(err);
    }
  }

  function rowFor(action: AiAction, model: string, keySource: KeySource): AiUsageRow {
    const key = `${action} ${keySource} ${model}`;
    let row = rows.get(key);
    if (!row) {
      row = { action, model, keySource, calls: 0, failedCalls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, webSearches: 0, costUsd: 0 };
      rows.set(key, row);
    }
    return row;
  }

  return {
    wrap(client, action, keySource) {
      const create = client.messages.create.bind(client.messages) as unknown as Create;
      const counted: Create = async (params, options) => {
        const row = rowFor(action, params.model, keySource);
        row.calls++;
        if (!scheduled) {
          scheduled = true;
          try {
            schedule(flush);
          } catch (err) {
            logFailure(err); // outside a request there is no "after the response": the call is not logged
          }
        }
        let reply: unknown;
        try {
          reply = await create(params, options);
        } catch (err) {
          row.failedCalls++;
          throw err;
        }
        const used = usageOf(reply);
        row.input += used.input;
        row.cacheWrite += used.cacheWrite;
        row.cacheRead += used.cacheRead;
        row.output += used.output;
        row.webSearches += used.webSearches;
        const cost = callCost(params.model, used);
        row.costUsd = cost === null || row.costUsd === null ? null : row.costUsd + cost;
        return reply;
      };
      client.messages.create = counted as unknown as typeof client.messages.create;
      return client;
    },
  };
}
