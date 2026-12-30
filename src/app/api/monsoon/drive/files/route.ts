// The person's "Monsoon / Ready to send" folder in Google Drive, for one CRM: what is in it, adding to
// it, disconnecting, and whether the name of a file in it belongs to another contact.
import { NextResponse } from "next/server";
import { requireAccount, type PipelineInfo } from "@/lib/monsoon/accounts/account";
import { withAccountsDb } from "@/lib/monsoon/accounts/store";
import type { SessionClaims } from "@/lib/monsoon/auth";
import { readJson } from "@/lib/monsoon/body";
import { foreignName } from "@/lib/monsoon/drive/choose";
import { copyPicked, ensureFolders, listSendable } from "@/lib/monsoon/drive/folder";
import { clearDriveLink, loadDriveLink } from "@/lib/monsoon/drive/link";
import { claimsOf, crmNames, driveOn, openDrive, ownNames } from "@/lib/monsoon/drive/request";
import { MAX_PICKED } from "@/lib/monsoon/rain/types";
import { readSubject } from "@/lib/monsoon/research-subject";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 5_000;
const MAX_ID = 200;
// Under the browser's own limits for these calls, so the answer is this route's.
const LIST_BY_MS = 28_000;
const ADD_BY_MS = 50_000;

/** The number of the Google project, which starts the client id. */
const appId = () => (process.env.MONSOON_GOOGLE_CLIENT_ID ?? "").split("-")[0];

// A token can be in it, and a list of files: never kept by a cache.
const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error: string, status: number) => answer({ error }, status);
const unauthorized = () => fail("unauthorized", 401);

function unreachable(err?: unknown) {
  // Name and code only: a message can carry connection details, a token or a file's name.
  if (err !== undefined) console.error("monsoon: Drive files failed", err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
  return fail("Google Drive could not be reached. Try again.", 502);
}

type Open = { token: string; fileOnly: boolean; sendId: string };

/** A working connection with its folder, or the answer to give instead (see openDrive). */
async function open(who: SessionClaims, estate: PipelineInfo, deadline: number): Promise<Open | "connect" | "unauthorized" | "failed"> {
  const drive = await openDrive(who, estate.key);
  if (typeof drive === "string") return drive;
  const { token, fileOnly, link } = drive;
  const { sendId } = await ensureFolders(token, link, deadline - Date.now());
  return { token, fileOnly, sendId };
}

export async function GET(request: Request) {
  const deadline = Date.now() + LIST_BY_MS;
  if (!driveOn()) return answer({ state: "off" });
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const who = claimsOf(request, auth.account);
  if (!who) return unauthorized();
  const estate = auth.account.pipeline(new URL(request.url).searchParams.get("estate"));
  if (!estate) return fail("Unknown estate", 400);

  try {
    const drive = await open(who, estate, deadline);
    if (drive === "unauthorized") return unauthorized();
    if (drive === "connect") return answer({ state: "connect" });
    if (drive === "failed") return unreachable();
    return answer({ state: "ready", ...(await listSendable(drive.token, drive.sendId, deadline - Date.now())) });
  } catch (err) {
    return unreachable(err);
  }
}

export async function POST(request: Request) {
  const deadline = Date.now() + ADD_BY_MS;
  if (!driveOn()) return fail("Google Drive is not available", 503);
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;
  const who = claimsOf(request, account);
  if (!who) return unauthorized();

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  if (typeof read.body !== "object" || read.body === null || Array.isArray(read.body)) return fail("Invalid body", 400);
  const b = read.body as Record<string, unknown>;
  const estate = account.pipeline(b.estate);
  if (!estate) return fail("Unknown estate", 400);

  try {
    if (b.action === "disconnect") {
      // Monsoon's own row only. Nothing in Drive changes.
      const { current, removed } = await withAccountsDb((db) => clearDriveLink(db, who, estate.key));
      if (!current) return unauthorized();
      if (removed) await account.record("drive_disconnect", estate.key);
      return answer({ state: "connect" });
    }
    if (b.action === "whose") {
      const { personId, name } = b;
      if (typeof personId !== "string" || typeof name !== "string") return fail("Invalid file", 400);
      const { current } = await withAccountsDb((db) => loadDriveLink(db, who, estate.key));
      if (!current) return unauthorized();
      const own = ownNames(account, estate);
      const { person, names } = await account.withDb(estate.key, async (db) => ({ person: await readSubject(db, { personId }), names: await crmNames(db) }));
      return answer({ foreign: foreignName(name, person.ok ? person.subject : null, names, await own) });
    }
    if (b.action !== "picker" && b.action !== "add") return fail("Unknown action", 400);
    const picked = b.action === "add" ? pickedIds(b.picked) : [];
    if (picked === null) return fail(`Choose up to ${MAX_PICKED} files.`, 400);

    const drive = await open(who, estate, deadline);
    if (drive === "unauthorized") return unauthorized();
    if (drive === "connect") return answer({ state: "connect" }, 409);
    if (drive === "failed") return unreachable();
    if (b.action === "picker") {
      // The one place a token leaves the server, so its scopes have to be known.
      if (!drive.fileOnly) return unreachable();
      return answer({ token: drive.token, folderId: drive.sendId, apiKey: process.env.MONSOON_PICKER_KEY, appId: appId() });
    }
    const done = await copyPicked(drive.token, drive.sendId, picked, deadline - Date.now());
    await account.record("drive_add", estate.key);
    return answer(done);
  } catch (err) {
    return unreachable(err);
  }
}

function pickedIds(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_PICKED) return null;
  return v.every((id): id is string => typeof id === "string" && id.length <= MAX_ID) ? v : null;
}
