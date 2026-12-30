import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { readJson } from "@/lib/monsoon/body";
import { matchDirection } from "@/lib/monsoon/rain/plan";
import { loadOwnTodos, runClaude } from "@/lib/monsoon/rain/route-steps";
import { MAX_DIRECTION, NO_MATCH } from "@/lib/monsoon/rain/types";
import { resolveToday } from "@/lib/monsoon/today";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 16_384;
const MAX_IDS = 200;
const FAILED = "Could not read that direction. Try again.";

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/**
 * Which of the viewer's own open to-dos one instruction covers, and the direction for each, from one
 * Claude call, for the user to review. An id that is not one of them is ignored. Reads only; writes
 * nothing to the CRM and sends nothing.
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
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (text === "" || text.length > MAX_DIRECTION) return bad("Invalid text");
  const ids = b.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_IDS || !ids.every((id) => typeof id === "string")) {
    return bad("Invalid to-dos");
  }
  const estate = account.pipeline(b.estate);
  if (!estate) return bad("Unknown estate");
  const today = resolveToday(b.today, Date.now());

  const loaded = await loadOwnTodos(account, estate, today, ids, "direction");
  if (!loaded.ok) return loaded.response;
  const { todos } = loaded;
  if (todos.length === 0) return NextResponse.json({ matches: [], say: NO_MATCH });

  const run = await runClaude(account, estate, { label: "direction", action: "rain_direct", failed: FAILED, timeoutMs: 45_000 }, (client, model) =>
    matchDirection(client, model, text, todos, today),
  );
  return run.ok ? NextResponse.json(run.value) : run.response;
}
