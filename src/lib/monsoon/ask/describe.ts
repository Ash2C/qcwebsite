// A proposal in words, for the server and the browser: only type imports here.
import type { DetailField, Proposal } from "./proposal";

export function stageLabel(key: string): string {
  return key.replace(/_/g, " ");
}

/** A YYYY-MM-DD day as "5 Jan 2027". */
export function dayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "name, email and phone" */
function fieldList(fields: DetailField[]): string {
  const words = fields.map((f) => (f === "linkedin" ? "LinkedIn" : f));
  return [words.slice(0, -1).join(", "), words.at(-1)].filter(Boolean).join(" and ");
}

/** What a change does, in one line that starts with a verb. */
export function describeChange(p: Proposal): string {
  if (p.kind === "update_details") return `change ${fieldList(p.changes.map((c) => c.field))} of ${p.targetName}`;
  if (p.kind === "apply_research") return `save research about ${p.person.name}${p.addsToPipeline ? " and add them to the pipeline" : ""}`;
  if (p.kind === "add_todo") return `add the to-do "${p.title}"`;
  if (p.kind === "complete_todo") return `tick off the to-do "${p.title}"`;
  if (p.kind === "move_todo") return p.toDate ? `move the to-do "${p.title}" to ${dayLabel(p.toDate)}` : `remove the date of the to-do "${p.title}"`;
  if (p.kind === "drop_todo") return `drop the to-do "${p.title}"`;
  if (p.kind === "set_next_action") return p.toAction ? `set the next action for ${p.memberName}` : `clear the next action for ${p.memberName}`;
  if (p.kind === "set_role") return `change the type of ${p.memberName} from ${stageLabel(p.fromRole)} to ${stageLabel(p.toRole)}`;
  if (p.kind === "set_group") return `move ${p.memberName} from ${p.fromGroup} to ${p.toGroup}`;
  if (p.kind === "set_priority") return `change the priority of ${p.memberName} from ${p.fromPriority ?? "none"} to ${p.toPriority ?? "none"}`;
  return p.kind === "add_note"
    ? `add a note to ${p.memberName}`
    : `move ${p.memberName} from ${stageLabel(p.fromStage)} to ${stageLabel(p.toStage)}`;
}
