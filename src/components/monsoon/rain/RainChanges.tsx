"use client";

import { useEffect } from "react";
import { dayLabel, stageLabel } from "@/lib/monsoon/ask/describe";
import type { Proposal, SignedProposal } from "@/lib/monsoon/ask/proposal";
import type { RainResult, Sealed } from "@/lib/monsoon/rain/types";
import { actOnCrm, rainPrepare } from "../api";
import { useAskPage } from "../askPage";
import { DETAIL_LABELS } from "../ChangeCard";
import { SourceLink } from "../ResearchCard";
import { card, primaryButton, secondaryButton } from "../styles";
import { cardMemory, mayHaveSaved, serverWords, type Around, type Attempting, type CardState } from "./cardMemory";
import { attempt } from "./rainSession";
import type { OfferedChange as Item } from "./rainState";
import { alertText, muted } from "./rainStyles";

type ChangesCard = CardState & {
  items: Item[]; // as prepared, in the order they are sent
  prepared: boolean;
  loading: boolean;
  stale: string | null; // why none can be applied any more
  unread: string | null; // why they could not be prepared; it can be tried again
  over: boolean; // closed: never a second time
};

/** The cards of every result but a message; the frame reads them for its own buttons. */
export const changeCards = cardMemory<ChangesCard>({
  busy: false, problem: null, items: [], prepared: false, loading: false, stale: null, unread: null, over: false,
});
/** Whether the CRM took one of this result's changes, or may have. */
export const maybeMade = (sealed: Sealed) => changeCards.of(sealed).items.some((i) => i.done || i.doubt !== null);
/** Which change nobody knows the outcome of, or -1. */
const unsureAt = (sealed: Sealed) => changeCards.of(sealed).items.findIndex((i) => i.doubt === "open");

/** What the buttons under the changes mean now, for the pause. Not what is ticked: the user is still at the list then. */
export function changesShown(sealed: Sealed): string {
  const { busy, problem, prepared, loading, stale, unread, items } = changeCards.of(sealed);
  const list = unread ? "unread" : stale ? "stale" : prepared && !loading ? "ready" : "reading";
  return `${list} ${busy} ${problem !== null} ${unsureAt(sealed)} ${items.filter((i) => i.done).length}`;
}

const NOT_SAVED = "Could not save this change. Try again.";
const NOT_READ = "Could not read these changes. Try again.";
const CHECK_CONTACT = "Check the contact before trying again.";
const EXPIRED = "These changes have expired. Try again.";
const REST_EXPIRED = "The rest has expired. Skip it, then direct this To Do again.";
/** The answers of `act` that mean the CRM is now as the change wanted. "partly" is done too, but is read first. */
const DONE = new Set(["added", "duplicate", "moved", "set", "already", "saved", "updated"]);

type Props = Around & Attempting & {
  sealed: Sealed;
  result: Exclude<RainResult, { kind: "message" }>;
  estate: { key: string };
  onApplied(): void;
  onChanged(): void;
  onUnauthorized(): void;
};

/** Closes the row, once. */
export function finish(sealed: Sealed, p: Around & { onApplied(): void; onChanged(): void }): void {
  if (changeCards.of(sealed).over) return;
  void changeCards.run(sealed, p, async () => {
    changeCards.put(sealed, { over: true });
    p.onApplied();
    if (maybeMade(sealed)) p.onChanged();
  });
}

/** Whether `act` would find anything in it: it refuses research without a finding or a source. */
const savesSomething = ({ proposal: p }: SignedProposal) => p.kind !== "apply_research" || p.findings.length > 0 || p.summarySources.length > 0;

/** Asks for the changes as they stand now. Not once one may be made: it would look changed by others, or be offered twice. */
async function prepare({ sealed, estate, onUnauthorized }: Props): Promise<void> {
  const now = changeCards.of(sealed);
  if (now.loading || now.busy || now.over || maybeMade(sealed)) return;
  changeCards.put(sealed, { loading: true, problem: null, stale: null, unread: null });
  const reply = await attempt(() => rainPrepare(estate.key, sealed));
  const got = reply?.status === 200 && reply.body && "ok" in reply.body ? reply.body : null;
  const unticked = new Set(now.items.filter((i) => !i.ticked).map((i) => i.label));
  if (got?.ok) {
    const items = got.changes
      .filter((c) => savesSomething(c.signed))
      .map((c) => ({ ...c, ticked: !unticked.has(c.label), done: false, message: null, doubt: null }));
    return changeCards.put(sealed, { loading: false, prepared: true, items });
  }
  changeCards.put(sealed, { loading: false, ...(got ? { stale: got.stale } : { unread: serverWords(reply) ?? NOT_READ }) });
  if (reply?.status === 401) onUnauthorized();
}

/** What `act` needs beside the proposal: all of the research, or the note as it was shown. */
function withText({ proposal, text }: SignedProposal): { text?: string; ticked?: string[] } {
  if (proposal.kind === "add_note") return { text };
  if (proposal.kind !== "apply_research") return {};
  // A summary without a source is neither shown nor taken.
  return { ticked: proposal.findings.map((f) => f.id), text: proposal.summarySources.length > 0 ? text : "" };
}

/** Sends the ticked changes one after another, and stops at the first that did not go through. `made`: the unsure one was made, says the user. */
async function applyTicked(p: Props, made = false): Promise<void> {
  const { sealed, estate } = p;
  const withPatch = (at: number, patch: Partial<Item>) => changeCards.of(sealed).items.map((item, i) => (i === at ? { ...item, ...patch } : item));
  const mark = (at: number, patch: Partial<Item>) => changeCards.put(sealed, { items: withPatch(at, patch) });
  const stop = (problem: string) => changeCards.put(sealed, { problem });
  const send = async (at: number): Promise<"done" | "partly" | "stopped"> => {
    const { signed, doubt } = changeCards.of(sealed).items[at];
    const { proposal, signature } = signed;
    await p.attempting(sealed.todoId, { kind: "changes", items: withPatch(at, { doubt: "open" }) });
    const reply = await attempt(() => actOnCrm({ estate: estate.key, proposal, signature, ...withText(signed) }));
    if (reply?.status === 401) p.onUnauthorized();
    else if (reply?.status === 403) {
      if (maybeMade(sealed)) stop(REST_EXPIRED);
      else changeCards.put(sealed, { unread: EXPIRED });
    } else if (reply?.status === 200 && reply.body && "status" in reply.body) {
      const { status, message } = reply.body;
      if (DONE.has(status) || status === "partly" || (status === "unchanged" && doubt !== null)) {
        mark(at, { done: true, message, doubt: null });
        return status === "partly" ? "partly" : "done";
      }
      if (doubt !== null) mark(at, { doubt: "refused" });
      stop(message);
    } else if (reply === null || mayHaveSaved(reply)) {
      mark(at, { doubt: "open" }); // the card says what to do for as long as this lasts
    } else {
      if (doubt !== null) mark(at, { doubt: "refused" });
      stop(serverWords(reply) ?? NOT_SAVED);
    }
    return "stopped";
  };

  if (made) mark(unsureAt(sealed), { done: true, doubt: null });
  let outcome: "done" | "partly" | "stopped" = "done";
  for (let at = 0; outcome === "done" && at < changeCards.of(sealed).items.length; at++) {
    const item = changeCards.of(sealed).items[at];
    if (!item.ticked || item.done) continue;
    outcome = await send(at);
    void p.attempting(sealed.todoId, maybeMade(sealed) ? { kind: "changes", items: changeCards.of(sealed).items } : null);
  }
  if (outcome === "done") {
    changeCards.put(sealed, { over: true });
    p.onApplied();
  }
  // Not while one is unsure: a to-do gone from the new list would close the row as changed elsewhere.
  if (maybeMade(sealed) && unsureAt(sealed) < 0) p.onChanged();
}

/** What the label of a change leaves out: its text, its values and its dates. */
function Detail({ p, text }: { p: Proposal; text?: string }) {
  const date = (day: string | null) => (day ? dayLabel(day) : "No date");
  const line = (words: string, key?: string) => <p key={key} className="whitespace-pre-wrap break-words text-[17px]">{words}</p>;
  if (p.kind === "add_note") return line(text ?? "");
  if (p.kind === "update_details") {
    return p.changes.map((c) => line(`${DETAIL_LABELS[c.field]}: ${c.from || "(empty)"} → ${c.to || "(empty)"}`, c.field));
  }
  if (p.kind === "add_todo") return line([p.about, p.memberName, date(p.dueDate)].filter(Boolean).join(" · "));
  if (p.kind === "move_todo") return line(`${date(p.fromDate)} → ${date(p.toDate)}`);
  if (p.kind === "complete_todo") return p.outcome ? line(p.outcome) : null;
  if (p.kind !== "apply_research") return null;
  return (
    <>
      {p.findings.map((f) => (
        <div key={f.id} className="min-w-0">
          {line(`${DETAIL_LABELS[f.field]}: ${f.from === null ? "" : `${f.from} → `}${f.to}`)}
          <Sources urls={[f.source]} />
        </div>
      ))}
      {p.summarySources.length > 0 && text ? line(text) : null}
      <Sources urls={p.summarySources} />
      {p.addsToPipeline ? line(`Adds ${p.person.name} to the pipeline as ${stageLabel(p.addsToPipeline)}.`) : null}
    </>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

function Sources({ urls }: { urls: string[] }) {
  if (urls.length === 0) return null;
  return (
    <p className="flex flex-wrap gap-x-3 text-[14px] text-neutral-500 dark:text-neutral-400">
      {[...new Set(urls)].map((url) => (
        <SourceLink key={url} url={url} text={hostOf(url)} />
      ))}
    </p>
  );
}

function ChangeRow({ item, locked, onTick }: { item: Item; locked: boolean; onTick(): void }) {
  const { proposal, text } = item.signed;
  return (
    <li className="px-4 py-2">
      <label className="flex min-h-[44px] min-w-0 items-center gap-3">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={item.ticked} disabled={locked || item.done} onChange={onTick} />
        <span className="min-w-0 break-words text-[17px] font-semibold">{item.label.charAt(0).toUpperCase() + item.label.slice(1)}</span>
      </label>
      <div className="flex min-w-0 flex-col gap-1 pl-8">
        <Detail p={proposal} text={text} />
        {item.message ? (
          <p role="status" className="break-words text-[15px] font-medium text-green-700 dark:text-green-400">
            {item.message}
          </p>
        ) : null}
      </div>
    </li>
  );
}

// Every result but a message: changes to tick and approve, points for a call, or why it cannot be done.
export default function RainChanges(p: Props) {
  changeCards.useCards();
  const { askBusy } = useAskPage();
  const { sealed, result } = p;
  const state = changeCards.of(sealed);
  const planned = result.kind === "points" ? 0 : result.changes.length;
  useEffect(() => {
    if (planned > 0) void prepare(p);
    // Once each time the card is shown; the result is the card's key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sealed]);

  const unsure = unsureAt(sealed) >= 0;
  const left = state.items.filter((i) => i.ticked && !i.done).length;
  const ready = planned === 0 || (state.prepared && !state.loading && state.stale === null && state.unread === null);
  const apply = (made = false) => {
    if (!changeCards.of(sealed).over) void changeCards.run(sealed, p, () => applyTicked(p, made));
  };
  const tick = (at: number) =>
    changeCards.put(sealed, { items: state.items.map((item, i) => (i === at ? { ...item, ticked: !item.ticked } : item)) });

  return (
    <>
      {result.kind === "points" ? (
        <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[17px]">
          {result.points.map((point, i) => (
            <li key={i} className="break-words">{point}</li>
          ))}
        </ul>
      ) : null}
      {result.kind === "changes" && result.finding ? <p className="break-words text-[17px]">{result.finding}</p> : null}
      {result.kind === "changes" ? <Sources urls={result.sources} /> : null}
      {state.loading ? <p role="status" className={`${muted} motion-safe:animate-pulse`}>Reading the CRM…</p> : null}
      {ready && state.items.length > 0 ? (
        <ul className={`${card} divide-y divide-black/5 dark:divide-white/10`}>
          {state.items.map((item, i) => (
            <ChangeRow key={i} item={item} locked={unsure} onTick={() => tick(i)} />
          ))}
        </ul>
      ) : null}
      {state.stale ? <p className={muted}>{state.stale}</p> : null}
      {state.unread || state.problem ? <p role="alert" className={alertText}>{state.unread ?? state.problem}</p> : null}
      {state.unread ? (
        <button type="button" className={secondaryButton} onClick={() => void prepare(p)}>
          Try again
        </button>
      ) : null}
      {unsure && !state.busy ? <p role="alert" className={alertText}>{CHECK_CONTACT}</p> : null}
      {!ready ? null : unsure ? (
        <>
          <button type="button" className={secondaryButton} disabled={askBusy} onClick={() => apply(true)}>
            It was made
          </button>
          <button type="button" className={secondaryButton} disabled={askBusy} onClick={() => apply()}>
            Try again
          </button>
        </>
      ) : left > 0 ? (
        // One write at a time: while Ask has one, this waits.
        <button type="button" className={primaryButton} disabled={askBusy || state.over} onClick={() => apply()}>
          {left === 1 ? "Make this change" : "Make these changes"}
        </button>
      ) : (
        <button type="button" className={primaryButton} disabled={state.over} onClick={() => finish(sealed, p)}>
          Got it
        </button>
      )}
    </>
  );
}
