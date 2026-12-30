// Thin client for the /api/monsoon routes. Every call resolves with { status, body }; a
// non-2xx status is data, not an exception. Only a network failure rejects, and so does a
// request that runs past its time limit (it is aborted): callers treat both alike.
import type { Explore } from "@/lib/monsoon/explore";
import type { CardFields, CardKind } from "@/lib/monsoon/extract";
import type { CardMatch } from "@/lib/monsoon/match";
import type { CaptureResult } from "@/lib/monsoon/capture";
import type { OfferedTodo, RefineInput, RefineOutput } from "@/lib/monsoon/refine";
import type { AskMessage, AskResult, Screen } from "@/lib/monsoon/ask/loop";
import type { Profile } from "@/lib/monsoon/contacts";
import type { BoardStage, ImportInfo, SiftHit, Sort, StageInfo } from "@/lib/monsoon/sift";
import type { RowClass } from "@/lib/monsoon/import/classify";
import type { ImportContact, Mapping } from "@/lib/monsoon/import/mapping";
import type { SaveOutcome } from "@/lib/monsoon/import/save";
import type { Caption } from "@/lib/monsoon/ask/speech";
import type { FeedbackKind } from "@/lib/monsoon/accounts/store";
import type { SignedProposal } from "@/lib/monsoon/ask/proposal";
import type { ClaudeKeyState } from "@/lib/monsoon/accounts/claude-key";
import type { GranolaKeyState } from "@/lib/monsoon/accounts/granola-key";
import type { PageInput, UserPage } from "@/lib/monsoon/accounts/profile";
import type { SignupRow } from "@/lib/monsoon/accounts/signups";
import type { Nudge, Nudges } from "@/lib/monsoon/nudges";
import type { Help, HelpChannel } from "@/lib/monsoon/todo-help";
import type { PreparedChanges, RainDirection, RainKind, RainPlan, Reach, ReachNow, Sealed } from "@/lib/monsoon/rain/types";
import type { Picked, SendFolderReply } from "@/lib/monsoon/drive/folder";
import type { Todo, TodoContact } from "@/lib/monsoon/todos";
import type { ContactGroup, GroupProcess, GroupSwitches, MoveUp } from "@/lib/monsoon/group-names";
import { claudeStatusOf, reportClaudeStatus, type ClaudeChipStatus } from "./claudeStatus";

export type EstateInfo = {
  key: string;
  label: string;
  defaultRole: string;
  available: boolean;
  roles: { key: string; label: string }[];
  /** True when the CRM is at schema version 2 or more, so it has to-dos. */
  todos: boolean;
  /** The Gmail address this CRM's mail is written from, when the person has one for it. */
  mailbox?: string;
};

export type SaveBody = {
  estate: string;
  captureId: string;
  role: string;
  fields: {
    name: string;
    title?: string;
    org?: string;
    email?: string;
    phone?: string;
    linkedin?: string;
    notes?: string;
  };
  extracted?: CardFields;
  newOrg?: boolean;
  samePerson?: string | false;
  kind?: CardKind;
  batch?: boolean;
  /** To-dos the user kept from the tidy step; the server cleans them and writes them with the contact. */
  todos?: OfferedTodo[];
  /** The browser's local day, so offered dates already past are dropped. */
  today?: string;
};

export type ApiResult<T> = { status: number; body: T };

// How long each call may take before it is aborted, in milliseconds. A little over each route's
// own limit, so the server answers first when it can.
const TIMEOUT_MS = {
  quick: 15_000, // signIn, loadEstates, loadUserPage, loadGranolaKey, rainReach
  standard: 35_000, // saveCard, refineCard, actOnCrm, proposeChange, saveUserPage, addUserNote, the Granola key posts, the import map and check
  upload: 90_000, // readCards: the photo upload on a weak connection counts against the limit
  ask: 70_000, // askCrm, todoHelp, the Make it Rain steps
  research: 70_000, // researchContact: one bounded web search
  approve: 70_000, // actOnRequest("approve"): builds a CRM in the shared database
  actBatch: 70_000, // actOnCrmBatch: up to 25 changes one after another; the route stops starting them after 45 seconds
  importSave: 70_000, // saveImportRows: one batch of an import; the route stops starting rows after 45 seconds
} as const;

// The one place a request is made: every call gets a timeout signal. Older iOS Safari has no
// AbortSignal.timeout, so there an AbortController aborted by a timer does the same job (the timer
// is cleared once the request settles).
async function request(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  if (typeof AbortSignal.timeout === "function") {
    return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
    timeoutMs,
  );
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function parse<T>(response: Response): Promise<ApiResult<T>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body: body as T };
}

// For the routes that call Claude: tells the header chip what the result says about the key.
function noted<T>(res: ApiResult<T>, worked = true): ApiResult<T> {
  const status = claudeStatusOf(res, worked);
  if (status) reportClaudeStatus(status);
  return res;
}

export async function signIn(
  code: string,
  passcode: string,
): Promise<ApiResult<{ ok: true } | { error: string }>> {
  return parse(
    await request(
      "/api/monsoon/session",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code, passcode }) },
      TIMEOUT_MS.quick,
    ),
  );
}

export async function loadEstates(): Promise<
  ApiResult<
    | { estates: EstateInfo[]; person?: { id: string; name: string }; customer?: { name: string }; claude?: { status: ClaudeChipStatus } }
    | { error: string }
  >
> {
  return parse(await request("/api/monsoon/estates", { cache: "no-store" }, TIMEOUT_MS.quick));
}

export async function readCards(
  image: Blob,
  estate: string,
): Promise<ApiResult<{ cards: CardFields[]; matches?: CardMatch[] | null } | { error: string }>> {
  const form = new FormData();
  form.append("image", image, "card.jpg");
  form.append("estate", estate);
  return noted(await parse(await request("/api/monsoon/read", { method: "POST", body: form }, TIMEOUT_MS.upload)));
}

export async function saveCard(
  body: SaveBody,
): Promise<ApiResult<CaptureResult | { error: string }>> {
  // Offered to-dos always travel with the browser's local day, so every caller gets it.
  const sent = body.todos?.length ? { ...body, today: localDay() } : body;
  return parse(
    await request(
      "/api/monsoon/save",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent) },
      TIMEOUT_MS.standard,
    ),
  );
}

export async function refineCard(
  body: Omit<RefineInput, "today">,
): Promise<ApiResult<RefineOutput | { error: string }>> {
  return noted(
    await parse(
      await request(
        "/api/monsoon/refine",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, today: localDay() }) },
        TIMEOUT_MS.standard,
      ),
    ),
  );
}

/** What Ask answers; `audio` (base64) and `captions` come only for a spoken request and only when speech worked. */
export type AskReply = AskResult & { audio?: string | null; captions?: Caption[] };

export async function askCrm(body: {
  estate: string;
  today: string;
  /** Minutes this device's clock is ahead of UTC. */
  offsetMinutes?: number;
  messages: AskMessage[];
  /** The contact open on screen, by id only; the server reads the rest itself. */
  viewing?: { memberId?: string; personId?: string; orgId?: string };
  /** The question was spoken: the answer comes back short, with audio and captions when speech is set up. */
  spoken?: boolean;
  /** Sound is on: ask for audio. */
  sound?: boolean;
  /** Sent only by the desktop layout: Ask may then show things in the left pane. */
  surface?: "desktop";
  /** With `surface`: what the left pane shows as the question is asked. */
  screen?: Screen;
}): Promise<ApiResult<AskReply | { error: string }>> {
  return noted(
    await parse(
      await request(
        "/api/monsoon/ask",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        TIMEOUT_MS.ask,
      ),
    ),
  );
}

/** Fire and forget, keepalive; never throws, never awaited by callers. */
export function sendAskFeedback(body: { estate: string; kind: FeedbackKind; mode: "voice" | "typed"; detail?: string }): void {
  try {
    void fetch("/api/monsoon/ask/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Feedback is a courtesy; a failure to send it is never shown.
  }
}

export async function actOnCrm(body: {
  estate: string;
  proposal: SignedProposal["proposal"];
  signature: string;
  text?: string;
  ticked?: string[];
}): Promise<ApiResult<{ status: string; message: string } | { error: string }>> {
  return parse(
    await request(
      "/api/monsoon/act",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      TIMEOUT_MS.standard,
    ),
  );
}

/** Confirms a change prepared for several contacts: each proposal is verified and applied on its own. */
export async function actOnCrmBatch(body: {
  estate: string;
  batch: { proposal: SignedProposal["proposal"]; signature: string }[];
}): Promise<ApiResult<{ results: { status: string; message: string }[] } | { error: string }>> {
  return parse(
    await request(
      "/api/monsoon/act",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      TIMEOUT_MS.actBatch,
    ),
  );
}

export type ProposeBody = {
  estate: string;
  kind: "add_note" | "move_stage" | "set_next_action" | "set_priority" | "set_group" | "set_role" | "update_details";
  target: { memberId?: string; personId?: string; orgId?: string };
  text?: string;
  stage?: string;
  priority?: "high" | "medium" | "low" | null; // set_priority: the new priority; null clears it
  group?: ContactGroup; // set_group: the new group
  role?: string; // set_role: the new contact type's key
  action?: string; // set_next_action: the next action's text; blank clears it
  date?: string | null; // set_next_action: its due date (YYYY-MM-DD), or null for none
  changes?: Record<string, string>; // field -> new value; an empty string clears the field
  newCompany?: boolean;
};

export async function proposeChange(
  body: ProposeBody,
): Promise<ApiResult<{ ok: true; signed: SignedProposal } | { ok: false; reason: string } | { error: string }>> {
  return parse(
    await request(
      "/api/monsoon/propose",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      TIMEOUT_MS.standard,
    ),
  );
}

// The phone's local date, never the UTC one (due dates are judged against it).
function localDay(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Which groups the Contacts list shows: the ones switched on for it (default), one group, or every group. */
export type GroupChoice = "default" | "all" | ContactGroup;

/** How the Contacts list is filtered and ordered: `flip` reverses a sort other than recent; `stage` keeps one stage; `group` narrows or widens the groups shown. */
export type Sift = { high: boolean; sort: Sort; flip?: boolean; stage?: string; group?: GroupChoice };

function siftParams(params: URLSearchParams, sift?: Sift): void {
  if (sift?.high) params.set("high", "1");
  if (sift && sift.sort !== "recent") {
    params.set("sort", sift.sort);
    if (sift.flip) params.set("flip", "1");
  }
  if (sift?.stage) params.set("stage", sift.stage);
  if (sift?.group && sift.group !== "default") params.set("group", sift.group);
}

/** What the Contacts list comes back with; `groupFilter` is null when no group filter applied (including a CRM without groups). */
export type ContactsReply = { contacts: SiftHit[]; total?: number; groupFilter?: ContactGroup[] | null; allShown?: boolean };

export type BoardReply = { board: BoardStage[]; asOf?: string; groupFilter?: ContactGroup[] | null; allShown?: boolean };

/** The Monsoon view: every stage of the pipeline with its count and a dot for each contact. */
export async function loadBoard(estate: string, group?: GroupChoice, role?: string, since?: string): Promise<ApiResult<BoardReply | { error: string }>> {
  const params = new URLSearchParams({ estate, board: "1" });
  if (group && group !== "default") params.set("group", group);
  if (role) params.set("role", role);
  if (since) params.set("since", since);
  return parse(await request(`/api/monsoon/contacts?${params}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** The Contacts list: a search when `q` has text, else the pipeline; `sift` filters and orders it. */
export async function searchContacts(
  estate: string,
  q: string,
  sift?: Sift,
): Promise<ApiResult<ContactsReply | { error: string }>> {
  const params = new URLSearchParams({ estate, q, today: localDay() });
  siftParams(params, sift);
  return parse(await request(`/api/monsoon/contacts?${params}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

export type ExploreReply = { explore: Explore; groupFilter?: ContactGroup[] | null; allShown?: boolean };
/** The desktop list: every shown member in short; with `member`, that one only. */
export async function loadExplore(estate: string, opts: { group?: GroupChoice; member?: string; importLabel?: string | null } = {}): Promise<ApiResult<ExploreReply | { error: string }>> {
  const params = new URLSearchParams({ estate, explore: "1" });
  if (opts.group && opts.group !== "default") params.set("group", opts.group);
  if (opts.member) params.set("member", opts.member);
  if (opts.importLabel) params.set("import", opts.importLabel);
  return parse(await request(`/api/monsoon/contacts?${params}`, { cache: "no-store" }, TIMEOUT_MS.standard));
}

export async function loadProfile(
  estate: string,
  target: { memberId?: string; personId?: string; orgId?: string },
  today: string,
): Promise<ApiResult<{ profile: Profile } | { error: string }>> {
  const params = new URLSearchParams({ estate, today });
  if (target.memberId) params.set("memberId", target.memberId);
  if (target.personId) params.set("personId", target.personId);
  if (target.orgId) params.set("orgId", target.orgId);
  return parse(await request(`/api/monsoon/contact?${params}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** A few of the pipeline's contact pages, for keeping on the phone (see pageSync); `next` is the `after` of the following call. */
export async function loadContactPages(estate: string, after: string | null, limit: number): Promise<{ status: number; body: unknown }> {
  const params = new URLSearchParams({ estate, today: localDay(), limit: String(limit) });
  if (after) params.set("after", after);
  return parse(await request(`/api/monsoon/contact-pages?${params}`, { cache: "no-store" }, TIMEOUT_MS.standard));
}

export type ResearchResponse =
  | { status: "findings"; signed: SignedProposal; summary: string }
  | { status: "none"; message: string; timedOut?: true };

export async function researchContact(body: {
  estate: string;
  memberId?: string;
  personId?: string;
}): Promise<ApiResult<ResearchResponse | { error: string } | null>> {
  const res: ApiResult<ResearchResponse | { error: string } | null> = await parse(
    await request(
      "/api/monsoon/research",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      TIMEOUT_MS.research,
    ),
  );
  // A "none" answer can come back before Claude is asked (nothing to search on): it proves nothing.
  return noted(res, res.body !== null && "status" in res.body && res.body.status === "findings");
}

type KeyReply = ApiResult<{ key: ClaudeKeyState } | { error: string }>;
const keyPost = async (body: Record<string, unknown>): Promise<KeyReply> =>
  parse(
    await request(
      "/api/monsoon/claude-key",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      TIMEOUT_MS.standard,
    ),
  );

/** The account's Claude key state (never the key). */
export async function loadClaudeKey(): Promise<KeyReply> {
  return parse(await request("/api/monsoon/claude-key", { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** Tests the key on file with one tiny real call. */
export function testClaudeKey(): Promise<KeyReply> {
  return keyPost({ test: true });
}

/** Tests a new key and replaces the one on file only if Claude accepts it. */
export function saveClaudeKey(claudeKey: string): Promise<KeyReply> {
  return keyPost({ claudeKey });
}

type GranolaReply = ApiResult<{ key: GranolaKeyState } | { error: string }>;
const granolaPost = async (body: Record<string, unknown>): Promise<GranolaReply> =>
  parse(
    await request(
      "/api/monsoon/granola-key",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      TIMEOUT_MS.standard,
    ),
  );

/** The signed-in person's own Granola key state (never the key). */
export async function loadGranolaKey(): Promise<GranolaReply> {
  return parse(await request("/api/monsoon/granola-key", { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** Tests the Granola key on file with one real call. */
export function testGranolaKey(): Promise<GranolaReply> {
  return granolaPost({ test: true });
}

/** Tests a new Granola key and stores it only if Granola accepts it. */
export function saveGranolaKey(granolaKey: string): Promise<GranolaReply> {
  return granolaPost({ granolaKey });
}

/** Removes the person's Granola key. */
export function disconnectGranolaKey(): Promise<GranolaReply> {
  return granolaPost({ disconnect: true });
}

export type ChatApps = { enabled: boolean; address: string; apps: { id: string; name: string; connectedOn: string }[] };

/** The chat apps the signed-in person connected. 404 while the connector is switched off. */
export async function loadChatApps(): Promise<ApiResult<ChatApps | { error: string } | null>> {
  return parse(await request("/api/monsoon/connector/grants", { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** Ends one chat app's access. */
export async function disconnectChatApp(id: string): Promise<ApiResult<{ ok: true } | { error: string } | null>> {
  return parse(
    await request(
      "/api/monsoon/connector/grants",
      { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) },
      TIMEOUT_MS.standard,
    ),
  );
}

export type SignInOptions = { google: boolean; signups: boolean };
const NO_GOOGLE: SignInOptions = { google: false, signups: false };

/**
 * Whether Sign in with Google is on, and whether new sign-ups can be taken. Asked without a
 * session, by the passcode screen. Never rejects: anything but a clear yes is "off", which leaves
 * the passcode screen exactly as it is without Google.
 */
export async function loadSignInOptions(): Promise<SignInOptions> {
  try {
    const res = await request("/api/monsoon/version", { cache: "no-store" }, TIMEOUT_MS.quick);
    if (res.status !== 200) return NO_GOOGLE;
    const body = (await res.json()) as { google?: unknown; signups?: unknown } | null;
    return { google: body?.google === true, signups: body?.google === true && body?.signups === true };
  } catch {
    return NO_GOOGLE;
  }
}

/** One sign-up request as the Requests screen sees it: never the Google id. */
export type SignupRequest = Omit<SignupRow, "sub">;
export type RequestAction = "approve" | "decline" | "reopen";

/** How the free trial's key is doing, for the approver: never the key itself. */
export type TrialKeyHealth = "unset" | "ok" | "key_rejected" | "no_credit";

/** Everyone who has asked to join, waiting first. Only the approver gets an answer; others a 404. */
export async function loadRequests(): Promise<ApiResult<{ requests: SignupRequest[]; configured: boolean; trialKey?: TrialKeyHealth } | { error: string }>> {
  return parse(await request("/api/monsoon/requests", { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** Approves, declines or re-opens one request. Approving builds the person's CRM, so it may take a minute. */
export async function actOnRequest(id: string, action: RequestAction): Promise<ApiResult<{ ok: true } | { error: string } | null>> {
  return parse(
    await request(
      "/api/monsoon/requests",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }) },
      action === "approve" ? TIMEOUT_MS.approve : TIMEOUT_MS.standard,
    ),
  );
}

/** With the page, on a read only: whether Google sign-in is on, whether this person has linked it, and whether they answer requests. */
type PageExtras = { googleConfigured?: boolean; googleLinked?: boolean; canApprove?: boolean };
type PageReply = ApiResult<({ page: UserPage } & PageExtras) | { error: string }>;

/** The signed-in person's own page for one CRM. */
export async function loadUserPage(estate: string): Promise<PageReply> {
  return parse(await request(`/api/monsoon/me?${new URLSearchParams({ estate })}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** Saves the page's fields and returns the page as it now stands. */
export async function saveUserPage(estate: string, input: PageInput): Promise<PageReply> {
  return parse(
    await request(
      "/api/monsoon/me",
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ estate, ...input }) },
      TIMEOUT_MS.standard,
    ),
  );
}

/** Adds one note about the person and returns the page, the new note first. */
export async function addUserNote(estate: string, body: string): Promise<PageReply> {
  return parse(
    await request(
      "/api/monsoon/me/notes",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ estate, body }) },
      TIMEOUT_MS.standard,
    ),
  );
}

// --- bulk import ---------------------------------------------------------------------------------

const importPost = async <T>(step: "map" | "check" | "save", body: unknown, timeoutMs: number): Promise<ApiResult<T>> =>
  parse(
    await request(
      `/api/monsoon/import/${step}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      timeoutMs,
    ),
  );

export type ImportMapReply = { mapping: Mapping | null; source: "known" | "claude" | "none" };

/** Which column holds which field, for a file whose headings Monsoon does not know. May use one AI call. */
export function mapImportColumns(headers: string[], samples: string[][]): Promise<ApiResult<ImportMapReply | { error: string } | null>> {
  return importPost("map", { headers, samples }, TIMEOUT_MS.standard);
}

/** For up to 200 rows: new, already in Monsoon, a possible match, a repeat, or unreadable. Saves nothing. */
export function checkImportRows(
  pipeline: string,
  rows: (ImportContact | null)[],
): Promise<ApiResult<{ classes: RowClass[] } | { error: string } | null>> {
  return importPost("check", { pipeline, rows }, TIMEOUT_MS.standard);
}

export type ImportSaveBody = {
  pipeline: string;
  importId: string;
  label: string;
  role: string;
  includePossible: boolean;
  /** Sent only when the estate's groups are ready. */
  group?: ContactGroup;
  first?: true;
  rows: { rowNumber: number; contact: ImportContact | null }[];
};

/** Saves one batch of an import (up to 100 rows). A row sent again is answered as it was the first time. */
export function saveImportRows(
  body: ImportSaveBody,
): Promise<ApiResult<{ results: { rowNumber: number; outcome: SaveOutcome }[] } | { error: string } | null>> {
  return importPost("save", body, TIMEOUT_MS.importSave);
}

/**
 * Closes an import once its rows are done: the one summary entry per company for the people filed
 * under it. Safe to send again.
 */
export function finishImport(body: { pipeline: string; importId: string; label: string }): Promise<ApiResult<{ finished: true } | { error: string } | null>> {
  return importPost("save", { ...body, finish: true }, TIMEOUT_MS.standard);
}

/** The pipeline's bulk imports, newest first, each with its label and how many people came in with it. */
export async function loadImports(estate: string): Promise<ApiResult<{ imports: ImportInfo[]; stages?: StageInfo[] } | { error: string } | null>> {
  const params = new URLSearchParams({ estate, imports: "1" });
  return parse(await request(`/api/monsoon/contacts?${params}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** The contacts that came in with one import (at most 100; `total` counts them all). */
export async function loadImportContacts(
  estate: string,
  label: string,
  sift?: Sift,
): Promise<ApiResult<ContactsReply | { error: string }>> {
  const params = new URLSearchParams({ estate, import: label, today: localDay() });
  siftParams(params, sift);
  return parse(await request(`/api/monsoon/contacts?${params}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

// --- to-dos --------------------------------------------------------------------------------------

export type { Todo, TodoContact, Nudge, Nudges };

export type TodosReply = { ready: false } | { ready: true; open: Todo[]; done: Todo[]; nudges?: Nudges };

/** What a to-do write is aimed at: a contact by member or person id. */
export type TodoTarget = { memberId?: string; personId?: string };

export type TodoActionBody =
  | { action: "add"; title: string; dueDate: string | null; target?: TodoTarget; source?: "app" | "next" }
  | { action: "complete"; id: string; outcome?: string }
  | { action: "outcome"; id: string; outcome: string }
  | { action: "edit"; id: string; title?: string; dueDate?: string | null; target?: TodoTarget | null }
  | { action: "drop"; id: string }
  | { action: "reopen"; id: string }
  | { action: "snooze"; memberId: string };

/**
 * The to-do list and the nudges (or, with `member`, one contact's to-dos). `ready: false` means the
 * CRM is not yet upgraded for to-dos. `allNudges` lifts the nudge list limit.
 */
export async function loadTodos(
  estate: string,
  opts?: { member?: string; allNudges?: boolean },
): Promise<ApiResult<TodosReply | { error: string } | null>> {
  const params = new URLSearchParams({ estate, today: localDay() });
  if (opts?.member) params.set("member", opts.member);
  if (opts?.allNudges) params.set("nudges", "all");
  return parse(await request(`/api/monsoon/todos?${params}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

/** One to-do write (add, tick, outcome, edit, drop, reopen) or "Not now" on a nudge. */
export async function todoAction(
  estate: string,
  body: TodoActionBody,
): Promise<ApiResult<{ status: "ok" | "already"; todo: Todo } | { error: string } | null>> {
  return parse(
    await request(
      "/api/monsoon/todos",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ estate, today: localDay(), ...body }) },
      TIMEOUT_MS.standard,
    ),
  );
}

export type { Help, HelpChannel } from "@/lib/monsoon/todo-help";

/**
 * "Help me do it" on one open to-do: a drafted message, points for a call or a meeting, or the
 * reason nothing can be done. `channel` asks for the message on that channel.
 */
export async function todoHelp(
  estate: string,
  id: string,
  channel?: HelpChannel,
): Promise<ApiResult<Help | { error: string } | null>> {
  return parse(
    await request(
      "/api/monsoon/todos/help",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ estate, id, today: localDay(), ...(channel ? { channel } : {}) }),
      },
      // It looks the to-do up in the CRM before it drafts: as long as an Ask question.
      TIMEOUT_MS.ask,
    ),
  );
}

/** One step of "Make it Rain". Each takes the CRM and the browser's local day beside its own fields. */
async function rainPost<T>(step: string, estate: string, body: object, timeoutMs: number = TIMEOUT_MS.ask): Promise<ApiResult<T | { error: string } | null>> {
  return parse(
    await request(
      `/api/monsoon/rain/${step}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ estate, today: localDay(), ...body }) },
      timeoutMs,
    ),
  );
}

/** A suggested plan for each of up to PLAN_BATCH of the user's own open to-dos. */
export async function rainPlan(estate: string, ids: string[]) {
  const res = await rainPost<{ plans: RainPlan[] }>("plan", estate, { ids });
  // Without a to-do or a match, the answer can come back before Claude is asked: it proves nothing.
  return noted(res, res.body !== null && "plans" in res.body && res.body.plans.length > 0);
}

/** Which of these to-dos one instruction covers, and the direction for each. Changes nothing. */
export async function rainDirect(estate: string, text: string, ids: string[]) {
  const res = await rainPost<RainDirection>("direct", estate, { text, ids });
  return noted(res, res.body !== null && "matches" in res.body && res.body.matches.length > 0);
}

export type RainWorkBody = {
  id: string;
  kind: RainKind;
  direction: string;
  link?: string;
  /** The name only: a file's content never goes with this request. */
  fileName?: string;
  /** That file is one from Google Drive. */
  driveFile?: true;
  research?: { summary: string; signed: SignedProposal | null };
  /** For a Change: the earlier result, and what to do differently. */
  previous?: Sealed;
  change?: string;
};

export type RainWorked =
  | { sealed: Sealed; reach: Reach }
  | { needs: "objectives" }
  /** With a 400: what was sent along that can no longer be used. */
  | { error: string; reason: "research" | "previous" };

/** Works on one to-do as directed. Writes nothing: the result waits for the user's approval. */
export async function rainWork(estate: string, body: RainWorkBody) {
  const res = await rainPost<RainWorked>("work", estate, body);
  return noted(res, res.body !== null && "sealed" in res.body);
}

/** Signs the changes of one result afresh for actOnCrm, or says why they no longer apply. */
export function rainPrepare(estate: string, sealed: Sealed) {
  return rainPost<PreparedChanges>("prepare", estate, { sealed });
}

/** The links to a message's person as the CRM has them now, or why the message no longer holds. */
export function rainReach(estate: string, sealed: Sealed) {
  return rainPost<ReachNow>("reach", estate, { sealed }, TIMEOUT_MS.quick);
}

/** Saves one approved email as a Gmail draft; the answer gives its link and the subject it has. */
export function rainDraft(
  estate: string,
  body: {
    sealed: Sealed;
    subject: string;
    body: string;
    file?: { name: string; base64: string };
    /** A file in Ready to send, as the user saw it. */
    driveFile?: { id: string; name: string; modifiedTime: string };
  },
) {
  // A refusal with `file` is about the Drive file: as it is now when it changed, else null.
  return rainPost<{ link: string; subject: string } | { error: string; file: DriveFile | null }>("draft", estate, body);
}

export type { SendFolderReply };
export type DriveFile = Extract<SendFolderReply, { state: "ready" }>["files"][number];

/** What is in the user's "Ready to send" folder in Google Drive, or that there is no connection. */
export async function loadSendFolder(estate: string): Promise<ApiResult<SendFolderReply | { error: string } | null>> {
  return parse(await request(`/api/monsoon/drive/files?${new URLSearchParams({ estate })}`, { cache: "no-store" }, TIMEOUT_MS.standard));
}

/** With a 409: the connection has ended. */
async function drivePost<T>(estate: string, body: object, timeoutMs: number = TIMEOUT_MS.ask): Promise<ApiResult<T | { state: "connect" } | { error: string } | null>> {
  return parse(
    await request(
      "/api/monsoon/drive/files",
      { method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", body: JSON.stringify({ estate, ...body }) },
      timeoutMs,
    ),
  );
}

/** Whether the name of a file belongs to another contact than this person. Asked before the user approves it. */
export function driveWhose(estate: string, personId: string, name: string) {
  return drivePost<{ foreign: boolean }>(estate, { action: "whose", personId, name }, TIMEOUT_MS.quick);
}

/** What Google's file window needs. The token is for that window only: it is never stored. */
export function drivePicker(estate: string) {
  return drivePost<{ token: string; folderId: string; apiKey: string; appId: string }>(estate, { action: "picker" });
}

/** Copies files picked elsewhere in the Drive into Ready to send. */
export function addDriveFiles(estate: string, picked: string[]) {
  return drivePost<Picked>(estate, { action: "add", picked });
}

/** Forgets the connection. Nothing in the Drive changes. */
export function disconnectDrive(estate: string) {
  return drivePost<{ state: "connect" }>(estate, { action: "disconnect" });
}

export type GroupsReply = {
  ready: boolean;
  counts: Record<ContactGroup, number>;
  switches: GroupSwitches;
  moveUps: MoveUp[];
  moveUpTotal: number;
};

/** The contact groups: counts, process switches and the move-up flags. */
export async function fetchGroups(estate: string): Promise<ApiResult<GroupsReply | { error: string }>> {
  const params = new URLSearchParams({ estate });
  return parse(await request(`/api/monsoon/groups?${params}`, { cache: "no-store" }, TIMEOUT_MS.quick));
}

async function postGroups<T>(estate: string, body: object): Promise<ApiResult<T | { error: string }>> {
  const params = new URLSearchParams({ estate });
  return parse(
    await request(
      `/api/monsoon/groups?${params}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      TIMEOUT_MS.standard,
    ),
  );
}

export function setGroupSwitch(estate: string, group: ContactGroup, process: GroupProcess, enabled: boolean) {
  return postGroups<{ ok: true }>(estate, { action: "switch", group, process, enabled });
}

/** "Not now" on a move-up flag: it returns only on newer contact. */
export function dismissMoveUp(estate: string, memberId: string) {
  return postGroups<{ status: "ok" }>(estate, { action: "dismiss", memberId });
}
