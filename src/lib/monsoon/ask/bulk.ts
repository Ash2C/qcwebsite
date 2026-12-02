// propose_bulk: the same change for several contacts at once (desktop layout). It reads and signs;
// nothing here writes. Each contact gets one ordinary signed proposal, exactly as the single tools
// build it, so the Confirm route verifies and applies every one by the rules it already has. The
// user sees them as one card with a tick box each. All the contacts are looked up in one query: the
// CRM can be on another continent from the server.
import { GROUPS, type ContactGroup } from "../group-names";
import { MAX_TODO_TITLE, validDay } from "../todos";
import { resolveMany, signFor, type Resolved } from "./actions";
import { PRIORITIES, type Binding, type Priority, type SignedProposal } from "./proposal";
import { readOnly, vocabulary } from "./queries";
import type { AnyToolDef } from "./show";
import { signAddTodo } from "./todo-actions";
import type { ToolContext, ToolOutcome } from "./tools";

export const MAX_BULK = 25;
/** One change prepared for several contacts: the card's title and one signed proposal per contact. */
export type BulkGroup = { title: string; proposals: SignedProposal[] };
type Skipped = { name?: string; memberId?: string; reason: string };

const DESCRIPTION =
  "Prepare the same change for several contacts at once, for the user to confirm on one card. Nothing changes until the user confirms. Use it only when the user asks in their current message to change several contacts. Give the member ids from earlier tool results and one change.";

function definition(withTodo: boolean): AnyToolDef {
  return {
    name: "propose_bulk",
    description: DESCRIPTION,
    input_schema: {
      type: "object",
      properties: {
        member_ids: { type: "array", minItems: 1, maxItems: MAX_BULK, description: "Member ids taken from earlier tool results, at most 25.", items: { type: "string" } },
        change: {
          type: "string",
          description: withTodo
            ? "What to change: stage, priority, role (the contact type), group (the contact group), or todo (add the same to-do for each)."
            : "What to change: stage, priority, role (the contact type), or group (the contact group).",
          enum: withTodo ? ["stage", "priority", "role", "group", "todo"] : ["stage", "priority", "role", "group"],
        },
        stage: { type: "string", description: "For change stage: the target stage key." },
        priority: { type: "string", description: "For change priority: the priority; none clears it.", enum: ["high", "medium", "low", "none"] },
        role: { type: "string", description: "For change role: the target role key." },
        group: { type: "string", description: "For change group: the target contact group.", enum: [...GROUPS] },
        ...(withTodo
          ? {
              title: { type: "string", description: "For change todo: what to do, 1 to 300 characters." },
              due_date: { type: "string", description: "For change todo: the due day, written YYYY-MM-DD. Leave it out for no date." },
            }
          : {}),
      },
      required: ["member_ids", "change"],
    },
  };
}

/** Offered only to the desktop layout. The second carries the to-do change, for a CRM with to-dos. */
export const BULK_TOOLS: AnyToolDef[] = [definition(false)];
export const BULK_TODO_TOOLS: AnyToolDef[] = [definition(true)];

const fail = (error: string): ToolOutcome => ({ result: { error }, refs: [] });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const count = (n: number) => `${n} ${n === 1 ? "contact" : "contacts"}`;
/** The name the user knows the contact by: the person when filed under a company. */
const nameOf = (m: Resolved) => m.about ?? m.memberName;

/** Runs propose_bulk. The caller has already checked that the request may use it. */
export async function runBulkTool(ctx: ToolContext, input: unknown): Promise<ToolOutcome> {
  if (!isObj(input)) return fail("Input must be an object.");
  if (!Array.isArray(input.member_ids)) return fail("member_ids must be a list.");
  if (input.member_ids.some((x) => typeof x !== "string" || x.trim() === "")) return fail("member_ids must be a list of ids.");
  const ids = [...new Set((input.member_ids as string[]).map((x) => x.trim().toLowerCase()))];
  if (ids.length === 0) return fail("member_ids must not be empty.");
  if (ids.length > MAX_BULK) return fail("At most 25 contacts.");

  const change = text(input.change);
  if (!["stage", "priority", "role", "group", "todo"].includes(change) || (change === "todo" && !ctx.todos)) return fail("Unknown change.");
  const stage = text(input.stage);
  const role = text(input.role);
  const priorityIn = text(input.priority);
  const groupIn = text(input.group);
  const title = text(input.title);
  const dueDate = text(input.due_date) === "" ? null : text(input.due_date);
  if (change === "stage" && stage === "") return fail("Give the stage.");
  if (change === "role" && role === "") return fail("Give the role.");
  if (change === "priority" && priorityIn !== "none" && !(PRIORITIES as readonly string[]).includes(priorityIn)) {
    return fail("priority must be one of: high, medium, low, none.");
  }
  if (change === "group") {
    // Groups exist from schema version 3; the route leaves the switches out of a CRM without them.
    if (!ctx.switches) return fail("This CRM needs an upgrade before groups can be changed.");
    if (!(GROUPS as readonly string[]).includes(groupIn)) return fail(`group must be one of: ${GROUPS.join(", ")}.`);
  }
  if (change === "todo") {
    if (title.length < 1) return fail("The to-do is empty.");
    if (title.length > MAX_TODO_TITLE) return fail(`The to-do is too long (limit ${MAX_TODO_TITLE} characters).`);
    if (dueDate !== null && !validDay(dueDate)) return fail("That date is not a real day.");
  }

  const timeoutMs = ctx.remainingMs ? Math.max(1000, ctx.remainingMs() - 3000) : undefined;
  const opts = timeoutMs === undefined ? undefined : { timeoutMs };
  const bind: Binding = { customer: ctx.customerId, estate: ctx.estate };

  let stageLabel = stage;
  let roleLabel = role;
  if (change === "stage" || change === "role") {
    const vocab = await vocabulary(ctx.db, opts);
    if (change === "stage") {
      const found = vocab.stages.find((s) => s.key === stage);
      if (!found) return fail(`Unknown stage. Stages are: ${vocab.stages.map((s) => s.key).join(", ")}.`);
      stageLabel = found.label;
    } else {
      const found = vocab.roles.find((r) => r.key === role);
      if (!found) return fail(`Unknown contact type. Types are: ${vocab.roles.map((r) => r.key).join(", ")}.`);
      roleLabel = found.label;
    }
  }
  const priority: Priority | null = priorityIn === "none" || priorityIn === "" ? null : (priorityIn as Priority);

  // One lookup for everyone.
  const members = await resolveMany(ctx.db, ids, opts);
  const groupOf = new Map<string, ContactGroup>();
  if (change === "group") {
    const found = [...members.values()].map((m) => m.memberId);
    if (found.length > 0) {
      await readOnly(
        ctx.db,
        async () => {
          const r = await ctx.db.query("SELECT id, contact_group FROM members WHERE id = ANY($1::uuid[])", [found]);
          for (const row of r.rows) groupOf.set(String(row.id).toLowerCase(), row.contact_group as ContactGroup);
        },
        opts,
      );
    }
  }
  const proposals: SignedProposal[] = [];
  const skipped: Skipped[] = [];
  for (const id of ids) {
    const m = members.get(id);
    if (!m) {
      skipped.push({ memberId: id, reason: "not in this CRM" });
      continue;
    }
    if (change === "stage") {
      if (m.stage === stage) skipped.push({ name: nameOf(m), reason: `already ${stageLabel}` });
      else proposals.push(signFor(m, bind, ctx.nowMs, { fromStage: m.stage, toStage: stage }));
    } else if (change === "role") {
      if (m.role === role) skipped.push({ name: nameOf(m), reason: `already ${roleLabel}` });
      else proposals.push(signFor(m, bind, ctx.nowMs, { fromRole: m.role, toRole: role }));
    } else if (change === "group") {
      const from = groupOf.get(m.memberId.toLowerCase());
      if (!from) skipped.push({ memberId: id, reason: "not in this CRM" });
      else if (from === groupIn) skipped.push({ name: nameOf(m), reason: `already in ${groupIn}` });
      else proposals.push(signFor(m, bind, ctx.nowMs, { fromGroup: from, toGroup: groupIn as ContactGroup }));
    } else if (change === "priority") {
      if (m.priority === priority) skipped.push({ name: nameOf(m), reason: priority ? `already ${priority} priority` : "has no priority set" });
      else proposals.push(signFor(m, bind, ctx.nowMs, { fromPriority: m.priority, toPriority: priority }));
    } else {
      proposals.push(signAddTodo(m, bind, title, dueDate, ctx.nowMs));
    }
  }
  if (proposals.length === 0) {
    const first = skipped[0];
    return fail(`None of those contacts can be changed: ${first.name ?? "the first"} is ${first.reason}.`);
  }

  const n = proposals.length;
  const cardTitle =
    change === "stage"
      ? `Move ${count(n)} to ${stageLabel}`
      : change === "role"
        ? `Set ${count(n)} to ${roleLabel}`
        : change === "group"
          ? `Move ${count(n)} to ${groupIn}`
        : change === "priority"
          ? priority
            ? `Set priority to ${priority} for ${count(n)}`
            : `Clear the priority of ${count(n)}`
          : `Add a to-do for ${count(n)}: ${title}`;
  return {
    result: {
      status: "shown to the user for confirmation; not done yet",
      change: cardTitle,
      ...(skipped.length ? { skipped } : {}),
    },
    refs: [],
    bulk: { title: cardTitle, proposals },
  };
}
