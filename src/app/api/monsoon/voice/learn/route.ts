import { cronAuthorized } from "@/lib/monsoon/cron";
import { learnNext } from "@/lib/monsoon/voice/learn";

// Daily Vercel Cron: learns how the owner writes email from their sent mail, one mailbox a run, each once
// a week. Reads only. Called with `Authorization: Bearer <CRON_SECRET>`; anything else gets 401.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 240;

const answer = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request): Promise<Response> {
  if (!cronAuthorized(request)) return answer({ error: "unauthorized" }, 401);
  const crm = new URL(request.url).searchParams.get("crm");
  if (crm !== null && !/^[a-z0-9_-]{1,40}$/.test(crm)) return answer({ error: "unknown crm" }, 400);
  try {
    const report = await learnNext(crm);
    console.log("monsoon: voice learn", report.pipelineKey ?? "-", report.samples, report.status);
    return answer(report, 200);
  } catch (err) {
    // Name and code only: a message can carry connection details or contact data.
    const { code, status } = (err ?? {}) as { code?: unknown; status?: unknown };
    console.error("monsoon: voice learn failed", crm ?? "-", err instanceof Error ? err.name : "error", typeof code === "string" ? code : "", typeof status === "number" ? status : "");
    return answer({ error: "failed" }, 500);
  }
}
