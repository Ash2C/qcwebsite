"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Profile } from "@/lib/monsoon/contacts";
import { actionLabel } from "@/lib/monsoon/rules";
import MonsoonLoader from "./MonsoonLoader";
import { loadProfile, type EstateInfo, type Todo } from "./api";
import { dropKeptProfile, readKeptProfile, storeKeptProfile } from "./listCache";
import { dropPage, keepPages, readPage } from "./pageStore";
import ProfileTodos from "./ProfileTodos";
import RunBar, { CloseButton } from "./RunBar";
import { localDate } from "./AskPanel";
import type { ContactTarget } from "./ContactsPanel";
import { stageLabel } from "./labels";
import { GROUP_SAVE_FAILURE, makeRelationship, moveUpDetail, notNow, type MoveOutcome } from "./groupMoves";
import { card, paneScrollbar, secondaryButton } from "./styles";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// "13 Nov 2026". A bare date is read as written; a timestamp is shown in the phone's local day.
export function formatDate(value: string): string {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (plain) return `${Number(plain[3])} ${MONTHS[Number(plain[2]) - 1]} ${plain[1]}`;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function roleLabel(estate: EstateInfo, key: string): string {
  return estate.roles.find((r) => r.key === key)?.label ?? key.replace(/_/g, " ");
}

// An http(s) URL for a stored value, adding https:// when it has no scheme; null for anything else.
function webHref(value: string): string | null {
  const text = value.trim();
  if (!text || /\s/.test(text)) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+:\d+(\/|$)/.test(text);
  try {
    const url = new URL(hasScheme ? text : `https://${text}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

const linkClass = "text-ms-blue underline-offset-2 hover:underline dark:text-ms-marigold";
const sectionHeading = "px-1 text-sm font-semibold text-neutral-500 dark:text-neutral-400";
const chip =
  "break-words rounded-full bg-ms-blue/10 px-3 py-1 text-sm font-semibold text-ms-blue dark:bg-ms-marigold/15 dark:text-ms-marigold";

const ADDRESS_BAD = /[\s@?&#<>"',;\u0000-\u001f\u007f]/;

// A mailto: href only for a plain address; null for anything that could carry extra recipients or a body.
function mailHref(value: string): string | null {
  const parts = value.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1] || ADDRESS_BAD.test(parts[0]) || ADDRESS_BAD.test(parts[1])) return null;
  return `mailto:${encodeURIComponent(parts[0])}@${encodeURIComponent(parts[1])}`;
}

export type PhoneSegment = { text: string; href: string | null };

// A phone number run: optional +, digits with spaces, dots, hyphens and brackets between them. It never
// crosses a comma, semicolon, slash, letter or line break, so lists and labels split it naturally.
const PHONE_RUN = /\+?\(?\d(?:[\d \t().-]*\d)?\)?/g;
// An extension right after a number is not dialled: it stays text beside the link.
const PHONE_EXT = /^[ \t]*(?:(?:x|ext\.?)[ \t]*|#)\d+/i;
// The trunk prefix "(0)" written right after a country code is not dialled internationally.
const TRUNK_ZERO = /^(\+\d{1,3}\)?[ \t.-]*)\(0\)/;
const isDigit = (c: string) => c >= "0" && c <= "9";
const isGap = (c: string) => c === " " || c === "\t";

// Cuts one run into the pieces that are each a number, with the text between them. A " - " and one to
// five digits closing the run, after a number of at least 10 digits, are an extension: plain text. Two numbers separated
// only by spaces, each side with at least 7 digits, are two pieces; where several gaps qualify the one
// that splits the digits most evenly wins (the later on a tie), and each half is cut again the same way.
// Every step is a single scan of its part and halves are about even, so the work stays near linear.
type Piece = { text: string; number: boolean };
function splitRun(run: string): Piece[] {
  const n = run.length;
  const pre = new Array<number>(n + 1).fill(0); // digits before each index
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + (isDigit(run[i]) ? 1 : 0);

  // The extension at the end, if any: gap, "-", gap, one to five digits and an optional ")".
  let end = n;
  let ext = "";
  let k = n;
  if (k > 0 && run[k - 1] === ")") k--;
  let m = k;
  while (m > 0 && isDigit(run[m - 1])) m--;
  if (k - m >= 1 && k - m <= 5 && m > 0 && isGap(run[m - 1])) {
    let g = m;
    while (g > 0 && isGap(run[g - 1])) g--;
    if (g > 0 && run[g - 1] === "-" && g - 1 > 0 && isGap(run[g - 2])) {
      let e = g - 1;
      while (e > 0 && isGap(run[e - 1])) e--;
      if (e > 0 && pre[e] >= 10) {
        end = e;
        ext = run.slice(e);
      }
    }
  }

  const cut = (a: number, b: number, out: Piece[]): void => {
    let best = -1;
    let bestEnd = 0;
    let bestDiff = Infinity;
    for (let i = a; i < b; i++) {
      if (!isGap(run[i])) continue;
      let j = i;
      while (j < b && isGap(run[j])) j++;
      const left = pre[i] - pre[a];
      const right = pre[b] - pre[j];
      const joined = (isDigit(run[i - 1]) || run[i - 1] === ")") && j < b && (isDigit(run[j]) || run[j] === "(");
      if (joined && left >= 7 && right >= 7 && Math.abs(left - right) <= bestDiff) {
        best = i;
        bestEnd = j;
        bestDiff = Math.abs(left - right);
      }
      i = j - 1;
    }
    if (best < 0) {
      out.push({ text: run.slice(a, b), number: true });
      return;
    }
    cut(a, best, out);
    out.push({ text: run.slice(best, bestEnd), number: false });
    cut(bestEnd, b, out);
  };

  const out: Piece[] = [];
  cut(0, end, out);
  if (ext) out.push({ text: ext, number: false });
  return out;
}

// The stored value as text and tappable numbers, in its original order and wording. A tel: href only
// ever holds an optional leading + and 7 to 15 digits; the visible text is always the stored text.
export function phoneSegments(value: string): PhoneSegment[] {
  const out: PhoneSegment[] = [];
  let at = 0;
  const push = (text: string, href: string | null) => {
    if (text) out.push({ text, href });
  };
  PHONE_RUN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PHONE_RUN.exec(value)) !== null) {
    push(value.slice(at, m.index), null);
    at = m.index + m[0].length;
    let lastLinked = false;
    for (const piece of splitRun(m[0])) {
      const dial = piece.text.replace(TRUNK_ZERO, "$1");
      const digits = dial.replace(/\D/g, "");
      const linkable = piece.number && digits.length >= 7 && digits.length <= 15;
      push(piece.text, linkable ? `tel:${piece.text.startsWith("+") ? "+" : ""}${digits}` : null);
      lastLinked = linkable;
    }
    if (lastLinked) {
      const ext = PHONE_EXT.exec(value.slice(at));
      if (ext) {
        push(ext[0], null);
        at += ext[0].length;
      }
    }
    PHONE_RUN.lastIndex = at;
  }
  push(value.slice(at), null);
  return out;
}

type Phase = "loading" | "ready" | "missing" | "failed";

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[44px] flex-col justify-center px-4 py-2">
      <dt className="text-xs font-medium text-neutral-500 dark:text-neutral-400">{label}</dt>
      <dd className="break-words text-[17px] text-neutral-900 dark:text-white">{children}</dd>
    </div>
  );
}

function ExternalLink({ value }: { value: string }) {
  const href = webHref(value);
  return href ? (
    <a href={href} target="_blank" rel="noreferrer noopener" className={linkClass}>
      {value}
    </a>
  ) : (
    <>{value}</>
  );
}

/** How many timeline entries show before "Show all". */
const TIMELINE_FIRST = 3;
const quickAction =
  "flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-neutral-100 px-4 text-[16px] font-medium text-ms-blue active:bg-neutral-200 dark:bg-white/10 dark:text-ms-marigold dark:active:bg-white/20";
const stepButton =
  "flex h-11 w-11 items-center justify-center rounded-full text-[24px] leading-none text-ms-blue active:bg-neutral-100 disabled:opacity-30 dark:text-ms-marigold dark:active:bg-white/10";

/** One note: a long one shows its first lines until More is tapped. */
function Note({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 280 || text.split("\n").length > 4;
  return (
    <div className="flex flex-col items-start gap-1">
      <p className={`whitespace-pre-wrap break-words text-[16px] text-neutral-900 dark:text-white ${long && !open ? "line-clamp-4" : ""}`}>{text}</p>
      {long ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${linkClass} min-h-[44px] text-[15px] font-medium`}>
          {open ? "Less" : "More"}
        </button>
      ) : null}
    </div>
  );
}

/** Which chooser is open (the type bubble's or the stage bubble's) and where it is drawn: right under the bubbles. */
export type StagePick = { open: Picking; slot: HTMLElement | null; close: () => void };
type Picking = "role" | "stage" | "priority" | "group" | null;
type Page = "now" | "history" | "details";
const PAGES: { key: Page; label: string }[] = [
  { key: "now", label: "Now" },
  { key: "history", label: "History" },
  { key: "details", label: "Details" },
];

const GROUP_NAME = { relationship: "Relationship", intel: "Intel", audience: "Audience" } as const;

/** "High priority", "Medium priority", "Low priority" or "No priority". */
export function priorityLabel(priority: string | null | undefined): string {
  return priority ? `${priority.charAt(0).toUpperCase()}${priority.slice(1)} priority` : "No priority";
}

export default function ProfileView({
  estate,
  target,
  onBack,
  onOpen,
  onUnauthorized,
  onLoadFailed,
  actions,
  onLoaded,
  reloadSignal,
  onPrepare,
  step,
  fullBleed = false,
  run,
  onAsk,
  askDisabled = false,
  backLabel = "‹ Contacts",
  columns = false,
}: {
  /** The desktop layout: from `xl:` the timeline stands in its own column at the right. */
  columns?: boolean;
  askDisabled?: boolean;
  /** The text of the back link, which says where it goes; the phone's close button has none. */
  backLabel?: string;
  /** Opens Ask; the full-screen contact has no bottom bar, so its top row offers it. */
  onAsk?: () => void;
  /**
   * The phone's full-screen contact: a cover for deciding what to do next (who it is, the next step,
   * the last thing that happened, and the buttons), with History and Details one tap away.
   */
  fullBleed?: boolean;
  /** Where this contact stands in the run it was opened from (a stage's dots, the list), from 0. */
  run?: { index: number; count: number };
  estate: EstateInfo;
  target: ContactTarget;
  onBack: () => void;
  onOpen: (target: ContactTarget) => void;
  onUnauthorized: () => void;
  /** Called when the profile load ends in sign-in (401), not found or a failure. */
  onLoadFailed?: () => void;
  /**
   * Steps to the contact before or after this one in the list it was opened from; absent when it
   * was opened from somewhere else, and an end of the list has no step that way.
   */
  step?: { prev?: () => void; next?: () => void };
  /** Renders the profile's actions; `setBusy(true)` locks this view's own navigation until it is released. */
  actions?: (
    profile: Profile,
    reload: () => void,
    setBusy: (busy: boolean) => void,
    stagePick: StagePick,
    /** On the full-screen contact: buttons for the profile's own work (a to-do, a stage move), to stand beside Add note. */
    lead?: { label: string; onClick: () => void }[],
  ) => ReactNode;
  /** The profile now on screen, or null while there is none (loading, missing, failed, closed). */
  onLoaded?: (profile: Profile | null) => void;
  /** A change to this number re-reads the profile. */
  reloadSignal?: number;
  /** Prepare me on one of this contact's to-dos. */
  onPrepare?: (todo: Todo) => void;
}) {
  // The stage bubble under the name opens the stage chooser right there. The chooser itself is drawn
  // by the actions (they own the change), into `stageSlot`.
  const [picking, setPicking] = useState<Picking>(null);
  // The full-screen contact's page, and the count that opens its form for a new to-do.
  const [page, setPage] = useState<Page>("now");
  const [addTodo, setAddTodo] = useState(0);
  const stageOpen = picking === "stage";
  const [stageSlot, setStageSlot] = useState<HTMLDivElement | null>(null);
  const closeStage = useCallback(() => setPicking(null), []);
  const [actionBusy, setActionBusy] = useState(false);
  // The move-up line's buttons: one at a time; a dismissed or moved flag is hidden at once.
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveDone, setMoveDone] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  // The page kept in this browser from the last time this contact was open shows at once; the read
  // below replaces it.
  const [profile, setProfile] = useState<Profile | null>(() => readKeptProfile(estate.key, target));
  // The timeline opens on its newest entries; the rest show when asked for.
  const [allTimeline, setAllTimeline] = useState(false);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const loadFailedRef = useRef(onLoadFailed);
  loadFailedRef.current = onLoadFailed;
  const { memberId, personId, orgId } = target;

  async function moveUp(flagged: string, make: boolean) {
    if (moving) return;
    setMoving(true);
    setMoveError(null);
    let out: MoveOutcome;
    try {
      out = await (make ? makeRelationship(estate.key, flagged) : notNow(estate.key, flagged));
    } catch {
      out = GROUP_SAVE_FAILURE;
    }
    setMoving(false);
    if (out === "unauthorized") return unauthorizedRef.current();
    if (out !== null) return setMoveError(out);
    setMoveDone(flagged);
    if (make) reload();
  }

  useEffect(() => {
    let live = true; // a response that arrives after the target changed or the view closed is dropped
    loadProfile(estate.key, { memberId, personId, orgId }, localDate()).then(
      (res) => {
        if (!live) return;
        if (res.status === 401) {
          loadFailedRef.current?.();
          return unauthorizedRef.current();
        }
        if (res.status === 404) {
          loadFailedRef.current?.();
          dropKeptProfile(estate.key, { memberId, personId, orgId });
          void dropPage(estate.key, { memberId, personId, orgId });
          setProfile(null);
          return setPhase("missing");
        }
        if (res.status === 200 && "profile" in res.body) {
          storeKeptProfile(estate.key, { memberId, personId, orgId }, res.body.profile);
          void keepPages(estate.key, [res.body.profile]);
          setProfile(res.body.profile);
          return setPhase("ready");
        }
        loadFailedRef.current?.();
        setPhase("failed");
      },
      () => {
        if (!live) return;
        loadFailedRef.current?.();
        setPhase("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [estate.key, memberId, personId, orgId, tick, reloadSignal]);

  // A contact not opened lately may still be among the pages read in the background (pageStore):
  // it shows a moment after opening, unless the fresh page got there first.
  useEffect(() => {
    let live = true;
    void readPage(estate.key, { memberId, personId, orgId }).then((kept) => {
      if (live && kept) setProfile((shown) => shown ?? kept);
    });
    return () => {
      live = false;
    };
  }, [estate.key, memberId, personId, orgId]);

  const loadedRef = useRef(onLoaded);
  loadedRef.current = onLoaded;
  // Whatever profile is on screen, including one kept after a failed refresh.
  const shownProfile = phase === "missing" ? null : profile;
  useEffect(() => {
    loadedRef.current?.(shownProfile);
  }, [shownProfile]);
  useEffect(() => () => loadedRef.current?.(null), []);

  const back = fullBleed ? (
    <div className="flex flex-col">
      {run && run.count > 0 ? <RunBar index={run.index} count={run.count} /> : null}
      <div className="flex min-h-[44px] items-center justify-between">
        <span className="text-[14px] tabular-nums text-neutral-500 dark:text-neutral-400">{run && run.count > 0 ? `${run.index + 1} of ${run.count}` : ""}</span>
        <div className="flex items-center">
          {onAsk ? (
            <button
              type="button"
              aria-label="Ask Monsoon"
              disabled={askDisabled}
              onClick={onAsk}
              className="flex h-11 w-11 items-center justify-center rounded-full text-ms-blue active:bg-neutral-200/70 disabled:opacity-40 dark:text-ms-marigold dark:active:bg-white/10"
            >
              <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 5.5h16v10.5H10.5L6 20v-4H4z" />
              </svg>
            </button>
          ) : null}
          <CloseButton label="Close contact" onClick={onBack} disabled={actionBusy} />
        </div>
      </div>
    </div>
  ) : (
    <button
      type="button"
      onClick={onBack}
      disabled={actionBusy}
      className="-ml-2 min-h-[44px] self-start px-2 text-[17px] font-medium text-ms-blue disabled:opacity-50 dark:text-ms-marigold"
    >
      {backLabel}
    </button>
  );

  if (phase === "loading" && !profile) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <p className="flex items-center gap-2 px-1 text-neutral-500 dark:text-neutral-400">
          <MonsoonLoader className="h-7 w-7" />
          Loading…
        </p>
      </div>
    );
  }
  if (phase === "missing") {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <p className="px-1 text-neutral-700 dark:text-neutral-300">That contact is no longer on file.</p>
      </div>
    );
  }
  if (phase === "failed" && !profile) {
    return (
      <div className="flex flex-col gap-3">
        {back}
        <p role="alert" className="px-1 text-red-700 dark:text-red-300">
          Could not load this contact. Check signal.
        </p>
        <button type="button" onClick={reload} className={secondaryButton}>
          Retry
        </button>
      </div>
    );
  }
  if (!profile) return null;

  const p = profile;
  const refreshFailed = phase === "failed";
  const member = p.member;
  const companyName = p.company ?? p.timelineOf;
  const subtitle = p.kind === "company" ? null : p.title || p.company;
  const notes = [member?.notes, p.notes].filter((n): n is string => !!n && n.trim() !== "");
  // One-tap ways to reach the contact, each only when the contact has it.
  const callHref = p.phone ? (phoneSegments(p.phone).find((seg) => seg.href)?.href ?? null) : null;
  const emailHref = p.email ? mailHref(p.email) : null;
  // With a Gmail address for this CRM the Email button opens the Gmail app, writing from that
  // address; the email in the details card still opens the phone's own mail app.
  const gmailHref =
    emailHref && estate.mailbox
      ? `googlegmail://co?to=${emailHref.slice("mailto:".length)}&from=${encodeURIComponent(estate.mailbox)}`
      : null;
  const linkedinHref = p.linkedin ? webHref(p.linkedin) : null;

  // On the full-screen contact only the page in view shows; the others stay mounted (what is typed
  // in them is kept). Everywhere else the profile is one long page.
  const on = (pg: Page) => (!fullBleed || page === pg ? "" : "hidden");
  const last = p.timeline[0];
  const lead = fullBleed
    ? [
        ...(estate.todos && member ? [{ label: "To do", onClick: () => setAddTodo((n) => n + 1) }] : []),
        ...(member
          ? [
              {
                label: "Move",
                onClick: () => {
                  setPicking((o) => (o === "stage" ? null : "stage"));
                  // The chooser is drawn under the name, which may be off the top of the screen.
                  stageSlot?.scrollIntoView?.({ block: "center" });
                },
              },
            ]
          : []),
      ]
    : undefined;

  // The full-screen contact is never split: its pages are tabs.
  const twoColumns = columns && !fullBleed;

  // Everything above the timeline, the timeline, and everything below it.
  const upper = (
    <>
      <header className={`flex flex-col gap-2 px-1 ${on("now")}`}>
        <h2 className={`break-words font-display font-normal leading-tight text-neutral-900 dark:text-white ${fullBleed ? "text-[34px]" : "text-[28px]"}`}>{p.name}</h2>
        {p.kind === "company" ? (
          <p className="text-[17px] text-neutral-600 dark:text-neutral-300">Company</p>
        ) : subtitle ? (
          <p className="break-words text-[17px] text-neutral-600 dark:text-neutral-300">
            {p.title ? `${p.title}${p.company ? " · " : ""}` : null}
            {p.company && p.orgId ? (
              <button
                type="button"
                onClick={() => onOpen({ orgId: p.orgId! })}
                disabled={actionBusy}
                className={`${linkClass} min-h-[44px] align-baseline font-medium`}
              >
                {p.company}
              </button>
            ) : (
              p.company
            )}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {member && p.memberOf === "self" ? (
            <>
              {actions && estate.roles.length > 1 ? (
                <button
                  type="button"
                  aria-expanded={picking === "role"}
                  aria-label={`Type: ${roleLabel(estate, member.role)}. Change type`}
                  disabled={actionBusy}
                  onClick={() => setPicking((o) => (o === "role" ? null : "role"))}
                  className={`${chip} flex min-h-[36px] items-center gap-1 ring-1 ring-ms-blue/50 disabled:opacity-50 dark:ring-ms-marigold/50`}
                >
                  {roleLabel(estate, member.role)}
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d={picking === "role" ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} />
                  </svg>
                </button>
              ) : (
                <span className={chip}>{roleLabel(estate, member.role)}</span>
              )}
              {actions ? (
                <button
                  type="button"
                  aria-expanded={stageOpen}
                  aria-label={`Stage: ${p.stages?.find((s) => s.key === member.stage)?.label ?? stageLabel(member.stage)}. Change stage`}
                  disabled={actionBusy}
                  onClick={() => setPicking((o) => (o === "stage" ? null : "stage"))}
                  className={`${chip} flex min-h-[36px] items-center gap-1 ring-1 ring-ms-blue/50 disabled:opacity-50 dark:ring-ms-marigold/50`}
                >
                  {p.stages?.find((s) => s.key === member.stage)?.label ?? stageLabel(member.stage)}
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d={stageOpen ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} />
                  </svg>
                </button>
              ) : (
                <span className={chip}>{p.stages?.find((s) => s.key === member.stage)?.label ?? stageLabel(member.stage)}</span>
              )}
              {actions ? (
                <button
                  type="button"
                  aria-expanded={picking === "priority"}
                  aria-label={`${priorityLabel(member.priority)}. Change priority`}
                  disabled={actionBusy}
                  onClick={() => setPicking((o) => (o === "priority" ? null : "priority"))}
                  className={`${chip} flex min-h-[36px] items-center gap-1 ring-1 ring-ms-blue/50 disabled:opacity-50 dark:ring-ms-marigold/50 ${
                    member.priority === "high" ? "!bg-ms-blue !text-white dark:!bg-ms-marigold dark:!text-ms-on-marigold" : ""
                  }`}
                >
                  {priorityLabel(member.priority)}
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d={picking === "priority" ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} />
                  </svg>
                </button>
              ) : member.priority ? (
                <span className={chip}>{priorityLabel(member.priority)}</span>
              ) : null}
              {p.group ? (
                actions ? (
                  <button
                    type="button"
                    aria-expanded={picking === "group"}
                    aria-label={`Group: ${GROUP_NAME[p.group]}. Change group`}
                    disabled={actionBusy}
                    onClick={() => setPicking((o) => (o === "group" ? null : "group"))}
                    className={`${chip} flex min-h-[36px] items-center gap-1 ring-1 ring-ms-blue/50 disabled:opacity-50 dark:ring-ms-marigold/50`}
                  >
                    {p.group === "relationship" ? "Group" : GROUP_NAME[p.group]}
                    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d={picking === "group" ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} />
                    </svg>
                  </button>
                ) : p.group !== "relationship" ? (
                  <span className={chip}>{GROUP_NAME[p.group]}</span>
                ) : null
              ) : null}
            </>
          ) : p.memberOf === "company" ? (
            <>
              <span className="break-words text-[15px] text-neutral-600 dark:text-neutral-300">
                filed under {companyName ?? "its company"}
              </span>
              {actions && member ? (
                <button
                  type="button"
                  aria-expanded={stageOpen}
                  aria-label={`${companyName ?? "Company"} stage: ${p.stages?.find((s) => s.key === member.stage)?.label ?? stageLabel(member.stage)}. Change stage`}
                  disabled={actionBusy}
                  onClick={() => setPicking((o) => (o === "stage" ? null : "stage"))}
                  className={`${chip} flex min-h-[36px] items-center gap-1 ring-1 ring-ms-blue/50 disabled:opacity-50 dark:ring-ms-marigold/50`}
                >
                  {p.stages?.find((s) => s.key === member.stage)?.label ?? stageLabel(member.stage)}
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d={stageOpen ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} />
                  </svg>
                </button>
              ) : null}
            </>
          ) : (
            <span className="text-[15px] text-neutral-600 dark:text-neutral-300">Not on the pipeline</span>
          )}
        </div>
        <div ref={setStageSlot} />
      </header>

      {callHref || emailHref || linkedinHref ? (
        <div className={`flex gap-2 ${on("now")}`}>
          {callHref ? (
            <a href={callHref} className={quickAction}>
              Call
            </a>
          ) : null}
          {emailHref ? (
            <a href={gmailHref ?? emailHref} className={quickAction}>
              Email
            </a>
          ) : null}
          {linkedinHref ? (
            <a href={linkedinHref} target="_blank" rel="noreferrer noopener" className={quickAction}>
              LinkedIn
            </a>
          ) : null}
        </div>
      ) : null}

      {p.moveUp && moveDone !== p.moveUp.memberId ? (
        <div className={`${card} flex flex-col gap-2 p-4 ${on("now")}`}>
          <p className="break-words text-[15px] text-neutral-800 dark:text-neutral-100">
            {`Engaging with you: ${moveUpDetail(p.moveUp)}. Move to relationships?`}
          </p>
          {moveError ? (
            <p role="alert" className="break-words text-[15px] font-medium text-red-600 dark:text-red-400">
              {moveError}
            </p>
          ) : null}
          <div className="flex gap-2">
            <button type="button" className={secondaryButton} disabled={actionBusy || moving} onClick={() => moveUp(p.moveUp!.memberId, true)}>
              Make relationship
            </button>
            <button type="button" className={secondaryButton} disabled={actionBusy || moving} onClick={() => moveUp(p.moveUp!.memberId, false)}>
              Not now
            </button>
          </div>
        </div>
      ) : null}

      {/* The contact's to-dos take the place of the old single next action line. */}
      {estate.todos && member ? (
        <div className={on("now")}>
        <ProfileTodos
          cover={fullBleed}
          addSignal={addTodo}
          key={`${estate.key}|${member.memberId}|${personId ?? ""}`}
          estate={estate}
          memberId={member.memberId}
          target={p.kind === "person" && p.personId ? { personId: p.personId } : { memberId: member.memberId }}
          name={p.name}
          onPrepare={onPrepare}
          onUnauthorized={onUnauthorized}
          reloadSignal={(reloadSignal ?? 0) + tick}
        />
        </div>
      ) : null}

      {/* The cover's last line before its buttons: the newest thing on the timeline, which opens History. */}
      {fullBleed && last ? (
        <button
          type="button"
          data-last
          onClick={() => setPage("history")}
          className={`-mx-1 flex flex-col rounded-xl px-2 py-1 text-left active:bg-neutral-100 dark:active:bg-white/10 ${on("now")}`}
        >
          <span className="text-sm font-semibold text-neutral-500 dark:text-neutral-400">{`Last · ${formatDate(last.at)}`}</span>
          <span className="line-clamp-2 break-words text-[16px] text-neutral-800 dark:text-neutral-100">{`${actionLabel(last.kind, last.summary)} · ${last.summary}`}</span>
        </button>
      ) : null}

      {actions ? (
        <div className={`${fullBleed ? "mt-auto" : ""} ${on("now")}`}>{actions(p, reload, setActionBusy, { open: picking, slot: stageSlot, close: closeStage }, lead)}</div>
      ) : null}
    </>
  );
  const timeline = (
    <section className={`flex flex-col gap-2 ${on("history")}`}>
      <h3 className={sectionHeading}>{p.timelineOf ? `Timeline of ${p.timelineOf}` : "Timeline"}</h3>
      {p.timeline.length === 0 ? (
        <p className="px-1 text-neutral-500 dark:text-neutral-400">No timeline yet.</p>
      ) : (
        <ul className={`${card} divide-y divide-black/5 dark:divide-white/10`}>
          {(allTimeline ? p.timeline : p.timeline.slice(0, TIMELINE_FIRST)).map((t, i) => (
            <li key={i} className="px-4 py-3">
              <p className="whitespace-pre-wrap break-words text-[16px] text-neutral-900 dark:text-white">
                {`${formatDate(t.at)} · ${actionLabel(t.kind, t.summary)} · ${t.summary}`}
              </p>
              {t.by ? <p className="text-[14px] text-neutral-500 dark:text-neutral-400">{`by ${t.by}`}</p> : null}
            </li>
          ))}
        </ul>
      )}
      {!allTimeline && p.timeline.length > TIMELINE_FIRST ? (
        <button type="button" onClick={() => setAllTimeline(true)} className={secondaryButton}>
          {`Show all ${p.timeline.length}`}
        </button>
      ) : p.timelineTotal > p.timeline.length ? (
        <p className="px-1 text-[14px] text-neutral-500 dark:text-neutral-400">{`Showing ${p.timeline.length} of ${p.timelineTotal}`}</p>
      ) : null}
    </section>
  );
  const lower = (
    <>
      {/* Only the details this contact has; Edit is the way to add the rest. */}
      {p.email || p.phone || p.linkedin || p.country || p.website || (member?.nextAction && !estate.todos) ? (
        <dl className={`${card} divide-y divide-black/5 dark:divide-white/10 ${on("details")}`}>
          {p.email ? (
            <Detail label="Email">
              {emailHref ? (
                <a href={emailHref} className={linkClass}>
                  {p.email}
                </a>
              ) : (
                p.email
              )}
            </Detail>
          ) : null}
          {p.phone ? (
            <Detail label="Phone">
              <span className="whitespace-pre-line">
                {phoneSegments(p.phone).map((seg, i) =>
                  seg.href ? (
                    <a key={i} href={seg.href} className={linkClass}>
                      {seg.text}
                    </a>
                  ) : (
                    <span key={i}>{seg.text}</span>
                  ),
                )}
              </span>
            </Detail>
          ) : null}
          {p.linkedin ? (
            <Detail label="LinkedIn">
              <ExternalLink value={p.linkedin} />
            </Detail>
          ) : null}
          {p.country ? <Detail label="Country">{p.country}</Detail> : null}
          {p.website ? (
            <Detail label="Website">
              <ExternalLink value={p.website} />
            </Detail>
          ) : null}
          {member?.nextAction && !estate.todos ? (
            <Detail label="Next">
              {`${member.nextAction}${member.nextActionDate ? ` · due ${formatDate(member.nextActionDate)}` : ""}`}
            </Detail>
          ) : null}
        </dl>
      ) : null}

      {notes.length > 0 ? (
        <section className={`flex flex-col gap-2 ${on("details")}`}>
          <h3 className={sectionHeading}>Notes</h3>
          <div className={`${card} flex flex-col gap-3 p-4`}>
            {notes.map((n, i) => (
              <Note key={i} text={n} />
            ))}
          </div>
        </section>
      ) : null}

      {p.kind === "company" && p.people.length > 0 ? (
        <section className={`flex flex-col gap-2 ${on("details")}`}>
          <h3 className={sectionHeading}>People</h3>
          <ul className={`${card} divide-y divide-black/5 overflow-hidden dark:divide-white/10`}>
            {p.people.map((person) => (
              <li key={person.personId}>
                <button
                  type="button"
                  onClick={() => onOpen({ personId: person.personId })}
                  disabled={actionBusy}
                  className="flex min-h-[56px] w-full flex-col justify-center px-4 py-2 text-left active:bg-neutral-100 disabled:opacity-50 dark:active:bg-white/10"
                >
                  <span className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{person.name}</span>
                  {person.title ? (
                    <span className="break-words text-[15px] text-neutral-600 dark:text-neutral-300">{person.title}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );

  return (
    <div
      data-full-bleed={fullBleed ? "contact" : undefined}
      data-columns={twoColumns ? "" : undefined}
      className={`flex flex-col gap-4 pb-[max(1rem,env(safe-area-inset-bottom))] ${fullBleed ? "flex-1" : ""}`}
    >
      {fullBleed ? (
        <div className="flex flex-col">
          {back}
          <div role="tablist" aria-label="Contact pages" className="-mx-2 flex gap-1">
            {PAGES.map((pg) => (
              <button
                key={pg.key}
                type="button"
                role="tab"
                aria-selected={page === pg.key}
                onClick={() => setPage(pg.key)}
                className={`min-h-[44px] rounded-xl px-3 text-[15px] font-semibold ${
                  page === pg.key ? "text-neutral-900 dark:text-white" : "text-neutral-500 active:bg-neutral-100 dark:text-neutral-400 dark:active:bg-white/10"
                }`}
              >
                {pg.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
      <div className={`flex items-center justify-between gap-2`}>
        {back}
        {step ? (
          <div className="flex shrink-0 gap-1">
            <button type="button" aria-label="Previous contact" disabled={actionBusy || !step.prev} onClick={step.prev} className={stepButton}>
              ‹
            </button>
            <button type="button" aria-label="Next contact" disabled={actionBusy || !step.next} onClick={step.next} className={stepButton}>
              ›
            </button>
          </div>
        ) : null}
      </div>
      )}

      {refreshFailed ? (
        <div className={`flex items-center justify-between gap-3 px-1`}>
          <p role="alert" className="text-red-700 dark:text-red-300">
            Could not refresh. Check signal.
          </p>
          <button type="button" onClick={reload} className="min-h-[44px] px-3 font-medium text-ms-blue dark:text-ms-marigold">
            Retry
          </button>
        </div>
      ) : null}

      {twoColumns ? (
        // One set of elements at every width, in reading order: the top of the contact, the timeline,
        // the details. Below xl the grid box dissolves (`contents`) and they stack in that order. From xl
        // the timeline takes the right column beside both of the others; the left column is a little
        // wider because it holds the chips and buttons.
        <div data-profile-columns className="contents xl:grid xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] xl:grid-rows-[auto_1fr] xl:items-start xl:gap-4">
          <div data-profile-main className="flex flex-col gap-4 xl:col-start-1 xl:row-start-1 xl:min-w-0">
            {upper}
          </div>
          {/* From xl it stays in view beside the left column and scrolls on its own when it is taller
              than the pane. Its height leaves room for the header bar and the back row above it, so its
              foot is inside the pane before any scrolling. The padding keeps card edges and focus
              outlines from being clipped. It takes keyboard focus because Safari will not otherwise
              focus a box that scrolls. */}
          <div
            data-profile-side
            tabIndex={0}
            role="region"
            aria-label="Timeline"
            className={`xl:sticky xl:top-4 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:-m-1 xl:max-h-[calc(100dvh-12rem)] xl:min-w-0 xl:overflow-y-auto xl:p-1 ${paneScrollbar}`}
          >
            {timeline}
          </div>
          <div data-profile-rest className="flex flex-col gap-4 empty:hidden xl:col-start-1 xl:row-start-2 xl:min-w-0">
            {lower}
          </div>
        </div>
      ) : (
        <>
          {upper}
          {timeline}
          {lower}
        </>
      )}
    </div>
  );
}
