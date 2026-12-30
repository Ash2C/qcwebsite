// Where each To Do stands on the page: in a group, in its stretch of time, skipped, or gone. Pure.
import { groupRows } from "@/lib/monsoon/rain/group";
import type { RainKind } from "@/lib/monsoon/rain/types";
import type { Todo } from "../api";
import { bucketOf, formatDay, type TodoBucket } from "../todoDates";
import type { RainRow } from "./rainState";

/** A row with its to-do; null when the list no longer has it. */
export type Item = { row: RainRow; todo: Todo | null };
export type Group = { key: string; kind: RainKind; items: Item[] };
/** Which rows belong together, without the rows. */
export type Grouping = { key: string; todoIds: string[] }[];
export type Arranged = {
  grouping: Grouping;
  groups: Group[];
  sections: { bucket: TodoBucket; heading: string; items: Item[] }[];
  waiting: Group | null; // "Nothing to do yet"
  skipped: Item[];
  gone: RainRow[]; // left the run because they changed elsewhere
};

const SECTIONS: { bucket: TodoBucket; heading: string }[] = [
  { bucket: "overdue", heading: "Overdue" },
  { bucket: "today", heading: "Today" },
  { bucket: "week", heading: "This week" },
  { bucket: "undated", heading: "No date" },
  { bucket: "later", heading: "Later" },
];

export const KIND_LABELS: Record<RainKind, string> = {
  message: "Messages", change: "CRM changes", triage: "Triage", research: "Research", call: "Calls",
  waiting: "Nothing to do yet", user_only: "Only you can do it",
};

/** Who it is about, when that is known. */
export const whoOf = ({ todo }: Item): string | null => todo?.contact?.aboutName ?? todo?.contact?.name ?? null;
/** What a screen reader calls it. */
export const nameOf = (item: Item): string => [whoOf(item), item.row.title].filter(Boolean).join(", ");

const NO_DATE = "9999"; // after every date
const isHigh = (item: Item) => item.todo?.contact?.priority === "high";
const byDue = (a: Item, b: Item) =>
  (a.todo?.dueDate ?? NO_DATE).localeCompare(b.todo?.dueDate ?? NO_DATE) || Number(isHigh(b)) - Number(isHigh(a));

/** `held`: the grouping to keep, while the user types in a row that must not move; new rows then stand alone. */
export function arrange(rows: RainRow[], todos: Todo[], today: string, held: Grouping | null): Arranged {
  const byId = new Map(todos.map((t) => [t.id, t]));
  const items = rows.map((row) => ({ row, todo: byId.get(row.todoId) ?? null })).sort(byDue);
  const skipped = items.filter(({ row }) => row.phase === "skipped");
  const listed = items.filter(({ row }) => row.phase !== "skipped" && row.phase !== "to_send" && row.phase !== "closed");

  const planned = listed.flatMap(({ row }) => (row.plan ? [{ todoId: row.todoId, title: row.title, kind: row.plan.kind, plan: row.plan.plan }] : []));
  const grouping = held ?? groupRows(planned);
  const left = new Map(listed.map((item) => [item.row.todoId, item]));
  const groups: Group[] = [];
  for (const { key, todoIds } of grouping) {
    const members = todoIds.flatMap((id) => left.get(id) ?? []);
    const kind = members[0]?.row.plan?.kind;
    if (!kind) continue;
    for (const { row } of members) left.delete(row.todoId);
    groups.push({ key, kind, items: members });
  }
  const bucket = (item: Item) => bucketOf(item.todo?.dueDate ?? null, today);
  return {
    grouping,
    groups: groups.filter((g) => g.kind !== "waiting"),
    sections: SECTIONS.map((s) => ({ ...s, items: [...left.values()].filter((item) => bucket(item) === s.bucket) })).filter((s) => s.items.length > 0),
    waiting: groups.find((g) => g.kind === "waiting") ?? null,
    skipped,
    gone: rows.filter((row) => row.phase === "closed" && row.problem !== null),
  };
}

/** "35 days late", or the day when it is still to come. */
export function whenWords(due: string | null, today: string): { words: string; late: boolean } | null {
  if (!due || due === today) return null;
  if (due > today) return { words: formatDay(due), late: false };
  const days = Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000);
  return { words: `${days} ${days === 1 ? "day" : "days"} late`, late: true };
}
