"use client";

import { claudeFailureText } from "./claudeFailure";
import { copyWordsOnly } from "./sendLinks";
import ClaudeChip from "./ClaudeChip";
import ClaudeKeyPanel from "./ClaudeKeyPanel";
import { nextChipStatus, onClaudeStatus, type ClaudeChipStatus } from "./claudeStatus";
import UpdateBanner from "./UpdateBanner";
import GroupsPanel from "./GroupsPanel";
import UserPanel, { EMPTY_USER_DRAFT, type UserDraft } from "./UserPanel";
import type { ImportJob, ImportJobChange } from "./ImportPanel";
import MonsoonLoader from "./MonsoonLoader";
import MonsoonLogo from "./MonsoonLogo";
import ThemeSwitch from "./ThemeSwitch";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CardFields, CardKind } from "@/lib/monsoon/extract";
import type { CardMatch } from "@/lib/monsoon/match";
import type { CaptureResult } from "@/lib/monsoon/capture";
import type { OfferedTodo, RefineOutput } from "@/lib/monsoon/refine";
import { loadContactPages, loadEstates, loadSignInOptions, loadTodos, readCards, saveCard, signIn, type EstateInfo, type SaveBody, type Todo } from "./api";
import { clearBoot, readBoot, storeBoot, type Boot } from "./bootCache";
import { confirmRainPerson } from "./rain/useRain";
import { clearKept, readKeptTodos, storeKeptTodos } from "./listCache";
import { pagesSupported } from "./pageStore";
import { syncPages } from "./pageSync";
import { shortDate } from "./todoDates";
import { downsizeImage } from "./image";
import AskPanel, { DESKTOP_STARTERS, DESKTOP_STARTERS_NO_TODOS, EMPTY_ASK, lookingLine, prepareMessage, type AskState, type AskViewing } from "./AskPanel";
import AskWindow from "./AskWindow";
import { AskPageContext } from "./askPage";
import type { AskFootprint } from "./UndoBar";
import { useAsk } from "./useAsk";
import { useAskVoiceWiring } from "./useAskVoiceWiring";
import VoicePill, { BottomBar, NavButton } from "./VoicePill";
import { forgetBoards } from "./MonsoonView";
import ContactsPanel, { START_CONTACTS, withOpen, withOpenResearch, type ContactsState, type ContactTarget } from "./ContactsPanel";
import TodoPanel, { EMPTY_TODOS, FRESH_MS, afterRead, doneThisWeek, type TodosState } from "./TodoPanel";
import BatchReview, { makeBatch, type Batch } from "./BatchReview";
import { describeResult, type SavePrompt } from "./outcomes";
import ContactFormFields, { type FormKey } from "./ContactFormFields";
import PromptButtons from "./PromptButtons";
import MatchLine, { type MatchChoice } from "./MatchLine";
import { changeOf, choiceAfter, confidentId, NEEDS_CHOICE_HINT, needsChoice } from "./matchState";
import { mergeRefine, type Snapshot } from "./merge";
import OfferedTodos, { appendOffered } from "./OfferedTodos";
import SpeakNotes from "./SpeakNotes";
import AskPane from "./AskPane";
import DesktopHeader, { type Mode } from "./DesktopHeader";
import DesktopShell from "./DesktopShell";
import { keepOrStartImport } from "./importStart";
import { useWide } from "./useWide";
import ViewSwitch from "./ViewSwitch";
import type { Screen } from "@/lib/monsoon/ask/loop";
import type { ShownContact, TodoDue, View } from "@/lib/monsoon/ask/show";
import { refTarget } from "./AskPanel";
import { card, fieldInput, fieldLabel, primaryButton, primaryLink, secondaryButton } from "./styles";

const STORAGE_KEY = "monsoon.estate";
const DEFAULT_ESTATE = "traxo";

type Form = {
  name: string;
  title: string;
  org: string;
  email: string;
  phone: string;
  linkedin: string;
  notes: string;
};

const EMPTY_FORM: Form = {
  name: "",
  title: "",
  org: "",
  email: "",
  phone: "",
  linkedin: "",
  notes: "",
};
const EMPTY_CARD: CardFields = {
  name: "",
  title: "",
  org: "",
  email: "",
  phone: "",
  linkedin: "",
  raw_text: "",
  kind: "card",
};

type Phase = "loading" | "locked" | "failed" | "app";
// `open` is the person a save line is about, in the estate it was saved to: the line then opens their contact card.
type Message = { tone: "ok" | "info" | "error"; text: string; open?: { estate: string; personId: string; name: string } };

function readStoredEstate(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) || DEFAULT_ESTATE;
  } catch {
    return DEFAULT_ESTATE;
  }
}

// The default role when the estate offers it, else its first role, so the dropdown and the saved role agree.
function startRole(e: EstateInfo): string {
  return e.roles.some((r) => r.key === e.defaultRole) ? e.defaultRole : (e.roles[0]?.key ?? e.defaultRole);
}

function storeEstate(key: string) {
  try {
    localStorage.setItem(STORAGE_KEY, key);
  } catch {
    // Private mode: the choice just is not remembered.
  }
}

const targetKey = (t: ContactTarget) => `${t.memberId ?? ""}|${t.personId ?? ""}|${t.orgId ?? ""}`;

// Room at the bottom of the page for what Ask shows there, so the end of the page can be scrolled into view.
/** A person's initials for the round button to their page: the first and last word of the name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = [...words[0]][0] ?? "";
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? "") : "";
  return (first + last).toUpperCase();
}

const ROOM_FOR_ASK: Record<AskFootprint, string> = {
  pill: "pb-[calc(6rem+env(safe-area-inset-bottom))]",
  bar: "pb-[calc(10rem+env(safe-area-inset-bottom))]",
  window: "pb-[calc(min(62dvh,580px)+1.5rem+env(safe-area-inset-bottom))]",
  pane: "pb-6",
};

function Shell({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <div style={style} className="min-h-dvh bg-ms-paper text-neutral-900 dark:bg-ms-night dark:text-white">
      <UpdateBanner />
      {children}
    </div>
  );
}

export default function MonsoonApp() {
  const [phase, setPhase] = useState<Phase>("loading");
  // The header chip: the last real Claude result, from the server at load and from each call after.
  const [claude, setClaude] = useState<ClaudeChipStatus | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  useEffect(() => onClaudeStatus((reported) => setClaude((shown) => nextChipStatus(shown, reported))), []);
  const [estates, setEstates] = useState<EstateInfo[]>([]);
  const [estateKey, setEstateKey] = useState(DEFAULT_ESTATE);
  const [role, setRole] = useState("");
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [extracted, setExtracted] = useState<CardFields | null>(null);
  const [captureId, setCaptureId] = useState<string | null>(null);
  const [newOrg, setNewOrg] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [prompt, setPrompt] = useState<SavePrompt | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [code, setCode] = useState("");
  const [personName, setPersonName] = useState<string | null>(null);
  // The user's own page: whether it is open and what is typed on it and not yet saved. Both live
  // here so they survive the passcode screen. They belong to one person: when someone else signs in
  // on this phone, the page is closed and the draft dropped.
  const [userOpen, setUserOpen] = useState(false);
  // The Groups screen (counts, switches, move-up flags) for the CRM in use.
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [userDraft, setUserDraft] = useState<UserDraft>(EMPTY_USER_DRAFT);
  // A contact import opened from that page: the file's rows and how far the import has got. It lives
  // here so an import interrupted by the passcode screen carries on after signing in. It belongs to
  // one person and one CRM, like the page.
  const [importJob, setImportJob] = useState<ImportJob | null>(null);
  const changeImportJob = useCallback<ImportJobChange>(
    (next) => setImportJob((prev) => (typeof next === "function" ? (prev ? next(prev) : prev) : next)),
    [],
  );
  const personIdRef = useRef<string | null>(null);
  const [personId, setPersonId] = useState<string | null>(null);
  const [passcode, setPasscode] = useState("");
  const [passError, setPassError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  // Whether the server says Sign in with Google is on: the passcode screen then offers it too.
  const [googleOn, setGoogleOn] = useState(false);
  const [samePerson, setSamePerson] = useState<string | false | undefined>(undefined);
  const [batch, setBatch] = useState<Batch | null>(null);
  // Match before save: whether the person read from the photo is already on file, the choice made
  // about it, and the kind of photo (sent with the save; nothing for a hand-typed entry).
  const [match, setMatch] = useState<CardMatch | null>(null);
  const [choice, setChoice] = useState<MatchChoice>(null);
  const [kind, setKind] = useState<CardKind | undefined>(undefined);
  // Spoken notes: the draft survives a 401; the snapshot lets Undo restore the form, and
  // `changed` lists the fields still highlighted (a hand edit drops just that field).
  const [spokenDraft, setSpokenDraft] = useState("");
  const [beforeRefine, setBeforeRefine] = useState<{ form: Form; changed: FormKey[]; offered: OfferedTodo[] } | null>(null);
  // To-dos the tidy offered, kept here with the rest of the form so a tab switch does not lose them.
  // The generation restarts the list's own Undo whenever the form is cleared.
  const [offered, setOffered] = useState<OfferedTodo[]>([]);
  const [offeredGen, setOfferedGen] = useState(0);
  const offeredRef = useRef(offered);
  offeredRef.current = offered;
  const [tidying, setTidying] = useState(false);
  // Bumped whenever the form is cleared or replaced; a tidy result stamped with an older value is dropped.
  const genRef = useRef(0);
  const tidyGenRef = useRef(0);
  const savingRef = useRef(false);
  // The estate an open batch was started in; a reload of estates must not move it.
  const batchEstateRef = useRef<string | null>(null);
  // True while a batch save run is in flight (reported by BatchReview).
  const [batchRunning, setBatchRunning] = useState(false);
  // Ask is a floating window over a live page, not a mode and not modal. Its conversation lives here so
  // it survives closing the window and the passcode screen. Its request logic (useAsk) lives here too, so
  // a question can be sent while the window is not on screen; askBusy is worked out here from both.
  const [mode, setMode] = useState<"capture" | "todo" | "contacts">("capture");
  // The app opens on To do (its Monsoon view) once the CRM is known; a CRM without to-dos on the capture screen.
  const started = useRef(false);
  // The phone's Add button, in the bottom bar: its two choices are showing.
  const [addOpen, setAddOpen] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  // Open and minimised: only the window's bar shows, above the pill row; the conversation is kept.
  const [askCollapsed, setAskCollapsed] = useState(false);
  // The loaded profile underneath, reported by ContactsPanel; null whenever none is on screen.
  const [viewing, setViewing] = useState<AskViewing | null>(null);
  // Bumped by a change confirmed in Ask: the open profile and the To do list are read again at once.
  const [profileReload, setProfileReload] = useState(0);
  // Closing the window hands the keyboard focus back to the pill that opened it.
  const askButtonRef = useRef<HTMLButtonElement>(null);
  // A screen 1024px or wider gets the desktop layout: a header bar, the panel on the left and Ask
  // always open in a pane on the right. Everything narrower is the phone layout, exactly as before.
  const wide = useWide();
  const askWasOpenRef = useRef(false);
  useEffect(() => {
    if (askWasOpenRef.current && !askOpen) askButtonRef.current?.focus({ preventScroll: true });
    askWasOpenRef.current = askOpen;
  }, [askOpen]);
  // Prepare me: the to-do's contact stands in for the open profile, and the fixed request is sent once.
  // It stands in only until another profile is opened or the window closes, so "this person" never
  // means someone off screen; reopening Ask sends nothing.
  const [prepared, setPrepared] = useState<AskViewing | null>(null);
  // The profile on screen when Prepare me was tapped (none on the To do tab).
  const preparedOnRef = useRef<string | null>(null);
  const [sendRequest, setSendRequest] = useState<{ id: string; text: string } | null>(null);
  function closeAsk() {
    setAskOpen(false);
    setAskCollapsed(false);
    setPrepared(null);
    setSendRequest(null);
    setSpeakHint(false);
  }
  // Opens (or expands) the window. A computer focuses the question box; a phone (wherever the voice
  // pill shows, by the same useIsPhone test) only on an explicit request to type, so the keyboard
  // does not cover the page. Read through a ref: the device is known only once the voice wiring runs.
  const phoneRef = useRef<boolean | null>(null);
  function openAsk(opts?: { focus?: boolean }) {
    setAskOpen(true);
    setAskCollapsed(false);
    if (opts?.focus || phoneRef.current === false) setFocusAsk(true);
  }
  // Minimises an open window so the page behind can be read; a closed one stays closed.
  function minimiseAsk() {
    if (askOpen) setAskCollapsed(true);
  }
  // Contacts mode: search text and the open profile live here too, so they survive tab switches and the passcode screen.
  const [contacts, setContacts] = useState<ContactsState>(START_CONTACTS);
  // To do mode: the list and any open form live here too, so they survive tab switches.
  const [todos, setTodos] = useState<TodosState>(EMPTY_TODOS);
  const [ask, setAsk] = useState<AskState>(EMPTY_ASK);
  // A "Run research" tap is only good while Contacts is showing; leaving it, or expanding Ask over it,
  // withdraws the request. Run research itself minimises the window, which leaves the request standing.
  // On the desktop layout Ask has its own pane and covers nothing.
  const askExpanded = !wide && askOpen && !askCollapsed;
  useEffect(() => {
    if (mode !== "contacts" || askExpanded) setContacts((c) => (c.autoResearch ? { ...c, autoResearch: false } : c));
  }, [mode, askExpanded]);
  // A Prepare me contact gives way at the first change of what is on screen after it was tapped: another
  // profile, no profile (another tab), or a return to the same one. Only the target counts, so a
  // reload of the same profile keeps it.
  const viewingKey = viewing ? targetKey(viewing.target) : null;
  useEffect(() => {
    if (prepared && viewingKey !== preparedOnRef.current) setPrepared(null);
  }, [viewingKey, prepared]);
  // On the desktop layout the pane never closes, so a Prepare me contact also gives way when another
  // tab or page is chosen: "this person" never means someone off screen.
  useEffect(() => {
    if (wide) setPrepared(null);
    // Only a change of what the left pane shows; turning wide does not count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, keyOpen, userOpen]);
  // The page's own writes and model calls in flight that no other flag covers (to-do writes, the
  // user's page, the key pages, an import), reported through AskPageContext: Ask starts nothing meanwhile.
  const [pageWrites, setPageWrites] = useState<ReadonlySet<string>>(() => new Set());
  const reportBusy = useCallback((id: string, busy: boolean) => {
    setPageWrites((prev) => {
      if (prev.has(id) === busy) return prev;
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  // True while a profile action (proposing or confirming a change) is in flight; reported by ProfileActions.
  const [profileBusy, setProfileBusy] = useState(false);
  // Asks the Ask panel to focus its question box (see openAsk); the panel clears it once done.
  const [focusAsk, setFocusAsk] = useState(false);
  // The voice pill found no speech recognition: the window shows the keyboard-microphone hint until closed.
  const [speakHint, setSpeakHint] = useState(false);
  // The caption strip's height above the pill row (0 when none shows); the Undo bar is lifted by it.
  const [stripHeight, setStripHeight] = useState(0);
  // The Ask conversation belongs to one estate: any path that changes the estate clears it.
  const askEstateRef = useRef(estateKey);
  useEffect(() => {
    if (askEstateRef.current !== estateKey) {
      askEstateRef.current = estateKey;
      setAsk(EMPTY_ASK);
      setPrepared(null);
      setSendRequest(null);
      // On the desktop, someone going through the list stays on the list in the next CRM.
      setContacts((c) => (wide && c.view === "list" ? { ...START_CONTACTS, view: "list" } : START_CONTACTS));
      setTodos(EMPTY_TODOS);
      setTodoFocus(null);
      // The user's page is about one CRM too: its work fields and notes do not carry over.
      setUserOpen(false);
      setUserDraft(EMPTY_USER_DRAFT);
      setImportJob(null);
    }
  }, [estateKey]);
  const formRef = useRef(form);
  formRef.current = form;

  const estate = estates.find((e) => e.key === estateKey);

  // The To do list is read in the background when the app opens, comes back to the screen, or Ask
  // changes something, so it is usually there the moment To do is tapped. The tab still reads it
  // again on opening; a background reply is used only while the tab is not on screen (the tab's own
  // reads and writes own the list then) and only for the CRM it was asked for.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const todosRef = useRef(todos);
  todosRef.current = todos;
  const todoEstateRef = useRef<string | undefined>(undefined);
  todoEstateRef.current = estate?.key;
  const todoKey = estate?.available && estate.todos ? estate.key : null;
  // The CRM's contact pages are read into this browser in the background, a little after the app
  // shows so the first screens are not slowed, and at most once a day (see pageSync).
  const pagesKey = estate?.available ? estate.key : null;
  useEffect(() => {
    if (pagesKey === null || phase !== "app" || !pagesSupported()) return;
    let stop = false;
    const timer = setTimeout(() => void syncPages(pagesKey, loadContactPages, () => stop), 4000);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [pagesKey, phase]);
  // The list kept in this browser from last time shows at once; the reads below replace it. It has
  // no loadedAt, so it never counts as fresh.
  useEffect(() => {
    if (todoKey === null || phase !== "app") return;
    const kept = readKeptTodos(todoKey);
    if (!kept) return;
    setTodos((s) => (s.estate === todoKey && s.ready !== null ? s : { ...(s.estate === todoKey ? s : EMPTY_TODOS), estate: todoKey, ready: true, ...kept }));
  }, [todoKey, phase]);
  // Every list that was really read, and each change made to it since, is kept for next time.
  useEffect(() => {
    if (phase !== "app" || todos.estate === null || todos.ready !== true || todos.loadedAt === undefined) return;
    storeKeptTodos(todos.estate, { open: todos.open, done: todos.done, nudges: todos.nudges });
  }, [phase, todos.estate, todos.ready, todos.open, todos.done, todos.nudges, todos.loadedAt]);
  useEffect(() => {
    if (todoKey === null || phase !== "app") return;
    let inFlight = false;
    // Read through a function each time: the tab can be opened while the read is out.
    const onTab = () => modeRef.current === "todo";
    // `force`: opening, a CRM switch or a change made in Ask; coming back to the screen skips a list read moments ago.
    const read = async (force: boolean) => {
      const held = todosRef.current;
      const fresh = !force && held.estate === todoKey && held.loadedAt !== undefined && Date.now() - held.loadedAt < FRESH_MS / 2;
      if (inFlight || fresh || onTab() || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const res = await loadTodos(todoKey);
        const body = res.status === 200 ? res.body : null;
        // A sign-out, a failure or a stale reply leaves the list alone: the tab reads it again anyway.
        if (!body || !("ready" in body) || onTab() || todoEstateRef.current !== todoKey) return;
        setTodos((s) => {
          const base = s.estate === todoKey ? s : EMPTY_TODOS;
          return { ...base, ...afterRead(base, body, Date.now()), estate: todoKey };
        });
      } catch {
        // Offline or timed out: nothing to show yet; the tab reads the list itself.
      } finally {
        inFlight = false;
      }
    };
    void read(true);
    const onVisible = () => {
      if (document.visibilityState === "visible") void read(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [todoKey, phase, profileReload]);

  // Copied words go into emails: they leave without this page's font and size.
  useEffect(() => {
    document.addEventListener("copy", copyWordsOnly);
    return () => document.removeEventListener("copy", copyWordsOnly);
  }, []);
  // --- The left pane follows the conversation (desktop layout only) -----------------------------
  // What an Ask answer pointed at on the To do tab: rows to highlight, and a bucket to scroll to.
  const [todoFocus, setTodoFocus] = useState<{ bucket: TodoDue | null; ids: string[]; nonce: number } | null>(null);
  // Counts every focus, also across clears: the To do panel tells a new one from a handled one by it.
  const focusCount = useRef(0);
  // The latest of everything applyView reads: it runs from inside a send that began on an older render.
  const paneRef = useRef({ wide, estateKey: estate?.key, mode, contacts, todos, keyOpen, userOpen, groupsOpen });
  paneRef.current = { wide, estateKey: estate?.key, mode, contacts, todos, keyOpen, userOpen, groupsOpen };
  // A highlight is shown once: it goes when the user leaves the To do tab (or opens a page over it),
  // so coming back later shows the plain list and scrolls nowhere.
  useEffect(() => {
    if (mode !== "todo" || keyOpen || userOpen) setTodoFocus(null);
  }, [mode, keyOpen, userOpen]);

  /** Whether putting this view in the left pane now would lose something the user has typed. */
  function wouldLoseTyping(view: View): boolean {
    const now = paneRef.current;
    // A key pasted on the Claude key page, or on Your page (the Granola key), is held only by that page.
    if (now.keyOpen || now.userOpen) return true;
    // An open To do form holds what is typed in it only while it is on screen: any view would take it
    // off screen (another tab) or replace it (the list).
    const formOpen = now.todos.estate === now.estateKey && now.todos.form !== null;
    if (formOpen && (view.kind === "todos" || now.mode === "todo")) return true;
    if (view.kind === "todos") return false;
    if (!now.contacts.draft) return false;
    // The profile already open is not left by opening it again.
    return !(view.kind === "contact" && now.contacts.open !== null && targetKey(now.contacts.open) === targetKey(refTarget(view.ref)));
  }

  /**
   * Puts what an answer showed in the left pane, once. `held` when that would lose unsaved typing
   * (the chat then offers Show); `dropped` when the screen is no longer the CRM, or the layout, the
   * answer was for.
   */
  function applyView(view: View, forEstate: string, force = false): "applied" | "held" | "dropped" {
    const now = paneRef.current;
    if (!now.wide || now.estateKey !== forEstate) return "dropped";
    if (!force && wouldLoseTyping(view)) return "held";
    setKeyOpen(false);
    setUserOpen(false);
    setGroupsOpen(false);
    if (view.kind === "contacts") {
      setContacts((c) => ({ ...withOpen(c, null), askList: { title: view.title, contacts: view.contacts } }));
      setMode("contacts");
    } else if (view.kind === "contact") {
      rememberPlace(now.mode, now.contacts.open !== null, now.keyOpen || now.userOpen || now.groupsOpen);
      setContacts((c) => withOpen(c, refTarget(view.ref)));
      setMode("contacts");
    } else {
      // A profile left open behind the To do tab is closed, unless it holds unsaved typing.
      setContacts((c) => (c.open !== null && !c.draft ? withOpen(c, null) : c));
      // "Make it Rain" keeps its directions and results; the list has to show for this.
      setTodos((t) => (t.rain || (force && t.form) ? { ...t, rain: false, form: force ? null : t.form } : t));
      setTodoFocus({ bucket: view.bucket, ids: view.todoIds, nonce: ++focusCount.current });
      setMode("todo");
    }
    return "applied";
  }

  /** Show on a held view: asks before discarding what is typed, then applies it. */
  function showHeldView(turnId: string) {
    const turn = ask.turns.find((t) => t.id === turnId);
    const key = paneRef.current.estateKey;
    if (!turn?.view || turn.viewState !== "held" || !key) return;
    if (wouldLoseTyping(turn.view) && !window.confirm("Discard your unsaved edits and show this?")) return;
    if (applyView(turn.view, key, true) !== "applied") return;
    setAsk((a) => ({ ...a, turns: a.turns.map((t) => (t.id === turnId ? { ...t, viewState: "applied" as const } : t)) }));
  }

  /** What the left pane shows, sent with each question so "these" and "this list" mean something. */
  function currentScreen(): Screen {
    const now = paneRef.current;
    const list = now.mode === "contacts" && now.contacts.open === null ? now.contacts.askList : null;
    return {
      tab: now.mode,
      ...(list ? { listTitle: list.title, listMemberIds: list.contacts.map((c) => c.ref.memberId) } : {}),
    };
  }

  /** A stage change confirmed in Ask: the row of the "From Ask" list for that contact shows the new stage. */
  function stageMoved(memberId: string, toStage: string) {
    setContacts((c) =>
      c.askList && c.askList.contacts.some((x) => x.ref.memberId === memberId)
        ? { ...c, askList: { ...c.askList, contacts: c.askList.contacts.map((x) => (x.ref.memberId === memberId ? { ...x, stage: toStage } : x)) } }
        : c,
    );
  }

  /** Add to-do on a row of the Ask list: the add form, with that contact filled in. */
  function addTodoFor(c: ShownContact) {
    const key = paneRef.current.estateKey;
    if (!key) return;
    const target = c.ref.personId ? { personId: c.ref.personId } : { memberId: c.ref.memberId };
    setTodos((t) => ({ ...(t.estate === key ? t : EMPTY_TODOS), estate: key, form: { kind: "add", contact: { target, name: c.ref.name } } }));
    setMode("todo");
  }

  const askHook = useAsk({
    estate: estate ?? null,
    state: ask,
    onChange: setAsk,
    viewing: prepared ?? viewing,
    onUnauthorized: () => setPhase("locked"),
    // Only the desktop layout says so; the phone sends none of this and is offered no show tools.
    ...(wide ? { surface: "desktop" as const, screen: currentScreen, onView: applyView } : {}),
  });
  // Ask is busy while a question is out or a change card is being confirmed.
  const askBusy = askHook.asking || ask.turns.some((t) => t.cards?.some((c) => c.state === "working") || t.bulk?.state === "working");
  // The page is reading or writing: Ask starts nothing until it is done (one write at a time).
  const askBlocked = reading || saving || tidying || batchRunning || profileBusy || pageWrites.size > 0;
  // Voice on phones: the pill speaks through askHook into the same conversation.
  const voice = useAskVoiceWiring({
    estate: estate ?? null,
    ask: askHook,
    state: ask,
    onChange: setAsk,
    disabled: askBlocked || askBusy,
    openAsk,
    onOpenContact: openContact,
    onSpeakHint: () => setSpeakHint(true),
    windowOpen: wide || askOpen,
  });
  phoneRef.current = voice.phone;
  const batchStarted = batch?.rows.some((r) => r.status === "saved") ?? false;

  // Puts an answer from /estates on screen: the fresh one, or the one kept from last time (bootCache).
  const applyBoot = useCallback((body: Boot) => {
    const list = body.estates;
    const stored = readStoredEstate();
    const kept = batchEstateRef.current;
    const pick =
      (kept ? list.find((e) => e.key === kept) : undefined) ??
      list.find((e) => e.key === stored && e.available) ??
      list.find((e) => e.available) ??
      list[0];
    setEstates(list);
    setPersonName(body.person?.name ?? null);
    // Someone else has signed in: nothing of the last person's page is left for them to see.
    const personId = body.person?.id ?? null;
    if (personIdRef.current !== null && personIdRef.current !== personId) {
      setUserOpen(false);
      setUserDraft(EMPTY_USER_DRAFT);
      setImportJob(null);
      setTodoFocus(null);
      // Nor their Ask conversation (its answers can restate their page), draft or open contact.
      setAsk(EMPTY_ASK);
      setAskOpen(false);
      setAskCollapsed(false);
      setPrepared(null);
      setSendRequest(null);
      setContacts(START_CONTACTS);
      setTodos(EMPTY_TODOS);
      setMode("capture");
      started.current = false;
      setKeyOpen(false);
      // Nor the Monsoon view kept in memory.
      forgetBoards();
    }
    personIdRef.current = personId;
    setPersonId(personId);
    setClaude(body.claude?.status ?? null);
    if (pick) {
      // Set with the CRM itself, so the capture screen never shows first.
      if (!started.current) {
        started.current = true;
        if (pick.available && pick.todos) setMode("todo");
      }
      setEstateKey(pick.key);
      // A reload keeps the role the user already chose when this estate still offers it.
      setRole((current) => (pick.roles.some((r) => r.key === current) ? current : startRole(pick)));
    }
    setPhase("app");
  }, []);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const load = useCallback(async () => {
    try {
      const res = await loadEstates();
      if (res.status === 200 && "estates" in res.body) {
        storeBoot(res.body);
        applyBoot(res.body);
        // Not in applyBoot, which also takes last time's answer: only the server says who is signed in.
        if (res.body.person) confirmRainPerson(res.body.person.id);
        return;
      }
      if (res.status === 401) {
        setPhase("locked");
        return;
      }
    } catch {
      // network error: fall through to the retry screen
    }
    // With last time's answer already on screen the app stays up: each screen reports its own failure.
    if (phaseRef.current !== "app") setPhase("failed");
  }, [applyBoot]);

  // Opening: last time's answer shows at once (when there is one) and the fresh one replaces it.
  useEffect(() => {
    const kept = readBoot();
    if (kept) applyBoot(kept);
    void load();
  }, [load, applyBoot]);

  // The passcode screen means the session is over: nothing kept from it is shown again.
  useEffect(() => {
    if (phase === "locked") {
      clearBoot();
      clearKept();
      forgetBoards();
    }
  }, [phase]);

  // The passcode screen asks the server whether Sign in with Google is on. Until it clearly says
  // yes (and if it never answers) the screen is the passcode screen alone.
  useEffect(() => {
    if (phase !== "locked") return;
    let stopped = false;
    void (async () => {
      try {
        const options = await loadSignInOptions();
        if (!stopped) setGoogleOn(options?.google === true);
      } catch {
        // no answer: no Google button
      }
    })();
    return () => {
      stopped = true;
    };
  }, [phase]);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("monsoon.code");
      if (saved) setCode(saved);
    } catch {
      // storage unavailable: the field simply starts empty
    }
  }, []);

  // The match describes the name, company and email that were read; once any changes it no longer applies.
  function dropMatch() {
    setMatch(null);
    setChoice(null);
  }

  // After an edit to who the card is: the match always goes. A positive choice goes too; "Different
  // person" survives a company edit, so adding the company asked for does not ask the question again.
  function matchStale(prev: Form, next: Form) {
    const change = changeOf(prev, next);
    if (change === "same") return;
    setMatch(null);
    setChoice((c) => {
      const kept = choiceAfter(c?.samePerson, change);
      return kept === undefined ? null : { samePerson: kept };
    });
  }

  function edit(key: keyof Form, value: string) {
    matchStale(formRef.current, { ...formRef.current, [key]: value });
    setForm((f) => ({ ...f, [key]: value }));
    setBeforeRefine((b) => (b ? { ...b, changed: b.changed.filter((k) => k !== key) } : b));
    dropPrompt();
    setNewOrg(false);
    setSamePerson(undefined);
  }

  function clearRefine() {
    genRef.current += 1;
    setBeforeRefine(null);
    setSpokenDraft("");
    setOffered([]);
    setOfferedGen((g) => g + 1);
  }

  // Nothing is saved here. The first snapshot is kept across repeated applies.
  function applyRefine(result: RefineOutput, sent: Snapshot) {
    if (tidyGenRef.current !== genRef.current) return;
    const cur = formRef.current;
    const { notes: curNotes, ...curFields } = cur;
    const next = mergeRefine({ fields: curFields, notes: curNotes }, sent, result);
    const merged: Form = { ...cur, ...next.fields, notes: next.notes };
    setForm(merged);
    matchStale(cur, merged);
    const offeredBefore = offeredRef.current;
    if (estate?.todos) setOffered(appendOffered(offeredBefore, result.todos));
    setBeforeRefine((prev) => {
      const base = prev?.form ?? cur;
      const keys = Object.keys(merged) as FormKey[];
      return { form: base, changed: keys.filter((k) => merged[k] !== base[k]), offered: prev?.offered ?? offeredBefore };
    });
    dropPrompt();
    setNewOrg(false);
    setSamePerson(undefined);
  }

  function undoRefine() {
    if (!beforeRefine) return;
    setForm(beforeRefine.form);
    matchStale(form, beforeRefine.form);
    setOffered(beforeRefine.offered);
    setBeforeRefine(null);
    dropPrompt();
    setNewOrg(false);
    setSamePerson(undefined);
  }

  // Clears a showing lookalike / same-name prompt together with its message text.
  function dropPrompt() {
    if (prompt) setMessage(null);
    setPrompt(null);
  }

  function chooseEstate(e: EstateInfo) {
    if (!e.available || batchStarted || askBusy || profileBusy) return;
    setEstateKey(e.key);
    setRole(startRole(e));
    // Cards not yet saved follow the new estate: its start role, and no per-card role left over.
    // The matches describe the other CRM: no row keeps one, nor a person id from it.
    setBatch((b) =>
      b
        ? {
            ...b,
            role: startRole(e),
            rows: b.rows.map((r) => ({ ...r, role: undefined, match: null, choice: undefined, samePerson: undefined })),
          }
        : b,
    );
    storeEstate(e.key);
    if (batchEstateRef.current) batchEstateRef.current = e.key;
    dropPrompt();
    setSamePerson(undefined);
    dropMatch();
  }

  // Opens a profile (from a chip in an answer, a To do row, the batch review, the match line or the
  // save line): Contacts with that profile open behind Ask, whose window is minimised so the profile
  // can be read. The conversation stays as it is.
  // A contact opened from another tab (a to-do card, the capture screen) goes back to that tab when
  // closed.
  const [contactFrom, setContactFrom] = useState<"capture" | Mode | null>(null);
  // It is forgotten once that contact is no longer there to close: on the desktop it can also be left
  // by Add, an Ask list or a change of CRM, and the next contact opened from the list goes back there.
  useEffect(() => {
    if (mode !== "contacts" || contacts.open === null) setContactFrom(null);
  }, [mode, contacts.open]);
  // The desktop's left pane scrolls in one box that stays across screens (there is none on the phone):
  // a contact shows from its top, and Back gives the screen it was opened from its place again.
  const paneScroller = useRef<HTMLDivElement>(null);
  const paneFrom = useRef(0);
  const listFrom = useRef<number | null>(null);
  // What Back has just asked for, applied once that screen is rendered.
  const paneRestore = useRef<number | null>(null);
  const paneTop = () => paneScroller.current?.scrollTop ?? 0;
  /**
   * Notes where a contact is opened from: another screen (which Back returns to) or the Contacts
   * list, and where either stood. Under a page that is not known.
   */
  function rememberPlace(from: "capture" | Mode, contactOpen: boolean, covered: boolean) {
    if (from !== "contacts") {
      setContactFrom(from);
      paneFrom.current = covered ? 0 : paneTop();
    } else if (!contactOpen && !covered) listFrom.current = paneTop();
  }
  // The list's place is forgotten once Contacts is left by a tab or a page is opened over it.
  useEffect(() => {
    if (mode !== "contacts" || keyOpen || userOpen || groupsOpen) listFrom.current = null;
  }, [mode, keyOpen, userOpen, groupsOpen]);
  const shownContact =
    wide && mode === "contacts" && contacts.open !== null && !keyOpen && !userOpen && !groupsOpen ? targetKey(contacts.open) : null;
  // "Make it Rain" puts itself at the top as it opens (RainView), which is before this runs.
  // A layout effect, so that an open to-do card's own scroll, which runs later, has the last word.
  useLayoutEffect(() => {
    const pane = paneScroller.current;
    if (pane && shownContact !== null) pane.scrollTop = 0;
    else if (pane && paneRestore.current !== null) pane.scrollTop = paneRestore.current;
    paneRestore.current = null;
  }, [shownContact, mode]);
  /**
   * On the desktop a to-do form holds what is typed in it only while To do is on screen, so leaving
   * for a contact asks first. False when the user chose to stay.
   */
  function mayLeaveTodoForm(): boolean {
    const formOpen = wide && mode === "todo" && !keyOpen && !userOpen && !groupsOpen && todos.estate === estate?.key && todos.form !== null;
    return !formOpen || window.confirm("Discard what you typed in the to-do and show this contact?");
  }
  function openContact(target: ContactTarget) {
    if (askBusy || profileBusy) return;
    if (!mayLeaveTodoForm()) return;
    rememberPlace(mode, contacts.open !== null, keyOpen || userOpen || groupsOpen);
    setContacts((c) => withOpen(c, target));
    setKeyOpen(false);
    setUserOpen(false);
    setGroupsOpen(false);
    setMode("contacts");
    minimiseAsk();
  }

  // "Run research" on an offer: the person's profile opens in Contacts and research starts there; the
  // window is minimised (not expanded over it, which would withdraw the request).
  function openAndResearch(personId: string) {
    if (askBusy || profileBusy) return;
    if (!mayLeaveTodoForm()) return;
    // Desktop only: on the phone, closing a researched contact goes to the list, as it did.
    if (wide) rememberPlace(mode, contacts.open !== null, keyOpen || userOpen || groupsOpen);
    setContacts((c) => withOpenResearch(c, personId));
    setKeyOpen(false);
    setUserOpen(false);
    setGroupsOpen(false);
    setMode("contacts");
    minimiseAsk();
  }

  // Prepare me on a to-do with a contact: opens (or expands) Ask about that contact and asks for a
  // briefing, as if typed. A tap while Ask or the page is busy is ignored: nothing is interrupted.
  function prepare(todo: Todo) {
    const c = todo.contact;
    if (!c || askBusy || askBlocked) return;
    // The person it is about, else the contact's person, else the company, else its pipeline entry.
    const personId = c.aboutPersonId ?? c.personId;
    const target: ContactTarget = personId ? { personId } : c.orgId ? { orgId: c.orgId } : { memberId: c.memberId };
    const name = c.aboutPersonId && c.aboutName ? c.aboutName : c.name;
    const company = personId ? (c.aboutPersonId ? c.name : c.company) : null;
    preparedOnRef.current = viewing ? targetKey(viewing.target) : null;
    setPrepared({ target, name, company });
    setSendRequest({ id: crypto.randomUUID(), text: prepareMessage(name, todo.title, todo.dueDate ? shortDate(todo.dueDate) : null) });
    openAsk();
  }

  // Ask about the open profile: the draft is prefilled, never sent, and never overwrites typed text.
  function askAbout(text: string) {
    if (profileBusy) return;
    // The draft already has a line that starts with this text: leave it as it is.
    const has = (a: AskState) => a.draft.split("\n").some((l) => l.startsWith(text) || l.trimEnd() === text.trimEnd());
    setAsk((a) => (has(a) ? a : { ...a, draft: (a.draft.trim() === "" ? text : a.draft + "\n" + text).slice(0, 2000) }));
    openAsk({ focus: true });
  }

  async function onPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setCaptureId(crypto.randomUUID());
    setExtracted(null);
    setKind(undefined);
    dropMatch();
    clearRefine();
    setPrompt(null);
    setNewOrg(false);
    setSamePerson(undefined);
    setMessage(null);
    setReading(true);
    try {
      const blob = await downsizeImage(file);
      const res = await readCards(blob, estateKey);
      if (res.status === 401) {
        setPhase("locked");
        return;
      }
      if (res.status === 200 && "cards" in res.body) {
        const cards = res.body.cards;
        if (cards.length >= 2) {
          setCaptureId(null);
          batchEstateRef.current = estateKey;
          setBatch(makeBatch(cards, res.body.matches ?? null, role, form.notes));
          return;
        }
        // One card fills the form. No card found reads as an empty card, so the form
        // is cleared for typing by hand.
        const f = cards[0] ?? EMPTY_CARD;
        setExtracted(f);
        if (cards.length === 0) {
          setMessage({ tone: "info", text: "No name found in that photo." });
        } else {
          setKind(f.kind);
          const found = res.body.matches?.[0] ?? null;
          setMatch(found);
          const only = confidentId(found);
          setChoice(only ? { samePerson: only } : null);
        }
        setForm((prev) => ({
          name: f.name ?? "",
          title: f.title ?? "",
          org: f.org ?? "",
          email: f.email ?? "",
          phone: f.phone ?? "",
          linkedin: f.linkedin ?? "",
          notes: prev.notes,
        }));
      } else {
        // When the account's Claude key, not the photo, is the problem, say so.
        const claude = claudeFailureText(res.body, "Photos cannot be read");
        setMessage({
          tone: "error",
          text: claude
            ? `${claude} You can type the details instead.`
            : "Could not read the photo. Try again or type the details.",
        });
      }
    } catch {
      setMessage({
        tone: "error",
        text: "Could not read the photo. Try again or type the details.",
      });
    } finally {
      setReading(false);
    }
  }

  function roleLabel(key: string): string {
    return estate?.roles.find((r) => r.key === key)?.label ?? key;
  }

  async function doSave(overrides?: { org?: string; newOrg?: boolean; samePerson?: string | false }) {
    if (savingRef.current || !estate || !form.name.trim()) return;
    savingRef.current = true;
    setSaving(true);
    setMessage(null);
    setPrompt(null);
    const id = captureId ?? crypto.randomUUID();
    if (!captureId) setCaptureId(id);
    const fields = { ...form, org: overrides?.org ?? form.org };
    const body: SaveBody = {
      estate: estate.key,
      role,
      captureId: id,
      fields,
      ...(extracted ? { extracted } : {}),
      ...(kind ? { kind } : {}),
      ...(estate.todos && offered.length > 0 ? { todos: offered } : {}),
    };
    const wantNewOrg = overrides?.newOrg ?? newOrg;
    if (wantNewOrg) body.newOrg = true;
    // An earlier same-name answer survives a later company-lookalike re-save.
    const answer = overrides?.samePerson ?? samePerson;
    if (answer !== undefined) setSamePerson(answer);
    // No answer to a prompt: the choice on the match line, else nothing (the server asks if needed).
    const sent = answer ?? choice?.samePerson;
    if (sent !== undefined) body.samePerson = sent;

    try {
      const res = await saveCard(body);
      if (res.status === 401) {
        setPhase("locked");
        return;
      }
      if (res.status === 200 && "outcome" in res.body && res.body.outcome === "invalid") {
        setMessage({ tone: "error", text: res.body.error });
        return;
      }
      if (res.status === 400) {
        const error = (res.body as { error?: string }).error;
        setMessage({
          tone: "error",
          text: error || "Could not save. Check the details and try again.",
        });
        return;
      }
      if (res.status !== 200 || !("outcome" in res.body)) {
        setMessage({
          tone: "error",
          text: "Could not save. Check signal and try again.",
        });
        return;
      }
      applyResult(res.body as Exclude<CaptureResult, { outcome: "invalid" }>, estate, fields.org, wantNewOrg);
    } catch {
      setMessage({
        tone: "error",
        text: "Could not save. Check signal and try again.",
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function finish(text: string, open?: Message["open"]) {
    clearRefine();
    setForm(EMPTY_FORM);
    setExtracted(null);
    setKind(undefined);
    dropMatch();
    setCaptureId(null);
    setNewOrg(false);
    setSamePerson(undefined);
    setPrompt(null);
    setMessage({ tone: "ok", text, ...(open ? { open } : {}) });
  }

  function applyResult(
    result: Exclude<CaptureResult, { outcome: "invalid" }>,
    e: EstateInfo,
    org: string,
    wantNewOrg: boolean,
  ) {
    const name = form.name.trim();
    const out = describeResult(result, {
      name,
      org,
      estateLabel: e.label,
      roleLabel,
    });
    if (out.kind === "done") {
      // Every saved outcome names the person on file, so the line can open their contact card.
      const onFile = "name" in result && result.name ? result.name : name;
      finish(out.text, "person" in result && result.person ? { estate: e.key, personId: result.person, name: onFile } : undefined);
      return;
    }
    if (out.kind === "prompt") {
      if (out.prompt.kind === "same_name") setNewOrg(wantNewOrg);
      setPrompt(out.prompt);
    }
    setMessage({ tone: "info", text: out.text });
    // They said "different person" but gave no company: the cursor goes to Company.
    if (result.outcome === "needs_company") document.getElementById("f-org")?.focus();
  }

  function onBatchChange(next: Batch | ((prev: Batch) => Batch)) {
    setBatch((prev) => (prev ? (typeof next === "function" ? next(prev) : next) : prev));
  }

  // Done (summary) or Discard (null): back to the single form, cleared.
  function closeBatch(summary: string | null) {
    batchEstateRef.current = null;
    setBatch(null);
    if (summary) {
      finish(summary);
    } else {
      clearRefine();
      setForm(EMPTY_FORM);
      setExtracted(null);
      setKind(undefined);
      dropMatch();
      setCaptureId(null);
      setMessage(null);
    }
  }

  async function onSignIn(event: React.FormEvent) {
    event.preventDefault();
    const cleanCode = code.trim().toLowerCase();
    if (signingIn || !cleanCode || !passcode) return;
    setSigningIn(true);
    setPassError(null);
    try {
      const res = await signIn(cleanCode, passcode);
      if (res.status === 200) {
        try {
          window.localStorage.setItem("monsoon.code", cleanCode);
        } catch {
          // storage unavailable: nothing to remember
        }
        setPasscode("");
        setPhase("loading");
        await load();
      } else {
        setPassError((res.body as { error?: string }).error ?? "Wrong company code or passcode.");
      }
    } catch {
      setPassError("Could not sign in. Check signal and try again.");
    } finally {
      setSigningIn(false);
    }
  }

  if (phase === "loading") {
    return (
      <Shell>
        <div role="status" className="flex flex-col items-center px-6 pt-[max(9rem,env(safe-area-inset-top))]">
          <MonsoonLoader variant="rise" className="h-28 w-28" />
          <span className="sr-only">Loading…</span>
        </div>
      </Shell>
    );
  }

  if (phase === "failed") {
    return (
      <Shell>
        <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 px-6">
          <MonsoonLogo className="h-10" />
          <p role="alert" className="text-[17px] font-medium text-red-600 dark:text-red-400">
            Could not load. Check signal.
          </p>
          <button
            type="button"
            className={primaryButton}
            onClick={() => {
              setPhase("loading");
              void load();
            }}
          >
            Retry
          </button>
        </div>
      </Shell>
    );
  }

  if (phase === "locked") {
    return (
      <Shell>
        <form
          onSubmit={onSignIn}
          className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))]"
        >
          <MonsoonLogo className="h-10" />
          {googleOn && (
            <>
              {/* A real link: the browser itself goes to the server, which sends it on to Google. */}
              <a href="/api/monsoon/google/start" className={primaryLink}>
                Sign in with Google
              </a>
              <p className="text-center text-[14px] text-neutral-600 dark:text-neutral-400">or use a company code</p>
            </>
          )}
          <div className={card}>
            <label htmlFor="company-code" className={fieldLabel}>
              Company code
            </label>
            <input
              id="company-code"
              type="text"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="organization"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={fieldInput}
            />
            <label htmlFor="passcode" className={fieldLabel}>
              Passcode
            </label>
            <input
              id="passcode"
              type="password"
              autoComplete="current-password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              className={fieldInput}
            />
          </div>
          {passError && (
            <p role="alert" className="text-[15px] font-medium text-red-600 dark:text-red-400">
              {passError}
            </p>
          )}
          <button type="submit" disabled={signingIn || !code.trim() || !passcode} className={primaryButton}>
            {signingIn ? "Unlocking…" : "Unlock"}
          </button>
        </form>
      </Shell>
    );
  }

  const busy = reading || saving || tidying;
  // A name-only match with no company: saving would silently reuse the namesake.
  const waitingForChoice = needsChoice(match, form.org, choice?.samePerson, samePerson);
  const messageColour =
    message?.tone === "ok"
      ? "text-green-700 dark:text-green-400"
      : message?.tone === "error"
        ? "text-red-600 dark:text-red-400"
        : "text-neutral-900 dark:text-white";

  // What Ask shows at the bottom: the pill row (closed), the minimised bar above it, or the window.
  // The desktop pane exists only with a CRM that can be reached: without one there is nothing to ask.
  const paned = wide && !!estate?.available;
  const footprint: AskFootprint = paned ? "pane" : !askOpen ? "pill" : askCollapsed ? "bar" : "window";
  // The pill row shows while Ask is closed or minimised; the expanded window takes its place. On a
  // phone it is the voice pill; on a computer (and before the device is known) the Ask button.
  // Search sits beside Ask in the bottom row: it goes to Contacts with the search box open and the keyboard up.
  const searchLocked = pageWrites.size > 0 || reading || saving || tidying || batchRunning || profileBusy || askBusy;
  const openSearch = () => {
    setKeyOpen(false);
    setUserOpen(false);
    setGroupsOpen(false);
    setContacts((c) => ({ ...withOpen(c, null), askList: null, searchOpen: true }));
    setMode("contacts");
  };
  // The phone's bottom bar: To do and Contacts, Ask in the middle, then Add and Search. A tab also
  // leaves the key page, the user's page and Groups, which have no other way to the tabs.
  const pagesOpen = keyOpen || userOpen || groupsOpen;
  const leavePages = () => {
    setKeyOpen(false);
    setUserOpen(false);
    setGroupsOpen(false);
    setAddOpen(false);
  };
  // The key page, the user's page and Groups finish their own write before a tab leaves them.
  const pageLock = pagesOpen && pageWrites.size > 0;
  const tabLocked = pageLock || reading || saving || tidying || batchRunning || profileBusy || askBusy;
  const goTo = (m: "todo" | "contacts") => {
    const here = !pagesOpen && mode === m;
    leavePages();
    setContactFrom(null);
    // Contacts tapped while a contact is open: back to the list, with its search and filters.
    if (m === "contacts" && here) setContacts((c) => withOpen(c, null));
    // To do tapped while a to-do is open as a card: back to the view.
    if (m === "todo" && here) setTodos((t) => (t.card || t.rain ? { ...t, card: null, rain: false } : t));
    setMode(m);
  };
  const newContact = () => {
    leavePages();
    setMode("capture");
  };
  const newTodo = () => {
    leavePages();
    if (!estate) return;
    const key = estate.key;
    setTodos((t) => ({ ...(t.estate === key ? t : EMPTY_TODOS), estate: key, form: { kind: "add" } }));
    setMode("todo");
  };
  const addLocked = pageLock || askBusy || profileBusy;
  const navLeft = (
    <div role="group" aria-label="Mode" className="flex min-w-0 gap-1">
      <NavButton icon="todo" text="To do" on={!pagesOpen && mode === "todo"} disabled={tabLocked} onClick={() => goTo("todo")} />
      <NavButton icon="contacts" text="Contacts" on={!pagesOpen && mode === "contacts"} disabled={tabLocked} onClick={() => goTo("contacts")} />
    </div>
  );
  const navRight = (
    <>
      <NavButton
        icon="add"
        text="Add"
        on={!pagesOpen && mode === "capture"}
        disabled={addLocked}
        // With to-dos, Add asks which: a contact or a to-do. Without, there is only the contact.
        {...(estate?.todos ? { expanded: addOpen } : {})}
        onClick={() => (estate?.todos ? setAddOpen((o) => !o) : newContact())}
      />
      {estate?.available ? <NavButton icon="search" text="Search" label="Search contacts" disabled={searchLocked} onClick={openSearch} /> : null}
    </>
  );
  const addMenu =
    addOpen && !wide && estate && footprint !== "window" ? (
      <>
        <button type="button" aria-label="Close" tabIndex={-1} onClick={() => setAddOpen(false)} className="fixed inset-0 z-10 cursor-default" />
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-20 flex justify-center px-4">
          <div role="menu" aria-label="Add" className={`${card} pointer-events-auto flex w-full max-w-[18rem] flex-col gap-1 p-2 shadow-lg`}>
            <button type="button" role="menuitem" disabled={addLocked} onClick={newContact} className="min-h-[52px] rounded-xl px-4 text-left text-[17px] font-semibold text-neutral-900 active:bg-neutral-100 disabled:opacity-50 dark:text-white dark:active:bg-white/10">
              New contact
            </button>
            <button type="button" role="menuitem" disabled={tabLocked} onClick={newTodo} className="min-h-[52px] rounded-xl px-4 text-left text-[17px] font-semibold text-neutral-900 active:bg-neutral-100 disabled:opacity-50 dark:text-white dark:active:bg-white/10">
              New to-do
            </button>
          </div>
        </div>
      </>
    ) : null;
  // A contact open on the phone takes the whole screen: the top row and the bottom bar step aside
  // (the page itself scrolls as it always has). Both come back while anything of Ask is on screen
  // (its window, its minimised bar, a spoken question under way), so nothing of Ask is ever hidden.
  const bleed =
    !wide &&
    !!estate &&
    mode === "contacts" &&
    contacts.open !== null &&
    !pagesOpen &&
    footprint === "pill" &&
    (voice.phone !== true || voice.voice.phase === "idle");
  const barAside = bleed;
  const askButton = wide || !estate || footprint === "window" || barAside ? null : voice.phone === true ? (
    <VoicePill
      voice={voice.voice}
      disabled={askBlocked || askBusy}
      buttonRef={askButtonRef}
      onKeyboard={voice.onKeyboard}
      onRate={voice.onRate}
      rating={voice.rating}
      chips={voice.chips}
      raised={footprint === "bar"}
      onStripHeight={setStripHeight}
      left={navLeft}
      right={navRight}
    />
  ) : (
    <BottomBar>
      {navLeft}
      <button
        type="button"
        ref={askButtonRef}
        aria-label="Ask Monsoon"
        disabled={askBlocked}
        onClick={() => openAsk(voice.phone === false ? { focus: true } : undefined)}
        className="mx-1 flex min-h-[52px] min-w-[96px] max-w-[280px] flex-1 items-center justify-center gap-2 rounded-full bg-ms-blue px-4 text-[18px] font-semibold text-white shadow-md shadow-black/25 active:bg-ms-blue-deep disabled:bg-neutral-400 disabled:text-white dark:bg-ms-marigold dark:text-ms-on-marigold dark:active:bg-ms-marigold-deep dark:disabled:bg-neutral-700 dark:disabled:text-neutral-400"
      >
        <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5.5h16v10.5H10.5L6 20v-4H4z" />
        </svg>
        Ask
      </button>
      {navRight}
    </BottomBar>
  );
  const roomForAsk = estate && !barAside ? ROOM_FOR_ASK[footprint] : "pb-4";
  // One Ask panel, in the floating window on the phone layout and in the pane on the desktop one.
  const askPanel = estate ? (
    <AskPanel
      ask={askHook}
      estate={estate}
      state={ask}
      onChange={setAsk}
      onUnauthorized={() => setPhase("locked")}
      onOpenContact={openContact}
      onResearch={openAndResearch}
      focusOnOpen={focusAsk}
      minimised={!wide && askCollapsed}
      enterSends={wide}
      starters={wide ? (estate.todos ? DESKTOP_STARTERS : DESKTOP_STARTERS_NO_TODOS) : undefined}
      onFocused={() => setFocusAsk(false)}
      suggested={message?.open && message.open.estate === estateKey ? [`Tell me about ${message.open.name}`] : []}
      viewing={prepared ?? viewing}
      send={sendRequest ?? undefined}
      // Once sent it is dropped, so a panel mounted again (a layout change) does not send it twice.
      onSendTaken={() => setSendRequest(null)}
      onShowView={showHeldView}
      onStageMoved={stageMoved}
      onBulkDone={(applied) => {
        for (const { proposal } of applied) if (proposal.kind === "move_stage") stageMoved(proposal.memberId, proposal.toStage);
      }}
      blocked={askBlocked}
      speakHint={speakHint}
      // What is underneath is read again at once: the open profile and the To do list.
      onChanged={() => setProfileReload((n) => n + 1)}
    />
  ) : null;
  const askWindow =
    !wide && askOpen && estate ? (
      <AskWindow
        busy={askBusy}
        collapsed={askCollapsed}
        onCollapsed={setAskCollapsed}
        onClose={closeAsk}
        looking={lookingLine(prepared ?? viewing)}
        hasConversation={ask.turns.length > 0}
        sound={voice.phone === true ? voice.sound : null}
        onSpeak={
          voice.phone === true
            ? () => {
                // The window steps aside: minimised with a conversation to keep in view, else closed.
                if (ask.turns.length > 0) setAskCollapsed(true);
                else closeAsk();
                voice.voice.onPill();
              }
            : undefined
        }
      >
        {askPanel}
      </AskWindow>
    ) : null;
  // Every screen: Ask over the live page, which knows whether Ask is busy and what it shows at the bottom.
  // The header stays on screen over every page, so it also waits for a page's own write (a key being
  // saved, an import, a to-do write): on the phone those pages have no tabs to leave by.
  const pageWriting = pageWrites.size > 0;
  const headerBusy = busy || batchRunning || askBusy || profileBusy || pageWriting;
  // The switch between the Monsoon view and the list, in the phone's top row and the desktop header:
  // on Contacts while no contact is open, and on To do while neither the to-do form nor "Make it Rain" is open (on the phone,
  // nor a card, which covers the top row; on the desktop the card stands under the dots). The header
  // stays over every page and the Ask list, which have no Monsoon view, so it drops the switch there.
  const viewSwitch =
    !estate?.available || (wide && pagesOpen)
      ? null
      : mode === "contacts" && contacts.open === null && !(wide && contacts.askList)
        ? {
            on: contacts.view === "monsoon",
            done: 0,
            toggle: () => setContacts((c) => ({ ...c, view: c.view === "monsoon" ? "list" : "monsoon", query: "", importLabel: null })),
          }
        : mode === "todo" && estate.todos && todos.estate === estate.key && todos.ready !== false && !todos.form && !todos.rain && (wide || !todos.card)
          ? {
              on: (todos.view ?? "monsoon") === "monsoon",
              done: (todos.view ?? "monsoon") === "monsoon" ? doneThisWeek(todos.done) : 0,
              // What Ask pointed at is used up once the user picks a view themselves: a panel mounted
              // again (a layout change, back from Groups) would otherwise act on it a second time.
              toggle: () => {
                setTodoFocus(null);
                setTodos((t) => ({ ...t, view: (t.view ?? "monsoon") === "monsoon" ? "list" : "monsoon", card: null }));
              },
            }
          : null;
  const desktopHeader = wide ? (
    <DesktopHeader
      mode={pagesOpen || mode === "capture" ? null : mode}
      onMode={goTo}
      modeDisabled={() => pageWriting || reading || saving || tidying || batchRunning || profileBusy || askBusy}
      viewSwitch={viewSwitch && { on: viewSwitch.on, toggle: viewSwitch.toggle }}
      // Add waits as the phone's does, and for any page's own write. With to-dos it asks which.
      add={{
        disabled: addLocked || pageWriting,
        choices: [
          { label: "New contact", disabled: addLocked, onSelect: newContact },
          ...(estate?.todos ? [{ label: "New to-do", disabled: tabLocked, onSelect: newTodo }] : []),
        ],
      }}
      doneWeek={viewSwitch?.done ?? 0}
      estates={estates}
      estateKey={estateKey}
      onEstate={(key) => {
        const e = estates.find((x) => x.key === key);
        if (e) chooseEstate(e);
      }}
      estateDisabled={batchStarted || tidying || reading || batchRunning || askBusy || profileBusy || pageWriting}
      chip={<ClaudeChip status={claude} disabled={headerBusy} onClick={() => { setUserOpen(false); setGroupsOpen(false); setKeyOpen(true); }} />}
      personName={personName}
      menu={[
        ...(estate?.available
          ? [
              { label: "Your page", onSelect: () => { setKeyOpen(false); setGroupsOpen(false); setUserOpen(true); } },
              { label: "Groups", onSelect: () => { setKeyOpen(false); setUserOpen(false); setGroupsOpen(true); } },
              {
                label: "Import contacts",
                onSelect: () => {
                  setKeyOpen(false);
                  setGroupsOpen(false);
                  setUserOpen(true);
                  setImportJob(keepOrStartImport);
                },
              },
            ]
          : []),
        { label: "Claude key", onSelect: () => { setUserOpen(false); setGroupsOpen(false); setKeyOpen(true); } },
      ]}
      menuDisabled={headerBusy}
    />
  ) : null;
  // The panel's own column: the phone's, character for character, or the left pane's on the desktop
  // layout (px-4 stays: the capture Save bar's -mx-4 depends on it).
  // The phone: with a page of their own to open, the light / dark switch and the Claude chip are on it.
  const tucked = !!personName && !!estate?.available;
  const claudeProblem = claude === "missing" || claude === "key_rejected" || claude === "no_credit";
  // The explorer's tiles and rows, and an open contact (two columns from xl), get a wider column.
  const exploring = wide && !pagesOpen && mode === "contacts" && contacts.open === null && contacts.view !== "monsoon" && !contacts.askList;
  const mainClass = wide
    ? `mx-auto flex min-h-full w-full ${exploring ? "max-w-5xl" : "max-w-3xl"} flex-col gap-4 px-4 pb-6 pt-6${shownContact !== null ? " xl:max-w-5xl" : ""}`
    : `mx-auto flex min-h-dvh max-w-md flex-col gap-4 px-4 pt-[max(1rem,env(safe-area-inset-top))] ${roomForAsk}`;
  const frame = (main: React.ReactNode) =>
    wide ? (
      <AskPageContext.Provider value={{ askBusy, above: footprint, reportBusy }}>
        <DesktopShell scrollerRef={paneScroller} header={desktopHeader} ask={paned ? <AskPane looking={lookingLine(prepared ?? viewing)}>{askPanel}</AskPane> : null}>
          {main}
        </DesktopShell>
      </AskPageContext.Provider>
    ) : (
      <AskPageContext.Provider value={{ askBusy, above: footprint, reportBusy }}>
        <Shell style={{ "--ask-strip": `${barAside ? 0 : stripHeight}px` } as React.CSSProperties}>
          {askWindow}
          {askButton}
          {addMenu}
          {main}
        </Shell>
      </AskPageContext.Provider>
    );
  // The key page and the user's page check Ask themselves (through AskPageContext): their writes wait
  // while Ask is busy; Back, and an import's Stop, never do.
  if (keyOpen) {
    return frame(
      <main className={mainClass}>
        <ClaudeKeyPanel
          onBack={() => setKeyOpen(false)}
          onUnauthorized={() => {
            setKeyOpen(false);
            setPhase("locked");
          }}
          onStatus={setClaude}
        />
      </main>,
    );
  }

  // The Groups screen, for the CRM in use. A 401 keeps it open: it is there again after sign-in.
  // Opened from Your page (the phone's way in), it stands over that page, and Back returns to it.
  if (groupsOpen && !keyOpen && estate?.available) {
    return frame(
      <main className={mainClass}>
        <GroupsPanel key={estate.key} estate={estate} onBack={() => setGroupsOpen(false)} onUnauthorized={() => setPhase("locked")} />
      </main>,
    );
  }

  // The user's own page, for the CRM in use. A 401 keeps it open: it is there again after sign-in.
  if (userOpen && estate?.available) {
    return frame(
      <main className={mainClass}>
        {!wide ? (
          <div className="flex items-center justify-end gap-1 pt-1">
            <ThemeSwitch size="h-11 w-11" />
            <ClaudeChip status={claude} disabled={askBusy} onClick={() => setKeyOpen(true)} />
          </div>
        ) : null}
        <UserPanel
          estate={estate}
          draft={userDraft}
          onDraft={setUserDraft}
          importJob={importJob}
          onImportJob={changeImportJob}
          onBack={() => setUserOpen(false)}
          onUnauthorized={() => setPhase("locked")}
          onName={setPersonName}
          onGroups={() => setGroupsOpen(true)}
        />
      </main>,
    );
  }

  return frame(
      <main
        className={mainClass}
      >
        {/* The phone's own top: logo, light / dark switch and Claude chip, name and CRMs, the mode switch. On the desktop
            layout the header bar carries all three. */}
        {!wide && !bleed && (
          <>
        {/* One slim row: the CRMs as small text (the one in use is marked, a tap on another switches; a
            single CRM is only named), and at the right the person's own page behind their initials. The
            light / dark switch and the Claude chip live on that page; the chip comes out here only
            when the key needs attention. Without a page to open, both stay in this row. */}
        <div className="flex min-h-[44px] items-center justify-between gap-2 pt-1">
          <div className="flex min-w-0 flex-wrap items-center text-[13px] text-neutral-500 dark:text-neutral-400">
            {estates.length > 1 && (
            <div role="group" aria-label="Estate" className="-ml-1 flex flex-wrap items-center">
              {estates.map((e) => {
                const selected = e.key === estateKey;
                return (
                  <button
                    key={e.key}
                    type="button"
                    aria-pressed={selected}
                    disabled={!e.available || batchStarted || tidying || reading || batchRunning || askBusy || profileBusy}
                    onClick={() => chooseEstate(e)}
                    className={`min-h-[44px] rounded-md px-2 text-[15px] disabled:opacity-40 ${
                      selected
                        ? "font-semibold text-ms-blue underline underline-offset-4 dark:text-ms-marigold"
                        : "text-neutral-500 dark:text-neutral-400"
                    }`}
                  >
                    {e.available ? e.label : `${e.label} (unavailable)`}
                  </button>
                );
              })}
            </div>
          )}
            {estates.length === 1 && estate ? <p className="px-1 text-[15px] font-semibold text-neutral-700 dark:text-neutral-200">{estate.label}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {viewSwitch ? (
              <>
                {viewSwitch.done > 0 ? (
                  <span data-done-week title={`${viewSwitch.done} done in the last 7 days`} className="px-1 text-[14px] font-semibold tabular-nums text-ms-blue dark:text-ms-marigold">
                    {`✓${viewSwitch.done}`}
                  </span>
                ) : null}
                <ViewSwitch on={viewSwitch.on} onToggle={viewSwitch.toggle} size="h-11 w-11" />
              </>
            ) : null}
            {tucked && !claudeProblem ? null : (
              <>
                {tucked ? null : <ThemeSwitch size="h-11 w-11" />}
                <ClaudeChip status={claude} disabled={busy || batchRunning || askBusy || profileBusy} onClick={() => setKeyOpen(true)} />
              </>
            )}
            {tucked ? (
              <button
                type="button"
                aria-label={`${personName}, your page`}
                disabled={busy || batchRunning || askBusy || profileBusy}
                onClick={() => setUserOpen(true)}
                className="flex h-11 w-11 items-center justify-center rounded-full disabled:opacity-40"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-200 text-[13px] font-semibold text-neutral-700 dark:bg-ms-night-line dark:text-neutral-100">
                  {initials(personName ?? "")}
                </span>
              </button>
            ) : personName ? (
              <p className="px-1 text-[13px] text-neutral-500 dark:text-neutral-400">{personName}</p>
            ) : null}
          </div>
        </div>
          </>
        )}

        {mode === "todo" && estate ? (
          <TodoPanel
            estate={estate}
            personId={personId}
            state={todos}
            onState={setTodos}
            onUnauthorized={() => setPhase("locked")}
            onOpenContact={openContact}
            onPrepare={prepare}
            reloadSignal={profileReload}
            focus={wide && todoFocus ? todoFocus : undefined}
            inline={wide}
            onAsk={wide ? undefined : () => openAsk({ focus: true })}
          />
        ) : mode === "contacts" && estate ? (
          <ContactsPanel
            estate={estate}
            state={contacts}
            onChange={setContacts}
            onUnauthorized={() => setPhase("locked")}
            onBusy={setProfileBusy}
            onAsk={askAbout}
            onViewing={setViewing}
            onPrepare={prepare}
            reloadSignal={profileReload}
            searchOnDemand={!wide}
            viewSwitchOutside
            fullBleed={!wide}
            onLeaveList={() => {
              listFrom.current = paneTop();
            }}
            onClosed={() => {
              // Back: the screen returned to gets its place again. The phone has no pane to place, and a
              // position kept there would fire later on the wide layout.
              paneRestore.current = !wide ? null : contactFrom ? paneFrom.current : listFrom.current;
              listFrom.current = null;
              if (!contactFrom) return;
              setContactFrom(null);
              setMode(contactFrom);
            }}
            // The phone closes with a cross; the desktop's back link says where it goes.
            backLabel={!wide ? undefined : contactFrom === "todo" ? "‹ To do" : contactFrom === "capture" ? "‹ Back" : undefined}
            onOpenAsk={bleed ? () => openAsk(voice.phone === false ? { focus: true } : undefined) : undefined}
            askDisabled={askBlocked}
            onAddTodo={wide && estate.todos ? addTodoFor : undefined}
            explorer={wide}
            onAskAbout={
              wide
                ? (who, focus) => {
                    setViewing(who);
                    if (focus) openAsk({ focus: true });
                  }
                : undefined
            }
          />
        ) : batch && estate ? (
          <BatchReview
            estate={estate}
            batch={batch}
            onChange={onBatchChange}
            onUnauthorized={() => setPhase("locked")}
            onClose={closeBatch}
            onRunning={setBatchRunning}
            onOpenProfile={(personId) => openContact({ personId })}
            held={askBusy}
          />
        ) : (
          <>
            <label
              className={`flex min-h-[64px] cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-ms-blue/50 bg-ms-blue/5 text-[19px] font-semibold text-ms-blue active:bg-ms-blue/10 dark:border-ms-marigold/50 dark:bg-ms-marigold/10 dark:text-ms-marigold ${
                busy || askBusy ? "pointer-events-none opacity-50" : ""
              }`}
            >
              {reading ? (
                <MonsoonLoader className="h-7 w-7" />
              ) : (
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="h-6 w-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M4 8h3l1.5-2h7L17 8h3v11H4z" />
                  <circle cx="12" cy="13" r="3.5" />
                </svg>
              )}
              <span>{reading ? "Reading photo…" : "Snap or choose a photo"}</span>
              <input type="file" accept="image/*" hidden disabled={busy || askBusy} onChange={onPhoto} />
            </label>

            {/* The server's same-name question is the same question as the match line: ask it once. */}
            {match && prompt?.kind !== "same_name" && (
              <MatchLine
                match={match}
                choice={choice}
                onChoose={(c) => {
                  // A tap on the match line replaces any earlier prompt answer.
                  setChoice(c);
                  setSamePerson(undefined);
                }}
                onOpen={(personId) => openContact({ personId })}
                disabled={busy}
                roleLabel={roleLabel}
              />
            )}

            {message && (
              <div
                role={message.tone === "error" ? "alert" : "status"}
                className={`${card} flex flex-col gap-3 p-4`}
              >
                {message.open && message.open.estate === estateKey ? (
                  <button
                    type="button"
                    disabled={busy || askBusy || profileBusy}
                    onClick={() => openContact({ personId: message.open!.personId })}
                    className={`flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-[17px] font-medium leading-snug disabled:opacity-50 ${messageColour}`}
                  >
                    <span>{message.text}</span>
                    <span className="flex shrink-0 items-center gap-1 text-[15px] text-ms-blue dark:text-ms-marigold">
                      Open contact
                      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 5l7 7-7 7" />
                      </svg>
                    </span>
                  </button>
                ) : (
                  <p className={`text-[17px] font-medium leading-snug ${messageColour}`}>{message.text}</p>
                )}
                {prompt && (
                  <PromptButtons
                    prompt={prompt}
                    disabled={busy || askBusy}
                    onUseOrg={(org) => {
                      setForm((f) => ({ ...f, org }));
                      void doSave({ org, newOrg: false });
                    }}
                    onDifferentCompany={() => {
                      setNewOrg(true);
                      void doSave({ newOrg: true });
                    }}
                    onSamePerson={(personId) => void doSave({ samePerson: personId })}
                  />
                )}
              </div>
            )}

            <ContactFormFields
              form={form}
              roles={estate?.roles ?? []}
              role={role}
              was={beforeRefine?.form ?? null}
              changed={beforeRefine?.changed ?? []}
              onEdit={edit}
              onRole={setRole}
              locked={tidying}
              hints={
                extracted?.name && !extracted.org.trim() && !form.org.trim()
                  ? { org: "Add their company if you know it." }
                  : undefined
              }
              speak={
                <div className="flex flex-col gap-2">
                  <SpeakNotes
                    fields={{
                      name: form.name,
                      title: form.title,
                      org: form.org,
                      email: form.email,
                      phone: form.phone,
                      linkedin: form.linkedin,
                    }}
                    notes={form.notes}
                    draft={spokenDraft}
                    onDraft={setSpokenDraft}
                    onApply={applyRefine}
                    onUnauthorized={() => setPhase("locked")}
                    onBusy={(b) => {
                      if (b) tidyGenRef.current = genRef.current;
                      setTidying(b);
                    }}
                    disabled={busy || askBusy}
                  />
                  {estate?.todos && (
                    <OfferedTodos key={offeredGen} todos={offered} onChange={setOffered} disabled={busy} />
                  )}
                  {beforeRefine && (
                    <button type="button" disabled={tidying} className={secondaryButton} onClick={undoRefine}>
                      Undo
                    </button>
                  )}
                </div>
              }
            />

            <div className="sticky bottom-0 -mx-4 mt-auto bg-ms-paper/90 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur dark:bg-ms-night/90">
              {waitingForChoice && (
                <p className="pb-2 text-[14px] text-neutral-500 dark:text-neutral-400">{NEEDS_CHOICE_HINT}</p>
              )}
              <button
                type="button"
                className={primaryButton}
                disabled={busy || askBusy || !form.name.trim() || waitingForChoice}
                onClick={() => void doSave()}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </>
        )}
      </main>,
  );
}
