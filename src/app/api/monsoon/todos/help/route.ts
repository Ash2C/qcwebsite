import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { readJson } from "@/lib/monsoon/body";
import { claudeFailureResponse } from "@/lib/monsoon/claude-failure";
import { resolveToday } from "@/lib/monsoon/today";
import { helpWithTodo, loadHelpSubject, type HelpChannel } from "@/lib/monsoon/todo-help";
import { todosReady } from "@/lib/monsoon/todos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY = 4096;
const NOT_READY = "To do is being set up for this CRM.";
const GONE = "That to-do is no longer there.";
const FAILED = "Could not help with this to-do. Try again.";

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/**
 * "Help me do it" on one open to-do: a message to its contact, points for a call or a meeting, or
 * the reason nothing can be done. Reads the CRM and makes one Claude call; writes nothing and sends
 * nothing.
 */
export async function POST(request: Request) {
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

  let subject: Awaited<ReturnType<typeof loadHelpSubject>> | "not_ready";
  try {
    const viewer = await account.viewer();
    // The connection is given back before the Claude call, which can take many seconds.
    subject = await account.withDb(estate.key, async (db) => {
      if (!(await todosReady(db))) return "not_ready" as const;
      return loadHelpSubject(db, viewer, id, today, account.person.name);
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
  if (subject === "not_ready") return NextResponse.json({ error: NOT_READY }, { status: 409 });
  if (subject === null) return NextResponse.json({ error: GONE }, { status: 404 });

  try {
    await account.beginAi("ask"); // one AI use
    const help = await helpWithTodo(account.anthropic({ timeout: 25_000 }), account.model(), subject, today, forced);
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
