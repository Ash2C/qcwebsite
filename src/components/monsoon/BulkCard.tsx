"use client";

import type { BulkGroup } from "@/lib/monsoon/ask/bulk";
import type { SignedProposal } from "@/lib/monsoon/ask/proposal";
import { shortDay } from "./ContactsPanel";
import { stageLabel } from "./labels";
import { card as cardClass, primaryButton, secondaryButton } from "./styles";

/** One contact on the card: its signed change, whether it is ticked, and what came of it once sent. */
export type BulkItem = { signed: SignedProposal; checked: boolean; result?: { status: string; message: string } };
/**
 * One change prepared for several contacts, shown as a single card. `open` until Confirm or Cancel;
 * `failed` when the change has expired. A request that could not be sent leaves it `open` with a message.
 */
export type AskBulk = {
  id: string;
  title: string;
  items: BulkItem[];
  state: "open" | "working" | "done" | "cancelled" | "failed";
  message?: string;
};

/** The card as it first appears: every contact ticked. */
export function bulkFromGroup(id: string, group: BulkGroup): AskBulk {
  return { id, title: group.title, items: group.proposals.map((signed) => ({ signed, checked: true })), state: "open" };
}

/** The outcome statuses that mean the change was written. */
export function isSaved(status: string): boolean {
  return status === "moved" || status === "set" || status === "added";
}

const words = (v: string | null) => (v ? stageLabel(v) : "No priority");

/** Who the row is about and what changes, as plain text. */
function describe(item: BulkItem): { name: string; beside: string | null; change: string | null } {
  const p = item.signed.proposal;
  if (p.kind === "move_stage" || p.kind === "set_role" || p.kind === "set_priority" || p.kind === "set_group") {
    const change =
      p.kind === "move_stage"
        ? `${stageLabel(p.fromStage)} → ${stageLabel(p.toStage)}`
        : p.kind === "set_role"
          ? `${stageLabel(p.fromRole)} → ${stageLabel(p.toRole)}`
          : p.kind === "set_group"
            ? `${p.fromGroup} → ${p.toGroup}`
            : `${words(p.fromPriority)} → ${words(p.toPriority)}`;
    return { name: p.about ?? p.memberName, beside: p.about ? p.memberName : p.company, change };
  }
  if (p.kind === "add_todo") {
    return {
      name: p.about ?? p.memberName ?? "No contact",
      beside: p.about ? p.memberName : p.company,
      change: p.dueDate ? shortDay(p.dueDate) : "No date",
    };
  }
  return { name: "Contact", beside: null, change: null };
}

/**
 * The card for a change to several contacts: every contact with a tick box, one Confirm for the
 * ticked ones. Nothing is saved until Confirm; afterwards each row says what happened to it.
 */
export default function BulkCard({
  bulk,
  onToggle,
  onConfirm,
  onCancel,
  blocked = false,
}: {
  bulk: AskBulk;
  onToggle(index: number): void;
  onConfirm(): void;
  onCancel(): void;
  /** Another write is in flight elsewhere: Confirm waits for it (one write at a time). */
  blocked?: boolean;
}) {
  const live = bulk.state === "open" || bulk.state === "working";
  const working = bulk.state === "working";
  const ticked = bulk.items.filter((i) => i.checked).length;
  const sent = bulk.items.filter((i) => i.result).length;
  const saved = bulk.items.filter((i) => i.result && isSaved(i.result.status)).length;
  const muted = "break-words text-[14px] text-neutral-500 dark:text-neutral-400";

  return (
    <div className={`${cardClass} flex min-w-0 flex-col gap-3 p-4`}>
      <p className="break-words text-[17px] font-semibold leading-snug">{bulk.title}</p>
      <ul className="flex flex-col divide-y divide-black/5 dark:divide-white/10">
        {bulk.items.map((item, i) => {
          const d = describe(item);
          const id = `${bulk.id}-${i}`;
          return (
            <li key={id} className="flex items-start gap-3 py-2">
              {live ? (
                <input
                  id={id}
                  type="checkbox"
                  checked={item.checked}
                  disabled={working}
                  onChange={() => onToggle(i)}
                  className="mt-1 h-5 w-5 shrink-0 accent-ms-blue dark:accent-ms-marigold"
                />
              ) : null}
              <div className="flex min-w-0 flex-1 flex-col">
                {live ? (
                  <label htmlFor={id} className="break-words text-[16px] font-medium">
                    {d.name}
                  </label>
                ) : (
                  <p className="break-words text-[16px] font-medium">{d.name}</p>
                )}
                {d.beside ? <p className={muted}>{d.beside}</p> : null}
                {d.change ? <p className={muted}>{d.change}</p> : null}
                {bulk.state === "done" ? (
                  <p
                    className={`break-words text-[14px] font-medium ${
                      item.result && isSaved(item.result.status) ? "text-green-700 dark:text-green-400" : "text-neutral-600 dark:text-neutral-300"
                    }`}
                  >
                    {item.result ? item.result.message : "Left out."}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {bulk.state === "cancelled" ? <p className="text-[15px] font-medium text-neutral-600 dark:text-neutral-300">Cancelled.</p> : null}
      {bulk.state === "done" ? (
        <p role="status" className="text-[15px] font-medium text-neutral-800 dark:text-neutral-100">{`${saved} of ${sent} saved`}</p>
      ) : null}
      {bulk.message && bulk.state !== "done" && bulk.state !== "cancelled" ? (
        <p role="alert" className="break-words text-[15px] font-medium text-red-600 dark:text-red-400">
          {bulk.message}
        </p>
      ) : null}
      {live ? (
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={secondaryButton} disabled={working} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={`${primaryButton} !min-h-[44px]`} disabled={working || blocked || ticked === 0} onClick={onConfirm}>
            {working ? "Saving..." : `Confirm ${ticked}`}
          </button>
        </div>
      ) : null}
    </div>
  );
}
