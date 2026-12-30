import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { readJson } from "@/lib/monsoon/body";
import { currentReach } from "@/lib/monsoon/rain/draft";
import { openSealed } from "@/lib/monsoon/rain/seal";
import type { ReachNow } from "@/lib/monsoon/rain/types";
import { resolveToday } from "@/lib/monsoon/today";
import { todosReady } from "@/lib/monsoon/todos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 131_072; // as for the other routes that take a result
const NOT_READY = "To do is being set up for this CRM.";
const EXPIRED = "This result has expired. Start it again.";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * The links to the person one sealed message is for, by the CRM as it is now, when the contact and the
 * viewer's own open to-do are still as they were; otherwise why not. Reads only, and asks Claude nothing.
 */
export async function POST(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  const body = read.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("Invalid body", 400);
  const b = body as Record<string, unknown>;
  const estate = account.pipeline(b.estate);
  if (!estate) return fail("Unknown estate", 400);
  const nowMs = Date.now();
  const sealed = openSealed(b.sealed, { customer: account.customer.id, estate: estate.key }, nowMs);
  if (sealed === null) return fail(EXPIRED, 403);
  const { result } = sealed;
  if (result.kind !== "message" || result.to === null) return fail("This is not a message to a contact.", 400);
  const message = { ...result, to: result.to };

  try {
    const viewer = await account.viewer();
    const now = await account.withDb(estate.key, async (db) =>
      (await todosReady(db)) ? currentReach(db, sealed, message, viewer, resolveToday(b.today, nowMs)) : null,
    );
    if (now === null) return fail(NOT_READY, 409);
    return NextResponse.json((now.ok ? now : { ok: false, stale: now.error }) satisfies ReachNow);
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(`monsoon: rain reach could not read ${estate.key}`, err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
    return fail(`Could not reach the ${estate.label} CRM`, 502);
  }
}
