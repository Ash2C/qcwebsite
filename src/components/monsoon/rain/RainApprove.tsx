"use client";

import type { MouseEvent, ReactNode } from "react";
import { MAX_DIRECTION, type RainChannel, type RainResult, type Sealed } from "@/lib/monsoon/rain/types";
import { useReportBusy } from "../askPage";
import DictatedField from "../DictatedField";
import { secondaryButton } from "../styles";
import { cardMemory, type Around, type Attempting, type CardState } from "./cardMemory";
import { driveKey } from "./controls";
import RainChanges, { changeCards, changesShown, finish, maybeMade } from "./RainChanges";
import RainMessage, { isEdited, messageCards, messageShown } from "./RainMessage";
import type { DriveMaterial, Handed, RainRow } from "./rainState";
import { muted, quiet } from "./rainStyles";
import { useSettling } from "./useSettling";

export type RainApproveProps = Around & Attempting & {
  /** Null shows nothing. Leave the component mounted then: it keeps the pause for the next card. */
  row: RainRow | null;
  /** Whom its To Do is about, or null. */
  who: string | null;
  /** "4 of 13 ready · 9 working" */
  position: number;
  total: number;
  working: number;
  /** This CRM; `mailbox` is its Gmail address, for the Gmail app on an iPhone. */
  estate: { key: string; mailbox?: string };
  /** Where the page puts its "File or link" control, on messages. */
  onMaterial?: ReactNode;
  /** The Drive file changed since it was shown: this is how it is now. */
  onFile?(material: DriveMaterial): void;
  /** What is in Ready to send is no longer what the page shows. */
  onFolder?(): void;
  /** The message left Monsoon in these final words. The user still has to send it. */
  onApproved(handed: Handed): void;
  /** The row is finished: its changes are made, or it was read. */
  onApplied(): void;
  onChange(words: string): void;
  onSkip(): void;
  /** The CRM was changed: read its to-dos again. */
  onChanged(): void;
  onUnauthorized(): void;
};

/** What the user is typing under Change: only they, or a new result, drop it. */
const askCards = cardMemory<CardState & { asking: boolean; words: string }>({ busy: false, problem: null, asking: false, words: "" });

const CHANNELS: Record<RainChannel, string> = { email: "email", whatsapp: "WhatsApp", linkedin: "LinkedIn" };

/** Always says whom it is for: To Dos of one group share their title. */
function headingOf(row: RainRow, who: string | null, result: RainResult): string {
  const isMessage = result.kind === "message";
  const about = (isMessage && result.to?.name) || [who, row.title].filter(Boolean).join(" · ");
  return isMessage && result.channel ? `${about} · ${CHANNELS[result.channel]}` : about;
}

// One result at a time, for the user to approve, change or skip. Nothing leaves Monsoon and nothing in the
// CRM changes before the approve button of this one card is pressed.
export default function RainApprove(props: RainApproveProps) {
  messageCards.useCards();
  changeCards.useCards();
  askCards.useCards();
  const { row } = props;
  const sealed = row?.sealed ?? null;
  // Under way when the page was dropped: nobody knows whether it was saved.
  const trying = row?.trying;
  if (sealed && trying?.kind === "draft") {
    const words = { subject: trying.subject, body: trying.body };
    messageCards.seed(sealed, { unsure: words, typed: { body: words.body, ...(words.subject === null ? {} : { subject: words.subject }) } });
  }
  if (sealed && trying?.kind === "changes") changeCards.seed(sealed, { items: trying.items, prepared: true });
  const key = sealed ? `${sealed.todoId} ${sealed.seal}` : "";
  // Without signal a request fails at once, so what follows a tap can be there before a second one lands.
  const guard = useSettling("approve", sealed ? `${key} ${askCards.of(sealed).asking} ${messageShown(sealed, row?.reach ?? null)} ${changesShown(sealed)} ${driveKey(row?.material ?? null)}` : "");
  return row && sealed ? <Card key={key} {...props} row={row} sealed={sealed} guard={guard} /> : null;
}

function Card({ sealed, guard, ...p }: RainApproveProps & { row: RainRow; sealed: Sealed; guard(e: MouseEvent): void }) {
  const { asking, words } = askCards.of(sealed);
  const { result } = sealed;
  const busy = messageCards.of(sealed).busy || changeCards.of(sealed).busy;
  const partDone = maybeMade(sealed);
  const heading = headingOf(p.row, p.who, result);
  useReportBusy(busy);

  return (
    <section aria-label={heading} onClickCapture={guard} className="flex min-w-0 flex-col gap-3">
      <p className={muted}>{`${p.position} of ${p.total} ready${p.working > 0 ? ` · ${p.working} working` : ""}`}</p>
      {/* One switch for every control on the card, the page's own included. */}
      <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <div className="min-w-0">
          <h3 className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{heading}</h3>
          <p className={`${muted} break-words`}>{result.method}</p>
        </div>
        {result.kind === "message" ? (
          <RainMessage {...p} sealed={sealed} result={result} reach={p.row.reach} material={p.row.material} />
        ) : (
          <RainChanges {...p} sealed={sealed} result={result} />
        )}
        {asking && !partDone ? (
          <>
            {isEdited(sealed) ? <p className={muted}>Your edits will be replaced.</p> : null}
            <DictatedField label="What should change?" value={words} max={MAX_DIRECTION} onChange={(next) => askCards.put(sealed, { words: next })} readOnly={busy} autoFocus />
            <button type="button" className={secondaryButton} disabled={words.trim() === ""} onClick={() => p.onChange(words.trim())}>
              Do it again
            </button>
          </>
        ) : null}
        <div className="-ml-3 flex flex-wrap gap-1">
          {/* A new result could offer a change that was made, or may have been, a second time. */}
          {partDone ? null : (
            <button type="button" className={quiet} aria-expanded={asking} onClick={() => askCards.put(sealed, { asking: !asking })}>
              Change
            </button>
          )}
          {/* Not skipped once the CRM did, or may have, changed: the row then closes as applied. */}
          <button type="button" className={quiet} onClick={() => (partDone ? finish(sealed, p) : p.onSkip())}>
            Skip
          </button>
        </div>
      </fieldset>
      {busy ? <p role="status" className={`${muted} motion-safe:animate-pulse`}>Saving…</p> : null}
    </section>
  );
}
