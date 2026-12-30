// The steps the "Make it Rain" routes share: read the to-dos a request is about, and run a Claude
// call with its accounting. Each answers with a value or with the error response to return.
import type Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import type { Account, PipelineInfo } from "../accounts/account";
import type { AiAction } from "../ai-usage";
import { claudeFailureResponse } from "../claude-failure";
import { crmNames } from "../drive/request";
import { listTodos, todosReady, type Todo } from "../todos";

const NOT_READY = "To do is being set up for this CRM.";

type Failed = { ok: false; response: Response };

/**
 * The viewer's own open to-dos among `ids`; any other id is ignored. The connection is closed before
 * this returns, so none is held during a Claude call. `label` names the route in the log.
 * `withNames` also reads the CRM's names; null when not asked for or when that failed.
 */
export async function loadOwnTodos(
  account: Account,
  estate: PipelineInfo,
  today: string,
  ids: unknown[],
  label: string,
  withNames = false,
): Promise<{ ok: true; todos: Todo[]; names: string[] | null } | Failed> {
  let todos: Todo[] | null;
  let names: string[] | null = null;
  try {
    const viewer = await account.viewer();
    todos = await account.withDb(estate.key, async (db) => {
      if (!(await todosReady(db))) return null;
      const { open } = await listTodos(db, viewer, today, { doneDays: 0 });
      if (withNames) names = await crmNames(db).catch(() => null);
      return open.filter((t) => t.mine && ids.includes(t.id));
    });
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(
      `monsoon: rain ${label} could not read ${estate.key}`,
      err instanceof Error ? err.name : "error",
      (err as { code?: string })?.code ?? "",
    );
    return { ok: false, response: NextResponse.json({ error: `Could not reach the ${estate.label} CRM` }, { status: 502 }) };
  }
  if (todos === null) return { ok: false, response: NextResponse.json({ error: NOT_READY }, { status: 409 }) };
  return { ok: true, todos, names };
}

/**
 * Counts one AI use, runs `call` and records it; `action` names it in the usage log. When anything fails, the answer is the Claude
 * failure response, or `failed` with a 502.
 */
export async function runClaude<T>(
  account: Account,
  estate: PipelineInfo,
  options: { label: string; action: AiAction; failed: string; timeoutMs: number },
  call: (client: Anthropic, model: string) => Promise<T>,
): Promise<{ ok: true; value: T } | Failed> {
  try {
    await account.beginAi("ask");
    const value = await call(account.anthropic({ timeout: options.timeoutMs, action: options.action }), account.model());
    await account.noteClaude();
    await account.record("ask", estate.key);
    return { ok: true, value };
  } catch (err) {
    // Error name and code only: never a to-do or a contact.
    const status = (err as { status?: unknown })?.status;
    console.error(`monsoon: rain ${options.label} failed`, err instanceof Error ? err.name : "error", typeof status === "number" ? status : "");
    await account.noteClaude(err);
    const response = claudeFailureResponse(account.aiError(err)) ?? NextResponse.json({ error: options.failed }, { status: 502 });
    return { ok: false, response };
  }
}
