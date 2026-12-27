// What a chat app can call: Ask's read tools on one of the person's pipelines, and list_pipelines.
// Nothing here writes. Ask's own runTool does the work, with `connector: true`, which hides the
// text the Gmail job wrote. Every CRM statement of a call runs inside one read-only transaction.
import type { Account, PipelineInfo } from "../accounts/account";
import { NotConnected } from "../accounts/not-connected";
import { readOnly, vocabulary, type QueryOptions } from "../ask/queries";
import { MAX_RESULT_CHARS, runTool, TODO_TOOLS, TOOLS, type ToolContext, type ToolDef } from "../ask/tools";
import { GROUPS } from "../group-names";
import { groupsReady, readSwitches } from "../groups";
import { todosReady } from "../todos";
import type { ConnectorCaller } from "./access";

export const READ_NAMES: ReadonlySet<string> = new Set([
  "find_contacts",
  "get_contact",
  "get_person",
  "list_pipeline",
  "pipeline_summary",
  "chase_list",
  "search_notes",
  "recent_activity",
  "list_todos",
  "list_added_todos",
]);
const TODO_NAMES: ReadonlySet<string> = new Set(TODO_TOOLS.map((t) => t.name));
const READ_TOOLS: ToolDef[] = [...TOOLS, ...TODO_TOOLS].filter((t) => READ_NAMES.has(t.name));
const ENDING = "Read-only. Ids come from earlier results.";
// Ask's prompt lists these keys; a chat app has only list_pipelines, and a label matches nothing.
const KEY_FILTERS: Record<string, string> = { stage: "A stage", role: "A role", owner: "An owner" };

export type McpTool = {
  name: string;
  description: string;
  inputSchema: object;
  annotations: { readOnlyHint: true; openWorldHint: false };
};

const named = (pipelines: PipelineInfo[]): string => pipelines.map((p) => `${p.key} (${p.label})`).join(", ");

function mcpTool(name: string, description: string, properties: object, required: string[]): McpTool {
  return {
    name,
    description: `${description} ${ENDING}`,
    inputSchema: { type: "object", properties, required },
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
}

/** Ask's parameters, saying where the keys a filter takes come from. */
const properties = (tool: ToolDef): object =>
  Object.fromEntries(
    Object.entries(tool.input_schema.properties).map(([name, prop]) => [
      name,
      name in KEY_FILTERS ? { ...prop, description: `${KEY_FILTERS[name]} key from list_pipelines, not its label.` } : prop,
    ]),
  );

export function listTools(account: Account): McpTool[] {
  const connected = account.pipelines.filter((p) => p.connected);
  const only = connected.length === 1;
  const pipeline = {
    type: "string",
    description: `Which pipeline to read, by its key: ${named(connected)}.${only ? " It may be left out." : ""}`,
  };
  return [
    mcpTool("list_pipelines", "List the user's pipelines, each with its key, name, contact groups, and the keys and names of its stages, roles and owners. Use it first: the stage, role and owner filters take these keys.", {}, []),
    ...READ_TOOLS.map((t) =>
      mcpTool(
        t.name,
        t.description,
        { ...properties(t), pipeline },
        only ? t.input_schema.required : [...t.input_schema.required, "pipeline"],
      ),
    ),
  ];
}

type Called = { text: string; isError: boolean; pipelineKey: string | null };
const refused = (text: string, pipelineKey: string | null = null): Called => ({ text, isError: true, pipelineKey });

const NOT_CONNECTED = "That pipeline is not connected.";

/** The statement timeout: what is left of the request less 3 seconds, at least 1 second (as in Ask). */
const timeout = (remainingMs: () => number): QueryOptions => ({ timeoutMs: Math.max(1000, remainingMs() - 3000) });

// Tool name and pipeline key only: a message could carry contact data or connection details.
const logFailure = (name: string, key: string): void => console.error("monsoon: connector tool failed", name, key);

async function listPipelines(account: Account, remainingMs: () => number): Promise<Called> {
  const pipelines: object[] = [];
  // One after another: each is its own database, and a person has few.
  for (const { key, label, connected } of account.pipelines) {
    if (!connected) continue;
    try {
      const found = await account.withDb(key, (db) =>
        readOnly(
          db,
          async () => {
            const { stages, roles, owners } = await vocabulary(db);
            return {
              stages: stages.map(({ key, label }) => ({ key, label })),
              roles,
              owners,
              ...((await groupsReady(db)) ? { groups: [...GROUPS] } : {}),
            };
          },
          timeout(remainingMs),
        ),
      );
      pipelines.push({ key, label, ...found });
    } catch {
      logFailure("list_pipelines", key);
      pipelines.push({ key, label, unavailable: true });
    }
  }
  return { text: JSON.stringify({ pipelines }), isError: false, pipelineKey: null };
}

/** The pipeline a call is about: the one named, or the only connected one. */
function pipelineFor(account: Account, wanted: unknown): PipelineInfo | Called {
  const connected = account.pipelines.filter((p) => p.connected);
  if (connected.length === 0) return refused(NOT_CONNECTED);
  const say = refused(`Say which pipeline: ${named(connected)}`);
  if (wanted === undefined || wanted === null || wanted === "") return connected.length === 1 ? connected[0] : say;
  const found = account.pipeline(wanted);
  if (!found) return say;
  return found.connected ? found : refused(NOT_CONNECTED);
}

export async function callTool(
  caller: ConnectorCaller,
  name: string,
  args: unknown,
  remainingMs: () => number,
): Promise<Called> {
  const { account } = caller;
  if (name === "list_pipelines") return listPipelines(account, remainingMs);
  if (!READ_NAMES.has(name)) return refused("Unknown tool.");
  const input = args ?? {};
  const pipeline = pipelineFor(account, (input as { pipeline?: unknown }).pipeline);
  if (!("key" in pipeline)) return pipeline;
  const { key } = pipeline;
  try {
    // From the accounts database, so asked before the CRM transaction opens.
    const viewer = await account.viewer();
    return await account.withDb(key, (db) =>
      readOnly(
        db,
        async () => {
          const todos = (await todosReady(db)) ? { viewer } : undefined;
          if (TODO_NAMES.has(name) && !todos) return refused("This pipeline has no to-dos.", key);
          const switches = (await groupsReady(db)) ? await readSwitches(db) : undefined;
          const ctx: ToolContext = {
            db,
            customerId: account.customer.id,
            estate: key,
            defaultRole: pipeline.defaultRole,
            today: caller.today,
            nowMs: caller.nowMs,
            offsetMinutes: caller.offsetMinutes,
            remainingMs,
            ...(todos ? { todos } : {}),
            ...(switches ? { switches } : {}),
            connector: true,
          };
          // Only the result leaves: no proposal, research offer, view, bulk change or refs.
          const { result } = await runTool(ctx, name, input);
          const text = JSON.stringify(result);
          if (text.length > MAX_RESULT_CHARS) return refused("Too much to return. Narrow the question.", key);
          const isError = typeof result === "object" && result !== null && "error" in result;
          return { text, isError, pipelineKey: key };
        },
        timeout(remainingMs),
      ),
    );
  } catch (err) {
    if (err instanceof NotConnected) return refused(NOT_CONNECTED, key);
    logFailure(name, key);
    return refused("That lookup failed.", key);
  }
}
