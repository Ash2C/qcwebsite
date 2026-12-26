"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { SiftHit } from "@/lib/monsoon/sift";
import { searchContacts, todoAction, type EstateInfo, type Todo, type TodoActionBody, type TodoTarget } from "./api";
import DictatedField, { type DictatedHandle } from "./DictatedField";
import DueDatePicker from "./DueDatePicker";
import { addDays, dueFromChoice, localToday, type DateChoice } from "./todoDates";
import { sentOutcome } from "./sendLinks";
import TodoHelp from "./TodoHelp";
import { nameMatches, namesInTitle } from "./todoNames";
import { useTodoHelp } from "./useTodoHelp";
import { GONE, SAVE_FAILED, writeFailure } from "./todoWrites";
import { card, fieldInput, fieldLabel, primaryButton, secondaryButton } from "./styles";
import { useAskPage, useReportBusy } from "./askPage";

const SEARCH_FAILED = "Could not search. Check signal.";
const DEBOUNCE_MS = 250;
const MAX_TITLE = 300;
// How long the text must rest before the names in it are looked up in Contacts.
const MENTION_MS = 600;

type Choice = DateChoice;

// `from` is set on a contact the form filled in by itself: the name in the text it was found under.
type Chip = { name: string; target?: TodoTarget; from?: string };
type Found = { hit: SiftHit; target: TodoTarget };

const hitKey = (hit: SiftHit): string => `${hit.kind}:${hit.personId ?? hit.orgId ?? hit.member?.memberId ?? hit.name}`;

/**
 * What a Contacts search result can be tied to: a person by id, a company by its pipeline entry.
 * A hit with no pipeline entry (its own or its company's) is left out: a to-do is filed under one.
 */
function targetOfHit(hit: SiftHit): TodoTarget | null {
  if (!hit.member) return null;
  if (hit.kind === "person") return hit.personId ? { personId: hit.personId } : null;
  return { memberId: hit.member.memberId };
}

function startChoice(initial: Todo | undefined, today: string): { choice: Choice; picked: string } {
  if (!initial) return { choice: "today", picked: "" };
  const due = initial.dueDate;
  if (!due) return { choice: "none", picked: "" };
  if (due === today) return { choice: "today", picked: "" };
  if (due === addDays(today, 1)) return { choice: "tomorrow", picked: "" };
  if (due === addDays(today, 7)) return { choice: "week", picked: "" };
  return { choice: "pick", picked: due };
}

// The add form and the edit view: what (typed or spoken), when, who. It writes by itself on the first
// tap and tells its parent how it ended through onDone (the saved to-do, or null for Cancel or no change).
export default function TodoForm({
  estate,
  initial,
  contact,
  onDone,
  onUnauthorized,
  onPrepare,
  onSentDone,
  onDropped,
  onGone,
}: {
  estate: EstateInfo;
  initial?: Todo;
  contact?: { target: TodoTarget; name: string };
  onDone(todo: Todo | null): void;
  onUnauthorized?(): void;
  onPrepare?(todo: Todo): void;
  /**
   * Sent, done after a drafted message was opened: the screen ticks the to-do with this outcome, as
   * it ticks any other (the row moves at once, Undo is offered), and closes the form. Without it the
   * form writes the tick itself and reports through onDone.
   */
  onSentDone?(todo: Todo, outcome: string): void;
  onDropped?(todo: Todo): void;
  /** The to-do was not found when writing: the list should be read again. */
  onGone?(): void;
}) {
  const ids = useId();
  // Save and Drop write: they wait while Ask is busy (the page stays live under Ask).
  const { askBusy } = useAskPage();
  const [today] = useState(() => localToday());
  const start = useState(() => startChoice(initial, today))[0];
  const [title, setTitle] = useState(initial?.title ?? "");
  const [choice, setChoice] = useState<Choice>(start.choice);
  const [picked, setPicked] = useState(start.picked);
  const [chip, setChip] = useState<Chip | null>(
    contact ? { name: contact.name, target: contact.target } : initial?.contact ? { name: initial.contact.name } : null,
  );
  // True once the contact was changed or removed here; an untouched contact is not sent at all.
  const [touched, setTouched] = useState(contact !== undefined);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Found[]>([]);
  // Contacts the text itself names, when more than one fits: offered under Who, none linked by itself.
  const [mentions, setMentions] = useState<Found[]>([]);
  // Once Who was chosen, removed or searched by hand, the form stops filling it in from the text.
  const [byHand, setByHand] = useState(contact !== undefined || initial !== undefined);
  const [searchFailed, setSearchFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A save or a drop in flight: Ask starts nothing until it settles.
  useReportBusy(busy);
  const busyRef = useRef(false);
  const whatRef = useRef<DictatedHandle | null>(null);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  // The contact search, as Contacts does it: after a short pause, and only for two letters or more.
  const q = query.trim();
  useEffect(() => {
    if (chip || q.length < 2) {
      setResults([]);
      setSearchFailed(false);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      searchContacts(estate.key, q).then(
        (res) => {
          if (!live) return;
          if (res.status === 401) return unauthorizedRef.current?.();
          if (res.status === 200 && res.body && "contacts" in res.body) {
            setSearchFailed(false);
            setResults(
              res.body.contacts.flatMap((hit) => {
                const target = targetOfHit(hit);
                return target ? [{ hit, target }] : [];
              }),
            );
            return;
          }
          setResults([]);
          setSearchFailed(true);
        },
        () => {
          if (!live) return;
          setResults([]);
          setSearchFailed(true);
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [estate.key, q, chip]);

  // A contact named in the text of a new to-do. One fit fills in Who (removable); several are offered.
  const names = byHand ? [] : namesInTitle(title);
  const namesKey = names.join("|");
  const autoFrom = chip?.from;
  useEffect(() => {
    if (byHand) return;
    const wanted = namesKey === "" ? [] : namesKey.split("|");
    // The name the contact was found under has gone from the text: so does the contact.
    if (autoFrom !== undefined) {
      if (!wanted.includes(autoFrom)) setChip(null);
      return;
    }
    if (chip || wanted.length === 0) {
      setMentions([]);
      return;
    }
    let live = true;
    const timer = setTimeout(async () => {
      for (const name of wanted) {
        let fits: Found[] = [];
        try {
          const res = await searchContacts(estate.key, name);
          if (!live) return;
          if (res.status === 401) return unauthorizedRef.current?.();
          if (res.status === 200 && res.body && "contacts" in res.body) {
            fits = res.body.contacts.flatMap((hit) => {
              const target = targetOfHit(hit);
              return target && nameMatches(hit.name, name) ? [{ hit, target }] : [];
            });
          }
        } catch {
          // A lookup that fails fills nothing in: Who can still be chosen by hand.
          if (!live) return;
        }
        if (fits.length === 1) {
          setMentions([]);
          return setChip({ name: fits[0].hit.name, target: fits[0].target, from: name });
        }
        if (fits.length > 1) return setMentions(fits);
      }
      setMentions([]);
    }, MENTION_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [byHand, namesKey, autoFrom, chip, estate.key]);

  const dueDate = dueFromChoice(choice, picked, today);
  const cleanTitle = title.trim();
  const canSave = cleanTitle !== "" && !busy && !askBusy && (choice !== "pick" || picked !== "");

  /** Sends one write; returns the to-do on success, null after showing why not. */
  async function send(body: TodoActionBody): Promise<Todo | null> {
    if (busyRef.current || askBusy) return null;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await todoAction(estate.key, body);
      if (res.status === 401) {
        unauthorizedRef.current?.();
        return null;
      }
      if (res.status === 200 && res.body && "todo" in res.body) return res.body.todo;
      setError(writeFailure(res.status, res.body));
      if (res.status === 404) onGone?.();
      return null;
    } catch {
      setError(SAVE_FAILED);
      return null;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (!canSave) return;
    whatRef.current?.cancel();
    if (!initial) {
      const saved = await send({
        action: "add",
        title: cleanTitle,
        dueDate,
        ...(chip?.target ? { target: chip.target } : {}),
      });
      if (saved) onDone(saved);
      return;
    }
    const patch: { title?: string; dueDate?: string | null; target?: TodoTarget | null } = {};
    if (cleanTitle !== initial.title) patch.title = cleanTitle;
    if (dueDate !== initial.dueDate) patch.dueDate = dueDate;
    if (touched) patch.target = chip?.target ?? null;
    if (Object.keys(patch).length === 0) return onDone(null);
    const saved = await send({ action: "edit", id: initial.id, ...patch });
    if (saved) onDone(saved);
  }

  // Help me do it, on a to-do that is open: a drafted message that opens ready to send, points for a
  // call or a meeting, or the reason nothing can be done. The form is keyed by its to-do, so the
  // answer goes when the form does.
  const canHelp = initial?.status === "open";
  const helper = useTodoHelp({ estateKey: estate.key, todoId: initial?.id ?? "", onProblem: setError, onUnauthorized: () => unauthorizedRef.current?.() });
  const helped = helper.state;
  const answer = helped.status === "ready" ? helped.help : null;
  const offerHelp = canHelp && (helped.status === "idle" || answer?.kind === "none");
  // A message handed to Mail or WhatsApp. Handing over is not sending: the user says it was sent.
  const sent = answer?.kind === "message" && helped.status === "ready" && helped.sentVia ? sentOutcome(answer, helped.sentVia) : undefined;

  /** Sent, done: the tick and what was sent, in one write. */
  async function sentDone() {
    if (!initial || !sent) return;
    if (onSentDone) return onSentDone(initial, sent);
    const done = await send({ action: "complete", id: initial.id, outcome: sent });
    if (done) onDone(done);
  }

  async function drop() {
    if (!initial) return;
    const dropped = await send({ action: "drop", id: initial.id });
    if (dropped) (onDropped ?? onDone)(dropped);
  }

  return (
    <div className="flex flex-col gap-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <DictatedField
        label="What"
        value={title}
        max={MAX_TITLE}
        onChange={setTitle}
        autoFocus={!initial}
        speakLabel="Speak the to-do"
        stopLabel="Stop listening"
        handleRef={whatRef}
      />

      <DueDatePicker choice={choice} picked={picked} onChoice={setChoice} onPicked={setPicked} />

      <div className={card}>
        {chip ? (
          <>
            <span className={fieldLabel}>{chip.from !== undefined ? "Who (from the to-do)" : "Who (optional)"}</span>
            <div className="flex items-center justify-between gap-2 px-4 py-1">
              <span className="min-w-0 break-words text-[17px] text-neutral-900 dark:text-white">{chip.name}</span>
              <button
                type="button"
                aria-label={`Remove ${chip.name}`}
                onClick={() => {
                  setChip(null);
                  setTouched(true);
                  setByHand(true);
                }}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl text-neutral-500 active:bg-neutral-100 dark:text-neutral-400 dark:active:bg-white/10"
              >
                ×
              </button>
            </div>
          </>
        ) : (
          <>
            <label htmlFor={`${ids}-who`} className={fieldLabel}>
              Who (optional)
            </label>
            <input
              id={`${ids}-who`}
              type="text"
              inputMode="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (e.target.value.trim() !== "") {
                  setByHand(true);
                  setMentions([]);
                }
              }}
              className={fieldInput}
            />
          </>
        )}
      </div>
      {!chip && searchFailed ? <p className="px-1 text-[15px] text-red-700 dark:text-red-300">{SEARCH_FAILED}</p> : null}
      {!chip && results.length === 0 && mentions.length > 0 ? <p className={`${fieldLabel} px-1`}>In the to-do</p> : null}
      {!chip && (results.length > 0 || mentions.length > 0) ? (
        <ul className={`${card} divide-y divide-black/5 overflow-hidden dark:divide-white/10`}>
          {(results.length > 0 ? results : mentions).map(({ hit, target }) => (
            <li key={hitKey(hit)}>
              <button
                type="button"
                onClick={() => {
                  setChip({ name: hit.name, target });
                  setTouched(true);
                  setByHand(true);
                  setQuery("");
                  setResults([]);
                  setMentions([]);
                }}
                className="flex min-h-[48px] w-full flex-col justify-center px-4 py-2 text-left active:bg-neutral-100 dark:active:bg-white/10"
              >
                <span className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{hit.name}</span>
                {hit.kind === "company" ? (
                  <span className="text-[14px] text-neutral-500 dark:text-neutral-400">Company</span>
                ) : hit.company ? (
                  <span className="break-words text-[14px] text-neutral-500 dark:text-neutral-400">{hit.company}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {error ? (
        <p role="alert" className="px-1 text-[15px] font-medium text-red-700 dark:text-red-300">
          {error}
        </p>
      ) : null}

      {canHelp ? <TodoHelp state={helped} mailbox={estate.mailbox} onAsk={helper.ask} onSent={helper.markSent} /> : null}

      <div className="flex flex-col gap-2">
        {sent ? (
          <button type="button" className={primaryButton} disabled={busy || askBusy} onClick={() => void sentDone()}>
            Sent, done
          </button>
        ) : null}
        <button type="button" className={sent ? secondaryButton : primaryButton} disabled={!canSave} onClick={() => void save()}>
          Save
        </button>
        {offerHelp ? (
          <button type="button" className={secondaryButton} disabled={busy || askBusy} onClick={() => helper.ask()}>
            Help me do it
          </button>
        ) : null}
        {initial?.contact && onPrepare ? (
          <button type="button" className={secondaryButton} disabled={busy || askBusy} onClick={() => onPrepare(initial)}>
            Prepare me
          </button>
        ) : null}
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => onDone(null)}>
          Cancel
        </button>
        {initial ? (
          <button
            type="button"
            disabled={busy || askBusy}
            onClick={() => void drop()}
            className="min-h-[44px] w-full rounded-xl px-4 text-[16px] font-medium text-red-700 active:bg-red-50 disabled:opacity-50 dark:text-red-300 dark:active:bg-white/10"
          >
            Drop
          </button>
        ) : null}
      </div>
    </div>
  );
}
