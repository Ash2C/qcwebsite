// The assistant's toolbox: twelve fixed tools, and seven more to-do tools on a CRM with the to-do table.
// Eight of the twelve read the CRM; three only prepare a change and return a signed proposal; one
// offers research, which the user starts with a button. The seven: three read to-dos and nudges, four
// prepare a to-do change. Nothing in this
// file writes to the database, searches the web or calls a model.
// A person who has connected their own Granola key gets three more, which only read their meetings
// through the Granola client. They exist for nobody else: not in the list sent to the model and not
// in runTool.
// The Gmail owner, with a Gmail link for the pipeline Ask is open on, gets three email tools (search,
// read a thread, save a draft; never send). They are made per request by gmail/ask-tools.ts and run
// through the same runTool; for everyone else they do not exist either.
import { BULK_TODO_TOOLS, BULK_TOOLS, runBulkTool, type BulkGroup } from "./bulk";
import { SHOW_NAMES, SHOW_TODO_TOOLS, SHOW_TOOLS, runShowTool, type AnyToolDef, type View } from "./show";
import type { ClientBase } from "pg";
import { GMAIL_TOOL_NAMES, type GmailAsk } from "../gmail/ask-tools";
import { DETAIL_LABELS, proposeDetails, type DetailInput } from "../details";
import { GRANOLA_TIMEOUT_MS, getGranolaNote, searchGranolaNotes, searchGranolaTranscripts, type GranolaFailure } from "../granola/client";
import { GROUPS, type ContactGroup, type GroupSwitches } from "../group-names";
import { groupsOn, groupsReady, readSwitches } from "../groups";
import { listNudges, type Nudge } from "../nudges";
import { readSubject } from "../research-subject";
import { listAddedTodos, listTodos, validDay, type TodoContact, type TodoStatus, type Viewer } from "../todos";
import { proposeNote, proposeStage, resolve, type Target } from "./actions";
import type { DetailField, SignedProposal } from "./proposal";
import { proposeAddTodo, proposeCompleteTodo, proposeDropTodo, proposeMoveTodo } from "./todo-actions";
import {
  chaseList,
  findContacts,
  getContact,
  getPerson,
  listPipeline,
  pipelineSummary,
  recentActivity,
  searchNotes,
  clip,
  type ContactDetail,
  type MemberKind,
} from "./queries";

/**
 * A contact the conversation has named. A person filed under their company carries the company's
 * member id, the person's own name and, in `personId`, which person it is. A person always carries
 * their own `personId` where the result has it. `orgId` is a company's id: it is set on a company
 * and on a person filed under their company, never on a person with their own pipeline entry.
 */
export type Ref = { memberId: string; name: string; company: string | null; kind: MemberKind; personId?: string; orgId?: string };
/** The signed-in person's own Granola key, and where a refusal of it is reported. */
export type GranolaAccess = {
  key: string;
  onStatus?: (status: "key_rejected" | "no_access") => void;
  /** Set once Granola fails to answer in this request; later meeting calls then skip it. */
  down?: boolean;
};
export type ToolContext = {
  db: ClientBase;
  /** The signed-in customer's id; every proposal is bound to it. Never from a request body. */
  customerId: string;
  /** The pipeline key. */
  estate: string;
  /** The pipeline's default role, for a details change that adds a person to the pipeline. */
  defaultRole: string;
  today: string;
  nowMs: number;
  /** Milliseconds left in the request; bounds each query's statement timeout. */
  remainingMs?: () => number;
  /** Set only when the person has a Granola key on file; without it the meeting tools do not exist. */
  granola?: GranolaAccess;
  /** Set only when the CRM has the to-do table; without it the seven to-do tools do not exist. */
  todos?: { viewer: Viewer };
  /** Minutes the user's clock is ahead of UTC, for the day a to-do was added; absent counts as UTC. */
  offsetMinutes?: number;
  /** Set only for a request from the desktop layout; without it the show tools do not exist. */
  show?: boolean;
  /** The group switches, read once per request; absent on a CRM below schema version 3 (no groups). */
  switches?: GroupSwitches;
  /** Set only for a call from the connector (a chat app outside Monsoon): text the Gmail job wrote is hidden. */
  connector?: true;
  /** Set only for the Gmail owner with a link for this pipeline; without it the email tools do not exist. */
  gmail?: GmailAsk;
};
/** An offer to research one person; the user runs it from the profile. */
export type ResearchOffer = { personId: string; name: string; company: string | null };
/** `view`: what a show tool put in the left pane of the screen. `bulk`: one change prepared for several contacts. */
export type ToolOutcome = { result: unknown; refs: Ref[]; proposal?: SignedProposal; research?: ResearchOffer; view?: View; bulk?: BulkGroup };

type Prop = { type: "string" | "integer"; description: string; enum?: string[]; allowBlank?: boolean };
export type ToolDef = {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, Prop>; required: string[] };
};

const DUE = ["overdue", "today", "week", "later", "undated", "none"];
const TODO_DUE = ["overdue", "today", "week", "later", "undated"];
/** The most characters of one tool result the loop passes on; a bigger one is replaced by an error. */
export const MAX_RESULT_CHARS = 24_000;
// What list_todos fills with rows: well under the limit, leaving room for the totals and the note.
const TODO_BUDGET = MAX_RESULT_CHARS - 5_000;
const GROUP_PROP: Prop = {
  type: "string",
  description: "Which contact group to cover: relationship, intel, audience, or all. Leave it out for the groups switched on for Ask.",
  enum: [...GROUPS, "all"],
};
const MEMBER_ID: Prop = { type: "string", description: "A member id taken from an earlier tool result." };
const PERSON_ID: Prop = { type: "string", description: "A person id taken from an earlier tool result." };
const ORG_ID: Prop = { type: "string", description: "A company id (orgId) taken from an earlier tool result." };
const DETAIL_FIELDS: readonly DetailField[] = ["name", "title", "email", "phone", "linkedin", "country", "company", "website"];
const detailProp = (what: string): Prop => ({
  type: "string",
  description: `${what}. Leave it out to keep it; pass an empty string to clear it.`,
});

function tool(name: string, description: string, properties: Record<string, Prop>, required: string[] = []): ToolDef {
  return { name, description, input_schema: { type: "object", properties, required } };
}

export const TOOLS: ToolDef[] = [
  tool(
    "find_contacts",
    "Find people and companies by part of a name or email. Use it first whenever the user names someone, to get their ids.",
    { query: { type: "string", description: "Part of a name or email, at least two characters." } },
    ["query"],
  ),
  tool(
    "get_contact",
    "Get the full record of one pipeline member: stage, owner, next action, notes, people and recent timeline. Use it to answer questions about one contact.",
    { member_id: MEMBER_ID },
    ["member_id"],
  ),
  tool(
    "get_person",
    "Get one person's details and the pipeline member they belong to, if any. Use it when you only have a person id.",
    { person_id: PERSON_ID },
    ["person_id"],
  ),
  tool(
    "list_pipeline",
    "List pipeline members, at most 50, optionally filtered by stage key, role key, owner key, due bucket, priority, how long they have been quiet, or having no open to-do. Each row carries its priority and last action. Use it for questions about who is in a stage, role or due window, and use priority, quiet_days and no_todo to find who needs attention.",
    {
      stage: { type: "string", description: "A stage key." },
      role: { type: "string", description: "A role key." },
      owner: { type: "string", description: "An owner key." },
      due: { type: "string", description: "A due bucket.", enum: DUE },
      priority: { type: "string", description: "A priority; none means no priority set.", enum: ["high", "medium", "low", "none"] },
      quiet_days: { type: "integer", description: "Only members with no logged contact in at least this many days (never contacted counts)." },
      no_todo: { type: "string", description: "Pass yes for only members with no open to-do. Works only where the CRM has to-dos.", enum: ["yes"] },
      group: GROUP_PROP,
    },
  ),
  tool("pipeline_summary", "Count pipeline members by stage, role and due bucket. Use it for how-many and overview questions.", { group: GROUP_PROP }),
  tool(
    "chase_list",
    "List members whose next action is due or that have gone quiet, optionally for one owner. Passing owner includes unassigned contacts too (that owner plus unassigned); leave it out for the whole team. Use it for who to chase or follow up.",
    { owner: { type: "string", description: "An owner key." }, group: GROUP_PROP },
  ),
  tool(
    "search_notes",
    "Search the text of notes and timeline entries. Use it to find what was said or noted about a topic.",
    { text: { type: "string", description: "Text to look for, at least two characters." } },
    ["text"],
  ),
  tool(
    "recent_activity",
    "List the latest timeline entries across the CRM over the last number of days, at most 50. Use it for what happened recently.",
    { days: { type: "integer", description: "How many days back, 1 to 90." } },
    ["days"],
  ),
  tool(
    "propose_note",
    "Prepare a timeline note on a contact for the user to confirm. Nothing is saved until the user confirms. Use it only when the user asks in their current message to add or log a note.",
    { member_id: MEMBER_ID, person_id: PERSON_ID, text: { type: "string", description: "The note text, 1 to 2,000 characters." } },
    ["text"],
  ),
  tool(
    "propose_stage",
    "Prepare moving a contact to another stage for the user to confirm. Nothing changes until the user confirms. Use it only when the user asks in their current message to move or change a stage.",
    { member_id: MEMBER_ID, person_id: PERSON_ID, stage: { type: "string", description: "The target stage key." } },
    ["stage"],
  ),
  tool(
    "propose_update",
    "Prepare changes to a contact's details for the user to confirm. Nothing changes until the user confirms. Use it only when the user asks in their current message to change, correct or clear a detail. Give member_id, person_id or org_id, then only the fields to change. A person has name, title, email, phone, linkedin, country and company; a company has website and country.",
    {
      member_id: MEMBER_ID,
      person_id: PERSON_ID,
      org_id: ORG_ID,
      name: detailProp("The person's full name; it cannot be cleared"),
      title: detailProp("The person's job title"),
      email: detailProp("The person's email address"),
      phone: detailProp("The person's phone number"),
      linkedin: detailProp("The person's LinkedIn address"),
      country: detailProp("The country of the person or company"),
      company: detailProp("The name of the person's company"),
      website: detailProp("The company's website"),
      new_company: {
        type: "string",
        description: "Pass yes only when company names a company that is not yet on file and the user has said it is a different company from any similar one.",
        enum: ["yes"],
      },
    },
  ),
  tool(
    "propose_research",
    "Offer to research a person on the web. It searches nothing: the user sees a button and runs the research from the person's profile. Use it only when the user asks in their current message for research on a person. Give member_id or person_id. It does not work on a company.",
    { member_id: MEMBER_ID, person_id: PERSON_ID },
  ),
];

const MEETING_ID: Prop = { type: "string", description: "A meeting id taken from an earlier meeting tool result." };
const PARTICIPANT: Prop = {
  type: "string",
  description: "A name, email address, company or email domain of someone invited to the meeting.",
};
const FROM_DATE: Prop = { type: "string", description: "Only meetings on or after this day, written YYYY-MM-DD." };
const TO_DATE: Prop = { type: "string", description: "Only meetings on or before this day, written YYYY-MM-DD." };

/** Offered only to a person with a Granola key on file. They read that person's meetings and nothing else. */
export const GRANOLA_TOOLS: ToolDef[] = [
  tool(
    "search_meetings",
    "Search the user's own Granola meeting notes by topic, participant or date. Returns at most 10 meetings with id, title and date. Use it when the user asks about a meeting or a call, or about what was discussed or agreed.",
    {
      keywords: { type: "string", description: "Words or short phrases to look for in meeting notes, separated by commas; at most five." },
      participant: PARTICIPANT,
      from_date: FROM_DATE,
      to_date: TO_DATE,
    },
  ),
  tool(
    "get_meeting",
    "Get one Granola meeting: its title, date, attendees, summary and a link. Use it after a search to read what a meeting was about.",
    { meeting_id: MEETING_ID },
    ["meeting_id"],
  ),
  tool(
    "search_meeting_transcripts",
    "Find where given words were said in the user's Granola meeting transcripts. Returns at most 10 meetings, each with short matching passages. Use it for what was actually said: a number, a name, a reason or a commitment.",
    {
      keywords: { type: "string", description: "Words or short phrases likely to have been spoken, separated by commas; at most five." },
      participant: PARTICIPANT,
      meeting_id: MEETING_ID,
      from_date: FROM_DATE,
      to_date: TO_DATE,
    },
    ["keywords"],
  ),
];
const GRANOLA_NAMES = new Set(GRANOLA_TOOLS.map((t) => t.name));
const WITH_GRANOLA: ToolDef[] = [...TOOLS, ...GRANOLA_TOOLS];

/**
 * The tools sent to the model: the twelve, plus the three meeting tools with a Granola key, plus
 * the seven to-do tools when the CRM has the to-do table. Ask has no other way to change a to-do or a
 * next action, so the model never has two ways to do the same thing.
 */
export function toolsFor(granola: boolean, todos = false, show = false, gmail?: GmailAsk): (ToolDef | AnyToolDef)[] {
  const base = granola && todos ? WITH_BOTH : granola ? WITH_GRANOLA : todos ? WITH_TODOS : TOOLS;
  // The desktop layout only: the tools that put something in the left pane, and the one that
  // prepares a change for several contacts at once.
  const withShow = show ? [...base, ...SHOW_TOOLS, ...(todos ? SHOW_TODO_TOOLS : []), ...(todos ? BULK_TODO_TOOLS : BULK_TOOLS)] : base;
  // The Gmail owner only: the three email tools, last, so every other list is unchanged.
  return gmail ? [...withShow, ...gmail.tools] : withShow;
}

const TODO_ID: Prop = { type: "string", description: "A to-do id taken from a list_todos or list_added_todos result." };

/** Offered only when the CRM has the to-do table. Three read the viewer's to-dos and nudges; four prepare a change. */
export const TODO_TOOLS: ToolDef[] = [
  tool(
    "list_todos",
    "List the user's open to-dos, at most 50, in due order, each with its id, due date, due bucket (overdue, today, week, later, undated), how many times it was moved, and its contact with stage, priority and last contact. Optionally only one due bucket, or only one contact's to-dos. Use it for what the user has to do.",
    { due: { type: "string", description: "A due bucket.", enum: TODO_DUE }, member_id: MEMBER_ID, person_id: PERSON_ID },
  ),
  tool(
    "list_added_todos",
    "List the user's to-dos by when they were added, newest first, at most 25, open, done and dropped alike, each with its id, the day it was added, its status, due date and contact. Optionally only those added in a period, with one status, or for one contact. Use it for which to-dos were added lately or in a period; leave the dates out for the most recent. To-dos carried over from before Monsoon had a to-do list are not included, because the day they were added is not known.",
    {
      from_date: { type: "string", description: "The first day of the period, written YYYY-MM-DD. Leave it out for no start." },
      to_date: { type: "string", description: "The last day of the period, included, written YYYY-MM-DD. Leave it out for no end." },
      status: { type: "string", description: "Only to-dos that are now open, done or dropped. Leave it out for all.", enum: ["open", "done", "dropped"] },
      member_id: MEMBER_ID,
      person_id: PERSON_ID,
    },
  ),
  tool(
    "list_nudges",
    "List contacts that need a next step: those with no open to-do, and important contacts who have gone quiet. Both lists with totals. Use it after list_todos for what to do today, or when asked who needs attention.",
    {},
  ),
  tool(
    "propose_todo",
    "Prepare adding a to-do for the user to confirm. Nothing is saved until the user confirms. Use it only when the user asks in their current message to add a to-do or reminder. Give member_id or person_id when it is about a contact.",
    {
      title: { type: "string", description: "What to do, 1 to 300 characters." },
      due_date: { type: "string", description: "The due day, written YYYY-MM-DD. Leave it out for no date.", allowBlank: true },
      member_id: MEMBER_ID,
      person_id: PERSON_ID,
    },
    ["title"],
  ),
  tool(
    "propose_complete_todo",
    "Prepare ticking a to-do off for the user to confirm, with an optional outcome. Nothing changes until the user confirms. Use it only when the user asks in their current message to tick off or complete a to-do.",
    { todo_id: TODO_ID, outcome: { type: "string", description: "What came of it, up to 2,000 characters. Leave it out for none." } },
    ["todo_id"],
  ),
  tool(
    "propose_move_todo",
    "Prepare moving a to-do to another day for the user to confirm. Nothing changes until the user confirms. Use it only when the user asks in their current message to move, postpone or reschedule a to-do.",
    {
      todo_id: TODO_ID,
      due_date: { type: "string", description: "The new due day, written YYYY-MM-DD. An empty string clears the date.", allowBlank: true },
    },
    ["todo_id", "due_date"],
  ),
  tool(
    "propose_drop_todo",
    "Prepare dropping a to-do (it no longer needs doing) for the user to confirm. Nothing changes until the user confirms. Use it only when the user asks in their current message to drop or cancel a to-do.",
    { todo_id: TODO_ID },
    ["todo_id"],
  ),
];
const TODO_NAMES = new Set(TODO_TOOLS.map((t) => t.name));
const WITH_TODOS: ToolDef[] = [...TOOLS, ...TODO_TOOLS];
const WITH_BOTH: ToolDef[] = [...TOOLS, ...GRANOLA_TOOLS, ...TODO_TOOLS];

const SCHEMAS = new Map(WITH_BOTH.map((t) => [t.name, t.input_schema]));
const DATE_KEYS = new Set(["from_date", "to_date"]);
const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

const FAILED = "That lookup failed.";
const GMAIL_NAMES: ReadonlySet<string> = new Set(GMAIL_TOOL_NAMES);
const GMAIL_FAILED = "Gmail could not be reached.";
const MAX_GMAIL_MS = 8_000; // each email tool call, and never more than the request has left
const fail = (error: string): ToolOutcome => ({ result: { error }, refs: [] });

/** Hand validation against the tool's schema: required keys present, types right, enums respected. */
function validate(name: string, input: unknown): { ok: true; args: Record<string, string | number> } | { ok: false; error: string } {
  const schema = SCHEMAS.get(name);
  if (!schema) return { ok: false, error: "Unknown tool." };
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "Input must be an object." };
  const src = input as Record<string, unknown>;
  const args: Record<string, string | number> = {};
  for (const [key, prop] of Object.entries(schema.properties)) {
    const v = src[key];
    if (v === undefined || v === null) {
      if (schema.required.includes(key)) return { ok: false, error: `Missing required input: ${key}.` };
      continue;
    }
    if (prop.type === "string") {
      if (typeof v !== "string") return { ok: false, error: `${key} must be a string.` };
      if (schema.required.includes(key) && !prop.allowBlank && v.trim() === "") return { ok: false, error: `${key} must not be empty.` };
      if (v.length > 4000) return { ok: false, error: `${key} is too long.` };
      if (prop.enum && !prop.enum.includes(v)) return { ok: false, error: `${key} must be one of: ${prop.enum.join(", ")}.` };
      if (DATE_KEYS.has(key)) {
        if (v.trim() === "") continue; // a blank date is a date left out
        if (!isDay(v)) return { ok: false, error: `${key} must be a date written YYYY-MM-DD.` };
      }
    } else if (typeof v !== "number" || !Number.isInteger(v)) {
      return { ok: false, error: `${key} must be a whole number.` };
    }
    args[key] = v as string | number;
  }
  return { ok: true, args };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const orgIdOf = (node: Record<string, unknown>): { orgId?: string } =>
  typeof node.orgId === "string" ? { orgId: node.orgId } : {};
const personIdOf = (node: Record<string, unknown>): { personId?: string } =>
  typeof node.personId === "string" ? { personId: node.personId } : {};

/** Refs are unique by the person when there is one, else by the member. */
export const refKey = (r: Ref): string => r.personId ?? r.memberId;

/** Members named in a result, in order: objects with memberId + name, or a `member` object beside a name. */
export function extractRefs(result: unknown): Ref[] {
  const out: Ref[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isObj(node)) return;
    const company = typeof node.company === "string" ? node.company : null;
    if (typeof node.memberId === "string" && typeof node.name === "string") {
      // Activity rows carry no memberKind; a person always has a company on file there, a company member never does.
      const kind: MemberKind =
        node.memberKind === "company" || node.memberKind === "person" ? node.memberKind : company !== null ? "person" : "company";
      out.push({ memberId: node.memberId, name: node.name, company, kind, ...personIdOf(node), ...(kind === "company" ? orgIdOf(node) : {}) });
    } else if (isObj(node.member) && typeof node.member.memberId === "string" && typeof node.name === "string") {
      const k = node.member.memberKind;
      const personId = typeof node.personId === "string" ? node.personId : null;
      if (k === "company" && personId !== null) {
        // A person filed under their company: the company's member, labelled with the person.
        out.push({ memberId: node.member.memberId, name: node.name, company, kind: "company", personId, ...orgIdOf(node) });
      } else {
        const kind: MemberKind = k === "company" || k === "person" ? k : (node.kind as MemberKind) === "company" ? "company" : "person";
        out.push({
          memberId: node.member.memberId,
          name: node.name,
          company,
          kind,
          ...(personId !== null ? { personId } : {}),
          // Only a company row (no person on it) names a company id; a person's own entry does not.
          ...(kind === "company" && personId === null ? orgIdOf(node) : {}),
        });
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(result);
  return out;
}

function describeChange(p: SignedProposal): string {
  const x = p.proposal;
  if (x.kind === "add_todo") {
    const who = x.memberName ? ` for ${x.about ? `${x.about} (${x.memberName})` : x.memberName}` : "";
    return clip(`Add a to-do${who}: ${x.title}${x.dueDate ? ` (due ${x.dueDate})` : ""}`, 600) as string;
  }
  if (x.kind === "complete_todo") {
    return clip(`Tick off the to-do "${x.title}"${x.memberName ? ` for ${x.memberName}` : ""}${x.outcome ? `, outcome: ${x.outcome}` : ""}`, 600) as string;
  }
  if (x.kind === "move_todo") {
    const to = x.toDate ? `to ${x.toDate}` : "to no date";
    return clip(`Move the to-do "${x.title}"${x.memberName ? ` for ${x.memberName}` : ""} from ${x.fromDate ?? "no date"} ${to}`, 600) as string;
  }
  if (x.kind === "drop_todo") return clip(`Drop the to-do "${x.title}"${x.memberName ? ` for ${x.memberName}` : ""}`, 600) as string;
  if (x.kind === "update_details") {
    const list = x.changes.map((c) => `${DETAIL_LABELS[c.field]}: ${c.from ?? "(empty)"} → ${c.to ?? "(empty)"}`).join("; ");
    return clip(`Update the details of ${x.targetName}: ${list}`, 600) as string;
  }
  if (x.kind === "apply_research") return clip(`Save research about ${x.person.name}`, 600) as string;
  const who = x.company ? `${x.memberName} (${x.company})` : x.memberKind === "company" ? `${x.memberName} (company)` : x.memberName;
  const via = x.about ? ` for ${x.about}` : "";
  if (x.kind === "set_next_action") {
    return clip(x.toAction ? `Set the next action for ${who}${via}: ${x.toAction}${x.toDate ? ` (due ${x.toDate})` : ""}` : `Clear the next action for ${who}${via}`, 600) as string;
  }
  if (x.kind === "set_role") return `Change the type of ${who}${via} from ${x.fromRole} to ${x.toRole}`;
  if (x.kind === "set_priority") return `Change the priority of ${who}${via} from ${x.fromPriority ?? "none"} to ${x.toPriority ?? "none"}`;
  if (x.kind === "set_group") return `Move ${who}${via} from ${x.fromGroup} to ${x.toGroup}`;
  return x.kind === "add_note"
    ? `Add a note to ${who}${via}: ${p.text ?? ""}`
    : `Move ${who} from ${x.fromStage} to ${x.toStage}`;
}

const TEXT_MAX = 160;
const LIST_ROWS = 40;
const CHASE_DUE_ROWS = 25;
const CHASE_STALE_ROWS = 15;

/** A row for the model: null and empty fields omitted, free text clipped, ids kept. */
function slim(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(slim);
  if (typeof value === "string") return clip(value, TEXT_MAX);
  if (!isObj(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === null || v === undefined || v === "") continue;
    out[k] = slim(v);
  }
  return out;
}

/**
 * The groups a pipeline answer covers: all three for `group: all`, the one named, or the groups
 * switched on for Ask. Undefined on a CRM without groups, where nothing is filtered.
 */
function askGroups(ctx: ToolContext, a: Record<string, string | number>): ContactGroup[] | undefined {
  if (!ctx.switches) return undefined;
  if (a.group === "all") return [...GROUPS];
  if (typeof a.group === "string") return [a.group as ContactGroup];
  return groupsOn(ctx.switches, "ask");
}
/** `{ leftOut }` for a result, only when something was left out. Asked for by name, nothing is left out. */
function leftOutField(a: Record<string, string | number>, leftOut: { group: ContactGroup; count: number }[] | undefined): { leftOut?: unknown } {
  return a.group === undefined && leftOut && leftOut.length > 0 ? { leftOut } : {};
}

/** List rows for the model: an owner that is null is said outright, not left out. */
function withOwner(rows: unknown[]): unknown[] {
  return rows.map((r) => (isObj(r) && !r.owner ? { ...r, owner: "unassigned" } : r));
}

/**
 * The connector's get_contact, made to fit one result, which has no argument to narrow it with: the
 * oldest timeline entries are left out first. Should the rest alone leave no room for the newest
 * entry (long notes beside many people), the notes are shortened too.
 */
function fitContact(contact: ContactDetail): unknown {
  const withNewest = (c: ContactDetail, n: number) =>
    n < contact.timeline.length
      ? { ...c, timeline: c.timeline.slice(0, n), timelineTruncated: true, timelineLeftOut: c.timelineTotal - n }
      : c;
  const fits = (c: ContactDetail, n: number) => JSON.stringify(withNewest(c, n)).length <= MAX_RESULT_CHARS;
  let base = contact;
  if (!fits(base, Math.min(1, base.timeline.length))) {
    const short = (text: string | null) => clip(text, SHORT_NOTES);
    base = {
      ...base,
      notes: short(base.notes),
      person: base.person && { ...base.person, notes: short(base.person.notes) },
      org: base.org && { ...base.org, notes: short(base.org.notes) },
    };
  }
  let n = base.timeline.length;
  while (n > 0 && !fits(base, n)) n -= 1;
  return withNewest(base, n);
}

async function dispatch(ctx: ToolContext, name: string, a: Record<string, string | number>): Promise<ToolOutcome> {
  const { db, today } = ctx;
  const bind = { customer: ctx.customerId, estate: ctx.estate };
  // Statement timeout for this lookup: what is left of the request minus 3 seconds, at least 1 second.
  const timed = ctx.remainingMs ? { timeoutMs: Math.max(1000, ctx.remainingMs() - 3000) } : undefined;
  // Every query below is given these, so none can show a connector the Gmail job's text.
  const opts = ctx.connector ? { ...timed, hideGmail: true } : timed;
  const read = (result: unknown): ToolOutcome => ({ result, refs: extractRefs(result) });
  const target: Target = {
    ...(typeof a.member_id === "string" ? { memberId: a.member_id } : {}),
    ...(typeof a.person_id === "string" ? { personId: a.person_id } : {}),
  };
  switch (name) {
    case "find_contacts":
      return read(slim(await findContacts(db, a.query as string, opts)));
    case "get_contact": {
      const r = await getContact(db, a.member_id as string, today, opts);
      if (!r) return read({ error: "No such contact." });
      if (!ctx.connector) return read(r);
      if (!ctx.todos) return read(fitContact(r));
      const { open } = await listTodos(db, ctx.todos.viewer, today, { memberId: r.memberId, ...opts });
      const openTodos = slim(open.slice(0, OPEN_ROWS).map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate, due: t.due })));
      const rest = open.length - OPEN_ROWS;
      return read(fitContact({ ...r, openTodos, ...(rest > 0 ? { openTodosNotShown: rest } : {}) } as ContactDetail));
    }
    case "get_person": {
      const r = await getPerson(db, a.person_id as string, opts);
      return read(r ?? { error: "No such person." });
    }
    case "list_pipeline": {
      if (a.quiet_days !== undefined && ((a.quiet_days as number) < 1 || (a.quiet_days as number) > 3650)) {
        return fail("quiet_days must be between 1 and 3650.");
      }
      if (a.no_todo === "yes" && !ctx.todos) return fail("This CRM has no to-dos.");
      const r = await listPipeline(
        db,
        {
          ...(a.stage !== undefined ? { stage: a.stage as string } : {}),
          ...(a.role !== undefined ? { role: a.role as string } : {}),
          ...(a.owner !== undefined ? { owner: a.owner as string } : {}),
          ...(a.due !== undefined ? { due: a.due as "overdue" } : {}),
          ...(a.priority !== undefined ? { priority: a.priority as "high" } : {}),
          ...(a.quiet_days !== undefined ? { quietDays: a.quiet_days as number } : {}),
          ...(a.no_todo === "yes" ? { noTodo: true } : {}),
          ...(askGroups(ctx, a) ? { groups: askGroups(ctx, a) } : {}),
        },
        today,
        opts,
      );
      const rows = slim(withOwner(r.rows.slice(0, LIST_ROWS)));
      return read({
        rows,
        total: r.total,
        ...leftOutField(a, r.leftOut),
        ...(r.total > LIST_ROWS ? { note: `Showing the first ${LIST_ROWS} of ${r.total}; ${r.total - LIST_ROWS} not shown.` } : {}),
      });
    }
    case "pipeline_summary": {
      const groups = askGroups(ctx, a);
      const s = await pipelineSummary(db, today, groups ? { ...opts, groups } : opts);
      const { leftOut, ...rest } = s;
      return read({ ...rest, ...leftOutField(a, leftOut) });
    }
    case "chase_list": {
      const groups = askGroups(ctx, a);
      const r = await chaseList(db, { ...(a.owner !== undefined ? { owner: a.owner as string } : {}), ...(groups ? { groups } : {}) }, today, opts);
      const due = r.due.slice(0, CHASE_DUE_ROWS);
      const stale = r.stale.slice(0, CHASE_STALE_ROWS);
      const hidden = r.dueTotal - due.length + (r.staleTotal - stale.length);
      return read({
        due: slim(withOwner(due)),
        stale: slim(withOwner(stale)),
        dueTotal: r.dueTotal,
        staleTotal: r.staleTotal,
        ...leftOutField(a, r.leftOut),
        ...(hidden > 0
          ? {
              note: `Showing the ${due.length} most urgent due and ${stale.length} longest-quiet of ${r.dueTotal} due and ${r.staleTotal} quiet; ${hidden} not shown.`,
            }
          : {}),
      });
    }
    case "search_notes": {
      const r = await searchNotes(db, a.text as string, opts);
      return read({
        hits: slim(r.hits),
        total: r.total,
        ...(r.total > r.hits.length
          ? { note: `Showing the ${r.hits.length} newest of ${r.total} matches; ${r.total - r.hits.length} not shown. Search for something narrower to see others.` }
          : {}),
      });
    }
    case "recent_activity":
      return read(slim(await recentActivity(db, a.days as number, today, opts)));
    case "propose_note":
    case "propose_stage": {
      const r =
        name === "propose_note"
          ? await proposeNote(db, bind, target, a.text as string, ctx.nowMs)
          : await proposeStage(db, bind, target, a.stage as string, ctx.nowMs);
      if (!r.ok) return fail(r.reason);
      return {
        result: { status: "shown to the user for confirmation; not done yet", change: describeChange(r.signed) },
        refs: [],
        proposal: r.signed,
      };
    }
    case "propose_update": {
      const input: DetailInput = {};
      for (const f of DETAIL_FIELDS) if (typeof a[f] === "string") input[f] = a[f] as string;
      // One id only, the most specific: the person, then the company, then the member.
      const only: Target & { orgId?: string } =
        typeof a.person_id === "string"
          ? { personId: a.person_id }
          : typeof a.org_id === "string"
            ? { orgId: a.org_id }
            : typeof a.member_id === "string"
              ? { memberId: a.member_id }
              : {};
      const r = await proposeDetails(db, bind, only, input, {
        nowMs: ctx.nowMs,
        defaultRole: ctx.defaultRole,
        newCompany: a.new_company === "yes",
      });
      if (!r.ok) return fail(r.reason);
      return {
        result: { status: "shown to the user for confirmation; not done yet", change: describeChange(r.signed) },
        refs: [],
        proposal: r.signed,
      };
    }
    case "propose_research": {
      const r = await readSubject(db, target);
      if (!r.ok) return fail(r.reason === "company" ? "Research works on a person. Open a person's profile." : "No such contact.");
      return {
        result: { offered: true, status: "the user sees a Run research button; nothing has been searched" },
        refs: [],
        research: { personId: r.person.id, name: r.person.name, company: r.company?.name ?? null },
      };
    }
    default:
      return fail("Unknown tool.");
  }
}

const TODO_ROWS = 50;
const ADDED_ROWS = 25; // as many as the left pane can highlight
// For the connector only: ticked-off to-dos in list_todos, open ones in get_contact, and how far
// notes are cut when a contact would not fit otherwise.
const DONE_ROWS = 20;
const OPEN_ROWS = 20;
const SHORT_NOTES = 2000;

/** To-do rows for the model, `total` of them in all: added until the next would pass the budget, so the result always fits the loop's limit. */
function todoRows(rows: Record<string, unknown>[], total: number, budget = TODO_BUDGET): Record<string, unknown> {
  const shown: unknown[] = [];
  let size = 0;
  for (const r of rows) {
    const row = slim(r);
    const chars = JSON.stringify(row).length + 1;
    if (size + chars > budget) break;
    size += chars;
    shown.push(row);
  }
  return {
    todos: shown,
    total,
    ...(total > shown.length ? { note: `Showing the first ${shown.length} of ${total}; ${total - shown.length} not shown.` } : {}),
  };
}

/** A contact as the model reads it. A person filed under a company is named by the person, with the company beside. */
function contactRow(c: TodoContact): Record<string, unknown> {
  const filed = c.aboutPersonId !== null && c.aboutName !== null;
  return {
    memberId: c.memberId,
    memberKind: c.memberKind,
    name: filed ? c.aboutName : c.name,
    company: filed ? c.name : c.company,
    personId: filed ? c.aboutPersonId : c.personId,
    ...(c.memberKind === "company" && !filed && c.orgId ? { orgId: c.orgId } : {}),
    stage: c.stageLabel,
    priority: c.priority,
    lastContact: c.lastAction ? `${c.lastAction.kind} ${c.lastAction.at.slice(0, 10)}` : "never",
  };
}

const nudgeRow = (n: Nudge): Record<string, unknown> => ({ ...contactRow(n.contact), reason: n.kind, quietDays: n.quietDays });

/** The seven to-do tools. They read the viewer's to-dos or prepare a signed proposal; nothing is written. */
async function todoTool(ctx: ToolContext, viewer: Viewer, name: string, a: Record<string, string | number>): Promise<ToolOutcome> {
  const { db, today } = ctx;
  const bind = { customer: ctx.customerId, estate: ctx.estate };
  const opts = ctx.remainingMs ? { timeoutMs: Math.max(1000, ctx.remainingMs() - 3000) } : undefined;
  const read = (result: unknown): ToolOutcome => ({ result, refs: extractRefs(result) });
  const target: Target = {
    ...(typeof a.member_id === "string" ? { memberId: a.member_id } : {}),
    ...(typeof a.person_id === "string" ? { personId: a.person_id } : {}),
  };
  const hasTarget = target.memberId !== undefined || target.personId !== undefined;
  const text = (key: string): string | null => (typeof a[key] === "string" && (a[key] as string).trim() !== "" ? (a[key] as string).trim() : null);
  const proposed = (r: Awaited<ReturnType<typeof proposeAddTodo>>): ToolOutcome => {
    if (!r.ok) return fail(r.reason);
    return {
      result: { status: "shown to the user for confirmation; not done yet", change: describeChange(r.signed) },
      refs: [],
      proposal: r.signed,
    };
  };
  switch (name) {
    case "list_todos": {
      let memberId: string | undefined;
      let aboutOnly: string | undefined;
      if (hasTarget) {
        const found = await resolve(db, target);
        if (!found.ok) return fail(found.reason);
        memberId = found.member.memberId;
        if (found.member.about !== null && typeof target.personId === "string") aboutOnly = target.personId;
      }
      const { open, done } = await listTodos(db, viewer, today, { ...(memberId ? { memberId } : {}), ...opts });
      const rows = open.filter(
        (t) => (a.due === undefined || t.due === a.due) && (aboutOnly === undefined || t.contact?.aboutPersonId === aboutOnly),
      );
      // Overdue first, then today: the ones the user needs when the list is cut. Stable within a bucket.
      const rank = (d: string) => (d === "overdue" ? 0 : d === "today" ? 1 : 2);
      const ordered = rows.map((t, i) => ({ t, i })).sort((x, y) => rank(x.t.due) - rank(y.t.due) || x.i - y.i).map((x) => x.t);
      const list = ordered.slice(0, TODO_ROWS).map((t) => ({
        id: t.id,
        title: t.title,
        dueDate: t.dueDate,
        due: t.due,
        ...(t.movedCount > 0 ? { movedCount: t.movedCount } : {}),
        ...(t.contact ? contactRow(t.contact) : {}),
      }));
      if (!ctx.connector) return read(todoRows(list, rows.length));
      // The day each was ticked off, on the user's own clock.
      const dayOf = (at: string) => new Date(Date.parse(at) + (ctx.offsetMinutes ?? 0) * 60_000).toISOString().slice(0, 10);
      const recentlyDone = slim(
        done
          .filter((t) => aboutOnly === undefined || t.contact?.aboutPersonId === aboutOnly)
          .slice(0, DONE_ROWS)
          .map((t) => ({ id: t.id, title: t.title, ...(t.closedAt ? { doneOn: dayOf(t.closedAt) } : {}) })),
      );
      // The ticked-off ones come out of the same budget, so together they still fit one result.
      return read({ ...todoRows(list, rows.length, TODO_BUDGET - JSON.stringify(recentlyDone).length), recentlyDone });
    }
    case "list_added_todos": {
      const from = text("from_date");
      const to = text("to_date");
      if ((from !== null && !validDay(from)) || (to !== null && !validDay(to))) return fail("That date is not a real day.");
      if (from !== null && to !== null && to < from) return fail("to_date is before from_date.");
      let memberId: string | undefined;
      let aboutPersonId: string | undefined;
      if (hasTarget) {
        const found = await resolve(db, target);
        if (!found.ok) return fail(found.reason);
        memberId = found.member.memberId;
        if (found.member.about !== null && typeof target.personId === "string") aboutPersonId = target.personId;
      }
      const { rows, total } = await listAddedTodos(db, viewer, today, {
        ...(from !== null ? { from } : {}),
        ...(to !== null ? { to } : {}),
        ...(typeof a.status === "string" ? { status: a.status as TodoStatus } : {}),
        ...(ctx.offsetMinutes !== undefined ? { offsetMinutes: ctx.offsetMinutes } : {}),
        ...(memberId ? { memberId } : {}),
        ...(aboutPersonId ? { aboutPersonId } : {}),
        limit: ADDED_ROWS,
        ...opts,
      });
      const list = rows.map(({ todo: t, addedOn }) => ({
        id: t.id,
        title: t.title,
        added: addedOn,
        status: t.status,
        dueDate: t.dueDate,
        ...(t.contact ? contactRow(t.contact) : {}),
      }));
      return read(todoRows(list, total));
    }
    case "list_nudges": {
      // Only the groups switched on for nudges; below schema version 3 there are no groups.
      const switches = ctx.switches ?? ((await groupsReady(db)) ? await readSwitches(db) : undefined);
      const groups = switches ? groupsOn(switches, "nudges") : undefined;
      const r = await listNudges(db, viewer, today, groups ? { ...opts, groups } : opts);
      return read({
        noNextStep: slim(r.noNextStep.map(nudgeRow)),
        quiet: slim(r.quiet.map(nudgeRow)),
        noNextStepTotal: r.noNextStepTotal,
        quietTotal: r.quietTotal,
      });
    }
    case "propose_todo":
      return proposed(await proposeAddTodo(db, bind, hasTarget ? target : undefined, a.title as string, text("due_date"), ctx.nowMs));
    case "propose_complete_todo":
      return proposed(await proposeCompleteTodo(db, bind, viewer, a.todo_id as string, text("outcome"), ctx.nowMs));
    case "propose_move_todo":
      return proposed(await proposeMoveTodo(db, bind, viewer, a.todo_id as string, text("due_date"), ctx.nowMs));
    case "propose_drop_todo":
      return proposed(await proposeDropTodo(db, bind, viewer, a.todo_id as string, ctx.nowMs));
    default:
      return fail("Unknown tool.");
  }
}

const GRANOLA_REFUSED = "The Granola key was refused.";
const GRANOLA_DOWN = "Granola could not be reached.";
const NO_MEETING = "No such meeting.";
const MAX_KEYWORDS = 5;
const MAX_KEYWORD_CHARS = 100;
// Ten meetings of three passages always fit the loop's cap on one result.
const PASSAGES_PER_MEETING = 3;

/**
 * The three meeting tools. They read the person's own Granola and nothing else: no CRM query, no
 * contact refs, never a proposal. Every failure is a plain sentence the model can relay.
 */
async function meetingTool(ctx: ToolContext, granola: GranolaAccess, name: string, a: Record<string, string | number>): Promise<ToolOutcome> {
  // A Granola that did not answer once is not waited on again in this request: the time is the CRM's.
  if (granola.down) return fail(GRANOLA_DOWN);
  // Eight seconds, or what is left of the request less three; with none left the client asks nothing.
  const opts = { timeoutMs: Math.min(GRANOLA_TIMEOUT_MS, (ctx.remainingMs ? ctx.remainingMs() : Infinity) - 3000) };
  const given = (key: string): string | undefined => {
    const v = a[key];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
  };
  const keywords = (given("keywords") ?? "")
    .split(",")
    .map((k) => k.trim().slice(0, MAX_KEYWORD_CHARS))
    .filter((k) => k !== "")
    .slice(0, MAX_KEYWORDS);
  const participant = given("participant");
  const fromDate = given("from_date");
  const toDate = given("to_date");
  const filters = {
    ...(participant !== undefined ? { participant } : {}),
    ...(fromDate !== undefined ? { fromDate } : {}),
    ...(toDate !== undefined ? { toDate } : {}),
  };
  /** `one`: the call named a single meeting, so "not found" is about that meeting. */
  const refused = (failure: GranolaFailure, one: boolean): ToolOutcome => {
    if (failure === "busy") {
      granola.down = true;
      return fail(GRANOLA_DOWN);
    }
    if (failure === "not_found") return fail(one ? NO_MEETING : GRANOLA_REFUSED);
    try {
      granola.onStatus?.(failure);
    } catch {
      // Recording the refusal is a courtesy to the person's page; it must not cost the answer.
    }
    return fail(GRANOLA_REFUSED);
  };
  const done = (result: Record<string, unknown>): ToolOutcome => ({ result: { source: "Granola", ...result }, refs: [] });

  switch (name) {
    case "search_meetings": {
      const r = await searchGranolaNotes(granola.key, { ...(keywords.length > 0 ? { keywords } : {}), ...filters }, opts);
      if (!r.ok) return refused(r.failure, false);
      return done({ meetings: r.meetings.map((m) => ({ meeting_id: m.id, title: m.title, date: m.date })) });
    }
    case "get_meeting": {
      const r = await getGranolaNote(granola.key, a.meeting_id as string, opts);
      if (!r.ok) return refused(r.failure, true);
      const n = r.note;
      return done({
        meeting: {
          title: n.title,
          date: n.date,
          attendees: n.attendees.map((p) => ({ name: p.name, email: p.email })),
          ...(n.moreAttendees > 0 ? { attendees_not_shown: n.moreAttendees } : {}),
          summary: n.summary,
          link: n.url,
        },
      });
    }
    case "search_meeting_transcripts": {
      if (keywords.length === 0) return fail("keywords must not be empty.");
      const meetingId = given("meeting_id");
      const r = await searchGranolaTranscripts(
        granola.key,
        { keywords, ...(meetingId !== undefined ? { noteIds: [meetingId] } : {}), ...filters },
        opts,
      );
      if (!r.ok) return refused(r.failure, meetingId !== undefined);
      return done({
        meetings: r.meetings.map((m) => ({
          meeting_id: m.id,
          title: m.title,
          date: m.date,
          passages: m.passages.slice(0, PASSAGES_PER_MEETING).map((p) => ({ text: p.text, start_time: p.start_time })),
        })),
      });
    }
    default:
      return fail("Unknown tool.");
  }
}

/** Runs one tool. Never throws; a failure is returned as `{ error }` and never carries the thrown message. */
export async function runTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolOutcome> {
  // Without a key the meeting tools are not tools at all, whatever the model asks for.
  const granola = GRANOLA_NAMES.has(name) ? (ctx.granola?.key ? ctx.granola : null) : undefined;
  if (granola === null) return fail("Unknown tool.");
  // Likewise the to-do tools exist only when the CRM has the to-do table.
  if (TODO_NAMES.has(name) && !ctx.todos) return fail("Unknown tool.");
  // The email tools exist only for the Gmail owner with a link (the route decides; see gmail/owner.ts).
  // They check their own inputs, and never throw; a throw still comes back as a plain failure.
  if (GMAIL_NAMES.has(name)) {
    if (!ctx.gmail) return fail("Unknown tool.");
    const left = ctx.remainingMs ? ctx.remainingMs() : MAX_GMAIL_MS;
    try {
      return { result: await ctx.gmail.run(name, input, Math.min(MAX_GMAIL_MS, left)), refs: [] };
    } catch {
      return fail(GMAIL_FAILED);
    }
  }
  // The show tools exist only for the desktop layout (and the to-do one only with the to-do table).
  // Their inputs hold lists, so they are checked by their own code, not by validate below.
  if (SHOW_NAMES.has(name)) {
    if (!ctx.show || (name === "show_todos" && !ctx.todos)) return fail("Unknown tool.");
    try {
      return await runShowTool(ctx, name, input);
    } catch (err) {
      console.error("monsoon: ask tool failed", name, err instanceof Error ? err.name : "error");
      return fail(FAILED);
    }
  }
  // Likewise the bulk change: desktop layout only, checked by its own code (its input holds a list).
  if (name === "propose_bulk") {
    if (!ctx.show) return fail("Unknown tool.");
    try {
      return await runBulkTool(ctx, input);
    } catch (err) {
      console.error("monsoon: ask tool failed", name, err instanceof Error ? err.name : "error");
      return fail(FAILED);
    }
  }
  const v = validate(name, input);
  if (!v.ok) return fail(v.error);
  try {
    if (TODO_NAMES.has(name) && ctx.todos) return await todoTool(ctx, ctx.todos.viewer, name, v.args);
    return granola ? await meetingTool(ctx, granola, name, v.args) : await dispatch(ctx, name, v.args);
  } catch (err) {
    // Tool name, error name and a numeric code or status only: never the message or the arguments.
    const e = err as { code?: unknown; status?: unknown };
    // A number, or a five-character Postgres code such as 57014; any other string could carry text.
    const num = [e?.status, e?.code].find(
      (x) => typeof x === "number" || (typeof x === "string" && /^[0-9A-Z]{5}$/.test(x)),
    );
    console.error("monsoon: ask tool failed", name, err instanceof Error ? err.name : "error", ...(num !== undefined ? [num] : []));
    return fail(FAILED);
  }
}
