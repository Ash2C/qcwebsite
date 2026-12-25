import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { listProfilePages } from "@/lib/monsoon/contacts";
import { groupsOn, groupsReady, readSwitches } from "@/lib/monsoon/groups";
import { resolveToday } from "@/lib/monsoon/today";
import { timedRoute } from "@/lib/monsoon/timing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/monsoon/contact-pages?estate=<key>&after=<member id>&limit=<n>&today=<YYYY-MM-DD>
 *   -> 200 { pages: Profile[], next: string | null }
 *
 * The contact pages of the pipeline, a few per call, for the app to keep on the phone. Only the
 * groups switched on for the Contacts list are sent (all of them when none is switched on, or below
 * schema version 3), the same people that list shows without a filter.
 */
async function get(request: Request) {
  const startedAt = Date.now();
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const params = new URL(request.url).searchParams;
  const estate = account.pipeline(params.get("estate"));
  if (!estate) return NextResponse.json({ error: "Unknown estate" }, { status: 400 });
  const after = (params.get("after") ?? "").trim() || null;
  const limit = Number(params.get("limit") ?? "");
  const today = resolveToday(params.get("today"), startedAt);

  try {
    const body = await account.withDb(estate.key, async (db) => {
      const on = (await groupsReady(db)) ? groupsOn(await readSwitches(db), "contacts") : [];
      return listProfilePages(db, today, { after, ...(Number.isFinite(limit) && limit > 0 ? { limit } : {}), ...(on.length > 0 ? { groups: on } : {}) });
    });
    return NextResponse.json(body);
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(
      `monsoon: contact pages failed for ${estate.key}`,
      err instanceof Error ? err.name : "error",
      (err as { code?: string })?.code ?? "",
    );
    return NextResponse.json({ error: `Could not reach the ${estate.label} CRM` }, { status: 502 });
  }
}

export const GET = timedRoute("/api/monsoon/contact-pages", get);
