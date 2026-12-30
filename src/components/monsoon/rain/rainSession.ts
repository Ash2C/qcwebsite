// One person's run of "Make it Rain" in one CRM, free of React. It outlives the view: closing the page or
// switching CRM starts nothing new, but replies already paid for still land here and are kept.
// It only plans, researches and works; nothing here can write to the CRM or save a draft.
import type { SignedProposal } from "@/lib/monsoon/ask/proposal";
import { AT_ONCE, MAX_FILE_NAME, NO_MATCH, PLAN_BATCH, type RainKind } from "@/lib/monsoon/rain/types";
import { rainDirect, rainPlan, rainWork, researchContact, type RainWorkBody, type Todo } from "../api";
import { claudeFailureText } from "../claudeFailure";
import { NEEDS_OBJECTIVES, needsPlan, nextQueued, rainReducer, resume, type RainAction, type RainResearch, type RainRow, type RainState, type Trying, type Whom } from "./rainState";
import { keepRain, loadRain } from "./rainStore";

const WORK_FAILED = "Could not work on this To Do. Try again.";
const TITLE_CHANGED = "This To Do changed. Refresh and try again.";
const CONTACT_CHANGED = "This contact changed. Try again.";
const TOO_OLD = "This result is too old to change. Direct this To Do again.";
const DIRECT_FAILED = "Could not read that direction. Try again.";
const MAX_DIRECT_IDS = 200; // the direct route's limit
const NOT_ALL = `Only the first ${MAX_DIRECT_IDS} To Dos were looked at.`;
const EXPIRY_MARGIN_MS = 60_000; // research must still be valid when the server reads it
const PAUSE_MS = 60_000; // while Claude is busy
const MAX_PAUSES = 3; // in a row, without one result
const WRITE_MS = 1000; // the longest a request waits for the browser to write down that it is under way

export type RainView = { onUnauthorized(): void; onChanged(): void };
/** `loaded`: the kept state and a first list are in; before that the rows say nothing. */
export type RainSnapshot = { state: RainState; loaded: boolean; planning: boolean; say: string | null; needsObjectives: string | null;
  pausing: boolean; // Claude is busy: the rows that wait go on by themselves in a minute
  elsewhere: boolean; // another tab has this run
  typing: Typing;
};
/** What the user is typing on the page. In memory only, so it is there when the page is shown again. */
export type Typing = {
  box: string; // the top box
  goodFit: string;
  words: Record<string, string>; // the direction being typed for a row or group
  open: string | null; // the editor that is open
};

type Reply = { status: number; body: unknown } | null; // null: lost on the way

/** The reply; null when none came. */
export async function attempt<T extends { status: number; body: unknown }>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch {
    return null;
  }
}

/** The server's words for a failure; a Claude key problem comes as a code and is put in words. */
function wordsOf(reply: Reply, lead: string, otherwise: string): string {
  const error = (reply?.body as { error?: unknown } | null | undefined)?.error;
  return claudeFailureText(reply?.body, lead) ?? (typeof error === "string" && error.trim() !== "" ? error : otherwise);
}

/** The to-do is gone or changed (404, or a 409 that is not about the Claude key): the list is out of date. */
const movedOn = (reply: Reply) =>
  reply?.status === 404 || (reply?.status === 409 && claudeFailureText(reply.body, "") === null);

/** Triage and research look the person up first, which is an AI use of its own. */
export const researchFirst = (kind: RainKind | undefined) => kind === "triage" || kind === "research";

/** Accepting a triage plan does not say what makes a good fit, so its own words are not sent as a direction. */
const onPlanText = (row: RainRow) => row.plan?.kind === "triage" && row.direction === row.plan.plan.trim();

/** As the server picks the recipient. */
const whomOf = ({ contact }: Todo): Whom => ({ memberId: contact?.memberId ?? null, personId: contact?.aboutPersonId ?? contact?.personId ?? null });

function signedHolds(signed: SignedProposal, personId: string | null): boolean {
  const { proposal } = signed;
  if (proposal.kind !== "apply_research" || proposal.person.id !== personId) return false;
  return proposal.expires > Date.now() + EXPIRY_MARGIN_MS;
}

/** The row's kept research, when it is about this person and the server will still take it. With an earlier result it takes older research. */
function usableResearch(row: RainRow, personId: string | null): RainResearch | null {
  const { research, sealed } = row;
  if (!research || research.personId !== personId) return null;
  return sealed || !research.signed || signedHolds(research.signed, personId) ? research : null;
}

function workBody(row: RainRow, research: RainResearch | null): RainWorkBody {
  const { material } = row;
  return {
    id: row.todoId,
    kind: row.plan?.kind ?? "message", // without a plan; only a hint to the server, the direction decides
    direction: onPlanText(row) ? "" : (row.direction ?? ""),
    ...(material?.kind === "link" ? { link: material.url } : {}),
    ...(material?.kind === "upload" ? { fileName: material.file.name.slice(0, MAX_FILE_NAME) } : {}),
    ...(material?.kind === "drive" ? { fileName: material.name.slice(0, MAX_FILE_NAME), driveFile: true as const } : {}),
    ...(research ? { research: { summary: research.summary, signed: research.signed } } : {}),
    ...(row.sealed && row.change !== null ? { previous: row.sealed, change: row.change } : {}),
  };
}

export class RainSession {
  private state: RainState;
  private planning = false;
  private say: string | null = null;
  private shown: RainSnapshot;
  private readonly listeners = new Set<() => void>();

  private view: RainView | null = null; // null: closed, so nothing new starts
  private dropped = false;
  private todos: Todo[] | null = null; // the newest list since the view was opened
  private synced = false; // that list, or one since, is in the state
  private loading = false;
  private loaded: { state: RainState | null } | null = null;
  /** What the user did before the kept state and the first list were in; done again on top of them. */
  private early: RainAction[] | null = [];
  private readonly opening: Promise<void>;
  private opened!: () => void;
  private readonly approvals = new Set<string>(); // under way

  private running = 0; // rows with a request out, also those skipped since
  private readonly tokens = new Map<string, object>(); // each row's newest request
  private readonly askAgain = new Set<string>(); // rows whose Try again may ask for objectives anew
  private askedBy: string | null = null; // the row whose work asked for objectives
  private readonly planAsked = new Map<string, string>(); // by id what the plan was asked for (see planFor), so a failed batch is not repeated
  private directing = false;
  private signedOff = false;
  private pauses = 0; // since the last result
  private timer: ReturnType<typeof setTimeout> | null = null; // of the pause
  private round = 0; // counts pauses and stops, so requests that were out together count once
  private signIn = 0; // counts sign-outs, so replies to requests from before one do not cause another
  private writing: Promise<void> | null = null;
  private unkept = false;
  private elsewhere = false;
  private readonly ended = new AbortController(); // dropped: lets go of the lock
  private typing: Typing = { box: "", goodFit: "", words: {}, open: null };

  constructor(personId: string, estate: string) {
    this.state = { estate, personId, savedAt: 0, rows: {}, undo: null, stopped: null };
    this.shown = this.look();
    this.opening = new Promise((resolve) => (this.opened = resolve));
  }

  readonly snapshot = (): RainSnapshot => this.shown;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  // ---- the view ----

  /** Shows the session in a view; returns what closes it. Work starts with the view's first list. */
  open(view: RainView): () => void {
    this.view = view;
    this.signedOff = false;
    this.planAsked.clear();
    if (!this.loading) {
      this.loading = true;
      void this.claim().then(async () => {
        if (this.dropped) return;
        this.loaded = { state: await loadRain(this.state.personId, this.state.estate) };
        this.settle();
      });
    }
    return () => {
      if (this.view !== view) return;
      this.tell(null); // the answer to the top box belongs to this page
      const { open, words } = this.typing;
      if (open !== null && !words[open]?.trim()) this.type({ open: null });
      this.view = null;
      this.todos = null;
      this.synced = false;
    };
  }

  /** A fresh list of this CRM's to-dos; null while there is none, which says nothing about any row. */
  list(todos: Todo[] | null): void {
    if (todos === null) return;
    this.todos = todos;
    this.settle();
  }

  act(action: RainAction): void {
    if (this.early) return void this.early.push(action);
    this.apply(action);
    // What was said about the directions no longer describes them.
    if (action.type === "start" || action.type === "undoDirect") this.tell(null);
    this.next();
  }

  /** Goes on with the rows that wait, after Claude stopped them all. */
  resume(): void {
    this.goOn();
    this.next();
  }

  type(patch: Partial<Typing>): void {
    if (this.dropped) return;
    this.typing = { ...this.typing, ...patch };
    this.emit();
  }

  /** Notes what is about to be saved, or null once the outcome is known. Send only after it: the page may be gone before the answer. */
  async attempting(id: string, trying: Trying | null): Promise<void> {
    this.reduce({ type: "trying", id, trying });
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.writing, new Promise((resolve) => (timer = setTimeout(resolve, WRITE_MS)))]);
    clearTimeout(timer);
  }

  /** While an approval is under way the list waits, so the user's own change never shows as made elsewhere. */
  approving(id: string): void {
    this.approvals.add(id);
  }

  approvalEnded(id: string): void {
    this.approvals.delete(id);
    this.settle();
  }

  /** Another person signed in: nothing of this session is started, shown or kept any more. */
  drop(): void {
    this.dropped = true;
    this.view = null;
    this.endPause();
    this.ended.abort();
  }

  /**
   * Waits until no other tab has this person's run in this CRM: two would write over each other. Held for as long
   * as this session lives, as replies land here also when the page is closed. Without Web Locks it goes on at once.
   */
  private claim(): Promise<void> {
    const locks = globalThis.navigator?.locks;
    if (!locks) return Promise.resolve();
    const name = `monsoon-rain ${JSON.stringify([this.state.personId, this.state.estate])}`;
    const { signal } = this.ended;
    return new Promise((mine) => {
      const hold = () => {
        this.setElsewhere(false);
        mine();
        return new Promise<void>((over) => (signal.aborted ? over() : signal.addEventListener("abort", () => over())));
      };
      const without = () => {
        this.setElsewhere(false);
        mine();
      };
      const wait = () => {
        this.setElsewhere(true);
        locks.request(name, { signal }, hold).catch(without);
      };
      locks.request(name, { ifAvailable: true }, (lock) => (lock ? hold() : void wait())).catch(without);
    });
  }

  private setElsewhere(elsewhere: boolean): void {
    if (this.dropped || elsewhere === this.elsewhere) return;
    this.elsewhere = elsewhere;
    this.emit();
  }

  // ---- state ----

  private apply(action: RainAction): void {
    if (action.type === "retry" && this.row(action.id)?.phase === "failed") this.askAgain.add(action.id);
    // A press of the user's own may try again after a sign-out, or after Claude stopped the run.
    if (action.type === "start" || action.type === "retry" || action.type === "change") this.goOn();
    this.reduce(action);
    if (action.type === "start") this.sync(); // it removed the closed rows; a to-do still open returns
  }

  private goOn(): void {
    this.signedOff = false;
    if (this.state.stopped === null) return;
    this.pauses = 0;
    this.reduce({ type: "stopped", words: null });
  }

  private reduce(action: RainAction): void {
    this.set(rainReducer(this.state, action));
  }

  private set(state: RainState): void {
    if (this.dropped || state === this.state) return;
    this.state = state;
    this.emit();
    void this.keep();
  }

  private row(id: string): RainRow | undefined {
    return Object.hasOwn(this.state.rows, id) ? this.state.rows[id] : undefined;
  }

  private needsObjectives(): string | null {
    const ids = Object.values(this.state.rows).filter((row) => row.problem === NEEDS_OBJECTIVES).map((row) => row.todoId);
    return ids.find((id) => id === this.askedBy) ?? ids[0] ?? null;
  }

  private look(): RainSnapshot {
    return { state: this.state, loaded: this.early === null, planning: this.planning, say: this.say, needsObjectives: this.needsObjectives(),
      pausing: this.timer !== null, elsewhere: this.elsewhere, typing: this.typing };
  }

  private emit(): void {
    this.shown = this.look();
    for (const listener of this.listeners) listener();
  }

  /** One write at a time. Changes made meanwhile share the next, so the last state always lands; it has when this ends. */
  private keep(): Promise<void> {
    this.unkept = true;
    return (this.writing ??= this.write());
  }

  private async write(): Promise<void> {
    while (this.unkept && !this.dropped) {
      this.unkept = false;
      await keepRain(this.state);
    }
    this.writing = null;
  }

  /** Brings the newest list in, unless an approval holds it back. */
  private sync(): void {
    if (this.todos === null || this.approvals.size > 0) return;
    this.reduce({ type: "sync", todos: this.todos.map((t) => ({ id: t.id, title: t.title, ...whomOf(t) })) });
  }

  /** Once the kept state and a list are both in: finish opening the first time, sync, and go on. */
  private settle(): void {
    if (this.dropped || !this.loaded || this.todos === null || this.approvals.size > 0) return;
    const { early } = this;
    if (early && this.loaded.state) {
      this.state = this.loaded.state; // not kept again: that would restart its 7 days
      this.emit();
      this.set(resume(this.state));
    }
    this.reduce({ type: "expire", at: Date.now() });
    this.sync();
    if (early) {
      this.early = null;
      for (const action of early) this.apply(action);
      this.opened();
      this.emit(); // loaded, also when nothing in the state changed
    }
    this.synced = true;
    this.next();
  }

  // ---- requests ----

  private canAsk(): boolean {
    return this.view !== null && this.synced && !this.signedOff && this.timer === null;
  }

  private canStart(): boolean {
    return this.canAsk() && this.state.stopped === null;
  }

  private next(): void {
    // Why the run stopped is about the rows that wait.
    if (this.state.stopped !== null && this.running === 0 && nextQueued(this.state).length === 0) this.reduce({ type: "stopped", words: null });
    void this.plan();
    // After a pause one row finds out whether Claude answers again: three would be three AI uses.
    while (this.canStart() && this.running < (this.pauses > 0 ? 1 : AT_ONCE)) {
      const id = nextQueued(this.state).at(0);
      if (id === undefined) return;
      this.begin(id);
    }
  }

  private endPause(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Whether this reply says that Claude cannot help now, whatever the row: busy, or something about the key, the
   * credit or the trial. No row fails for it. Busy pauses the run; the rest, and busy for too long, stops it.
   */
  private held(id: string, reply: Reply, round: number, owns: boolean): boolean {
    const words = claudeFailureText(reply?.body, "These To Dos cannot be worked on");
    if (words === null) return false;
    if (owns) this.reduce({ type: "requeue", id });
    const busy = (reply?.body as { error?: unknown }).error === "claude_busy";
    if (this.dropped || this.state.stopped !== null || (busy && round !== this.round)) return true;
    this.round += 1;
    this.endPause();
    if (busy && this.pauses < MAX_PAUSES) {
      this.pauses += 1;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.emit();
        this.next();
      }, PAUSE_MS);
      this.emit();
    } else {
      this.reduce({ type: "stopped", words });
    }
    return true;
  }

  private begin(id: string): void {
    const row = this.row(id)!;
    const askAgain = this.askAgain.delete(id);
    const noObjectives = this.needsObjectives() !== null && onPlanText(row) && !askAgain;
    this.reduce({ type: "working", id });
    // It would be asked the same question, after research that costs an AI use.
    if (noObjectives) return this.reduce({ type: "failed", id, problem: NEEDS_OBJECTIVES });
    const token = {};
    this.tokens.set(id, token);
    this.running += 1;
    // A reply counts only for the row's newest request, and only while the row still waits for it.
    const owns = () => this.tokens.get(id) === token && this.row(id)?.phase === "working";
    void this.work(row, owns).finally(() => {
      this.running -= 1;
      if (askAgain && this.row(id)?.phase === "queued") this.askAgain.add(id); // it was not asked after all
      this.next();
    });
  }

  private async work(row: RainRow, owns: () => boolean): Promise<void> {
    const { signIn, round } = this;
    const { estate } = this.state;
    const id = row.todoId;
    const todo = this.todos?.find((t) => t.id === id);
    const personId = todo ? whomOf(todo).personId : null;
    let research = usableResearch(row, personId);

    // An earlier result for another contact is refused by the server: a search before that would be wasted.
    const refused = row.sealed !== null && row.sealed.personId !== personId;
    if (!research && !refused && personId !== null && researchFirst(row.plan?.kind)) {
      const reply = await attempt(() => researchContact({ estate, personId }));
      if (reply?.status === 401) this.signedOut(signIn);
      // The key may only lack web search. Waiting again, this row would stop the run each time, before those behind it.
      if (owns() && (reply?.body as { error?: unknown } | null | undefined)?.error === "claude_key_rejected") this.refused(id, reply);
      if (this.held(id, reply, round, owns())) return;
      if (!owns()) return;
      if (reply?.status === 401) return this.reduce({ type: "requeue", id });
      const found = reply?.status === 200 ? reply.body : null;
      if (!found || !("status" in found)) return this.refused(id, reply);
      // Nothing was found out: kept as a finding, it would be judged by, and never searched again.
      if (found.status === "none" && found.timedOut) return this.reduce({ type: "failed", id, problem: found.message });
      research = found.status === "findings" ? { personId, summary: found.summary, signed: found.signed } : { personId, summary: found.message, signed: null };
      this.reduce({ type: "research", id, research, at: Date.now() });
      if (!this.canStart()) return this.reduce({ type: "requeue", id });
    }

    const reply = await attempt(() => rainWork(estate, workBody(row, research)));
    if (reply?.status === 401) this.signedOut(signIn);
    if (this.held(id, reply, round, owns())) return;
    if (reply?.status === 200 && reply.body && "sealed" in reply.body) this.pauses = 0;
    if (!owns()) return;
    if (reply?.status === 401) return this.reduce({ type: "requeue", id });
    const result = reply?.status === 200 ? reply.body : null;
    if (result && "sealed" in result) {
      this.reduce({ type: "ready", id, sealed: result.sealed, reach: result.reach, at: Date.now() });
      if (!owns()) return;
      // Refused, as the server read the to-do under another title, or with another contact.
      this.reduce({ type: "failed", id, problem: TITLE_CHANGED });
      this.view?.onChanged();
    } else if (result && "needs" in result) {
      this.askedBy = id;
      this.reduce({ type: "failed", id, problem: NEEDS_OBJECTIVES });
    } else {
      this.refused(id, reply);
    }
  }

  private refused(id: string, reply: Reply): void {
    const reason = reply?.status === 400 ? (reply.body as { reason?: unknown } | null)?.reason : undefined;
    const refused = reason === "previous" ? TOO_OLD : reason === "research" ? CONTACT_CHANGED : null;
    const problem = refused ?? wordsOf(reply, "This To Do cannot be worked on", WORK_FAILED);
    // Sent again, the refused research would be refused again: Try again searches afresh.
    this.reduce({ type: "failed", id, problem, dropResearch: reason === "research" });
    // Also for refused research: Try again would search for the person of an old list.
    if (movedOn(reply) || reason === "research") this.view?.onChanged();
  }

  /** Told once for all requests that were out. Each puts back its own row; one that still succeeds counts. */
  private signedOut(signIn: number): void {
    if (signIn !== this.signIn) return;
    this.signIn += 1;
    this.signedOff = true;
    this.view?.onUnauthorized();
  }

  /** What a plan for this row is made from. */
  private planFor(id: string): string {
    const row = this.row(id);
    return JSON.stringify([row?.title, row?.contact?.memberId, row?.contact?.personId, this.dues().get(id)]);
  }

  private dues(): Map<string, string | null> {
    return new Map((this.todos ?? []).map((t) => [t.id, t.dueDate ?? null]));
  }

  /** The next rows to ask a plan for. One whose work is done, or under way, has no use for it. */
  private unplanned(): RainRow[] {
    if (!this.canAsk()) return [];
    const [dues, now] = [this.dues(), Date.now()];
    return Object.values(this.state.rows)
      .filter((row) => needsPlan(row, dues.get(row.todoId) ?? null, now) && this.planAsked.get(row.todoId) !== this.planFor(row.todoId))
      .slice(0, PLAN_BATCH);
  }

  private async plan(): Promise<void> {
    if (this.planning) return;
    let rows = this.unplanned();
    if (rows.length === 0) return;
    this.planning = true;
    this.emit();
    while (rows.length > 0) {
      const { signIn } = this;
      const asked = new Map(rows.map((row) => [row.todoId, this.planFor(row.todoId)]));
      for (const [id, made] of asked) this.planAsked.set(id, made);
      const dues = this.dues();
      const reply = await attempt(() => rainPlan(this.state.estate, [...asked.keys()]));
      if (reply?.status === 401) this.signedOut(signIn);
      else if (reply?.status === 200 && reply.body && "plans" in reply.body) {
        // A plan made for an earlier title, date or contact is not this to-do's plan.
        this.reduce({ type: "plans", plans: reply.body.plans.filter((p) => this.planFor(p.todoId) === asked.get(p.todoId)), at: Date.now(), dues });
      }
      rows = this.unplanned();
    }
    this.planning = false;
    this.emit();
  }

  /** The top box: one instruction for several to-dos. It selects rows, and starts nothing. */
  async directMany(text: string): Promise<void> {
    if (this.directing || text.trim() === "") return;
    this.directing = true;
    const { view } = this;
    if (this.early) await this.opening;
    // The answer is for the visit that asked. The directions it sets stay.
    await this.directListed(text, (say) => {
      if (this.view === view) this.tell(say);
    });
    this.directing = false;
  }

  private async directListed(text: string, tell: (say: string | null) => void): Promise<void> {
    if (!this.view) return; // closed while it waited for the first list
    const rows = Object.values(this.state.rows);
    // Skipped rows last: they are the ones to miss out when not all fit.
    const open = [...rows.filter((row) => row.phase === "idle" || row.phase === "failed"), ...rows.filter((row) => row.phase === "skipped")];
    const asked = new Map(open.slice(0, MAX_DIRECT_IDS).map((row) => [row.todoId, row]));
    if (asked.size === 0) return tell(NO_MATCH);
    tell(null);
    const { signIn } = this;
    const reply = await attempt(() => rainDirect(this.state.estate, text, [...asked.keys()]));
    if (reply?.status === 401) return this.signedOut(signIn);
    const answer = reply?.status === 200 ? reply.body : null;
    if (!answer || !("matches" in answer)) return tell(wordsOf(reply, "Directions cannot be read", DIRECT_FAILED));
    // What the user did to a row meanwhile, or a new title, is newer than this answer.
    const untouched = (id: string) => {
      const [then, now] = [asked.get(id), this.row(id)];
      return then && now && then.title === now.title && then.contact === now.contact && then.phase === now.phase && then.direction === now.direction;
    };
    const { undo } = this.state;
    this.reduce({ type: "directMany", matches: answer.matches.filter((match) => untouched(match.todoId)) });
    // Rows changed, so the words have done their work; otherwise they stay to be corrected.
    if (this.state.undo !== null && this.state.undo !== undo && this.typing.box.trim() === text) this.type({ box: "" });
    tell(open.length > asked.size ? `${answer.say} ${NOT_ALL}`.trim() : answer.say);
  }

  private tell(say: string | null): void {
    if (this.dropped || say === this.say) return;
    this.say = say;
    this.emit();
  }
}
