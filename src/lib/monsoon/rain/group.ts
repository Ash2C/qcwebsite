// Which of the page's rows belong together. Pure, with only types.ts imported: the browser uses it too.
import type { RainKind } from "./types";

type Row = { todoId: string; title: string; kind: RainKind; plan: string };

const MIN_GROUP = 3;
const WAITING = "waiting";

/** Lower-cased, with punctuation, digits and spaces collapsed to one space. */
const alike = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{M}]+/gu, " ").trim();

/**
 * Every "waiting" row is one group, whatever its count. The others group, three or more of one kind,
 * by their title; those left over group by their plan.
 */
export function groupRows(rows: Row[]): { key: string; todoIds: string[] }[] {
  const groups: { key: string; todoIds: string[] }[] = [];
  const waiting = rows.filter((r) => r.kind === WAITING).map((r) => r.todoId);
  if (waiting.length > 0) groups.push({ key: WAITING, todoIds: waiting });

  let left = rows.filter((r) => r.kind !== WAITING);
  for (const by of ["title", "plan"] as const) {
    const found = new Map<string, Row[]>();
    for (const r of left) {
      const words = alike(r[by]);
      if (words === "") continue;
      const key = `${r.kind}:${by}:${words}`;
      found.set(key, [...(found.get(key) ?? []), r]);
    }
    for (const [key, members] of found) {
      if (members.length < MIN_GROUP) continue;
      groups.push({ key, todoIds: members.map((r) => r.todoId) });
      left = left.filter((r) => !members.includes(r));
    }
  }
  return groups;
}
