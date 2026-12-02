import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { readJson } from "@/lib/monsoon/body";
import { DEFAULT_SWITCHES, GROUPS, PROCESSES, type ContactGroup, type GroupProcess } from "@/lib/monsoon/group-names";
import { dismissMoveUp, groupCounts, groupsReady, listMoveUps, readSwitches, setSwitch } from "@/lib/monsoon/groups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY = 4_096;
const NOT_READY = "Contact groups are being set up for this CRM.";

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function unreachable(estate: { key: string; label: string }, err: unknown) {
  // Name and code only: the message can carry connection details or contact data.
  console.error(
    `monsoon: groups failed for ${estate.key}`,
    err instanceof Error ? err.name : "error",
    (err as { code?: string })?.code ?? "",
  );
  return NextResponse.json({ error: `Could not reach the ${estate.label} CRM` }, { status: 502 });
}

/** Member counts per group, the process switches and the move-up flags. `ready: false` below CRM version 3. */
export async function GET(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const estate = account.pipeline(new URL(request.url).searchParams.get("estate"));
  if (!estate) return bad("Unknown estate");

  try {
    const body = await account.withDb(estate.key, async (db) => {
      const counts = await groupCounts(db);
      if (!(await groupsReady(db))) return { ready: false, counts, switches: DEFAULT_SWITCHES, moveUps: [], moveUpTotal: 0 };
      const switches = await readSwitches(db);
      const moves = await listMoveUps(db);
      return { ready: true, counts, switches, moveUps: moves.rows, moveUpTotal: moves.total };
    });
    return NextResponse.json(body);
  } catch (err) {
    return unreachable(estate, err);
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Plan =
  | { action: "switch"; group: ContactGroup; process: GroupProcess; enabled: boolean }
  | { action: "dismiss"; memberId: string };

function plan(b: Record<string, unknown>): Plan | Response {
  if (b.action === "switch") {
    if (typeof b.group !== "string" || !(GROUPS as readonly string[]).includes(b.group)) return bad("Invalid group");
    if (typeof b.process !== "string" || !(PROCESSES as readonly string[]).includes(b.process)) return bad("Invalid process");
    if (typeof b.enabled !== "boolean") return bad("Invalid switch");
    return { action: "switch", group: b.group as ContactGroup, process: b.process as GroupProcess, enabled: b.enabled };
  }
  if (b.action === "dismiss") {
    if (typeof b.memberId !== "string" || !UUID_RE.test(b.memberId)) return bad("Invalid contact");
    return { action: "dismiss", memberId: b.memberId };
  }
  return bad("Unknown action");
}

export async function POST(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  if (!isObj(read.body)) return bad("Invalid body");
  const b = read.body;

  const estate = account.pipeline(new URL(request.url).searchParams.get("estate") ?? b.estate);
  if (!estate) return bad("Unknown estate");
  const p = plan(b);
  if (p instanceof Response) return p;

  try {
    const result = await account.withDb(estate.key, async (db) => {
      if (!(await groupsReady(db))) return null;
      if (p.action === "switch") {
        await setSwitch(db, p.group, p.process, p.enabled);
        return { ok: true as const };
      }
      return dismissMoveUp(db, p.memberId);
    });
    if (result === null) return NextResponse.json({ error: NOT_READY }, { status: 409 });
    if ("status" in result && result.status === "missing") return NextResponse.json({ error: "That contact is no longer there." }, { status: 404 });
    await account.record("act_details", estate.key);
    return NextResponse.json(result);
  } catch (err) {
    return unreachable(estate, err);
  }
}
