"use client";

import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Profile } from "@/lib/monsoon/contacts";
import type { ContactGroup } from "@/lib/monsoon/group-names";
import { claudeFailureText } from "./claudeFailure";
import MonsoonLoader from "./MonsoonLoader";
import { proposeChange, researchContact, type EstateInfo, type ProposeBody } from "./api";
import ChangeCard, { DETAIL_LABELS, MAX_NOTE } from "./ChangeCard";
import ResearchCard from "./ResearchCard";
import { card as cardClass, fieldInput, fieldLabel, primaryButton, secondaryButton } from "./styles";
import { useCardConfirm, type AskCard } from "./useCardConfirm";
import { useAskPage } from "./askPage";
import { useDictation } from "./useDictation";

const FAILURE = "Could not reach the server. Check signal and try again.";
const MAX_VALUE = 300;
const RESEARCH_FAILURE = "Could not run research. Check signal and try again.";
const MIC_DENIED = "The microphone is blocked. Allow it in Settings, or use the microphone on the keyboard.";
const MIC_FAILED = "Could not listen. Try again, or use the microphone on the keyboard.";
const KEYBOARD_HINT = "This browser cannot listen. Use the microphone on the keyboard.";
const LOOKALIKE = "say it is a different company";

type Panel = "note" | "stage" | "edit" | null;
/**
 * What the user has typed in this profile, held by the parent (MonsoonApp) so it survives the
 * passcode screen. `for` names the contact it belongs to; a draft for another contact is ignored.
 */
export type ProfileDraft = { for: string; panel: "note" | "edit"; note: string; values: Record<string, string> };
type Target = ProposeBody["target"];
type PersonField = "name" | "title" | "company" | "email" | "phone" | "linkedin" | "country";
type CompanyField = "website" | "country";

const PERSON_FIELDS: PersonField[] = ["name", "title", "company", "email", "phone", "linkedin", "country"];
const COMPANY_FIELDS: CompanyField[] = ["website", "country"];

// The profile's stored value for an editable field, "" when empty.
function stored(p: Profile, field: string): string {
  const value = (
    {
      name: p.name,
      title: p.title,
      company: p.company,
      email: p.email,
      phone: p.phone,
      linkedin: p.linkedin,
      country: p.country,
      website: p.kind === "company" ? p.website : null,
    } as Record<string, string | null>
  )[field];
  return value ?? "";
}

const PRIORITY_CHOICES: { key: "high" | "medium" | "low" | null; label: string }[] = [
  { key: "high", label: "High priority" },
  { key: "medium", label: "Medium priority" },
  { key: "low", label: "Low priority" },
  { key: null, label: "No priority" },
];
const GROUP_CHOICES: { key: ContactGroup; label: string }[] = [
  { key: "relationship", label: "Relationship" },
  { key: "intel", label: "Intel" },
  { key: "audience", label: "Audience" },
];
const panelBox = `${cardClass} flex min-w-0 flex-col gap-3 p-4`;
const alertClass = "break-words text-[15px] font-medium text-red-600 dark:text-red-400";

function researchRoleLabel(estate: EstateInfo, key: string | null): string | undefined {
  return key ? estate.roles.find((r) => r.key === key)?.label : undefined;
}

export default function ProfileActions({
  estate,
  profile,
  reload,
  onUnauthorized,
  onBusy,
  setViewBusy,
  onAsk,
  autoResearch,
  onAutoResearchDone,
  draftKey,
  initialDraft,
  onDraft,
  stagePick,
  lead,
}: {
  /** More buttons beside Add note, whose work is done by the profile itself (a to-do, a stage move). */
  lead?: { label: string; onClick: () => void }[];
  /** The stage chooser, opened by the stage bubble under the name and drawn into its slot there. */
  stagePick?: { open: "role" | "stage" | "priority" | "group" | null; slot: HTMLElement | null; close: () => void };
  estate: EstateInfo;
  profile: Profile;
  reload: () => void;
  onUnauthorized: () => void;
  onBusy?: (busy: boolean) => void;
  /** Tells the profile view to lock its own navigation while this is true; released on every exit path. */
  setViewBusy?: (busy: boolean) => void;
  /** Switches to Ask with this text as the draft (the Ask about this contact button). */
  onAsk?: (text: string) => void;
  /** Start research once, as if the Research button had been tapped (the assistant offered it). */
  autoResearch?: boolean;
  /** Called once when autoResearch has been acted on, so the request is not repeated. */
  onAutoResearchDone?: () => void;
  /** Names the contact the drafts belong to. */
  draftKey?: string;
  /** The draft kept from before the passcode screen, restored only when it is for this contact. */
  initialDraft?: ProfileDraft | null;
  /** Called with what is typed whenever it changes (null when nothing is). */
  onDraft?: (draft: ProfileDraft | null) => void;
}) {
  const ids = useId();
  const p = profile;
  const restored = initialDraft && initialDraft.for === draftKey ? initialDraft : null;
  const [panel, setPanel] = useState<Panel>(restored ? restored.panel : null);
  const [note, setNote] = useState(restored?.note ?? "");
  const [values, setValues] = useState<Record<string, string>>(restored?.panel === "edit" ? restored.values : {});
  const [proposing, setProposing] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [cardState, setCardState] = useState<AskCard | null>(null);
  const cardRef = useRef<AskCard | null>(null);
  const proposingRef = useRef(false);
  const [researching, setResearching] = useState(false);
  const [researchNote, setResearchNote] = useState<{ text: string; error: boolean } | null>(null);
  const researchingRef = useRef(false);
  // Where a finished research run shows its result; brought into view so the outcome is not missed.
  const resultRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!researching) resultRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [researching, researchNote]);
  const tickedRef = useRef<string[]>([]);
  // The estate and person on screen now, so a result for another one is dropped.
  const scopeRef = useRef("");
  // Bumped when this view closes; a result that arrives later is dropped.
  const genRef = useRef(0);
  useEffect(() => {
    const gen = genRef;
    return () => {
      gen.current += 1;
    };
  }, []);

  scopeRef.current = `${estate.key}:${profile.personId ?? ""}`;

  const setCard = useCallback((next: AskCard | null) => {
    cardRef.current = next;
    setCardState(next);
  }, []);
  const patchCard = useCallback(
    (id: string, patch: Partial<AskCard>) => {
      if (cardRef.current?.id === id) setCard({ ...cardRef.current, ...patch });
    },
    [setCard],
  );

  const { confirm } = useCardConfirm({
    estateKey: estate.key,
    stateOf: (id) => (cardRef.current?.id === id ? cardRef.current.state : undefined),
    patch: patchCard,
    generation: () => genRef.current,
    onUnauthorized,
    extras: (c) =>
      c.signed.proposal.kind === "apply_research" ? { ticked: tickedRef.current, text: c.text } : {},
    onDone: (card) => {
      // The note box is emptied only once the note is saved.
      if (card.signed.proposal.kind === "add_note") setNote("");
      reload();
    },
  });

  const working = cardState?.state === "working";
  const busy = proposing || working || researching;
  // The profile stays live under Ask: while Ask is busy nothing here may start a write or a model
  // call (one write at a time). Not reported through onBusy: that is this view's own work.
  const { askBusy } = useAskPage();
  const held = busy || askBusy;
  // Research must not replace open work: an open card or an open note, stage or edit panel.
  const openWork = cardState?.state === "open" || panel !== null;
  useEffect(() => {
    onBusy?.(busy);
    setViewBusy?.(busy);
    return () => {
      onBusy?.(false);
      setViewBusy?.(false);
    };
  }, [busy, onBusy, setViewBusy]);

  // Keep the parent's copy of what is typed current. Only the open editor's values and the note count.
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;
  useEffect(() => {
    const key = draftKey ?? "";
    onDraftRef.current?.(
      panel === "edit"
        ? { for: key, panel: "edit", note, values }
        : note !== ""
          ? { for: key, panel: "note", note, values: {} }
          : null,
    );
  }, [panel, note, values, draftKey]);

  const isCompany = p.kind === "company";
  // Edits address the person or company itself. Notes and stage moves address the timeline's member;
  // a person filed under a company is resolved by the server to the company's member.
  const editTarget: Target = isCompany ? { orgId: p.orgId ?? undefined } : { personId: p.personId ?? undefined };
  const timelineTarget: Target =
    p.member && (isCompany || p.memberOf === "self")
      ? { memberId: p.member.memberId }
      : isCompany
        ? {}
        : { personId: p.personId ?? undefined };
  const canNote = !isCompany || p.member !== null;
  const canMove = p.memberOf !== null && p.member !== null;
  // A company that is not on the pipeline has no timeline to log to, so it offers no changes at all.
  const offline = isCompany && p.member === null;

  async function propose(body: Omit<ProposeBody, "estate">) {
    if (proposingRef.current || held) return;
    proposingRef.current = true;
    setProposing(true);
    setRefusal(null);
    const gen = genRef.current;
    try {
      const res = await proposeChange({ estate: estate.key, ...body });
      if (gen !== genRef.current) return;
      if (res.status === 401) {
        onUnauthorized();
      } else if (res.status === 200 && res.body && "ok" in res.body) {
        if (res.body.ok) {
          const signed = res.body.signed;
          const next: AskCard = { id: crypto.randomUUID(), signed, text: signed.text ?? body.text ?? "", state: "open" };
          setCard(next);
          setPanel(null);
          // A note, a stage move or the High priority switch is one deliberate action on this
          // profile: it is carried out straight away, with no second step. The card shows the result,
          // and Confirm only as a retry if the save fails. Edits to details still wait for Confirm.
          if (signed.proposal.kind !== "update_details" && signed.proposal.kind !== "apply_research") void confirm(next);
        } else {
          setRefusal(res.body.reason);
        }
      } else {
        setRefusal(FAILURE);
      }
    } catch {
      if (gen === genRef.current) setRefusal(FAILURE);
    } finally {
      proposingRef.current = false;
      if (gen === genRef.current) setProposing(false);
    }
  }

  async function research() {
    if (researchingRef.current || held || openWork || !p.personId) return;
    researchingRef.current = true;
    setResearching(true);
    setResearchNote(null);
    const gen = genRef.current;
    const scope = scopeRef.current;
    const stale = () => gen !== genRef.current || scope !== scopeRef.current;
    try {
      const res = await researchContact({ estate: estate.key, personId: p.personId });
      if (stale()) return;
      if (res.status === 401) {
        onUnauthorized();
      } else if (res.status === 200 && res.body && "status" in res.body) {
        if (res.body.status === "findings") {
          const signed = res.body.signed;
          tickedRef.current = [];
          setPanel(null);
          setCard({ id: crypto.randomUUID(), signed, text: res.body.summary, state: "open" });
        } else {
          setResearchNote({ text: res.body.message, error: false });
        }
      } else {
        setResearchNote({ text: claudeFailureText(res.body, "Research cannot run") ?? RESEARCH_FAILURE, error: true });
      }
    } catch {
      if (!stale()) setResearchNote({ text: RESEARCH_FAILURE, error: true });
    } finally {
      researchingRef.current = false;
      if (gen === genRef.current) setResearching(false);
    }
  }

  // The assistant's offer: research runs once for this request. The timer lets a development
  // double-mount settle first; the ref makes sure only one run ever starts.
  const autoRef = useRef(false);
  const researchRef = useRef(research);
  researchRef.current = research;
  useEffect(() => {
    if (!autoResearch) return;
    const timer = setTimeout(() => {
      if (autoRef.current) return;
      autoRef.current = true;
      onAutoResearchDone?.();
      void researchRef.current();
    }, 0);
    return () => clearTimeout(timer);
    // The request is consumed by onAutoResearchDone; only the flag matters here.
  }, [autoResearch]);

  function toggle(next: Exclude<Panel, null>) {
    if (busy) return;
    setRefusal(null);
    if (panel === next) return setPanel(null);
    if (next === "edit") {
      setValues(Object.fromEntries((isCompany ? COMPANY_FIELDS : PERSON_FIELDS).map((f) => [f, stored(p, f)])));
    }
    setPanel(next);
  }

  function review(newCompany: boolean) {
    // Always the form as it is now, so "It's a different company" never sends an older edit.
    const changes: Record<string, string> = {};
    for (const field of isCompany ? COMPANY_FIELDS : PERSON_FIELDS) {
      const next = (values[field] ?? "").trim();
      if (next !== stored(p, field).trim()) changes[field] = next;
    }
    if (Object.keys(changes).length === 0) return setRefusal("Nothing to change.");
    void propose({ kind: "update_details", target: editTarget, changes, ...(newCompany ? { newCompany: true } : {}) });
  }

  // Editing a field clears a refusal that was about the form as it was.
  function edit(field: string, value: string) {
    setRefusal(null);
    setValues((v) => ({ ...v, [field]: value }));
  }

  // The note's microphone: what is spoken is added after what is already typed; typing takes over.
  const noteBaseRef = useRef("");
  const noteBoxRef = useRef<HTMLTextAreaElement>(null);
  const [micHint, setMicHint] = useState(false);
  const dictation = useDictation((spoken) => {
    const base = noteBaseRef.current.trim() === "" ? "" : `${noteBaseRef.current.trimEnd()} `;
    setNote(`${base}${spoken.trimStart()}`.slice(0, MAX_NOTE));
  });
  // The microphone listens only while the note box is on screen: closing the box ends the session.
  const cancelDictation = useRef(dictation.cancel);
  cancelDictation.current = dictation.cancel;
  useEffect(() => {
    if (panel !== "note") cancelDictation.current();
  }, [panel]);
  const noteBlank = note.trim() === "";
  const noteTooLong = note.length > MAX_NOTE;
  const buttons: { key: Exclude<Panel, null>; label: string }[] = [
    ...(canNote ? [{ key: "note" as const, label: "Add note" }] : []),
    ...(offline ? [] : [{ key: "edit" as const, label: "Edit" }]),
  ];
  const refusalBlock = refusal ? (
    <div className="flex flex-col gap-2">
      <p role="alert" className={alertClass}>
        {refusal}
      </p>
      {refusal.includes(LOOKALIKE) && (
        <button type="button" className={secondaryButton} disabled={held} onClick={() => review(true)}>
          It&apos;s a different company
        </button>
      )}
    </div>
  ) : null;

  return (
    <div className="flex flex-col gap-3">
      {offline ? (
        <p className="px-1 text-[15px] text-neutral-600 dark:text-neutral-300">
          Not on the pipeline. Capture or add a person here to start a timeline.
        </p>
      ) : (
        <>
        <div className={`grid gap-2 ${lead?.length || buttons.length + (isCompany ? 0 : 1) === 3 ? "grid-cols-3" : "grid-cols-2"}`}>
          {buttons.map((b, i) => (
            <Fragment key={b.key}>
            <button
              key={b.key}
              type="button"
              aria-pressed={panel === b.key}
              disabled={busy}
              onClick={() => toggle(b.key)}
              className={`${secondaryButton} !px-2 ${panel === b.key ? "ring-2 ring-ms-blue dark:ring-ms-marigold" : ""}`}
            >
              {b.label}
            </button>
            {/* The profile's own buttons come right after the first one, so they share its row. */}
            {i === 0
              ? lead?.map((l) => (
                  <button key={l.label} type="button" disabled={busy} onClick={l.onClick} className={`${secondaryButton} !px-2`}>
                    {l.label}
                  </button>
                ))
              : null}
            </Fragment>
          ))}
          {!isCompany && (
            <button type="button" disabled={held || openWork} onClick={() => void research()} className={`${secondaryButton} !px-2`}>
              Research
            </button>
          )}
        </div>
        </>
      )}
      {researching && (
        <p
          role="status"
          className="flex items-center gap-3 break-words rounded-2xl border-2 border-ms-blue/40 bg-white p-4 text-[17px] font-medium text-neutral-900 dark:border-ms-marigold/40 dark:bg-ms-night-soft dark:text-white"
        >
          <MonsoonLoader className="h-10 w-10 shrink-0" />
          {`Researching ${p.name}${p.company ? ` at ${p.company}` : ""}...`}
        </p>
      )}
      {researchNote && (
        <div
          ref={resultRef}
          role={researchNote.error ? "alert" : "status"}
          className={`flex flex-col gap-1.5 rounded-2xl border-2 p-4 ${
            researchNote.error
              ? "border-red-600/50 bg-red-50 text-red-900 dark:border-[#8A2F2F] dark:bg-[#2B1414] dark:text-[#F3CFCF]"
              : "border-amber-600/50 bg-amber-50 text-amber-950 dark:border-[#8A6A1F] dark:bg-[#2B2210] dark:text-[#F3E2B8]"
          }`}
        >
          <p className="text-[13px] font-semibold">
            {researchNote.error ? "Research did not run" : "Research finished: nothing to add"}
          </p>
          <p className="break-words text-[17px] font-medium leading-snug">{researchNote.text}</p>
        </div>
      )}

      {panel === "note" && (
        <div className={panelBox}>
          <label htmlFor={`${ids}-note`} className="sr-only">
            Note text
          </label>
          <div className="flex items-start gap-1">
            <textarea
              id={`${ids}-note`}
              ref={noteBoxRef}
              rows={4}
              value={note}
              disabled={busy}
              placeholder="Type or dictate a note"
              onChange={(e) => {
                dictation.cancel();
                setNote(e.target.value);
              }}
              className="block w-full min-w-0 break-words rounded-xl bg-neutral-100 px-4 py-2.5 text-[17px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:bg-white/10 dark:text-white dark:placeholder:text-neutral-500"
            />
            <button
              type="button"
              aria-label={dictation.listening ? "Stop listening" : "Speak the note"}
              aria-pressed={dictation.listening}
              disabled={busy}
              onClick={() => {
                if (dictation.listening) return dictation.stop();
                noteBaseRef.current = note;
                if (dictation.start()) return setMicHint(false);
                setMicHint(true);
                noteBoxRef.current?.focus();
              }}
              className={`mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-40 ${
                dictation.listening
                  ? "bg-red-600 text-white active:bg-red-700"
                  : "text-ms-blue active:bg-neutral-100 dark:text-ms-marigold dark:active:bg-white/10"
              }`}
            >
              <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="3" width="6" height="11" rx="3" />
                <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
              </svg>
            </button>
          </div>
          {dictation.listening ? (
            <p role="status" className="px-1 text-[15px] font-medium text-red-600 dark:text-red-400">
              Listening... Tap the microphone to stop.
            </p>
          ) : dictation.error ? (
            <p role="alert" className="px-1 text-[15px] font-medium text-red-600 dark:text-red-400">
              {dictation.error === "denied" ? MIC_DENIED : MIC_FAILED}
            </p>
          ) : micHint ? (
            <p className="px-1 text-[15px] text-neutral-600 dark:text-neutral-300">{KEYBOARD_HINT}</p>
          ) : null}
          {noteTooLong && <p role="alert" className={alertClass}>{`Notes can be up to ${MAX_NOTE} characters.`}</p>}
          {refusalBlock}
          <button
            type="button"
            className={primaryButton}
            disabled={held || noteBlank || noteTooLong}
            onClick={() => {
              dictation.cancel();
              void propose({ kind: "add_note", target: timelineTarget, text: note.trim() });
            }}
          >
            Save note
          </button>
        </div>
      )}

      {/* The stage chooser: opened by the stage bubble under the name and drawn right there. One tap moves the stage. */}
      {stagePick?.open === "role" && stagePick.slot && p.memberOf === "self" && p.member
        ? createPortal(
            <div className={panelBox}>
              <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Contact type</p>
              <div className="flex flex-col gap-2">
                {estate.roles.map((r) => {
                  const current = r.key === p.member?.role;
                  return (
                    <button
                      key={r.key}
                      type="button"
                      disabled={held || openWork}
                      onClick={() => {
                        stagePick.close();
                        // Choosing the type it already is keeps it: nothing is sent.
                        if (!current) void propose({ kind: "set_role", target: timelineTarget, role: r.key });
                      }}
                      className={`${secondaryButton} flex items-center justify-between gap-2 text-left`}
                    >
                      <span className="break-words">{r.label}</span>
                      {current && <span className="shrink-0 text-[14px] text-neutral-500 dark:text-neutral-400">Current</span>}
                    </button>
                  );
                })}
              </div>
            </div>,
            stagePick.slot,
          )
        : null}
      {stagePick?.open === "priority" && stagePick.slot && p.memberOf === "self" && p.member
        ? createPortal(
            <div className={panelBox}>
              <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Priority</p>
              <div className="flex flex-col gap-2">
                {PRIORITY_CHOICES.map((c) => {
                  const current = (p.member?.priority ?? null) === c.key;
                  return (
                    <button
                      key={c.label}
                      type="button"
                      disabled={held || openWork}
                      onClick={() => {
                        stagePick.close();
                        // Choosing the priority it already has keeps it: nothing is sent.
                        if (!current) void propose({ kind: "set_priority", target: timelineTarget, priority: c.key });
                      }}
                      className={`${secondaryButton} flex items-center justify-between gap-2 text-left`}
                    >
                      <span className="break-words">{c.label}</span>
                      {current && <span className="shrink-0 text-[14px] text-neutral-500 dark:text-neutral-400">Current</span>}
                    </button>
                  );
                })}
              </div>
            </div>,
            stagePick.slot,
          )
        : null}
      {stagePick?.open === "group" && stagePick.slot && p.memberOf === "self" && p.member && p.group
        ? createPortal(
            <div className={panelBox}>
              <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Group</p>
              <div className="flex flex-col gap-2">
                {GROUP_CHOICES.map((c) => {
                  const current = p.group === c.key;
                  return (
                    <button
                      key={c.key}
                      type="button"
                      disabled={held || openWork}
                      onClick={() => {
                        stagePick.close();
                        // Choosing the group it is already in keeps it: nothing is sent.
                        if (!current) void propose({ kind: "set_group", target: timelineTarget, group: c.key });
                      }}
                      className={`${secondaryButton} flex items-center justify-between gap-2 text-left`}
                    >
                      <span className="break-words">{c.label}</span>
                      {current && <span className="shrink-0 text-[14px] text-neutral-500 dark:text-neutral-400">Current</span>}
                    </button>
                  );
                })}
              </div>
            </div>,
            stagePick.slot,
          )
        : null}
      {stagePick?.open === "stage" && stagePick.slot && canMove
        ? createPortal(
            <div className={panelBox}>
              <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Move to</p>
              <div className="flex flex-col gap-2">
                {p.stages.map((s) => {
                  const current = s.key === p.member?.stage;
                  return (
                    <button
                      key={s.key}
                      type="button"
                      disabled={held || openWork || current}
                      onClick={() => {
                        stagePick.close();
                        void propose({ kind: "move_stage", target: timelineTarget, stage: s.key });
                      }}
                      className={`${secondaryButton} flex items-center justify-between gap-2 text-left`}
                    >
                      <span className="break-words">{s.label}</span>
                      {current && <span className="shrink-0 text-[14px] text-neutral-500 dark:text-neutral-400">Current</span>}
                    </button>
                  );
                })}
              </div>
            </div>,
            stagePick.slot,
          )
        : null}
      {/* A stage move that was refused has no panel of its own to say so. */}
      {panel === null && refusal && !cardState ? refusalBlock : null}

      {panel === "edit" && (
        <div className={panelBox}>
          <div className="-mx-4 flex flex-col divide-y divide-black/5 dark:divide-white/10">
            {(isCompany ? COMPANY_FIELDS : PERSON_FIELDS).map((field) => {
              const id = `${ids}-${field}`;
              const common = {
                id,
                value: values[field] ?? "",
                maxLength: MAX_VALUE,
                disabled: busy,
                autoComplete: "off",
                className: fieldInput,
              };
              return (
                <div key={field}>
                  <label htmlFor={id} className={fieldLabel}>
                    {DETAIL_LABELS[field]}
                  </label>
                  {field === "phone" ? (
                    <textarea rows={2} {...common} onChange={(e) => edit(field, e.target.value)} />
                  ) : (
                    <input
                      type="text"
                      inputMode={field === "email" ? "email" : field === "linkedin" || field === "website" ? "url" : undefined}
                      autoCapitalize="off"
                      autoCorrect="off"
                      spellCheck={false}
                      {...common}
                      onChange={(e) => edit(field, e.target.value)}
                    />
                  )}
                </div>
              );
            })}
          </div>
          {refusalBlock}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => toggle("edit")}>
              Cancel
            </button>
            <button type="button" className={secondaryButton} disabled={held} onClick={() => review(false)}>
              Review changes
            </button>
          </div>
        </div>
      )}

      {cardState && cardState.signed.proposal.kind === "apply_research" && (
        <div ref={resultRef}>
        <ResearchCard
          key={cardState.id}
          signed={cardState.signed}
          summary={cardState.text}
          roleLabel={researchRoleLabel(estate, cardState.signed.proposal.addsToPipeline)}
          state={cardState.state}
          message={cardState.message}
          blocked={askBusy}
          onSave={(ticked, summary) => {
            if (cardRef.current?.state !== "open" || askBusy) return;
            tickedRef.current = ticked;
            const next = { ...cardRef.current, text: summary };
            setCard(next);
            void confirm(next);
          }}
          onDiscard={() => {
            if (cardRef.current?.state === "open") setCard(null);
          }}
        />
        </div>
      )}
      {cardState && cardState.signed.proposal.kind !== "apply_research" && (
        <ChangeCard
          card={cardState}
          onText={(text) => patchCard(cardState.id, { text })}
          onConfirm={() => {
            if (!askBusy) void confirm(cardState);
          }}
          blocked={askBusy}
          onCancel={() => {
            const open = cardRef.current;
            if (open?.state !== "open") return;
            patchCard(cardState.id, { state: "cancelled", message: undefined });
            if (open.signed.proposal.kind === "add_note") {
              // The note goes back into the note box, as it stood on the card.
              setNote(open.text);
              setPanel("note");
            }
          }}
        />
      )}

      {onAsk && (
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => onAsk(`About ${p.name}: `)}>
          Ask about this contact
        </button>
      )}
    </div>
  );
}
