"use client";

import { card } from "../styles";
import { KIND_LABELS, type Group } from "./arrange";
import { common, directable, fileKey, groupButtons, groupKey, groupMaterial, onPlan, shownIn, suggested } from "./controls";
import FileOrLink from "./FileOrLink";
import RainDirections from "./RainDirections";
import type { GroupMode, Material } from "./rainState";
import { muted } from "./rainStyles";
import RainTodo, { type Directing } from "./RainTodo";

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 text-neutral-500 transition-transform dark:text-neutral-400 ${open ? "rotate-90" : ""}`}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

// To Dos with essentially the same plan, directed together. Opened, each can be directed by itself.
export default function RainGroup({ group, d, open, onToggle }: { group: Group; d: Directing; open: boolean; onToggle(): void }) {
  const { rain } = d;
  const label = KIND_LABELS[group.kind];
  const isWaiting = group.kind === "waiting"; // one line while closed
  const rows = group.items.map((item) => item.row);
  // A member with a direction of its own is left alone, unless they all have one, as after the top box.
  const free = rows.filter(directable);
  const others = free.filter((row) => !(row.own && row.direction !== null));
  const mode: GroupMode = others.length > 0 ? true : "all";
  const members = mode === "all" ? free : others;
  const planned = members.filter((row) => row.plan !== null);
  const on = planned.length > 0 && planned.every(onPlan);
  const words = common(members.map((row) => row.direction));
  // What every row is set to; one row's plan or words are never shown as the group's.
  const anySet = rows.some((row) => row.direction !== null);
  const own = rows.every((row) => row.direction === null || row.direction === row.plan?.plan.trim());
  const text = common(rows.map((row) => row.direction)) ?? (own ? (common(rows.map((row) => row.plan?.plan ?? null)) ?? "Each its own plan") : "Different directions");
  const selected = rows.filter((row) => row.phase === "idle" && row.direction !== null).length;
  const busy = rows.filter((row) => row.phase === "queued" || row.phase === "working").length;
  const count = selected > 0 ? `${selected} selected` : busy > 0 ? `${busy} working` : null;
  const key = groupKey(group.key);

  const files = fileKey(key);
  const { carriers, without, material, shown: filesShown } = groupMaterial(group);
  const attach = (next: Material | null) => rain.attach((next === null || material !== null ? carriers : without).map((row) => row.todoId), next);
  // Shown as the group's only when all it is for have the same.
  const suggestions = without.map((row) => suggested(row, d.files));
  const suggestion = common(suggestions);
  const differ = new Set(suggestions.flatMap((file) => file?.id ?? [])).size > 1;
  const shown = shownIn(group, open);

  return (
    <section className={`${card} min-w-0`}>
      <h3>
        <button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-3 text-left active:bg-neutral-100 dark:active:bg-white/10">
          <span className="min-w-0 flex-1 text-[17px] font-semibold text-neutral-900 dark:text-white">{`${label} · ${rows.length}`}</span>
          {count ? <span className={`${muted} shrink-0`}>{count}</span> : null}
          <Chevron open={open} />
        </button>
      </h3>
      {groupButtons(group, open) ? (
        <div className="flex min-w-0 flex-col gap-2 px-3 pb-3">
          <p className={anySet ? "break-words text-[15px] font-medium text-neutral-900 dark:text-white" : `${muted} break-words`}>{text}</p>
          <RainDirections
            editor={d.editor}
            editorKey={key}
            name={label}
            plan={{ label: isWaiting ? "Use plan" : "Use plan for all", on, onUse: () => d.usePlans(key, planned, on, mode) }}
            current={words}
            onWords={(next) => rain.use(members.map((row) => row.todoId), next, mode)}
            onSkip={() => {
              d.editor.show(null);
              rain.skip(members.map((row) => row.todoId));
            }}
          />
          {filesShown ? (
            <FileOrLink name={label} material={material} prominent={without.some((row) => row.plan?.needsFile)} open={d.editor.open === files} onOpen={(next) => d.editor.show(next ? files : null)} onAttach={attach} files={d.files} suggestion={suggestion} differ={differ} />
          ) : null}
        </div>
      ) : null}
      {shown.length > 0 ? (
        <ul className="divide-y divide-black/5 border-t border-black/5 dark:divide-white/10 dark:border-white/10">
          {shown.map((item) => (
            <RainTodo key={item.row.todoId} item={item} d={d} groupText={text} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
