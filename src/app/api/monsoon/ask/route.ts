import { NextResponse } from "next/server";
import { requireAccount, type Account } from "@/lib/monsoon/accounts/account";
import { claudeFailureResponse, refusalNote } from "@/lib/monsoon/claude-failure";
import type { Client } from "pg";
import { runAsk, type AboutUser, type AskMessage, type ModelClient, type Screen, type Viewing } from "@/lib/monsoon/ask/loop";
import { loadAskContext, type AskContext, type UserPage, type Who } from "@/lib/monsoon/accounts/profile";
import { readGranolaKeyForAsk, recordGranolaStatus } from "@/lib/monsoon/accounts/granola-key";
import { getProfile } from "@/lib/monsoon/contacts";
import type { Ref } from "@/lib/monsoon/ask/tools";
import { captionsFor, MAX_SPOKEN_CHARS, speak, speechConfigured, SPOKEN_DAILY_LIMIT, type Caption, speechAllowedFor } from "@/lib/monsoon/ask/speech";
import { readJson } from "@/lib/monsoon/body";
import { resolveToday } from "@/lib/monsoon/today";
import { groupsReady, readSwitches } from "@/lib/monsoon/groups";
import { todosReady } from "@/lib/monsoon/todos";
import { withAccountsDb } from "@/lib/monsoon/accounts/store";
import { contactEmails, makeGmailAsk, type GmailAsk } from "@/lib/monsoon/gmail/ask-tools";
import { createDraft, getMessage, getThread, listMessages, refreshAccessToken } from "@/lib/monsoon/gmail/client";
import { findOwner, loadLink, type GmailLink } from "@/lib/monsoon/gmail/link";
import { isGmailOwner, mailboxFor, oauthClientFor, type GmailMailbox } from "@/lib/monsoon/gmail/owner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 262_144;
const MAX_MESSAGES = 30;
const MAX_TOTAL_CHARS = 60_000;
const MAX_USER_CHARS = 2000;
const MAX_REFS_PER_MESSAGE = 30;
const MAX_REF_TEXT = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Malformed refs are dropped silently, never rejected. */
function cleanRefs(value: unknown): Ref[] {
  if (!Array.isArray(value)) return [];
  const out: Ref[] = [];
  for (const r of value) {
    if (!isObj(r) || typeof r.memberId !== "string" || !UUID_RE.test(r.memberId)) continue;
    if (typeof r.name !== "string" || r.name.length === 0 || r.name.length > MAX_REF_TEXT) continue;
    if (r.kind !== "person" && r.kind !== "company") continue;
    if (r.company !== null && (typeof r.company !== "string" || r.company.length > MAX_REF_TEXT)) continue;
    // A person id that is not UUID-shaped is dropped; the rest of the ref is kept.
    const personId = typeof r.personId === "string" && UUID_RE.test(r.personId) ? r.personId : undefined;
    const orgId = typeof r.orgId === "string" && UUID_RE.test(r.orgId) ? r.orgId : undefined;
    out.push({
      memberId: r.memberId,
      name: r.name,
      company: r.company,
      kind: r.kind,
      ...(personId ? { personId } : {}),
      ...(orgId ? { orgId } : {}),
    });
    if (out.length >= MAX_REFS_PER_MESSAGE) break;
  }
  return out;
}

function parseMessages(value: unknown): AskMessage[] | string {
  if (!Array.isArray(value) || value.length === 0) return "messages must be a non-empty array";
  if (value.length > MAX_MESSAGES) return "Too many messages";
  const out: AskMessage[] = [];
  let total = 0;
  for (const m of value) {
    if (!isObj(m) || typeof m.content !== "string") return "Invalid message";
    total += m.content.length;
    if (m.role === "user") {
      if (m.content.trim().length < 1) return "Message is empty";
      if (m.content.length > MAX_USER_CHARS) return "Message is too long";
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const refs = cleanRefs(m.refs);
      for (const r of refs) total += r.memberId.length + r.name.length + (r.company?.length ?? 0) + (r.personId?.length ?? 0) + (r.orgId?.length ?? 0);
      out.push({ role: "assistant", content: m.content, refs });
    } else {
      return "Invalid message";
    }
  }
  if (out[0].role !== "user") return "The conversation must start with a user message";
  if (total > MAX_TOTAL_CHARS) return "Conversation is too long";
  if (out[out.length - 1].role !== "user") return "The last message must be from the user";
  return out;
}

// The lookup is a hint for the model: it must not eat the time the answer needs.
const VIEWING_TIMEOUT_MS = 3000;

type ViewingTarget = { memberId?: string; personId?: string; orgId?: string };

const SCREEN_TABS = new Set(["capture", "todo", "contacts"]);
const MAX_SCREEN_TITLE = 80;
const MAX_SCREEN_IDS = 25;

/** What the desktop layout says its left pane shows: a known tab, and for a list its title and UUID-shaped member ids. */
function cleanScreen(value: unknown): Screen | undefined {
  if (!isObj(value) || typeof value.tab !== "string" || !SCREEN_TABS.has(value.tab)) return undefined;
  const screen: Screen = { tab: value.tab as Screen["tab"] };
  const ids = Array.isArray(value.listMemberIds)
    ? value.listMemberIds.filter((id): id is string => typeof id === "string" && UUID_RE.test(id)).slice(0, MAX_SCREEN_IDS)
    : [];
  if (typeof value.listTitle === "string" && value.listTitle.trim() !== "" && ids.length > 0) {
    screen.listTitle = value.listTitle.slice(0, MAX_SCREEN_TITLE);
    screen.listMemberIds = ids;
  }
  return screen;
}

/** The one id the phone says is open on screen: the first UUID-shaped one, nothing else from the body. */
function cleanViewing(value: unknown): ViewingTarget | null {
  if (!isObj(value)) return null;
  for (const key of ["personId", "orgId", "memberId"] as const) {
    const id = value[key];
    if (typeof id === "string" && UUID_RE.test(id)) return { [key]: id };
  }
  return null;
}

/** That contact as this customer's database holds it, or undefined: not found and failures are both silent. */
async function resolveViewing(db: Client, target: ViewingTarget | null, today: string): Promise<Viewing | undefined> {
  if (!target) return undefined;
  try {
    const p = await getProfile(db, target, today, { timeoutMs: VIEWING_TIMEOUT_MS });
    if (!p) return undefined;
    return {
      kind: p.kind,
      name: p.name,
      company: p.company,
      personId: p.personId,
      orgId: p.orgId,
      memberId: p.member?.memberId ?? null,
    };
  } catch {
    return undefined;
  }
}

// Like the contact lookup, the user's own page is a help, not a need: capped, and silent when it fails.
const ABOUT_TIMEOUT_MS = 3000;

/**
 * The user's own page and their colleagues' account names, or null. Never rejects: a slow or
 * unreachable accounts database must not stop the answer, and nothing is logged (an error from
 * there can carry what the person wrote).
 */
async function askContext(who: Who, estateKey: string): Promise<AskContext | null> {
  try {
    return await loadAskContext(who, estateKey, { timeoutMs: ABOUT_TIMEOUT_MS });
  } catch {
    return null;
  }
}

// Finding the owner's Gmail link must not eat the time the answer needs either.
const GMAIL_SETUP_MS = 3000;

type GmailSetup = { link: GmailLink; mailbox: GmailMailbox; oauth: { id: string; secret: string } };

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "timeout" })), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The Gmail link for the pipeline Ask is open on, only for the Gmail owner, or null. Silent on
 * every failure: Ask then simply has no email tools. Logs an error code only.
 */
async function gmailSetup(account: Account, pipelineKey: string): Promise<GmailSetup | null> {
  if (!isGmailOwner(account)) return null;
  const mailbox = mailboxFor(pipelineKey);
  const oauth = mailbox ? oauthClientFor(mailbox) : null;
  if (!mailbox || !oauth) return null;
  try {
    const link = await within(
      withAccountsDb(async (db) => {
        const owner = await findOwner(db);
        // The signed-in person must be that owner, not just look like them.
        if (!owner || owner.customerId !== account.customer.id || owner.personId !== account.person.id) return null;
        return loadLink(db, owner, pipelineKey);
      }),
      GMAIL_SETUP_MS,
    );
    return link && link.pipelineKey === pipelineKey && link.mailbox === mailbox.address ? { link, mailbox, oauth } : null;
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    console.error("monsoon: ask gmail setup failed", typeof code === "string" && code.length <= 20 ? code : "error");
    return null;
  }
}

/** Ask's email tools for this request: one token refresh and one contact list, both on first use. */
function gmailAsk(setup: GmailSetup, db: Client): GmailAsk {
  let token: Promise<string> | undefined;
  let allowed: Promise<Set<string>> | undefined;
  return makeGmailAsk({
    token: (timeoutMs) => (token ??= refreshAccessToken(setup.link.refreshToken, setup.oauth, timeoutMs)),
    allowed: () => (allowed ??= contactEmails(db, 5_000)),
    gmail: { listMessages, getMessage, getThread, createDraft },
    mailbox: setup.mailbox,
  });
}

// The person's Granola key is a help too: the same cap, and silence when it cannot be read.
const GRANOLA_KEY_TIMEOUT_MS = 3000;

/**
 * The signed-in person's own Granola key, or null. Never rejects and never logs: without it Ask
 * answers from the CRM exactly as it does for someone who has not connected Granola.
 */
async function granolaKey(who: Who): Promise<string | null> {
  try {
    const key = await readGranolaKeyForAsk(who, { timeoutMs: GRANOLA_KEY_TIMEOUT_MS });
    return typeof key === "string" && key !== "" ? key : null;
  } catch {
    return null;
  }
}

/** Where the meeting tools report a refused key: recorded once per request, never awaited, never throwing. */
function granolaStatusRecorder(who: Who): (status: "key_rejected" | "no_access") => void {
  let recorded = false;
  return (status) => {
    if (recorded || (status !== "key_rejected" && status !== "no_access")) return;
    recorded = true;
    try {
      void Promise.resolve(recordGranolaStatus(who, status)).catch(() => undefined);
    } catch {
      // The status on the person's page is a courtesy; the answer does not depend on it.
    }
  };
}

/** What the prompt is told about the user. Their name is not here: it comes from the session. */
function aboutOf(page: UserPage): AboutUser {
  return {
    phone: page.person.phone,
    email: page.person.email,
    company: page.work.company,
    website: page.work.website,
    roleObjectives: page.work.roleObjectives,
    notes: page.notes.map((n) => ({ body: n.body, at: n.at })),
    notesTotal: page.notesTotal,
  };
}

/** Audio when allowed and available, else captions timed by length. Never throws, never logs the answer. */
async function spokenReply(account: Account, estateKey: string, answer: string, sound: boolean): Promise<{ audio: string | null; captions: Caption[] }> {
  const captionsOnly = () => ({ audio: null, captions: captionsFor(answer, null) });
  // Audio is switched on per customer (SPEECH_CUSTOMERS): anyone else gets captions, and no slot is spent.
  if (!speechAllowedFor(account.customer.code)) return captionsOnly();
  // Without the voice settings no synthesis is attempted, so no slot is spent.
  if (!sound || answer.length > MAX_SPOKEN_CHARS || !speechConfigured(process.env)) return captionsOnly();
  try {
    // Reserved before speaking and never given back: a failed synthesis still spends one of the day's slots.
    if (!(await account.reserveSpeak(estateKey, SPOKEN_DAILY_LIMIT))) return captionsOnly();
  } catch {
    return captionsOnly(); // a reservation that cannot be made counts as over the cap
  }
  return speak(answer, { env: process.env });
}

/** The device's clock offset in minutes ahead of UTC, only when it is one a real clock can have. */
function cleanOffset(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= -720 && value <= 840 ? value : undefined;
}

export async function POST(request: Request) {
  const startedAt = Date.now(); // the loop's deadline counts from here, database connection included
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  if (!isObj(read.body)) return bad("Invalid body");
  const b = read.body;

  const estate = account.pipeline(b.estate);
  if (!estate) return bad("Unknown estate");
  const messages = parseMessages(b.messages);
  if (typeof messages === "string") return bad(messages);
  const today = resolveToday(b.today, startedAt);
  const offsetMinutes = cleanOffset(b.offsetMinutes);
  const viewingTarget = cleanViewing(b.viewing);
  // Only the literal booleans count; anything else is as if the field were absent.
  const spoken = b.spoken === true;
  const sound = b.sound !== false;
  // Only the desktop layout says so, and only then are the show tools offered and the screen read.
  const show = b.surface === "desktop";
  const screen = show ? cleanScreen(b.screen) : undefined;

  try {
    // One AI use for the whole question, however many rounds the loop takes. The customer's own
    // key (or its free trial) and model; the customer id comes from the session, never the body.
    await account.beginAi("ask");
    const client = account.anthropic({ timeout: 20_000, action: "ask" }).messages as unknown as ModelClient;
    const model = account.model();
    // Started before the CRM connection and awaited inside it, so the two waits overlap. The person
    // and customer come from the session, never the body.
    const who: Who = { customerId: account.customer.id, personId: account.person.id };
    const pendingContext = askContext(who, estate.key);
    // The person's own Granola key, read alongside: with one, Ask can also consult their meetings.
    const pendingGranola = granolaKey(who);
    // The Gmail link, for the Gmail owner only (null for everyone else), read alongside too.
    const pendingGmail = gmailSetup(account, estate.key);
    const result = await account.withDb(estate.key, async (db) => {
      const [viewing, context, granola, gmail] = await Promise.all([
        resolveViewing(db, viewingTarget, today),
        pendingContext,
        pendingGranola,
        pendingGmail,
      ]);
      // With the to-do table, Ask is offered the to-do tools for this viewer. A failed check is an
      // error (answered below), never "not ready".
      const todos = (await todosReady(db)) ? { viewer: await account.viewer() } : undefined;
      // Which groups Ask covers; a CRM without groups passes nothing and nothing is filtered.
      const switches = (await groupsReady(db)) ? await readSwitches(db) : undefined;
      return runAsk(
        {
          db,
          customerId: account.customer.id,
          estate: estate.key,
          estateLabel: estate.label,
          defaultRole: estate.defaultRole,
          person: { name: account.person.name, ownerKey: account.person.ownerKey },
          model,
          today,
          client,
          now: () => Date.now(),
          startedAt,
          viewing,
          ...(spoken ? { spoken: true } : {}),
          ...(show ? { show: true } : {}),
          ...(screen ? { screen } : {}),
          ...(context ? { about: aboutOf(context.page), ownerNames: context.ownerNames } : {}),
          ...(todos ? { todos } : {}),
          ...(offsetMinutes !== undefined ? { offsetMinutes } : {}),
          ...(switches ? { switches } : {}),
          ...(granola !== null ? { granola: { key: granola, onStatus: granolaStatusRecorder(who) } } : {}),
          ...(gmail ? { gmail: gmailAsk(gmail, db) } : {}),
        },
        messages,
      );
    });
    await account.noteClaude();
    await account.record("ask", estate.key);
    if (!spoken) return NextResponse.json(result);
    return NextResponse.json({ ...result, ...(await spokenReply(account, estate.key, result.answer, sound)) });
  } catch (err) {
    // Name and status only: messages can carry questions, contact data or connection details.
    const status = (err as { status?: unknown })?.status;
    console.error("monsoon: ask failed", err instanceof Error ? err.name : "error", ...(typeof status === "number" ? [status] : []), refusalNote(err));
    await account.noteClaude(err);
    return claudeFailureResponse(account.aiError(err)) ?? NextResponse.json({ error: "Could not get an answer" }, { status: 502 });
  }
}
