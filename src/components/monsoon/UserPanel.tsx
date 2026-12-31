"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { GranolaKeyState } from "@/lib/monsoon/accounts/granola-key";
import type { PageInput, UserPage } from "@/lib/monsoon/accounts/profile";
import {
  addUserNote,
  disconnectChatApp,
  loadChatApps,
  loadGranolaKey,
  loadRequests,
  loadUserPage,
  saveUserPage,
  type ChatApps,
  type EstateInfo,
} from "./api";
import { shortDay } from "./labels";
import GranolaKeyPanel, { GRANOLA_STATE } from "./GranolaKeyPanel";
import ImportPanel, { NEW_IMPORT_JOB, type ImportJob, type ImportJobChange } from "./ImportPanel";
import MonsoonLoader from "./MonsoonLoader";
import RequestsPanel from "./RequestsPanel";
import { card, fieldInput, fieldLabel, primaryButton, secondaryButton } from "./styles";
import { useAskPage, useReportBusy } from "./askPage";

/**
 * What the person has typed and not yet saved. It lives in MonsoonApp, not here, so it survives the
 * passcode screen. `fields` is null until a field is touched; `note` is the add-note box.
 */
export type UserDraft = { fields: PageInput | null; note: string };
export const EMPTY_USER_DRAFT: UserDraft = { fields: null, note: "" };

const LOAD_FAILURE = "Could not load. Check signal.";
const SAVE_FAILURE = "Could not save. Check signal and try again.";
const NOTE_FAILURE = "Could not add the note. Check signal and try again.";
const DISCARD = "Discard your unsaved changes?";

type Key = keyof PageInput;
type Row = { key: Key; label: string; type: string; mode?: "tel" | "email" | "url"; auto: string; words?: boolean };

const PERSON_ROWS: Row[] = [
  { key: "name", label: "Name", type: "text", auto: "name", words: true },
  { key: "phone", label: "Phone", type: "tel", mode: "tel", auto: "tel" },
  { key: "email", label: "Email", type: "email", mode: "email", auto: "email" },
];
const WORK_ROWS: Row[] = [
  { key: "company", label: "Company", type: "text", auto: "organization", words: true },
  { key: "website", label: "Website", type: "url", mode: "url", auto: "url" },
];
const KEYS: Key[] = ["name", "phone", "email", "company", "website", "roleObjectives", "writingStyle"];

const fromPage = (p: UserPage): PageInput => ({
  name: p.person.name,
  phone: p.person.phone,
  email: p.person.email,
  company: p.work.company,
  website: p.work.website,
  roleObjectives: p.work.roleObjectives,
  writingStyle: p.work.writingStyle ?? null,
});
const text = (value: string | null | undefined): string => value ?? "";
// An empty field is sent as null; the server stores it as nothing.
const orNull = (value: string | null | undefined): string | null => (text(value).trim() === "" ? null : text(value).trim());
const differs = (a: PageInput, b: PageInput): boolean => KEYS.some((k) => text(a[k]).trim() !== text(b[k]).trim());

const sectionTitle = "px-1 text-[13px] font-semibold text-neutral-600 dark:text-neutral-300";
const quiet = "px-1 text-[14px] leading-snug text-neutral-600 dark:text-neutral-400";
const bad = "px-1 text-[15px] font-medium text-red-600 dark:text-red-400";

function notesLine(shown: number, total: number): string {
  if (total <= 0) return "No notes yet.";
  if (total > shown) return `The ${shown} newest of ${total} notes`;
  return total === 1 ? "1 note" : `${total} notes`;
}

export default function UserPanel({
  estate,
  draft,
  onDraft,
  importJob,
  onImportJob,
  onBack,
  onUnauthorized,
  onName,
  onGroups,
}: {
  /** The CRM the work fields and the notes belong to. */
  estate: EstateInfo;
  draft: UserDraft;
  onDraft: (draft: UserDraft) => void;
  /**
   * The contact import in hand, or null when none is open. While there is one its screen stands in
   * for this page. It lives in MonsoonApp, like the draft, so it survives the passcode screen.
   */
  importJob: ImportJob | null;
  onImportJob: ImportJobChange;
  onBack: () => void;
  onUnauthorized: () => void;
  /** Told the name on file after a save, so the header agrees at once. */
  onName: (name: string) => void;
  /** Opens the Groups screen for this CRM: the phone's way in (the desktop also has it in the header menu). */
  onGroups?: () => void;
}) {
  const [page, setPage] = useState<UserPage | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  // One write at a time with Ask: Save and Add note wait while Ask is busy, and a save or a note in
  // flight holds Ask. Back and the other entries stay usable.
  const { askBusy } = useAskPage();
  useReportBusy(saving || adding);
  const [saveNote, setSaveNote] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [noteError, setNoteError] = useState<string | null>(null);
  // Granola: null until its state is known. While `granolaOpen`, its screen stands in for this page;
  // this component stays mounted, so the page it loaded and the draft in MonsoonApp are untouched.
  const [granola, setGranola] = useState<GranolaKeyState["status"] | null>(null);
  const [granolaOpen, setGranolaOpen] = useState(false);
  // Google: null while Sign in with Google is off (or not yet known), and then there is no row.
  const [google, setGoogle] = useState<"linked" | "not_linked" | null>(null);
  // Chat apps: null unless the connector is on for this person, and then there are no rows.
  const [chat, setChat] = useState<ChatApps | null>(null);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  // Requests: only the approver has the entry. `waiting` is null until the count is known.
  const [canApprove, setCanApprove] = useState(false);
  const [waiting, setWaiting] = useState<number | null>(null);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const unauthorized = useCallback(() => calls.current.onUnauthorized(), []);

  // The latest props, for the moment a request returns: the parent re-renders while it is away.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const calls = useRef({ onDraft, onUnauthorized, onName });
  calls.current = { onDraft, onUnauthorized, onName };
  // False once this screen is gone (the passcode screen replaced it): a late reply then changes
  // nothing, so one person's save can never rename the next person to sign in.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const loadNo = useRef(0);

  const estateKey = estate.key;
  const load = useCallback(async () => {
    const no = ++loadNo.current;
    setLoadFailed(false);
    try {
      const res = await loadUserPage(estateKey);
      if (!alive.current || no !== loadNo.current) return;
      if (res.status === 401) return calls.current.onUnauthorized();
      if (res.status === 200 && "page" in res.body) {
        // Only a clear yes counts: a reply that says nothing shows no Google row and no Requests.
        setGoogle(res.body.googleConfigured === true ? (res.body.googleLinked === true ? "linked" : "not_linked") : null);
        setCanApprove(res.body.canApprove === true);
        return setPage(res.body.page);
      }
    } catch {
      if (!alive.current || no !== loadNo.current) return;
      // network error: the retry line below
    }
    setLoadFailed(true);
  }, [estateKey]);

  useEffect(() => {
    void load();
  }, [load]);

  // The Granola row's state. A failure of any kind leaves it unknown and the page as it is.
  useEffect(() => {
    void (async () => {
      try {
        const res = await loadGranolaKey();
        if (alive.current && res.status === 200 && res.body && "key" in res.body) setGranola(res.body.key.status);
      } catch {
        // unknown: the row says "Granola" alone
      }
    })();
  }, []);

  // The connected chat apps. A failure of any kind leaves what is shown as it is.
  const loadChat = useCallback(async () => {
    try {
      const res = await loadChatApps();
      if (alive.current && res.status === 200 && res.body && "enabled" in res.body) setChat(res.body.enabled ? res.body : null);
    } catch {
      // unknown
    }
  }, []);

  useEffect(() => {
    void loadChat();
  }, [loadChat]);

  async function disconnect(app: ChatApps["apps"][number]) {
    if (!window.confirm(`Disconnect ${app.name}?`)) return;
    setDisconnecting(app.id);
    try {
      const res = await disconnectChatApp(app.id);
      if (!alive.current) return;
      if (res.status === 401) return calls.current.onUnauthorized();
      // Whatever the answer, the server's list says what is still connected.
      await loadChat();
    } catch {
      // not reached: the row stays
    } finally {
      if (alive.current) setDisconnecting(null);
    }
  }

  // How many requests are waiting, for the approver only. A failure of any kind leaves the entry
  // without a number; the Requests screen itself says what is wrong.
  useEffect(() => {
    if (!canApprove) return;
    void (async () => {
      try {
        const res = await loadRequests();
        if (alive.current && res.status === 200 && res.body && "requests" in res.body && Array.isArray(res.body.requests)) {
          setWaiting(res.body.requests.filter((r) => r.status === "pending").length);
        }
      } catch {
        // unknown: the entry says "Requests" alone
      }
    })();
  }, [canApprove]);

  const onFile = page ? fromPage(page) : null;
  const values = onFile ? (draft.fields ?? onFile) : null;
  const changed = onFile !== null && draft.fields !== null && differs(draft.fields, onFile);
  const unsaved = changed || draft.note.trim() !== "";

  function edit(key: Key, value: string) {
    if (!onFile || saving) return;
    setSaveNote(null);
    onDraft({ ...draft, fields: { ...(draft.fields ?? onFile), [key]: value } });
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving || askBusy || !values || !changed) return;
    setSaving(true);
    setSaveNote(null);
    const input: PageInput = {
      name: text(values.name).trim(),
      phone: orNull(values.phone),
      email: orNull(values.email),
      company: orNull(values.company),
      website: orNull(values.website),
      roleObjectives: orNull(values.roleObjectives),
      writingStyle: orNull(values.writingStyle),
    };
    try {
      const res = await saveUserPage(estateKey, input);
      if (!alive.current) return;
      if (res.status === 401) calls.current.onUnauthorized();
      else if (res.status === 200 && "page" in res.body) {
        setPage(res.body.page);
        calls.current.onDraft({ fields: null, note: draftRef.current.note });
        calls.current.onName(res.body.page.person.name);
        setSaveNote({ text: "Saved.", tone: "ok" });
      } else if (res.status === 400 && res.body && "error" in res.body && res.body.error) {
        // The server's own words: they say which field and why, and hold nothing private.
        setSaveNote({ text: res.body.error, tone: "error" });
      } else setSaveNote({ text: SAVE_FAILURE, tone: "error" });
    } catch {
      if (alive.current) setSaveNote({ text: SAVE_FAILURE, tone: "error" });
    } finally {
      if (alive.current) setSaving(false);
    }
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    const body = draft.note.trim();
    if (adding || askBusy || !page || body === "") return;
    setAdding(true);
    setNoteError(null);
    try {
      const res = await addUserNote(estateKey, body);
      if (!alive.current) return;
      if (res.status === 401) calls.current.onUnauthorized();
      else if (res.status === 200 && "page" in res.body) {
        // The whole page comes back; unsaved field edits stay on top of it.
        setPage(res.body.page);
        calls.current.onDraft({ fields: draftRef.current.fields, note: "" });
      } else if (res.status === 400 && res.body && "error" in res.body && res.body.error) setNoteError(res.body.error);
      else setNoteError(NOTE_FAILURE);
    } catch {
      if (alive.current) setNoteError(NOTE_FAILURE);
    } finally {
      if (alive.current) setAdding(false);
    }
  }

  function back() {
    if (unsaved && !window.confirm(DISCARD)) return;
    if (draft.fields !== null || draft.note !== "") onDraft(EMPTY_USER_DRAFT);
    onBack();
  }

  const row = (r: Row) => (
    <div key={r.key}>
      <label htmlFor={`u-${r.key}`} className={fieldLabel}>
        {r.label}
      </label>
      <input
        id={`u-${r.key}`}
        type={r.type}
        inputMode={r.mode}
        autoComplete={r.auto}
        autoCapitalize={r.words ? "words" : "off"}
        autoCorrect="off"
        spellCheck={false}
        value={text(values?.[r.key] ?? null)}
        readOnly={saving}
        onChange={(e) => edit(r.key, e.target.value)}
        className={fieldInput}
      />
    </div>
  );

  if (importJob) {
    return <ImportPanel estate={estate} job={importJob} onChange={onImportJob} onUnauthorized={unauthorized} />;
  }
  if (granolaOpen) {
    return <GranolaKeyPanel onBack={() => setGranolaOpen(false)} onUnauthorized={unauthorized} onStatus={setGranola} />;
  }
  if (requestsOpen && canApprove) {
    return <RequestsPanel onBack={() => setRequestsOpen(false)} onUnauthorized={unauthorized} onWaiting={setWaiting} />;
  }
  const rowLook = "flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left text-[17px]";
  const rowState = "flex items-center gap-2 text-[15px] text-neutral-600 dark:text-neutral-400";
  const rowButton = secondaryButton.replace("w-full", "shrink-0");
  const chevron = (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 5l7 7-7 7" />
    </svg>
  );

  return (
    <section aria-labelledby="user-page-title" className="flex flex-col gap-4">
      <button
        type="button"
        onClick={back}
        disabled={saving || adding}
        className="flex min-h-[44px] items-center gap-1.5 self-start px-1 text-[16px] font-medium text-ms-blue disabled:opacity-50 dark:text-ms-marigold"
      >
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 5l-7 7 7 7" />
        </svg>
        Back
      </button>
      <div className="flex flex-col gap-1.5">
        <h2 id="user-page-title" className="px-1 font-display text-[26px] font-normal">
          Your page
        </h2>
        <p className={quiet}>Monsoon&apos;s assistant reads this page to make its answers fit you.</p>
      </div>

      {!page && !loadFailed && (
        <div role="status" className="flex justify-center py-8">
          <MonsoonLoader variant="blink" className="h-10 w-10" />
          <span className="sr-only">Loading…</span>
        </div>
      )}
      {!page && loadFailed && (
        <div className="flex flex-col gap-3">
          <p role="alert" className={bad}>
            {LOAD_FAILURE}
          </p>
          <button type="button" className={secondaryButton} onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {page && values && (
        <>
          {/* The browser's own field checks are off: the server says what is wrong, in one voice. */}
          <form noValidate onSubmit={save} className="flex flex-col gap-4">
            <section aria-labelledby="user-you" className="flex flex-col gap-2">
              <h3 id="user-you" className={sectionTitle}>
                You
              </h3>
              <div className={`${card} divide-y divide-neutral-200 overflow-hidden dark:divide-white/10`}>{PERSON_ROWS.map(row)}</div>
            </section>

            <section aria-labelledby="user-work" className="flex flex-col gap-2">
              <h3 id="user-work" className={sectionTitle}>
                Your work in {estate.label}
              </h3>
              <div className={`${card} divide-y divide-neutral-200 overflow-hidden dark:divide-white/10`}>
                {WORK_ROWS.map(row)}
                <div>
                  <label htmlFor="u-roleObjectives" className={fieldLabel}>
                    Role and objectives
                  </label>
                  <textarea
                    id="u-roleObjectives"
                    rows={6}
                    value={text(values.roleObjectives)}
                    readOnly={saving}
                    onChange={(e) => edit("roleObjectives", e.target.value)}
                    className={`${fieldInput} resize-none overflow-y-auto`}
                  />
                </div>
                <div>
                  <label htmlFor="u-writingStyle" className={fieldLabel}>
                    How I write
                  </label>
                  <textarea
                    id="u-writingStyle"
                    rows={8}
                    value={text(values.writingStyle)}
                    readOnly={saving}
                    placeholder="Tone, what to ask of whom, what never to ask"
                    onChange={(e) => edit("writingStyle", e.target.value)}
                    className={`${fieldInput} resize-none overflow-y-auto`}
                  />
                </div>
              </div>
            </section>

            {saveNote && (
              <p
                role={saveNote.tone === "ok" ? "status" : "alert"}
                className={saveNote.tone === "ok" ? "px-1 text-[15px] font-medium text-green-700 dark:text-green-400" : bad}
              >
                {saveNote.text}
              </p>
            )}
            <button type="submit" disabled={saving || askBusy || !changed} className={primaryButton}>
              {saving ? "Saving…" : "Save"}
            </button>
          </form>

          <section aria-labelledby="user-notes" className="flex flex-col gap-2">
            <h3 id="user-notes" className={sectionTitle}>
              Notes about you
            </h3>
            <form onSubmit={add} className={`${card} overflow-hidden`}>
              <label htmlFor="u-note" className={fieldLabel}>
                New note
              </label>
              <textarea
                id="u-note"
                rows={3}
                value={draft.note}
                readOnly={adding}
                onChange={(e) => {
                  setNoteError(null);
                  onDraft({ ...draft, note: e.target.value });
                }}
                className={`${fieldInput} resize-none overflow-y-auto`}
              />
              <div className="p-3">
                <button type="submit" disabled={adding || askBusy || draft.note.trim() === ""} className={secondaryButton}>
                  {adding ? "Adding…" : "Add"}
                </button>
              </div>
            </form>
            {noteError && (
              <p role="alert" className={bad}>
                {noteError}
              </p>
            )}
            <p className={quiet}>{notesLine(page.notes.length, page.notesTotal)}</p>
            {page.notes.length > 0 && (
              <ul aria-label="Your notes" className={`${card} divide-y divide-neutral-200 overflow-hidden dark:divide-white/10`}>
                {page.notes.map((n) => (
                  <li key={n.id} className="flex flex-col gap-1 px-4 py-3">
                    <span className="text-[13px] text-neutral-500 dark:text-neutral-400">{shortDay(n.at)}</span>
                    <span className="whitespace-pre-wrap break-words text-[16px] leading-snug">{n.body}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {canApprove && (
            <section aria-labelledby="user-signups" className="flex flex-col gap-2">
              <h3 id="user-signups" className={sectionTitle}>
                Sign-ups
              </h3>
              <div className={`${card} overflow-hidden`}>
                <button
                  type="button"
                  aria-label={waiting ? `Requests, ${waiting} waiting` : "Requests"}
                  onClick={() => setRequestsOpen(true)}
                  disabled={saving || adding}
                  className={`${rowLook} active:bg-neutral-100 disabled:opacity-50 dark:active:bg-white/10`}
                >
                  <span className="font-medium">Requests</span>
                  <span className={rowState}>
                    {waiting ? `${waiting} waiting` : ""}
                    {chevron}
                  </span>
                </button>
              </div>
            </section>
          )}

          <section aria-labelledby="user-import" className="flex flex-col gap-2">
            <h3 id="user-import" className={sectionTitle}>
              Contacts in {estate.label}
            </h3>
            <div className={`${card} divide-y divide-neutral-200 overflow-hidden dark:divide-white/10`}>
              <button
                type="button"
                onClick={() => onImportJob({ ...NEW_IMPORT_JOB })}
                disabled={saving || adding}
                className={`${rowLook} active:bg-neutral-100 disabled:opacity-50 dark:active:bg-white/10`}
              >
                <span className="font-medium">Import contacts</span>
                <span aria-hidden="true" className={rowState}>
                  {chevron}
                </span>
              </button>
              {onGroups && (
                <button
                  type="button"
                  onClick={onGroups}
                  disabled={saving || adding}
                  className={`${rowLook} active:bg-neutral-100 disabled:opacity-50 dark:active:bg-white/10`}
                >
                  <span className="font-medium">Groups</span>
                  <span aria-hidden="true" className={rowState}>
                    {chevron}
                  </span>
                </button>
              )}
            </div>
          </section>

          <section aria-labelledby="user-connections" className="flex flex-col gap-2">
            <h3 id="user-connections" className={sectionTitle}>
              Connections
            </h3>
            <div className={`${card} divide-y divide-neutral-200 overflow-hidden dark:divide-white/10`}>
              {google === "linked" && (
                // Linked is the end of it in this version: nothing to tap, no unlink.
                <div className={rowLook}>
                  <span className="font-medium">Google</span>
                  <span className={rowState}>Linked</span>
                </div>
              )}
              {google === "not_linked" && (
                // A real link: the browser goes to the server, which sends it on to Google and back.
                <a
                  href="/api/monsoon/google/start?link=1"
                  aria-label="Google, Not linked"
                  onClick={(e) => {
                    // Leaving the app drops what is typed and not saved: ask first, as Back does.
                    if (saving || adding || (unsaved && !window.confirm(DISCARD))) e.preventDefault();
                  }}
                  className={`${rowLook} text-inherit no-underline active:bg-neutral-100 dark:active:bg-white/10`}
                >
                  <span className="font-medium">Google</span>
                  <span className={rowState}>
                    Not linked
                    {chevron}
                  </span>
                </a>
              )}
              <button
                type="button"
                aria-label={granola ? `Granola, ${GRANOLA_STATE[granola]}` : "Granola"}
                onClick={() => setGranolaOpen(true)}
                disabled={saving || adding}
                className="flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left text-[17px] active:bg-neutral-100 disabled:opacity-50 dark:active:bg-white/10"
              >
                <span className="font-medium">Granola</span>
                <span className="flex items-center gap-2 text-[15px] text-neutral-600 dark:text-neutral-400">
                  {granola ? GRANOLA_STATE[granola] : ""}
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 5l7 7-7 7" />
                  </svg>
                </span>
              </button>
              {chat && (
                <div className={rowLook}>
                  <span className="flex min-w-0 flex-col">
                    <span className="font-medium">Chat apps</span>
                    <span className={`${rowState} break-all`}>{chat.address}</span>
                  </span>
                  <button
                    type="button"
                    className={rowButton}
                    // The whole address: the chat apps ask for one that starts with https://.
                    onClick={() => void navigator.clipboard?.writeText(`https://${chat.address}`).catch(() => {})}
                  >
                    Copy
                  </button>
                </div>
              )}
              {chat?.apps.map((app) => (
                <div key={app.id} className={rowLook}>
                  <span className="flex min-w-0 flex-col">
                    <span id={`u-app-${app.id}`} className="break-words font-medium">
                      {app.name}
                    </span>
                    <span className={rowState}>connected {shortDay(app.connectedOn)}</span>
                  </span>
                  <button
                    type="button"
                    className={rowButton}
                    aria-describedby={`u-app-${app.id}`}
                    disabled={disconnecting === app.id}
                    onClick={() => void disconnect(app)}
                  >
                    Disconnect
                  </button>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </section>
  );
}
