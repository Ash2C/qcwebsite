import type { Client } from "pg";
import { NextResponse } from "next/server";
import { requireAccount, type Account } from "@/lib/monsoon/accounts/account";
import { loadAskContext } from "@/lib/monsoon/accounts/profile";
import type { ModelClient } from "@/lib/monsoon/ask/loop";
import { PRIORITIES, verifyProposal } from "@/lib/monsoon/ask/proposal";
import { getContact, readOnly, vocabulary } from "@/lib/monsoon/ask/queries";
import { readJson } from "@/lib/monsoon/body";
import type { GmailAsk } from "@/lib/monsoon/gmail/ask-tools";
import { gmailAsk, gmailSetup } from "@/lib/monsoon/gmail/setup";
import { detailsOnFile, placeOf } from "@/lib/monsoon/rain/on-file";
import { KINDS } from "@/lib/monsoon/rain/plan";
import { runClaude } from "@/lib/monsoon/rain/route-steps";
import { openSealed, RESULT_TTL_MS, sealResult } from "@/lib/monsoon/rain/seal";
import { MAX_DIRECTION, MAX_FILE_NAME, MAX_LINK, type PersonPlace, type Sealed } from "@/lib/monsoon/rain/types";
import { reachOf, workOn, type WorkInput } from "@/lib/monsoon/rain/work";
import { plainEmail } from "@/lib/monsoon/reach";
import { readSubject } from "@/lib/monsoon/research-subject";
import { resolveToday } from "@/lib/monsoon/today";
import { loadVoice, NO_VOICE, type Voice } from "@/lib/monsoon/voice/styles";
import { candidatesForDraft, loadHelpSubject, type HelpFound, type HelpSubject } from "@/lib/monsoon/todo-help";
import { gatherContext } from "@/lib/monsoon/todo-help-context";
import { getTodo, todosReady } from "@/lib/monsoon/todos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 131_072; // an earlier result and signed research can come along
const MAX_SUMMARY = 2000;
// How long the CRM and the mail may take, of the route's 60 seconds; the draft has the rest.
const SEARCH_MS = 28_000;
const EMAIL_MS = 10_000;
const MAX_THREADS = 3;
const PAGE_MS = 3000;
// The draft: at most 25 seconds, and done before the route's own limit.
const DRAFT_MS = 25_000;
const DRAFT_BY_MS = 57_000;
const MIN_DRAFT_MS = 8_000;
const NOT_READY = "To do is being set up for this CRM.";
const GONE = "That to-do is no longer there.";
const CHANGED = "This To Do changed since. Start it again.";
const BAD_RESEARCH = "Invalid research";
const NO_OBJECTIVES = "Could not read your objectives. Try again.";
const NO_PAGE = "Could not read how you write. Try again.";
const TOO_LONG = "That took too long. Try again.";
const FAILED = "Could not work on this to-do. Try again.";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const bad = (error: string) => fail(error, 400);
/** What the browser kept can no longer be used; `reason` says which part, so it does not send it again. */
const unusable = (error: string, reason: "research" | "previous") => NextResponse.json({ error, reason }, { status: 400 });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An optional text: "" when absent, null when it is not text or too long. */
function optional(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return "";
  return typeof value === "string" && value.length <= max ? value.trim() : null;
}

/** The https address in its normal form, or null. */
function httpsLink(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.href.length <= MAX_LINK ? url.href : null;
  } catch {
    return null;
  }
}

type OwnPage = { failed: boolean; objectives: string | null; voice: Voice; text: string };

/** The user's own page for this CRM: their objectives, and all of it as text. Never rejects. */
async function ownPage(account: Account, estate: string): Promise<OwnPage> {
  try {
    const who = { customerId: account.customer.id, personId: account.person.id };
    const [context, voice] = await Promise.all([loadAskContext(who, estate, { timeoutMs: PAGE_MS }), loadVoice(who, estate, PAGE_MS)]);
    if (!context) return { failed: false, objectives: null, voice, text: "" };
    const { person, work, notes } = context.page;
    const text = [person.phone, person.email, work.company, work.website, work.roleObjectives, ...notes.map((n) => n.body)];
    return { failed: false, objectives: work.roleObjectives?.trim() || null, voice, text: text.filter(Boolean).join("\n") };
  } catch {
    return { failed: true, objectives: null, voice: NO_VOICE, text: "" };
  }
}

type Party = { address: string; name: string };

// A whole From header: one bare address, or an optional name (quoted, or plain words) and one <address> at the end.
const PART = String.raw`[^\s@<>()[\]:;,"\\\u0080-\uffff]+`;
const FROM = new RegExp(String.raw`^\s*(?:(${PART}@${PART})|(?:"(?:[^"\\]|\\.)*"\s*|[^@<>()[\]:;,"\\]*)<(${PART}@${PART})>)\s*$`);
const MAX_FROM = 1000;

/**
 * Who a mail is from: the contact, the user, or "someone else". Another sender's name is never passed
 * on, as it can be written to look like the contact's; nor is one read from a malformed header.
 */
function sender(from: string, contact: Party, user: Party): string {
  const m = from.length <= MAX_FROM ? FROM.exec(from) : null;
  const address = (m?.[1] ?? m?.[2] ?? "").toLowerCase();
  return [contact, user].find((p) => address !== "" && p.address.toLowerCase() === address)?.name ?? "someone else";
}

type Mail = { emails: WorkInput["emails"]; emailsFailed: boolean };

/** Up to three recent threads with this one address, which is the CRM's. A failure means fewer or none, and is said. */
async function threadsWith(gmail: GmailAsk, contact: Party, user: Party, remaining: () => number): Promise<Mail> {
  const until = Date.now() + EMAIL_MS;
  const left = () => Math.min(until - Date.now(), remaining());
  try {
    const found = (await gmail.run("search_email", { contact_email: contact.address }, left())) as { threads?: { thread_id: string }[] };
    if (!found.threads) return { emails: [], emailsFailed: true };
    const threads = await Promise.all(
      found.threads.slice(0, MAX_THREADS).map(async ({ thread_id }) => {
        const t = (await gmail.run("read_email_thread", { thread_id }, left())) as {
          subject?: string;
          messages?: { from: string; date: string; text: string }[];
        };
        if (!t.messages) return null;
        const text = t.messages.map((m) => `${m.date} ${sender(m.from, contact, user)}:\n${m.text}`).join("\n\n");
        return { threadId: thread_id, subject: t.subject ?? "", text };
      }),
    );
    return { emails: threads.filter((t) => t !== null), emailsFailed: threads.includes(null) };
  } catch {
    return { emails: [], emailsFailed: true };
  }
}

/** What the CRM holds on the to-do, read in one transaction; null when it is gone or not the viewer's own open one. */
async function readCrm(db: Client, account: Account, id: string, today: string) {
  const viewer = await account.viewer();
  return readOnly(db, async () => {
    const todo = await getTodo(db, viewer, id, today);
    if (!todo?.mine) return null;
    const subject = await loadHelpSubject(db, viewer, id, today, account.person.name);
    if (subject === null) return null;
    const contact = todo.contact ? await getContact(db, todo.contact.memberId, today) : null;
    const person = subject.recipientId ? await readSubject(db, { personId: subject.recipientId }) : null;
    const { stages, roles } = await vocabulary(db);
    const onFile = detailsOnFile(person, contact?.org);
    const companySite = person?.ok ? person.subject.companyWebsite : (contact?.org?.website ?? null);
    const member: WorkInput["member"] = contact && {
      stage: contact.stage,
      role: contact.role,
      priority: PRIORITIES.find((p) => p === contact.priority) ?? null,
    };
    const vocab = { stages: stages.map(({ key, label, terminal }) => ({ key, label, terminal })), roles };
    return { title: todo.title, memberId: todo.contact?.memberId ?? null, personPlace: placeOf(person), subject, crm: { onFile, companySite, member, vocab } };
  });
}

/**
 * Works on one of the viewer's own open to-dos as they directed: gathers what the CRM and the
 * contact's mail say, asks Claude once, and returns one sealed result for the user to approve.
 * Reads only; writes nothing to the CRM, saves no draft and sends nothing.
 */
export async function POST(request: Request) {
  const startedAt = Date.now();
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const read = await readJson(request, MAX_BODY);
  if (!read.ok) return read.response;
  if (!isObj(read.body)) return bad("Invalid body");
  const b = read.body;
  const id = b.id;
  if (typeof id !== "string" || id === "") return bad("Invalid to-do");
  const kind = KINDS.find((k) => k === b.kind);
  if (!kind) return bad("Invalid kind");
  const direction = optional(b.direction, MAX_DIRECTION);
  const change = optional(b.change, MAX_DIRECTION);
  if (direction === null || change === null) return bad("Invalid direction");
  const fileName = optional(b.fileName, MAX_FILE_NAME);
  if (fileName === null) return bad("Invalid file name");
  const givenLink = optional(b.link, MAX_LINK);
  const link = givenLink ? httpsLink(givenLink) : null;
  if (givenLink === null || (givenLink !== "" && link === null)) return bad("Only https links can be used");
  const estate = account.pipeline(b.estate);
  if (!estate) return bad("Unknown estate");
  const bind = { customer: account.customer.id, estate: estate.key };
  const today = resolveToday(b.today, startedAt);

  let previous: Sealed | null = null;
  if (b.previous !== undefined && b.previous !== null) {
    previous = openSealed(b.previous, bind, startedAt);
    if (previous === null || previous.todoId !== id) return unusable("Invalid earlier result", "previous");
  }
  let research: WorkInput["research"] = null;
  if (b.research !== undefined && b.research !== null) {
    if (!isObj(b.research) || typeof b.research.summary !== "string") return unusable(BAD_RESEARCH, "research");
    research = { summary: b.research.summary.slice(0, MAX_SUMMARY), proposal: null };
    const signed = b.research.signed;
    if (signed !== undefined && signed !== null) {
      if (!isObj(signed)) return unusable(BAD_RESEARCH, "research");
      const { proposal, signature } = signed;
      // A Change hands back the research its earlier result was made from, which may be as old as that
      // result. It is only read here: what is applied later is signed afresh.
      const grace = previous ? RESULT_TTL_MS : 0;
      if (!verifyProposal(proposal, signature, startedAt - grace) || proposal.kind !== "apply_research") return unusable(BAD_RESEARCH, "research");
      if (proposal.customer !== bind.customer || proposal.estate !== bind.estate) return unusable(BAD_RESEARCH, "research");
      research.proposal = proposal;
    }
  }

  // Both are read from the accounts database beside the CRM; neither ever rejects.
  const pendingPage = ownPage(account, estate.key);
  const pendingGmail = gmailSetup(account, estate.key);
  // The search used Claude, so it counts even when no draft follows.
  const searched = async () => {
    await account.noteClaude();
    await account.record("ask", estate.key);
  };
  const remaining = () => SEARCH_MS - (Date.now() - startedAt);
  type Ready = { title: string; memberId: string | null; personId: string | null; personPlace: PersonPlace | null; subject: HelpSubject; input: WorkInput };
  type Step = Ready | { stop: Response } | { aiError: unknown };
  let step: Step;
  try {
    step = await account.withDb(estate.key, async (db): Promise<Step> => {
      if (!(await todosReady(db))) return { stop: fail(NOT_READY, 409) };
      const found = await readCrm(db, account, id, today);
      if (found === null) return { stop: fail(GONE, 404) };
      const { title, memberId, personPlace, subject, crm } = found;
      const personId = subject.recipientId ?? null;
      // An earlier result about another contact must not reach this one.
      if (previous && (previous.memberId !== memberId || previous.personId !== personId)) return { stop: fail(CHANGED, 409) };
      if (research?.proposal && research.proposal.person.id !== personId) return { stop: unusable(BAD_RESEARCH, "research") };
      const page = await pendingPage;
      const objectives = kind === "triage" ? page.objectives : null;
      if (kind === "triage" && direction === "" && objectives === null) {
        return { stop: page.failed ? fail(NO_OBJECTIVES, 502) : NextResponse.json({ needs: "objectives" }) };
      }

      // A triage writes to nobody. Without the guide a message could ask what the user never asks: better none than that.
      if (page.failed && kind !== "triage") return { stop: fail(NO_PAGE, 502) };

      // Only the to-do's own contact, at the CRM's address; never someone the search below finds.
      const address = plainEmail(subject.recipient?.email);
      const gmail = address !== null ? await pendingGmail : null;
      const mail: Mail =
        gmail && address !== null && subject.recipient
          ? await threadsWith(
              gmailAsk(gmail, db),
              { address, name: subject.recipient.name },
              { address: gmail.mailbox.address, name: subject.user },
              remaining,
            )
          : { emails: [], emailsFailed: false };
      const input: WorkInput = {
        direction, kind, link, fileName: fileName || null, previous: previous?.result ?? null, change: change || null, research, objectives,
        writer: { about: page.objectives, voice: page.voice }, ownPage: page.text, ...mail, ...crm,
      };
      let context: HelpFound;
      try {
        await account.beginAi("ask"); // one AI use for the search and the draft together
        context = await gatherContext(
          {
            db,
            client: account.anthropic({ timeout: 20_000, action: "rain_work" }).messages as unknown as ModelClient,
            model: account.model(),
            customerId: account.customer.id,
            estate: estate.key,
            defaultRole: estate.defaultRole,
            today,
            now: () => Date.now(),
            remaining,
          },
          subject,
        );
      } catch (err) {
        // A Claude failure, not a CRM one: reported below as such.
        return { aiError: err };
      }
      // A redo of a message to a found person goes to that same person, whoever the search now suggests.
      const earlier = previous?.result;
      if (earlier?.kind === "message" && earlier.found && earlier.to) {
        const same = context.candidates.filter((c) => c.personId === earlier.to?.personId);
        if (same.length === 0) {
          await searched();
          return { stop: fail(CHANGED, 409) };
        }
        context = { ...context, candidates: same, suggested: same[0].personId };
      }
      const working: HelpSubject = { ...subject, found: context };
      if (candidatesForDraft(working).some((c) => c.personId === context.suggested)) {
        const found = await readSubject(db, { personId: context.suggested ?? undefined });
        if (found.ok) input.companySite = found.subject.companyWebsite;
      }
      return { title, memberId, personId, personPlace, subject: working, input };
    });
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(`monsoon: rain work could not read ${estate.key}`, err instanceof Error ? err.name : "error", (err as { code?: string })?.code ?? "");
    return fail(`Could not reach the ${estate.label} CRM`, 502);
  }
  if ("stop" in step) return step.stop;

  const ready = step;
  const gmail = (await pendingGmail) !== null; // before the time left is counted
  const left = Math.min(DRAFT_MS, DRAFT_BY_MS - (Date.now() - startedAt));
  if (!("aiError" in ready) && left < MIN_DRAFT_MS) {
    await searched();
    return fail(TOO_LONG, 504);
  }
  const timeoutMs = Math.max(left, MIN_DRAFT_MS);
  const run = await runClaude(account, estate, { label: "work", action: "rain_work", failed: FAILED, timeoutMs }, async (client, model) => {
    if ("aiError" in ready) throw ready.aiError;
    const { title, memberId, personId, personPlace, subject, input } = ready;
    if (b.driveFile === true) input.driveFile = { gmail };
    input.rewriteBy = startedAt + DRAFT_BY_MS;
    const result = await workOn(client, model, subject, input, today);
    const sealed = sealResult({ ...bind, todoId: id, title, memberId, personId, personPlace, result, expires: Date.now() + RESULT_TTL_MS });
    return { sealed, reach: { ...reachOf(result, subject, input), gmail } };
  });
  return run.ok ? NextResponse.json(run.value) : run.response;
}
