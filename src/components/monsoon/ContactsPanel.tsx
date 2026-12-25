"use client";

import { useEffect, useRef, useState } from "react";
import type { ContactHit } from "@/lib/monsoon/contacts";
import type { ShownContact } from "@/lib/monsoon/ask/show";
import type { ImportInfo, SiftHit, Sort, StageInfo } from "@/lib/monsoon/sift";
import AskList from "./AskList";
import MonsoonLoader from "./MonsoonLoader";
import { readKeptContacts, storeKeptContacts } from "./listCache";
import { loadImportContacts, loadImports, searchContacts, type ContactsReply, type EstateInfo, type GroupChoice, type Sift, type Todo } from "./api";
import type { AskViewing } from "./AskPanel";
import ProfileActions, { type ProfileDraft } from "./ProfileActions";
import ProfileView, { roleLabel } from "./ProfileView";
import { shortDay, stageLabel } from "./labels";

export { shortDay };
import { card, fieldInput, fieldLabel, secondaryButton } from "./styles";

export type ContactTarget = { memberId?: string; personId?: string; orgId?: string };
/** `draft` is what was typed in the open profile (an edit form or a note); it belongs to that contact only. */
/** `autoResearch` asks the open profile to start research once it has loaded; the profile reports it consumed. */
/** `high` and `sort` are how the list is sifted; they stay as set while the app is open. */
/** `flip` runs the chosen sort the other way; `stage` keeps only the contacts in that stage (absent or null for all). */
/** `importLabel` is the bulk import whose contacts are listed instead of everyone; absent or null for none. */
export type ContactsState = {
  query: string;
  open: ContactTarget | null;
  draft?: ProfileDraft | null;
  autoResearch?: boolean;
  high?: boolean;
  sort?: Sort;
  flip?: boolean;
  stage?: string | null;
  /** Which groups the list shows; absent for the default (the ones switched on for Contacts). */
  group?: GroupChoice;
  importLabel?: string | null;
  /** Desktop layout: the contacts an Ask answer listed, shown in place of the search list; absent or null for none. */
  askList?: { title: string; contacts: ShownContact[] } | null;
};
export const EMPTY_CONTACTS: ContactsState = { query: "", open: null, draft: null };

const targetKey = (t: ContactTarget) => `${t.memberId ?? ""}|${t.personId ?? ""}|${t.orgId ?? ""}`;

/** The state with another contact (or none) open; a draft typed for a different contact is dropped. */
export function withOpen(s: ContactsState, open: ContactTarget | null): ContactsState {
  const keep = open !== null && s.open !== null && targetKey(open) === targetKey(s.open);
  return { ...s, open, draft: keep ? s.draft : null, autoResearch: false };
}

/** True when the list asked for is the plain one: no filter, no order of its own, no import. */
function isPlain(s: ContactsState): boolean {
  return !s.high && (s.sort ?? "recent") === "recent" && !s.stage && (s.group ?? "default") === "default" && !s.importLabel;
}

/** True when an answer says this CRM has groups (a filter, the note, or a row carrying its group). */
function showsGroups(reply: ContactsReply): boolean {
  return Array.isArray(reply.groupFilter) || reply.allShown === true || reply.contacts.some((c) => c.member?.group);
}

/** The state with that person's profile open and research to start on it. */
export function withOpenResearch(s: ContactsState, personId: string): ContactsState {
  return { ...withOpen(s, { personId }), autoResearch: true };
}

const DEBOUNCE_MS = 250;
const SORT_LABELS: { key: Sort; label: string }[] = [
  { key: "recent", label: "Recent" },
  { key: "next", label: "Next action" },
  { key: "last", label: "Last action" },
  { key: "stage", label: "Stage" },
];
// Which way each sort runs: as first chosen, and reversed.
const SORT_WAYS: Record<Exclude<Sort, "recent">, [string, string]> = {
  next: ["Soonest first", "Furthest out first"],
  last: ["Most recent first", "Longest ago first"],
  stage: ["First stage first", "Last stage first"],
};
const DUE_WORDS: Partial<Record<string, string>> = { overdue: "overdue", today: "today" };

// The two work lines every row carries: blank fields show as a dash.
function workLines(hit: SiftHit): { next: string; last: string; overdue: boolean } {
  const w = hit.work ?? null;
  const next = w?.nextAction
    ? [w.nextAction, w.nextActionDate ? shortDay(w.nextActionDate) : null, DUE_WORDS[w.due] ?? null].filter(Boolean).join(" · ")
    : "—";
  const last = w?.lastKind && w.lastAt ? `${w.lastKind.charAt(0).toUpperCase()}${w.lastKind.slice(1)} · ${shortDay(w.lastAt)}` : "—";
  return { next, last, overdue: w?.due === "overdue" };
}
const FAILURE = "Could not load contacts. Check signal.";
const GROUP_OPTIONS: [GroupChoice, string][] = [
  ["default", "Default"],
  ["relationship", "Relationships"],
  ["intel", "Intel"],
  ["audience", "Audience"],
  ["all", "All"],
];

type Phase = "loading" | "ready" | "failed";

function lines(hit: ContactHit, estate: EstateInfo): [string | null, string] {
  const second = hit.kind === "company" ? "Company" : [hit.title, hit.company].filter(Boolean).join(" · ") || null;
  const third =
    hit.member && hit.memberOf === "self"
      ? `${roleLabel(estate, hit.member.role)} · ${stageLabel(hit.member.stage)}`
      : hit.memberOf === "company"
        ? `filed under ${hit.company ?? "its company"}`
        : "on file, not on the pipeline";
  return [second, third];
}

// What opening a row asks the server for; null when the row has no usable id (then it is not tappable).
function targetOf(hit: ContactHit): ContactTarget | null {
  if (hit.kind === "person") return hit.personId ? { personId: hit.personId } : null;
  if (hit.orgId) return { orgId: hit.orgId };
  return hit.member ? { memberId: hit.member.memberId } : null;
}

export default function ContactsPanel({
  estate,
  state,
  onChange,
  onUnauthorized,
  onBusy,
  onAsk,
  onViewing,
  reloadSignal,
  onPrepare,
  onAddTodo,
}: {
  estate: EstateInfo;
  state: ContactsState;
  onChange: (next: ContactsState | ((prev: ContactsState) => ContactsState)) => void;
  onUnauthorized: () => void;
  /** True while a profile action is proposing or confirming a change. */
  onBusy?: (busy: boolean) => void;
  /** Switches to Ask with the given draft. */
  onAsk?: (text: string) => void;
  /** The loaded open profile, for Ask; null when none is on screen. */
  onViewing?: (viewing: AskViewing | null) => void;
  /** A change to this number re-reads what is on screen: the open profile, or the list. */
  reloadSignal?: number;
  /** Prepare me on a to-do shown on a profile. */
  onPrepare?: (todo: Todo) => void;
  /** Add to-do on a row of the Ask list; absent for a CRM without to-dos. */
  onAddTodo?: (contact: ShownContact) => void;
}) {
  // The plain list (no search, no filter, no import) kept in this browser from last time shows at
  // once, dimmed, until the fresh one arrives.
  const [kept] = useState(() =>
    isPlain(state) && state.query.trim().length < 2 ? readKeptContacts(estate.key) : null,
  );
  const [hits, setHits] = useState<SiftHit[]>(kept?.contacts ?? []);
  const [total, setTotal] = useState<number | null>(typeof kept?.total === "number" ? kept.total : null);
  const high = state.high === true;
  const sort: Sort = state.sort ?? "recent";
  const flip = state.flip === true && sort !== "recent";
  const stage = state.stage || null;
  const group: GroupChoice = state.group ?? "default";
  const sifted = high || sort !== "recent" || stage !== null || group !== "default";
  // Groups exist on this CRM once an answer says so (a filter, the note, or a row carrying its group); never on a v2 CRM.
  const [grouped, setGrouped] = useState(() => kept !== null && showsGroups(kept));
  const [allShown, setAllShown] = useState(kept?.allShown === true);
  const [phase, setPhase] = useState<Phase>("loading");
  const [tick, setTick] = useState(0);
  // The pipeline's bulk imports, for the Imports control; empty until known, and then there is no control.
  const [imports, setImports] = useState<ImportInfo[]>([]);
  // The pipeline's stages, for the Stage filter; they arrive with the imports.
  const [stages, setStages] = useState<StageInfo[]>([]);
  const importLabel = state.importLabel ?? null;
  // A fresh callback each render must not restart the search.
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  // The estate this panel last showed; on a change the old rows and any open profile (whose ids
  // belong to the old estate) are dropped before anything is rendered or requested for the new one.
  const shownEstate = useRef(estate.key);
  const estateChanged = shownEstate.current !== estate.key;
  useEffect(() => {
    if (shownEstate.current === estate.key) return;
    shownEstate.current = estate.key;
    // The other CRM's kept plain list, when the plain list is what will be asked for (the filters
    // below are cleared on the change; priority, order and the search text stay).
    const next = !high && sort === "recent" && state.query.trim().length < 2 ? readKeptContacts(estate.key) : null;
    setHits(next?.contacts ?? []);
    setTotal(typeof next?.total === "number" ? next.total : null);
    setGrouped(next !== null && showsGroups(next));
    setAllShown(next?.allShown === true);
    setPhase("loading");
    onChange((s) => ({ ...withOpen(s, null), importLabel: null, askList: null, stage: null, group: "default" }));
  });

  // The imports are asked for when the tab opens (and for another estate). A failure of any kind
  // leaves the tab without the control; the list itself says when the CRM cannot be reached.
  useEffect(() => {
    let live = true;
    setImports([]);
    setStages([]);
    void (async () => {
      try {
        const res = await loadImports(estate.key);
        if (!live || res?.status !== 200 || !res.body) return;
        if ("imports" in res.body && Array.isArray(res.body.imports)) setImports(res.body.imports);
        if ("stages" in res.body && Array.isArray(res.body.stages)) setStages(res.body.stages);
      } catch {
        // no control
      }
    })();
    return () => {
      live = false;
    };
  }, [estate.key]);
  const q = state.query.trim();
  const searching = q.length >= 2;
  // What an Ask answer listed stands in for the whole list: nothing is searched while it shows.
  const askList = !estateChanged && state.askList ? state.askList : null;
  const listing = state.open === null && !estateChanged && askList === null;
  // One import's contacts stand in for the list of everyone; the search does not apply to them.
  const importing = importLabel !== null && !estateChanged;
  const term = searching && !importing ? q : "";

  useEffect(() => {
    if (!listing) return;
    let live = true; // a response for an older query (or after leaving the list) is dropped
    setPhase("loading");
    const sift: Sift = { high, sort, ...(flip ? { flip } : {}), ...(stage !== null ? { stage } : {}), ...(group !== "default" ? { group } : {}) };
    const run = () =>
      (importLabel !== null
        ? loadImportContacts(estate.key, importLabel, sift)
        : sifted
          ? searchContacts(estate.key, term, sift)
          : searchContacts(estate.key, term)
      ).then(
        (res) => {
          if (!live) return;
          if (res.status === 401) return unauthorizedRef.current();
          if (res.status === 200 && "contacts" in res.body) {
            setHits(res.body.contacts);
            setAllShown(res.body.allShown === true);
            if (showsGroups(res.body)) setGrouped(true);
            if (importLabel === null && !sifted && term === "") storeKeptContacts(estate.key, res.body);
            setTotal(typeof res.body.total === "number" ? res.body.total : null);
            return setPhase("ready");
          }
          setPhase("failed");
        },
        () => {
          if (live) setPhase("failed");
        },
      );
    const timer = setTimeout(run, term ? DEBOUNCE_MS : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // reloadSignal: a change confirmed in Ask makes the rows (stage, next and last action) stale.
  }, [estate.key, term, tick, listing, high, sort, flip, stage, group, sifted, reloadSignal, importLabel]);

  const stageName = stage === null ? null : (stages.find((s) => s.key === stage)?.label ?? stageLabel(stage));
  // The empty list says what was asked for: "No high-priority contacts in Lead match ...".
  const none = `No ${high ? "high-priority " : ""}contacts${stageName ? ` in ${stageName}` : ""}`;

  const rows = estateChanged ? [] : hits;
  if (state.open && !estateChanged) {
    const open = state.open;
    return (
      <ProfileView
        key={targetKey(open)}
        estate={estate}
        target={open}
        onBack={() => onChange((s) => withOpen(s, null))}
        onOpen={(target) => onChange((s) => withOpen(s, target))}
        onUnauthorized={onUnauthorized}
        onLoadFailed={() => onChange((s) => (s.autoResearch ? { ...s, autoResearch: false } : s))}
        reloadSignal={reloadSignal}
        onPrepare={onPrepare}
        onLoaded={(p) => onViewing?.(p ? { target: open, name: p.name, company: p.kind === "person" ? p.company : null } : null)}
        actions={(profile, reload, setViewBusy, stagePick) => (
          <ProfileActions
            stagePick={stagePick}
            estate={estate}
            profile={profile}
            reload={reload}
            onUnauthorized={onUnauthorized}
            onBusy={onBusy}
            setViewBusy={setViewBusy}
            onAsk={onAsk}
            autoResearch={state.autoResearch === true}
            onAutoResearchDone={() => onChange((s) => (s.autoResearch ? { ...s, autoResearch: false } : s))}
            draftKey={targetKey(open)}
            initialDraft={state.draft}
            onDraft={(draft) => onChange((s) => (s.draft === draft || (!s.draft && !draft) ? s : { ...s, draft }))}
          />
        )}
      />
    );
  }

  if (askList) {
    return (
      <div className="flex flex-col gap-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <AskList
          title={askList.title}
          contacts={askList.contacts}
          onOpen={(target) => onChange((s) => withOpen(s, target))}
          onAddTodo={onAddTodo}
          onClose={() => onChange((s) => ({ ...s, askList: null }))}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {importing ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="break-words px-1 text-[16px] font-medium text-neutral-900 dark:text-white">{`Showing: ${importLabel}`}</p>
          <button type="button" className={secondaryButton} onClick={() => onChange((s) => ({ ...s, importLabel: null }))}>
            Show all
          </button>
        </div>
      ) : (
      <div className={`${card} flex items-center`}>
        <input
          type="text"
          inputMode="search"
          enterKeyHint="search"
          aria-label="Search contacts"
          placeholder={`Search ${estate.label}`}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={state.query}
          onChange={(e) => onChange((s) => ({ ...s, query: e.target.value }))}
          className="block min-h-[48px] w-full bg-transparent px-4 py-2.5 text-[17px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none dark:text-white dark:placeholder:text-neutral-500"
        />
        {state.query ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => onChange((s) => ({ ...s, query: "" }))}
            className="mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl text-neutral-500 active:bg-neutral-100 dark:text-neutral-400 dark:active:bg-white/10"
          >
            ×
          </button>
        ) : null}
      </div>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          aria-pressed={high}
          onClick={() => onChange((s) => ({ ...s, high: !high }))}
          className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl px-4 text-[16px] font-semibold ${
            high
              ? "bg-ms-blue text-white dark:bg-ms-marigold dark:text-ms-on-marigold"
              : "bg-neutral-200/80 text-neutral-700 dark:bg-white/10 dark:text-neutral-200"
          }`}
        >
          <span>High priority</span>
          <span aria-hidden="true" className="text-[14px] font-bold">
            {high ? "On" : "Off"}
          </span>
        </button>
        <div role="group" aria-label="Sort by" className="grid grid-cols-4 gap-1 rounded-xl bg-neutral-200/80 p-1 dark:bg-white/10">
          {SORT_LABELS.map((o) => (
            <button
              key={o.key}
              type="button"
              aria-pressed={sort === o.key}
              // The chosen sort tapped again runs the other way; another sort starts its usual way.
              onClick={() => onChange((s) => ({ ...s, sort: o.key, flip: o.key !== "recent" && (s.sort ?? "recent") === o.key ? !s.flip : false }))}
              className={`min-h-[44px] rounded-lg px-1 text-[14px] font-semibold leading-tight ${
                sort === o.key
                  ? "bg-white text-neutral-900 shadow-sm dark:bg-ms-night-line dark:text-white"
                  : "text-neutral-600 dark:text-neutral-300"
              }`}
            >
              {o.label}
              {sort === o.key && o.key !== "recent" ? (
                <span aria-hidden="true" className="ml-1 text-ms-blue dark:text-ms-marigold">
                  {(o.key === "last") === flip ? "↑" : "↓"}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        {sort !== "recent" ? (
          <p className="px-1 text-[14px] text-neutral-600 dark:text-neutral-400">{`${SORT_WAYS[sort][flip ? 1 : 0]}. Tap again to reverse.`}</p>
        ) : null}
        {stages.length > 0 || stage !== null ? (
          <div className={card}>
            <label htmlFor="contacts-stage" className={fieldLabel}>
              Stage
            </label>
            <select
              id="contacts-stage"
              value={stage ?? ""}
              onChange={(e) => onChange((s) => ({ ...s, stage: e.target.value === "" ? null : e.target.value }))}
              className={`${fieldInput} appearance-none`}
            >
              <option value="">All stages</option>
              {/* The stage being shown is always a choice, even before the stages have loaded. */}
              {stage !== null && !stages.some((s) => s.key === stage) ? <option value={stage}>{stageName}</option> : null}
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {grouped || group !== "default" ? (
          <div className={card}>
            <label htmlFor="contacts-group" className={fieldLabel}>
              Group
            </label>
            <select
              id="contacts-group"
              value={group}
              onChange={(e) => onChange((s) => ({ ...s, group: e.target.value as GroupChoice }))}
              className={`${fieldInput} appearance-none`}
            >
              {GROUP_OPTIONS.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {imports.length > 0 || importing ? (
          <div className={card}>
            <label htmlFor="contacts-import" className={fieldLabel}>
              Imports
            </label>
            <select
              id="contacts-import"
              value={importing ? importLabel : ""}
              onChange={(e) => onChange((s) => ({ ...s, importLabel: e.target.value === "" ? null : e.target.value, query: "" }))}
              className={`${fieldInput} appearance-none`}
            >
              <option value="">All contacts</option>
              {/* The import being shown is always a choice, even before the list of imports has loaded. */}
              {importing && !imports.some((i) => i.label === importLabel) ? <option value={importLabel}>{importLabel}</option> : null}
              {imports.map((i) => (
                <option key={i.label} value={i.label}>{`${i.label} (${i.count})`}</option>
              ))}
            </select>
          </div>
        ) : null}
      </div>

      {allShown ? (
        <p className="px-1 text-[14px] text-neutral-600 dark:text-neutral-400">Every group is switched off for Contacts, so all are shown.</p>
      ) : null}

      {!searching && !sifted && !importing ? (
        <h2 className="px-1 text-sm font-semibold text-neutral-500 dark:text-neutral-400">
          Recent
        </h2>
      ) : null}

      {phase === "failed" ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="px-1 text-red-700 dark:text-red-300">
            {FAILURE}
          </p>
          <button type="button" onClick={() => setTick((n) => n + 1)} className={secondaryButton}>
            Retry
          </button>
        </div>
      ) : phase === "loading" && rows.length === 0 ? (
        <p className="flex items-center gap-2 px-1 text-neutral-500 dark:text-neutral-400">
          <MonsoonLoader className="h-7 w-7" />
          Loading…
        </p>
      ) : phase === "ready" && rows.length === 0 ? (
        <p className="px-1 text-neutral-500 dark:text-neutral-400">
          {importing
            ? `${none} in this import.`
            : searching
              ? `${none} match "${q}".`
              : high || stage !== null || group !== "default"
                ? `${none}.`
                : "No contacts yet."}
        </p>
      ) : (
        <ul className={`${card} divide-y divide-black/5 overflow-hidden dark:divide-white/10 ${phase === "loading" ? "opacity-60" : ""}`}>
          {rows.map((hit) => {
            const [second, third] = lines(hit, estate);
            const target = targetOf(hit);
            const work = workLines(hit);
            const rowClass = "flex min-h-[64px] w-full flex-col justify-center gap-0.5 px-4 py-2.5 text-left";
            const body = (
              <>
                  <span className="flex items-center gap-2">
                    <span className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{hit.name}</span>
                    {hit.work?.priority === "high" ? (
                      <span className="shrink-0 rounded-full bg-ms-blue px-2 py-0.5 text-[12px] font-bold text-white dark:bg-ms-marigold dark:text-ms-on-marigold">
                        High
                      </span>
                    ) : null}
                    {hit.member?.group === "intel" || hit.member?.group === "audience" ? (
                      <span
                        data-group-chip
                        className="shrink-0 rounded-full bg-neutral-200 px-2 py-0.5 text-[12px] font-semibold text-neutral-700 dark:bg-white/10 dark:text-neutral-200"
                      >
                        {hit.member.group === "intel" ? "Intel" : "Audience"}
                      </span>
                    ) : null}
                  </span>
                  {second ? <span className="break-words text-[15px] text-neutral-600 dark:text-neutral-300">{second}</span> : null}
                  <span className="break-words text-[14px] text-neutral-500 dark:text-neutral-400">{third}</span>
                  <span
                    className={`break-words text-[15px] ${
                      work.overdue ? "font-semibold text-red-700 dark:text-red-300" : "text-neutral-800 dark:text-neutral-100"
                    }`}
                  >
                    {`Next: ${work.next}`}
                  </span>
                  <span className="break-words text-[15px] text-neutral-800 dark:text-neutral-100">{`Last: ${work.last}`}</span>
              </>
            );
            return (
              <li key={`${hit.kind}:${hit.personId ?? hit.orgId ?? hit.member?.memberId ?? hit.name}`}>
                {target ? (
                  <button
                    type="button"
                    onClick={() => onChange((s) => withOpen(s, target))}
                    className={`${rowClass} active:bg-neutral-100 dark:active:bg-white/10`}
                  >
                    {body}
                  </button>
                ) : (
                  <div className={rowClass}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {phase === "ready" && total !== null && total > rows.length && rows.length > 0 ? (
        <p className="px-1 text-[14px] text-neutral-600 dark:text-neutral-400">
          {importing ? `Showing the first ${rows.length} of ${total}.` : `Showing ${rows.length} of ${total}. Search to find the rest.`}
        </p>
      ) : null}
    </div>
  );
}
