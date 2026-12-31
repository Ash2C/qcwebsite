import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { loadWriterPage } from "@/lib/monsoon/accounts/profile";
import { readJson } from "@/lib/monsoon/body";
import { claudeFailureResponse } from "@/lib/monsoon/claude-failure";
import { resolveToday } from "@/lib/monsoon/today";
import type { ModelClient } from "@/lib/monsoon/ask/loop";
import { helpWithTodo, loadHelpSubject, type HelpChannel, type HelpSubject } from "@/lib/monsoon/todo-help";
import { gatherContext } from "@/lib/monsoon/todo-help-context";
import { todosReady } from "@/lib/monsoon/todos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 4096;
// How long looking the to-do up may take, of the route's 60 seconds; the draft has the rest.
const SEARCH_MS = 28_000;
const NOT_READY = "To do is being set up for this CRM.";
const GONE = "That to-do is no longer there.";
const NO_PAGE = "Could not read how you write. Try again.";
const FAILED = "Could not help with this to-do. Try again.";

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/**
 * "Help me do it" on one open to-do: a message to its contact, points for a call or a meeting, or
 * the reason nothing can be done. It first looks the to-do up in the CRM (who it is with, what was
 * last said, what its names refer to), then drafts. Reads only; writes nothing and sends nothing.
 */
export async function POST(request: Request) {
  const startedAt = Date.now();
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  const body = read.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return bad("Invalid body");
  const b = body as Record<string, unknown>;
  if (typeof b.id !== "string" || b.id === "") return bad("Invalid to-do");
  if (b.channel !== undefined && b.channel !== "email" && b.channel !== "whatsapp") return bad("Invalid channel");
  const forced = (b.channel ?? null) as HelpChannel | null;
  const estate = account.pipeline(b.estate);
  if (!estate) return bad("Unknown estate");
  const id = b.id;
  const today = resolveToday(b.today, Date.now());

  // Two steps share the request's time: looking the to-do up in the CRM (with the connection open),
  // then the draft (after it is given back). The search stops in time to leave the draft its share.
  const pendingWriter = loadWriterPage({ customerId: account.customer.id, personId: account.person.id }, estate.key);
  const remainingForSearch = () => SEARCH_MS - (Date.now() - startedAt);
  type Step = { subject: HelpSubject } | { stop: "not_ready" | "gone" } | { aiError: unknown };
  let step: Step;
  try {
    const viewer = await account.viewer();
    step = await account.withDb(estate.key, async (db): Promise<Step> => {
      if (!(await todosReady(db))) return { stop: "not_ready" };
      const subject = await loadHelpSubject(db, viewer, id, today, account.person.name);
      if (subject === null) return { stop: "gone" };
      try {
        await account.beginAi("ask"); // one AI use for the search and the draft together
        const found = await gatherContext(
          {
            db,
            client: account.anthropic({ timeout: 20_000, action: "todo_help" }).messages as unknown as ModelClient,
            model: account.model(),
            customerId: account.customer.id,
            estate: estate.key,
            defaultRole: estate.defaultRole,
            today,
            now: () => Date.now(),
            remaining: remainingForSearch,
          },
          subject,
        );
        return { subject: { ...subject, found } };
      } catch (err) {
        // A Claude failure, not a CRM one: reported below as such.
        return { aiError: err };
      }
    });
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(
      `monsoon: todo help could not read ${estate.key}`,
      err instanceof Error ? err.name : "error",
      (err as { code?: string })?.code ?? "",
    );
    return NextResponse.json({ error: `Could not reach the ${estate.label} CRM` }, { status: 502 });
  }
  if ("stop" in step) {
    return step.stop === "not_ready"
      ? NextResponse.json({ error: NOT_READY }, { status: 409 })
      : NextResponse.json({ error: GONE }, { status: 404 });
  }

  try {
    if ("aiError" in step) throw step.aiError;
    // Without the guide a message could ask what the user never asks: better none than that.
    const writer = await pendingWriter;
    if (writer === null) return NextResponse.json({ error: NO_PAGE }, { status: 502 });
    const help = await helpWithTodo(account.anthropic({ timeout: 25_000, action: "todo_help" }), account.model(), step.subject, today, forced, writer);
    await account.noteClaude();
    await account.record("ask", estate.key);
    return NextResponse.json(help);
  } catch (err) {
    // Error name only: never the to-do, the contact or the message.
    const status = (err as { status?: unknown })?.status;
    console.error("monsoon: todo help failed", err instanceof Error ? err.name : "error", typeof status === "number" ? status : "");
    await account.noteClaude(err);
    return claudeFailureResponse(account.aiError(err)) ?? NextResponse.json({ error: FAILED }, { status: 502 });
  }
}
