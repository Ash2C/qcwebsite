import { NextResponse } from "next/server";
import { requireAccount, type Account, type PipelineInfo } from "@/lib/monsoon/accounts/account";
import { loadWriterPage } from "@/lib/monsoon/accounts/profile";
import { readJson } from "@/lib/monsoon/body";
import { offerable } from "@/lib/monsoon/drive/choose";
import type { DriveFile } from "@/lib/monsoon/drive/client";
import { listSendable } from "@/lib/monsoon/drive/folder";
import { claimsOf, driveOn, openDrive, ownNames } from "@/lib/monsoon/drive/request";
import { planTodos } from "@/lib/monsoon/rain/plan";
import { loadOwnTodos, runClaude } from "@/lib/monsoon/rain/route-steps";
import { PLAN_BATCH } from "@/lib/monsoon/rain/types";
import { resolveToday } from "@/lib/monsoon/today";
import type { Todo } from "@/lib/monsoon/todos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 4096;
const DRIVE_MS = 5_000;
const FAILED = "Could not plan these to-dos. Try again.";

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

type Ready = { files: DriveFile[]; own: string[] };

/** What is in Ready to send; null when there is nothing to offer, whatever the reason: planning goes on without. Never rejects. */
async function readyToSend(request: Request, account: Account, estate: PipelineInfo): Promise<Ready | "unauthorized" | null> {
  const who = claimsOf(request, account);
  if (!who) return "unauthorized";
  const deadline = Date.now() + DRIVE_MS;
  const read = async (): Promise<Ready | "unauthorized" | null> => {
    const own = ownNames(account, estate);
    const drive = await openDrive(who, estate.key);
    if (drive === "unauthorized") return drive;
    if (typeof drive === "string" || drive.link.sendFolderId === null) return null;
    const { files } = await listSendable(drive.token, drive.link.sendFolderId, deadline - Date.now());
    return files.length > 0 ? { files, own: await own } : null;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read(), new Promise<null>((resolve) => (timer = setTimeout(resolve, DRIVE_MS, null)))]);
  } catch (err) {
    // Name and code only: a message can carry connection details, a token or a file's name.
    console.error("monsoon: rain plan could not read Drive", err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The person a to-do is for, as the work step picks them, and their company. */
function contactOf({ contact }: Todo): { name: string; company: string | null } | null {
  if (!contact?.aboutName) return contact;
  return { name: contact.aboutName, company: contact.memberKind === "company" ? contact.name : contact.company };
}

/**
 * A suggested plan for each of up to 25 of the viewer's own open to-dos, from one Claude call. An id
 * that is not one of them is ignored. With files in the user's "Ready to send", a plan that needs one
 * may name it (`fileId`). Reads only; writes nothing to the CRM and sends nothing.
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
  const ids = b.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > PLAN_BATCH || !ids.every((id) => typeof id === "string")) {
    return bad("Invalid to-dos");
  }
  const estate = account.pipeline(b.estate);
  if (!estate) return bad("Unknown estate");
  const today = resolveToday(b.today, Date.now());

  // Planning goes on without it: the step that writes reads it again, and stops when it cannot.
  const pendingWriter = loadWriterPage({ customerId: account.customer.id, personId: account.person.id }, estate.key);
  const on = driveOn();
  const pending = on ? readyToSend(request, account, estate) : null;
  const loaded = await loadOwnTodos(account, estate, today, ids, "plan", on);
  if (!loaded.ok) return loaded.response;
  const { todos, names } = loaded;
  if (todos.length === 0) return NextResponse.json({ plans: [] });

  const ready = await pending;
  if (ready === "unauthorized") return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // Without the CRM's names nobody can tell whose a file is, so none is offered.
  const offers = ready && names ? new Map(todos.map((t) => [t.id, offerable(ready.files, contactOf(t), names, ready.own)])) : undefined;

  const writer = await pendingWriter;
  const run = await runClaude(account, estate, { label: "plan", action: "rain_plan", failed: FAILED, timeoutMs: 45_000 }, (client, model) =>
    planTodos(client, model, todos, today, offers, writer),
  );
  return run.ok ? NextResponse.json({ plans: run.value }) : run.response;
}
