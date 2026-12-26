import { NextResponse } from "next/server";
import type { Client } from "pg";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { actionTouches, readOnly } from "@/lib/monsoon/ask/queries";
import { readJson } from "@/lib/monsoon/body";
import { groupsOn, groupsReady, readSwitches } from "@/lib/monsoon/groups";
import { pendingNudges, snoozeNudge } from "@/lib/monsoon/nudges";
import { ensureOwner } from "@/lib/monsoon/owners";
import { resolveToday } from "@/lib/monsoon/today";
import {
  addTodo,
  completeTodo,
  dropTodo,
  editTodo,
  pendingTodos,
  reopenTodo,
  setOutcome,
  todosReady,
  type Viewer,
  type WriteResult,
} from "@/lib/monsoon/todos";
import { timedRoute } from "@/lib/monsoon/timing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY = 16_384;
const ALL_NUDGES = 200;
const NOT_READY = "To do is being set up for this CRM.";
const GONE = "That to-do is no longer there.";
const NOT_ON_PIPELINE = "That contact is not on this pipeline yet.";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NEEDS_ID = ["complete", "outcome", "edit", "drop", "reopen"];

type Target = { memberId?: string; personId?: string };
/** `notOnPipeline`: the contact given for an add or an edit has no pipeline entry to file under. */
type Run = (db: Client, viewer: Viewer) => Promise<WriteResult | { snooze: "ok" | "missing" } | { notOnPipeline: true }>;
const notOnPipeline = { notOnPipeline: true } as const;

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Only string ids are kept; anything else in the target is a malformed body. */
function parseTarget(value: unknown): Target | undefined {
  if (!isObj(value)) return undefined;
  const out: Target = {};
  for (const key of ["memberId", "personId"] as const) {
    const v = value[key];
    if (v === undefined) continue;
    if (typeof v !== "string") return undefined;
    out[key] = v;
  }
  return out;
}

function reply(result: WriteResult) {
  if (result.status === "invalid") return bad(result.reason);
  if (result.status === "missing") return NextResponse.json({ error: GONE }, { status: 404 });
  return NextResponse.json({ status: result.status, todo: result.todo });
}

function unreachable(estate: { key: string; label: string }, err: unknown) {
  // Name and code only: the message can carry connection details or contact data.
  console.error(
    `monsoon: todos failed for ${estate.key}`,
    err instanceof Error ? err.name : "error",
    (err as { code?: string })?.code ?? "",
  );
  return NextResponse.json({ error: `Could not reach the ${estate.label} CRM` }, { status: 502 });
}

/** The list and the nudges; with `member`, only that contact's to-dos. `{ ready: false }` below CRM version 2. */
async function get(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const params = new URL(request.url).searchParams;
  const estate = account.pipeline(params.get("estate"));
  if (!estate) return bad("Unknown estate");
  const today = resolveToday(params.get("today"), Date.now());
  const member = params.get("member");
  const limit = params.get("nudges") === "all" ? ALL_NUDGES : undefined;

  try {
    // Asked for while the CRM connection opens, not before it: the two do not depend on each other.
    const viewerAsked = account.viewer();
    const body = await account.withDb(estate.key, async (db) => {
      const viewer = await viewerAsked;
      if (!(await todosReady(db))) return { ready: false as const };
      const grouped = member === null && (await groupsReady(db));
      // One read-only transaction for the whole answer: the reads inside join it (see readOnly).
      return readOnly(db, async () => {
        const todos = await pendingTodos(db, viewer, today, member !== null ? { memberId: member } : undefined);
        if (member !== null) return { ready: true as const, ...todos.finish(await actionTouches(db, todos.ids)) };
        // Only the groups switched on for nudges; below schema version 3 there are no groups.
        const groups = grouped ? groupsOn(await readSwitches(db), "nudges") : undefined;
        const nudges = await pendingNudges(db, viewer, today, { limit, ...(groups ? { groups } : {}) });
        // One touches read for the to-dos and the nudges together.
        const touches = await actionTouches(db, [...new Set([...todos.ids, ...nudges.ids])]);
        return { ready: true as const, ...todos.finish(touches), nudges: nudges.finish(touches) };
      });
    });
    return NextResponse.json(body);
  } catch (err) {
    return unreachable(estate, err);
  }
}

/** Turns a body into the call to make, or a 400. The library checks limits (length, real dates). */
function plan(b: Record<string, unknown>, today: string): Run | Response {
  const action = b.action;
  const id = typeof b.id === "string" ? b.id : "";
  if (typeof action === "string" && NEEDS_ID.includes(action) && id === "") return bad("Invalid to-do");

  if (action === "add") {
    if (typeof b.title !== "string") return bad("Invalid title");
    if (b.dueDate !== null && b.dueDate !== undefined && typeof b.dueDate !== "string") return bad("Invalid date");
    let target: Target | undefined;
    if (b.target !== undefined && b.target !== null) {
      target = parseTarget(b.target);
      if (!target) return bad("Invalid target");
    }
    // "ask" and "notes" are set by other server code, never by the browser.
    if (b.source !== undefined && b.source !== "app" && b.source !== "next") return bad("Invalid source");
    const source = b.source === "next" ? "next" : "app";
    const title = b.title;
    const dueDate = (b.dueDate ?? null) as string | null;
    // An add has no to-do id, so `missing` can only mean the contact.
    return async (db, viewer) => {
      const r = await addTodo(db, { title, dueDate, target, source }, viewer, today);
      return r.status === "missing" ? notOnPipeline : r;
    };
  }
  if (action === "complete") {
    // With an outcome the tick and the outcome are one write ("Sent, done" on a to-do that was helped).
    if (b.outcome !== undefined && typeof b.outcome !== "string") return bad("Invalid outcome");
    const outcome = b.outcome as string | undefined;
    return (db, viewer) => completeTodo(db, id, viewer, today, outcome);
  }
  if (action === "drop") return (db, viewer) => dropTodo(db, id, viewer, today);
  if (action === "reopen") return (db, viewer) => reopenTodo(db, id, viewer, today);
  if (action === "outcome") {
    if (typeof b.outcome !== "string") return bad("Invalid outcome");
    const outcome = b.outcome;
    return (db, viewer) => setOutcome(db, id, outcome, viewer, today);
  }
  if (action === "edit") {
    const patch: { title?: string; dueDate?: string | null; target?: Target | null } = {};
    if (b.title !== undefined) {
      if (typeof b.title !== "string") return bad("Invalid title");
      patch.title = b.title;
    }
    if (b.dueDate !== undefined) {
      if (b.dueDate !== null && typeof b.dueDate !== "string") return bad("Invalid date");
      patch.dueDate = b.dueDate;
    }
    if (b.target !== undefined) {
      if (b.target === null) patch.target = null;
      else {
        const target = parseTarget(b.target);
        if (!target) return bad("Invalid target");
        patch.target = target;
      }
    }
    return async (db, viewer) => {
      const r = await editTodo(db, id, patch, viewer, today);
      if (r.status !== "missing" || !patch.target || !UUID_RE.test(id)) return r;
      // The to-do is still there, so it was the contact that could not be found.
      const still = await db.query("SELECT 1 FROM todos WHERE id = $1", [id]);
      return still.rows.length > 0 ? notOnPipeline : r;
    };
  }
  if (action === "snooze") {
    if (typeof b.memberId !== "string") return bad("Invalid contact");
    const memberId = b.memberId;
    return async (db) => ({ snooze: (await snoozeNudge(db, memberId, today)).status });
  }
  return bad("Unknown action");
}

async function post(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  if (!isObj(read.body)) return bad("Invalid body");
  const b = read.body;

  const estate = account.pipeline(b.estate);
  if (!estate) return bad("Unknown estate");
  const run = plan(b, resolveToday(b.today, Date.now()));
  if (run instanceof Response) return run;

  try {
    const viewer = await account.viewer();
    const result = await account.withDb(estate.key, async (db) => {
      if (!(await todosReady(db))) return null;
      // The owner key may never have reached this CRM, and the library would name it by its key.
      await ensureOwner(db, account.person.ownerKey, account.person.name);
      return run(db, viewer);
    });
    if (result === null) return NextResponse.json({ error: NOT_READY }, { status: 409 });
    if ("notOnPipeline" in result) return bad(NOT_ON_PIPELINE);
    if ("snooze" in result) {
      if (result.snooze === "missing") return NextResponse.json({ error: GONE }, { status: 404 });
      await account.record("act_details", estate.key);
      return NextResponse.json({ status: "ok" });
    }
    if (result.status === "ok") await account.record("act_details", estate.key);
    return reply(result);
  } catch (err) {
    return unreachable(estate, err);
  }
}

export const GET = timedRoute("/api/monsoon/todos", get);
export const POST = timedRoute("/api/monsoon/todos", post);
