import { cronAuthorized } from "@/lib/monsoon/cron";
import { syncForOwner } from "@/lib/monsoon/gmail/sync";

// Hourly Vercel Cron: logs email engagement from the owner's Gmail as CRM touches. Never sends.
// Vercel calls it with `Authorization: Bearer <CRON_SECRET>`; anything else gets 401.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function answer(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request): Promise<Response> {
  if (!cronAuthorized(request)) return answer({ error: "unauthorized" }, 401);
  // Optional manual backfill window (admin `gmail sync --days`): a whole number from 1 to 90.
  const rawDays = new URL(request.url).searchParams.get("days");
  let lookbackDays: number | undefined;
  if (rawDays !== null) {
    if (!/^\d{1,3}$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > 90) return answer({ error: "days must be 1 to 90" }, 400);
    lookbackDays = Number(rawDays);
  }
  try {
    const result = await syncForOwner(lookbackDays !== undefined ? { lookbackDays } : {});
    // Counts and codes only: never addresses, subjects, tokens or mail text.
    if (Array.isArray(result)) {
      for (const r of result) {
        if ("scanned" in r) {
          console.log("monsoon: gmail sync", r.pipelineKey, r.scanned, r.logged, r.skipped, r.stoppedEarly ? "stopped" : "done", r.error ?? "");
        } else {
          console.log("monsoon: gmail sync", r.pipelineKey, r.skipped);
        }
      }
    } else {
      console.log("monsoon: gmail sync", result.skipped);
    }
    return answer(result, 200);
  } catch (err) {
    // Name and code only: messages can carry connection details.
    console.error("monsoon: gmail sync failed", err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
    return answer({ error: "sync failed" }, 502);
  }
}
