// Turns the changes of an approved "Make it Rain" result into freshly signed proposals for `act`. The
// result can be days old: when the to-do or a value it was based on is no longer the same, none of its
// changes is offered. Reads only.
import type { ClientBase } from "pg";
import { proposeNote, proposePriority, proposeRole, proposeStage, resolve, withName, type ProposeResult, type Target } from "../ask/actions";
import { dayLabel, describeChange } from "../ask/describe";
import { PROPOSAL_TTL_MS, signProposal, type Binding, type Proposal, type ResearchFinding, type SignedProposal } from "../ask/proposal";
import { getContact, readOnly } from "../ask/queries";
import { proposeAddTodo, proposeCompleteTodo, proposeDropTodo, proposeMoveTodo } from "../ask/todo-actions";
import { proposeDetails, SIMILAR_ADVICE } from "../details";
import { readSubject, type SubjectRead } from "../research-subject";
import { loadHelpSubject } from "../todo-help";
import { getTodo, type Viewer } from "../todos";
import { detailsOnFile, placeOf } from "./on-file";
import type { PlannedChange, PreparedChanges, ResearchProposal, Sealed } from "./types";

const TODO_CHANGED = "This To Do changed since. Nothing was applied.";
const NOTHING = "There is nothing to save. Nothing was applied.";
const MAX_NOTE = 2000; // act takes no longer note

const TODO_ITSELF = 2; // the last rank

type Options = { nowMs: number; today: string; defaultRole: string };

/**
 * The order they are applied in: the to-do's own change last. Before it the details, as another company
 * for the person would stand in the way of saving the research or adding a to-do.
 */
function rank({ kind }: PlannedChange): number {
  if (kind === "complete_todo" || kind === "move_todo" || kind === "drop_todo") return TODO_ITSELF;
  return kind === "update_details" ? 1 : 0;
}

/** A signed proposal, the reason it was refused, or "changed" when it starts from another value than the result did. */
type Outcome = ProposeResult | "changed";

const refuse = (reason: string): Outcome => ({ ok: false, reason });
const notInPipeline = (name: string): string => `${name} is not in the pipeline, so this cannot be logged.`;

const norm = (v: string | null | undefined): string | null => v?.trim() || null;

/** Whether a proposal starts from the planned values: one can still change between the comparison and the proposal. */
function startsAsPlanned(c: PlannedChange, p: Proposal): boolean {
  if (c.kind === "move_stage") return p.kind === "move_stage" && p.fromStage === c.from;
  if (c.kind === "set_role") return p.kind === "set_role" && p.fromRole === c.from;
  if (c.kind === "set_priority") return p.kind === "set_priority" && p.fromPriority === c.from;
  if (c.kind === "move_todo") return p.kind === "move_todo" && p.fromDate === c.from;
  if (c.kind === "update_details") {
    return p.kind === "update_details" && p.changes.every((x) => c.changes.some((d) => d.field === x.field && norm(d.from) === x.from));
  }
  return true;
}

/** The change in words. A company name that differs only in form is the same one to the CRM, so its proposal leaves it out. */
function labelOf(c: PlannedChange, p: Proposal): string {
  const kept = c.kind === "update_details" && p.kind === "update_details" && c.changes.some((d) => d.field === "company") && !p.changes.some((d) => d.field === "company");
  return describeChange(p) + (kept ? " (company name unchanged)" : "");
}

/** The research signed again, when it is about this person and what it would replace is still on file. */
function signResearch(proposal: ResearchProposal, summary: string, person: SubjectRead | null, bind: Binding, nowMs: number): Outcome {
  if (proposal.customer !== bind.customer || proposal.estate !== bind.estate || !person?.ok || proposal.person.id !== person.person.id) {
    return refuse("This research is not about this contact.");
  }
  const { subject, company, logMemberId } = person;
  const unchanged = (f: ResearchFinding): boolean =>
    f.field === "website"
      ? company !== null && company.id === proposal.company?.id && norm(subject.companyWebsite) === norm(f.from)
      : norm(subject[f.field]) === norm(f.from);
  if (!proposal.findings.every(unchanged)) return "changed";
  // Adding the person to the pipeline is kept only where it is needed, and then the label says it.
  const addsToPipeline = logMemberId === null ? proposal.addsToPipeline : null;
  if (logMemberId === null && addsToPipeline === null) return refuse(notInPipeline(person.person.name));
  const again: ResearchProposal = { ...proposal, addsToPipeline, expires: nowMs + PROPOSAL_TTL_MS };
  return { ok: true, signed: { proposal: again, signature: signProposal(again), text: summary } };
}

type Stale = { ok: false; stale: string };

/** Someone or something the result was based on is no longer the same. */
export const changedSince = (name: string | undefined): Stale => ({ ok: false, stale: name ? `${name} has changed since. Nothing was applied.` : TODO_CHANGED });

/**
 * The sealed result's to-do and its contact as they are now, or why the result no longer holds: the
 * to-do must still be the viewer's own open one, with the same title, contact and recipient. `moved`
 * says it when the recipient stands elsewhere than they did (another company, or joined the pipeline).
 */
export async function readCurrent(db: ClientBase, sealed: Sealed, viewer: Viewer, today: string) {
  const { todoId, memberId, personId } = sealed;
  const stale: Stale = { ok: false, stale: TODO_CHANGED };
  const todo = await getTodo(db, viewer, todoId, today);
  if (!todo?.mine || todo.title !== sealed.title) return stale;
  // The same reading of who the to-do is for as when the result was made; null when it is not open.
  const subject = await loadHelpSubject(db, viewer, todoId, today, "");
  if (subject === null || (todo.contact?.memberId ?? null) !== memberId || (subject.recipientId ?? null) !== personId) return stale;
  const person = personId === null ? null : await readSubject(db, { personId });
  const place = placeOf(person);
  const same = place?.orgId === sealed.personPlace?.orgId && place?.memberId === sealed.personPlace?.memberId;
  return { ok: true as const, todo, subject, person, place, moved: same ? null : changedSince(subject.recipient?.name ?? todo.contact?.name) };
}

/** All of the result's changes, signed and in the order to apply them; or none, and why. */
export function prepareChanges(db: ClientBase, sealed: Sealed, viewer: Viewer, bind: Binding, opts: Options): Promise<PreparedChanges> {
  const { nowMs, today, defaultRole } = opts;
  const { result, todoId, memberId, personId } = sealed;
  return readOnly(db, async (): Promise<PreparedChanges> => {
    const current = await readCurrent(db, sealed, viewer, today);
    if (!current.ok) return current;
    const { todo, subject, person, place, moved } = current;
    const { contact } = todo;
    // Research that found nothing and says nothing has nothing to save: act would refuse it.
    const planned = (result.kind === "changes" || result.kind === "cannot" ? result.changes : []).filter(
      (c) => c.kind !== "save_research" || c.proposal.findings.length > 0 || c.summary.trim() !== "",
    );
    if (planned.length === 0) return { ok: false, stale: NOTHING };

    if (moved && planned.some((c) => rank(c) < TODO_ITSELF)) return moved;

    // The contact the to-do is filed under, by the person it is about while they still lead to it. When
    // they no longer did as the result was made, their name goes into the text instead.
    const about = contact?.aboutPersonId ? { personId: contact.aboutPersonId, name: contact.aboutName } : null;
    const leads = about !== null && place?.memberId === memberId;
    const target: Target | undefined = !contact ? undefined : leads ? { personId: about.personId } : { memberId: contact.memberId };
    const onContact = target ?? {}; // refused as no contact
    const named = (text: string): string => (about?.name && !leads ? withName(text, about.name) : text);
    const passed = (day: string | null): Outcome | null => (day !== null && day < today ? refuse(`The date ${dayLabel(day)} has passed.`) : null);

    const now = await resolve(db, onContact);
    const member = now.ok ? now.member : null; // without one, each proposal below says why it is refused

    // A value is compared before its proposal is made: a refusal of the proposal then has its own reason.
    const propose = async (c: PlannedChange): Promise<Outcome> => {
      switch (c.kind) {
        case "add_note": {
          const r = await proposeNote(db, bind, onContact, c.text, nowMs);
          if (!r.ok) return r;
          const text = named(r.signed.text ?? "");
          if (text.length > MAX_NOTE) return refuse(`The note is too long with the name in front (limit ${MAX_NOTE} characters).`);
          return { ok: true, signed: { ...r.signed, text } };
        }
        case "move_stage":
          return member && member.stage !== c.from ? "changed" : proposeStage(db, bind, onContact, c.to, nowMs);
        case "set_role":
          return member && member.role !== c.from ? "changed" : proposeRole(db, bind, onContact, c.to, nowMs);
        case "set_priority":
          return member && member.priority !== c.from ? "changed" : proposePriority(db, bind, onContact, c.to, nowMs);
        case "update_details": {
          const org = person?.ok || memberId === null ? null : (await getContact(db, memberId, today))?.org;
          const onFile = detailsOnFile(person, org);
          if (!c.changes.every((d) => norm(onFile?.[d.field]) === norm(d.from))) return "changed";
          const input = Object.fromEntries(c.changes.map((d) => [d.field, d.to]));
          const r = await proposeDetails(db, bind, personId !== null ? { personId } : { memberId: memberId ?? undefined }, input, { nowMs, defaultRole });
          // Ask's advice is to say it is another company, which cannot be done here.
          if (!r.ok) return { ok: false, reason: r.reason.replace(SIMILAR_ADVICE, "Use the name on file, or change it on the contact's page.") };
          const p = r.signed.proposal;
          return p.kind === "update_details" && p.addsToPipeline !== null ? refuse(notInPipeline(p.targetName)) : r;
        }
        case "save_research":
          return signResearch(c.proposal, c.summary, person, bind, nowMs);
        case "add_todo":
          return passed(c.dueDate) ?? proposeAddTodo(db, bind, target, named(c.title), c.dueDate, nowMs);
        case "move_todo":
          return todo.dueDate !== c.from ? "changed" : (passed(c.to) ?? proposeMoveTodo(db, bind, viewer, todoId, c.to, nowMs));
        case "complete_todo":
          return proposeCompleteTodo(db, bind, viewer, todoId, c.outcome, nowMs);
        case "drop_todo":
          return proposeDropTodo(db, bind, viewer, todoId, nowMs);
      }
    };

    const changes: { signed: SignedProposal; label: string }[] = [];
    for (const c of planned.sort((a, b) => rank(a) - rank(b))) {
      const r = await propose(c);
      if (r === "changed" || (r.ok && !startsAsPlanned(c, r.signed.proposal))) {
        const whose = c.kind === "update_details" || c.kind === "save_research" ? subject.recipient?.name : contact?.aboutName;
        return changedSince(whose ?? contact?.name);
      }
      if (!r.ok) return { ok: false, stale: `${r.reason} Nothing was applied.` };
      changes.push({ signed: r.signed, label: labelOf(c, r.signed.proposal) });
    }
    return { ok: true, changes };
  });
}
