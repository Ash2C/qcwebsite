"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ContactHit } from "@/lib/monsoon/contacts";
import type { ShownContact } from "@/lib/monsoon/ask/show";
import type { ImportInfo, SiftHit, Sort, StageInfo } from "@/lib/monsoon/sift";
import AskList from "./AskList";
import ContactsExplorer, { exploreStops, type ExploreMemory } from "./ContactsExplorer";
import MonsoonLoader from "./MonsoonLoader";
import MonsoonView from "./MonsoonView";
import { usePageSwipe, useSwipe } from "./useSwipe";
import { readKeptContacts, storeKeptContacts } from "./listCache";
import { loadImportContacts, loadImports, searchContacts, type ContactsReply, type EstateInfo, type GroupChoice, type Sift, type Todo } from "./api";
import type { AskViewing } from "./AskPanel";
import ProfileActions, { type ProfileDraft } from "./ProfileActions";
import ProfileView, { roleLabel } from "./ProfileView";
import { shortDay, stageLabel } from "./labels";

export { shortDay };
import { card, chip, fieldInput, fieldLabel, secondaryButton } from "./styles";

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
  /** The Monsoon view (the pipeline drawn as dots, stage by stage) in place of the list; absent for the list. */
  view?: "list" | "monsoon";
  /** Phone layout: the search box is on screen (it is opened from the Search button beside Ask). */
  searchOpen?: boolean;
  /** The Monsoon view shows only the contacts of this role (the prospect type); absent or null for every role. */
  viewRole?: string | null;
  /** Desktop layout: the contacts an Ask answer listed, shown in place of the search list; absent or null for none. */
  askList?: { title: string; contacts: ShownContact[] } | null;
  /** Desktop layout: the explorer's filters, rows, place and unsaved typing, for the CRM it names. */
  explore?: ExploreMemory | null;
};
export const EMPTY_CONTACTS: ContactsState = { query: "", open: null, draft: null };
/** How the Contacts tab starts in the app: on the Monsoon view. */
export const START_CONTACTS: ContactsState = { ...EMPTY_CONTACTS, view: "monsoon" };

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


/**
 * A chip that opens the phone's own picker: the chip shows what is chosen, and the real selector
 * lies over it, unseen, so a tap anywhere on the chip opens it.
 */
function SelectChip({
  label,
  on,
  text,
  value,
  onPick,
  children,
}: {
  label: string;
  on: boolean;
  text: string;
  value: string;
  onPick(value: string): void;
  children: React.ReactNode;
}) {
  return (
    <div className={`relative ${chip(on)}`}>
      <span className="max-w-[11rem] truncate">{text}</span>
      <span aria-hidden="true" className="text-[11px]">
        ▾
      </span>
      {/* 16px text: a smaller selector makes the iPhone zoom the page when it opens. */}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onPick(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer appearance-none text-[16px] opacity-0"
      >
        {children}
      </select>
    </div>
  );
}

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
  explorer = false,
  onAskAbout,
  searchOnDemand,
  viewSwitchOutside,
  fullBleed = false,
  onOpenAsk,
  askDisabled,
  onClosed,
  onLeaveList,
  backLabel,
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
  /** Phone layout: the search box stays off screen until the Search button beside Ask opens it. */
  searchOnDemand?: boolean;
  /** The switch between the Monsoon view and the list is drawn by the app (the phone's top row), not here. */
  viewSwitchOutside?: boolean;
  /**
   * The phone: an open contact takes the whole screen (the app hides its top row and bottom bar), and
   * a swipe anywhere on it steps to the next or the one before, from the Monsoon view or the list.
   */
  fullBleed?: boolean;
  /** Called when the open contact is closed (the cross, a swipe down or back). */
  onClosed?: () => void;
  /** Called as a contact is opened from the list or the Monsoon view, while that is still on screen. */
  onLeaveList?: () => void;
  /** The open contact's back link, when closing goes somewhere other than the list. */
  backLabel?: string;
  /** Opens Ask from the full-screen contact, which has no bottom bar. */
  onOpenAsk?: () => void;
  askDisabled?: boolean;
  /** Add to-do on a row of the Ask list; absent for a CRM without to-dos. */
  onAddTodo?: (contact: ShownContact) => void;
  /** Desktop layout: the list is the explorer (stage tiles, filters, rows that open in place). */
  explorer?: boolean;
  /** Points Ask at a contact of the explorer (null: at nobody), and puts the cursor in its box. */
  onAskAbout?: (viewing: AskViewing | null, focus: boolean) => void;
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
  // How far down the page the list was when a contact was opened from it; going back to the list
  // returns there. Stepping between contacts does not change it; another CRM starts at the top.
  const listScroll = useRef(0);
  const hadOpen = useRef(state.open !== null);
  useLayoutEffect(() => {
    const open = state.open !== null;
    if (hadOpen.current && !open && listScroll.current > 0) {
      try {
        window.scrollTo(0, listScroll.current);
      } catch {
        // No scrolling here: the list just starts at the top.
      }
    }
    hadOpen.current = open;
  }, [state.open]);
  const shownEstate = useRef(estate.key);
  const estateChanged = shownEstate.current !== estate.key;
  useEffect(() => {
    if (shownEstate.current === estate.key) return;
    shownEstate.current = estate.key;
    listScroll.current = 0;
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
  // The explorer reads its own list; the Monsoon view, and a search typed over it, are as on the phone.
  const exploring = explorer && state.view !== "monsoon";
  const listing = state.open === null && !estateChanged && askList === null && !exploring;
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

  // How the screen was arrived at, for the slide: a contact opened from the Monsoon view comes in from
  // the right, and going back to the view brings it in from the left.
  const arrived = useRef<"opened" | "back" | null>(null);
  // The contacts of the stage a contact was opened from on the Monsoon view, in the order of its dots.
  const stageStops = useRef<ContactTarget[]>([]);
  const goBack = () => {
    arrived.current = state.view === "monsoon" && arrived.current === "opened" ? "back" : null;
    onChange((s) => withOpen(s, null));
    onClosed?.();
  };
  // On a contact opened from the Monsoon view, a quick swipe steps through that stage's contacts (left
  // for the next dot, right for the one before). A swipe down from the top of the contact goes back
  // to the view or the list, as a swipe down closes Ask. Opened from the list, a swipe to the right
  // goes back too.
  const nextSwipe = useRef<(() => void) | undefined>(undefined);
  const prevSwipe = useRef<(() => void) | undefined>(undefined);
  const cameFrom = useRef<"left" | "right">("right");
  const swipes = {
    onRight: () => (prevSwipe.current ?? goBack)(),
    onLeft: () => nextSwipe.current?.(),
    onDown: goBack,
  };
  const backSwipe = useSwipe(swipes);
  // Full screen, the swipe is listened for on the whole page, so a short contact has no dead space.
  usePageSwipe(swipes, fullBleed && state.open !== null && !estateChanged);

  const rows = estateChanged ? [] : hits;
  if (state.open && !estateChanged) {
    const open = state.open;
    // Where this contact sits among the rows that can be opened, for stepping to the one before or
    // after it. A row that cannot be opened is stepped over.
    const fromView = arrived.current === "opened";
    // Full screen, a swipe steps through the list's contacts as it does through a stage's.
    const stepping = fromView || fullBleed;
    const stops = fromView ? stageStops.current : exploring && askList === null ? exploreStops(state.explore) : askList === null ? rows.map(targetOf).filter((t): t is ContactTarget => t !== null) : [];
    const at = stops.findIndex((t) => targetKey(t) === targetKey(open));
    const stepTo = (i: number) => {
      const t = stops[i];
      return t ? () => onChange((s) => withOpen(s, t)) : undefined;
    };
    // Opened from the Monsoon view, a swipe to the left goes on to the next contact of that stage.
    const next = stepping ? stepTo(at + 1) : undefined;
    const prev = stepping ? stepTo(at - 1) : undefined;
    nextSwipe.current = next && (() => ((cameFrom.current = "right"), next()));
    // Before the first contact of the stage there is only the view to go back to.
    prevSwipe.current = prev && (() => ((cameFrom.current = "left"), prev()));
    return (
      <div {...(fullBleed ? {} : backSwipe)} className={`${stepping ? "-mx-1 overflow-x-clip px-1" : ""} ${fullBleed ? "flex flex-1 flex-col" : ""}`}>
      <div
        key={stepping ? targetKey(open) : "profile"}
        className={`${stepping ? (cameFrom.current === "left" ? "motion-safe:animate-ms-in-left" : "motion-safe:animate-ms-in-right") : ""} ${fullBleed ? "flex flex-1 flex-col" : ""}`}
      >
      <ProfileView
        key={targetKey(open)}
        step={at >= 0 ? { prev: stepTo(at - 1), next: stepTo(at + 1) } : undefined}
        fullBleed={fullBleed}
        columns={!fullBleed}
        onAsk={fullBleed ? onOpenAsk : undefined}
        askDisabled={askDisabled}
        run={at >= 0 ? { index: at, count: stops.length } : undefined}
        estate={estate}
        target={open}
        onBack={goBack}
        backLabel={backLabel}
        onOpen={(target) => onChange((s) => withOpen(s, target))}
        onUnauthorized={onUnauthorized}
        onLoadFailed={() => onChange((s) => (s.autoResearch ? { ...s, autoResearch: false } : s))}
        reloadSignal={reloadSignal}
        onPrepare={onPrepare}
        onLoaded={(p) => onViewing?.(p ? { target: open, name: p.name, company: p.kind === "person" ? p.company : null } : null)}
        actions={(profile, reload, setViewBusy, stagePick, lead) => (
          <ProfileActions
            lead={lead}
            stagePick={stagePick}
            estate={estate}
            profile={profile}
            reload={reload}
            onUnauthorized={onUnauthorized}
            onBusy={onBusy}
            setViewBusy={setViewBusy}
            // Full screen, Ask is in the contact's top row; the button under the actions is left out.
            onAsk={fullBleed ? undefined : onAsk}
            autoResearch={state.autoResearch === true}
            onAutoResearchDone={() => onChange((s) => (s.autoResearch ? { ...s, autoResearch: false } : s))}
            draftKey={targetKey(open)}
            initialDraft={state.draft}
            onDraft={(draft) => onChange((s) => (s.draft === draft || (!s.draft && !draft) ? s : { ...s, draft }))}
          />
        )}
      />
      </div>
      </div>
    );
  }

  if (askList) {
    return (
      <div className="flex flex-col gap-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <AskList
          title={askList.title}
          contacts={askList.contacts}
          onOpen={(target) => {
            onLeaveList?.();
            onChange((s) => withOpen(s, target));
          }}
          onAddTodo={onAddTodo}
          onClose={() => onChange((s) => ({ ...s, askList: null }))}
        />
      </div>
    );
  }

  if (exploring) {
    if (estateChanged) return null; // one render, until the old CRM's choices are cleared
    return (
      <ContactsExplorer
        key={estate.key}
        estate={estate}
        memory={state.explore ?? null}
        onMemory={(next) => onChange((s) => ({ ...s, explore: next(s.explore ?? null), stage: null }))}
        start={stage === null ? null : { stage, role: estate.roles.some((r) => r.key === state.viewRole) ? (state.viewRole as string) : "" }}
        group={group}
        onGroup={(g) => onChange((s) => ({ ...s, group: g }))}
        imports={imports}
        importLabel={importLabel}
        onImport={(label) => onChange((s) => ({ ...s, importLabel: label }))}
        onOpen={(target) => {
          arrived.current = null;
          onLeaveList?.();
          onChange((s) => withOpen(s, target));
        }}
        onAskAbout={onAskAbout}
        onUnauthorized={onUnauthorized}
        reloadSignal={reloadSignal}
      />
    );
  }

  // The Monsoon view takes the list's place; a search or an import list is always the list.
  const boardOn = state.view === "monsoon" && !searching && !importing;
  // The role asked for, if this CRM still has it.
  const viewRole = estate.roles.some((r) => r.key === state.viewRole) ? (state.viewRole as string) : "";

  return (
    <div className="flex flex-col gap-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {importing ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="break-words px-1 text-[16px] font-medium text-neutral-900 dark:text-white">{`Showing: ${importLabel}`}</p>
          <button type="button" className={secondaryButton} onClick={() => onChange((s) => ({ ...s, importLabel: null }))}>
            Show all
          </button>
        </div>
      ) : searchOnDemand && !state.searchOpen && state.query === "" ? null : (
      <div className={`${card} flex items-center`}>
        <input
          type="text"
          // Opened from the Search button: the keyboard comes up with it.
          autoFocus={searchOnDemand === true && state.searchOpen === true}
          onBlur={() => {
            if (searchOnDemand && state.query === "") onChange((s) => (s.searchOpen ? { ...s, searchOpen: false } : s));
          }}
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
        {state.query || searchOnDemand ? (
          <button
            type="button"
            aria-label={state.query ? "Clear search" : "Close search"}
            onClick={() => onChange((s) => ({ ...s, query: "", ...(searchOnDemand ? { searchOpen: false } : {}) }))}
            className="mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl text-neutral-500 active:bg-neutral-100 dark:text-neutral-400 dark:active:bg-white/10"
          >
            ×
          </button>
        ) : null}
      </div>
      )}

      {/* One row of chips, swiped sideways, so the list starts near the top of the screen. With the view
          switch in the app's top row, the Monsoon view has a row only for the Type choice. */}
      {viewSwitchOutside && boardOn && estate.roles.length <= 1 ? null : (
      <div className="flex gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {viewSwitchOutside ? null : (
        <button
          type="button"
          aria-pressed={state.view === "monsoon"}
          onClick={() => {
            arrived.current = null;
            onChange((s) => ({ ...s, view: s.view === "monsoon" ? "list" : "monsoon", query: "", importLabel: null }));
          }}
          className={chip(state.view === "monsoon")}
        >
          Monsoon view
        </button>
        )}
        {boardOn && estate.roles.length > 1 ? (
          <SelectChip
            label="Type"
            on={viewRole !== ""}
            text={viewRole === "" ? "Type" : (estate.roles.find((r) => r.key === viewRole)?.label ?? "Type")}
            value={viewRole}
            onPick={(v) => onChange((s) => ({ ...s, viewRole: v === "" ? null : v }))}
          >
            <option value="">All types</option>
            {estate.roles.map((r) => (
              <option key={r.key} value={r.key}>
                {r.label}
              </option>
            ))}
          </SelectChip>
        ) : null}
        {boardOn ? null : (
        <>
        <button
          type="button"
          aria-pressed={high}
          aria-label="High priority"
          onClick={() => onChange((s) => ({ ...s, high: !high }))}
          className={chip(high)}
        >
          High
        </button>
        <SelectChip
          label="Sort by"
          on={sort !== "recent"}
          text={sort === "recent" ? "Sort" : `${SORT_LABELS.find((o) => o.key === sort)?.label} ${(sort === "last") === flip ? "↑" : "↓"}`}
          value={sort === "recent" ? "recent" : `${sort}:${flip ? 1 : 0}`}
          onPick={(v) => {
            const [key, way] = v.split(":");
            onChange((s) => ({ ...s, sort: key as Sort, flip: way === "1" }));
          }}
        >
          <option value="recent">Recent</option>
          {SORT_LABELS.filter((o) => o.key !== "recent").flatMap((o) =>
            SORT_WAYS[o.key as Exclude<Sort, "recent">].map((way, i) => (
              <option key={`${o.key}:${i}`} value={`${o.key}:${i}`}>{`${o.label}: ${way.toLowerCase()}`}</option>
            )),
          )}
        </SelectChip>
        </>
        )}
        {!boardOn && (stages.length > 0 || stage !== null) ? (
          <SelectChip
            label="Stage"
            on={stage !== null}
            text={stage === null ? "Stage" : (stageName ?? "Stage")}
            value={stage ?? ""}
            onPick={(v) => onChange((s) => ({ ...s, stage: v === "" ? null : v }))}
          >
            <option value="">All stages</option>
            {/* The stage being shown is always a choice, even before the stages have loaded. */}
            {stage !== null && !stages.some((s) => s.key === stage) ? <option value={stage}>{stageName}</option> : null}
            {stages.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </SelectChip>
        ) : null}
        {!boardOn && (grouped || group !== "default") ? (
          <SelectChip
            label="Group"
            on={group !== "default"}
            text={group === "default" ? "Group" : (GROUP_OPTIONS.find(([key]) => key === group)?.[1] ?? "Group")}
            value={group}
            onPick={(v) => onChange((s) => ({ ...s, group: v as GroupChoice }))}
          >
            {GROUP_OPTIONS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </SelectChip>
        ) : null}
        {!boardOn && (imports.length > 0 || importing) ? (
          <SelectChip
            label="Imports"
            on={importing}
            text={importing ? (importLabel as string) : "Imports"}
            value={importing ? (importLabel as string) : ""}
            onPick={(v) => onChange((s) => ({ ...s, importLabel: v === "" ? null : v, query: "" }))}
          >
            <option value="">All contacts</option>
            {/* The import being shown is always a choice, even before the list of imports has loaded. */}
            {importing && !imports.some((i) => i.label === importLabel) ? <option value={importLabel as string}>{importLabel}</option> : null}
            {imports.map((i) => (
              <option key={i.label} value={i.label}>{`${i.label} (${i.count})`}</option>
            ))}
          </SelectChip>
        ) : null}
        {!boardOn && (sifted || importing) ? (
          <button
            type="button"
            onClick={() => onChange((s) => ({ ...s, high: false, sort: "recent", flip: false, stage: null, group: "default", importLabel: null }))}
            className={`${chip(false)} bg-transparent dark:bg-transparent`}
          >
            Clear
          </button>
        ) : null}
      </div>
      )}

      {allShown ? (
        <p className="px-1 text-[14px] text-neutral-600 dark:text-neutral-400">Every group is switched off for Contacts, so all are shown.</p>
      ) : null}

      {boardOn ? (
        <MonsoonView
          estate={estate}
          group={group}
          role={viewRole}
          slideIn={arrived.current === "back"}
          onOpen={(target, stage) => {
            arrived.current = "opened";
            cameFrom.current = "right";
            stageStops.current = stage;
            onLeaveList?.();
            onChange((s) => withOpen(s, target));
          }}
          onShowStage={(key) => onChange((s) => ({ ...s, view: "list", stage: key }))}
          onUnauthorized={onUnauthorized}
          reloadSignal={reloadSignal}
        />
      ) : (
      <>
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
                    onClick={() => {
                      // Where the list was, so going back to it lands on the same rows.
                      listScroll.current = typeof window === "undefined" ? 0 : window.scrollY;
                      onLeaveList?.();
                      onChange((s) => withOpen(s, target));
                    }}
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
      </>
      )}
    </div>
  );
}
