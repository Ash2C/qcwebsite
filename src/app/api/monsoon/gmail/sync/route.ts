import { createHash, timingSafeEqual } from "node:crypto";
import { syncForOwner } from "@/lib/monsoon/gmail/sync";

// Hourly Vercel Cron: logs email engagement from the owner's Gmail as CRM touches. Never sends.
// Vercel calls it with `Authorization: Bearer <CRON_SECRET>`; anything else gets 401.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** Both sides hashed first, so the compare takes the same time whatever the lengths. */
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  const given = request.headers.get("authorization") ?? "";
  const ok = timingSafeEqual(sha256(`Bearer ${secret}`), sha256(given));
  return ok && secret.length > 0;
}

function answer(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(request: Request): Promise<Response> {
  if (!authorized(request)) return answer({ error: "unauthorized" }, 401);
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
