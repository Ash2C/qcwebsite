import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { readJson } from "@/lib/monsoon/body";
import { prepareChanges } from "@/lib/monsoon/rain/prepare";
import { openSealed } from "@/lib/monsoon/rain/seal";
import { resolveToday } from "@/lib/monsoon/today";
import { todosReady } from "@/lib/monsoon/todos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 131_072; // a result can hold signed research
const NOT_READY = "To do is being set up for this CRM.";
const EXPIRED = "This result has expired. Start it again.";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/**
 * The changes of one sealed result, signed afresh for `act` when the contact and the viewer's own to-do
 * are still as they were; otherwise none of them, and why. Reads only; writes nothing to the CRM.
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
  const bind = { customer: account.customer.id, estate: estate.key };
  const sealed = openSealed(b.sealed, bind, nowMs);
  if (sealed === null) return fail(EXPIRED, 400);
  const { result } = sealed;
  if ((result.kind !== "changes" && result.kind !== "cannot") || result.changes.length === 0) return fail("Nothing to change", 400);

  try {
    const viewer = await account.viewer();
    const prepared = await account.withDb(estate.key, async (db) =>
      (await todosReady(db))
        ? prepareChanges(db, sealed, viewer, bind, { nowMs, today: resolveToday(b.today, nowMs), defaultRole: estate.defaultRole })
        : null,
    );
    return prepared === null ? fail(NOT_READY, 409) : NextResponse.json(prepared);
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(`monsoon: rain prepare could not read ${estate.key}`, err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
    return fail(`Could not reach the ${estate.label} CRM`, 502);
  }
}
