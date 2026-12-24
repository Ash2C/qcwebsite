// The show tools: on the desktop layout, Ask can put something in the left pane of the user's screen
// (a list of contacts, one contact's profile, the To do list). They read and write nothing in the CRM
// beyond looking the ids up: every name, company, stage and date sent to the screen comes from the
// database, and only the list title and the per-contact reasons are the model's words (cleaned and
// clipped here). A request that is not from the desktop layout is never offered them and cannot run them.
import { listTodos } from "../todos";
import { resolve, type Target } from "./actions";
import { membersByIds } from "./queries";
import type { Ref, ToolContext, ToolOutcome } from "./tools";

export const MAX_SHOWN = 25;
export const MAX_TITLE = 80;
export const MAX_REASON = 120;

export type TodoDue = "overdue" | "today" | "week" | "later" | "undated";
export type ShownContact = { ref: Ref; stage: string; lastActionAt: string | null; reason: string | null };
/**
 * What an answer put on the left. `note` says what was done ("Opened To do · Overdue on the left");
 * `label` names it for a view that is waiting to be shown ("To do · Overdue").
 */
export type View =
  | { kind: "contacts"; note: string; label: string; title: string; contacts: ShownContact[] }
  | { kind: "contact"; note: string; label: string; ref: Ref }
  | { kind: "todos"; note: string; label: string; bucket: TodoDue | null; todoIds: string[] };

/** A tool definition whose inputs may hold lists, which the other tools' hand validation does not know. */
export type AnyToolDef = {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required: string[] };
};

const DUE_HEADINGS: Record<TodoDue, string> = { overdue: "Overdue", today: "Today", week: "This week", later: "Later", undated: "No date" };

export const SHOW_TOOLS: AnyToolDef[] = [
  {
    name: "show_contacts",
    description:
      "Show a list of contacts in the left pane of the user's screen. Use it when the user asks who, which or how many people or companies, after you have looked them up. Give the member ids from earlier tool results in the order to show, a short title for the list, and for each contact a one-line reason it is on the list.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "A short title for the list, at most 80 characters." },
        contacts: {
          type: "array",
          minItems: 1,
          maxItems: MAX_SHOWN,
          description: "The contacts to show, in order, at most 25.",
          items: {
            type: "object",
            properties: {
              member_id: { type: "string", description: "A member id taken from an earlier tool result." },
              reason: { type: "string", description: "One line on why this contact is on the list, at most 120 characters." },
            },
            required: ["member_id"],
          },
        },
      },
      required: ["title", "contacts"],
    },
  },
  {
    name: "show_contact",
    description: "Open one contact's profile in the left pane. Use it when the user asks to see or open one contact.",
    input_schema: {
      type: "object",
      properties: {
        member_id: { type: "string", description: "A member id taken from an earlier tool result." },
        person_id: { type: "string", description: "A person id taken from an earlier tool result." },
      },
      required: [],
    },
  },
];

export const SHOW_TODO_TOOLS: AnyToolDef[] = [
  {
    name: "show_todos",
    description:
      "Show the To do list in the left pane, optionally one due bucket, with the given to-dos highlighted. Use it when the user asks what they have to do or which to-dos match something.",
    input_schema: {
      type: "object",
      properties: {
        due: { type: "string", description: "A due bucket.", enum: Object.keys(DUE_HEADINGS) },
        todo_ids: { type: "array", maxItems: MAX_SHOWN, description: "Ids of to-dos to highlight, from a list_todos or list_added_todos result, at most 25. Only open ones can be shown.", items: { type: "string" } },
      },
      required: [],
    },
  },
];

export const SHOW_NAMES = new Set([...SHOW_TOOLS, ...SHOW_TODO_TOOLS].map((t) => t.name));

/** One line of plain text: control characters and every kind of line break become a space; clipped. */
export function cleanText(text: unknown, max: number): string {
  if (typeof text !== "string") return "";
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, max);
}

const fail = (error: string): ToolOutcome => ({ result: { error }, refs: [] });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plural = (n: number) => `${n} ${n === 1 ? "contact" : "contacts"}`;

async function showContacts(ctx: ToolContext, input: Record<string, unknown>, timeoutMs: number | undefined): Promise<ToolOutcome> {
  const title = cleanText(input.title, MAX_TITLE);
  if (title === "") return fail("title must not be empty.");
  if (!Array.isArray(input.contacts)) return fail("contacts must be a list.");
  if (input.contacts.length === 0) return fail("contacts must not be empty.");
  // Each contact once, the first mention kept.
  const reasons = new Map<string, string | null>();
  for (const item of input.contacts) {
    if (!isObj(item) || typeof item.member_id !== "string" || item.member_id.trim() === "") return fail("Each contact needs a member_id.");
    const id = item.member_id.trim();
    if (!reasons.has(id)) reasons.set(id, cleanText(item.reason, MAX_REASON) || null);
  }
  if (reasons.size > MAX_SHOWN) return fail("At most 25 contacts.");
  const ids = [...reasons.keys()];
  const rows = await membersByIds(ctx.db, ids, ctx.today, timeoutMs === undefined ? undefined : { timeoutMs });
  if (rows.length === 0) return fail("None of those contacts are in this CRM.");
  const found = new Set(rows.map((r) => r.memberId));
  const notFound = ids.filter((id) => !found.has(id));
  const contacts: ShownContact[] = rows.map((r) => ({
    ref: { memberId: r.memberId, name: r.name, company: r.company, kind: r.memberKind },
    stage: r.stage,
    lastActionAt: r.lastActionAt,
    reason: reasons.get(r.memberId) ?? null,
  }));
  return {
    result: { status: "shown on the left", shown: contacts.length, ...(notFound.length ? { notFound } : {}) },
    refs: contacts.map((c) => c.ref),
    view: {
      kind: "contacts",
      note: `Showed ${plural(contacts.length)} in Contacts on the left`,
      label: `${plural(contacts.length)} · ${title}`,
      title,
      contacts,
    },
  };
}

async function showContact(ctx: ToolContext, input: Record<string, unknown>): Promise<ToolOutcome> {
  const memberId = typeof input.member_id === "string" && input.member_id.trim() !== "" ? input.member_id.trim() : undefined;
  const personId = typeof input.person_id === "string" && input.person_id.trim() !== "" ? input.person_id.trim() : undefined;
  if (memberId === undefined && personId === undefined) return fail("Give a member_id or a person_id.");
  // One id decides who is opened. A member id wins; a person id beside it is not checked against it,
  // so it is not used: the note and the profile that opens must be the same contact.
  const target: Target = memberId !== undefined ? { memberId } : { personId };
  const found = await resolve(ctx.db, target);
  if (!found.ok) return fail(found.reason);
  const m = found.member;
  // A person filed under their company: the company's entry, labelled with the person.
  const ref: Ref =
    m.about !== null && target.personId !== undefined
      ? { memberId: m.memberId, name: m.about, company: m.memberName, kind: "company", personId: target.personId }
      : {
          memberId: m.memberId,
          name: m.memberName,
          company: m.company,
          kind: m.memberKind,
          ...(m.memberKind === "person" && target.personId !== undefined ? { personId: target.personId } : {}),
        };
  return {
    result: { status: "opened on the left", name: ref.name },
    refs: [ref],
    view: { kind: "contact", note: `Opened ${ref.name} on the left`, label: ref.name, ref },
  };
}

async function showTodos(ctx: ToolContext, input: Record<string, unknown>, timeoutMs: number | undefined): Promise<ToolOutcome> {
  if (!ctx.todos) return fail("Unknown tool.");
  let bucket: TodoDue | null = null;
  if (input.due !== undefined && input.due !== null) {
    if (typeof input.due !== "string" || !(input.due in DUE_HEADINGS)) return fail(`due must be one of: ${Object.keys(DUE_HEADINGS).join(", ")}.`);
    bucket = input.due as TodoDue;
  }
  let asked: string[] = [];
  if (input.todo_ids !== undefined && input.todo_ids !== null) {
    if (!Array.isArray(input.todo_ids) || input.todo_ids.some((x) => typeof x !== "string")) return fail("todo_ids must be a list of ids.");
    asked = [...new Set(input.todo_ids as string[])];
    if (asked.length > MAX_SHOWN) return fail("At most 25 to-dos.");
  }
  let todoIds: string[] = [];
  if (asked.length > 0) {
    const { open } = await listTodos(ctx.db, ctx.todos.viewer, ctx.today, timeoutMs === undefined ? undefined : { timeoutMs });
    const mine = new Set(open.map((t) => t.id));
    todoIds = asked.filter((id) => mine.has(id));
  }
  const notFound = asked.filter((id) => !todoIds.includes(id));
  const label = bucket ? `To do · ${DUE_HEADINGS[bucket]}` : "To do";
  return {
    result: { status: "shown on the left", highlighted: todoIds.length, ...(notFound.length ? { notFound } : {}) },
    refs: [],
    view: { kind: "todos", note: `Opened ${label} on the left`, label, bucket, todoIds },
  };
}

/** Runs one show tool. The caller has already checked that the request may use it. */
export async function runShowTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolOutcome> {
  if (!isObj(input)) return fail("Input must be an object.");
  // Statement timeout for the lookup: what is left of the request minus 3 seconds, at least 1 second.
  const timeoutMs = ctx.remainingMs ? Math.max(1000, ctx.remainingMs() - 3000) : undefined;
  if (name === "show_contacts") return showContacts(ctx, input, timeoutMs);
  if (name === "show_contact") return showContact(ctx, input);
  if (name === "show_todos") return showTodos(ctx, input, timeoutMs);
  return fail("Unknown tool.");
}
