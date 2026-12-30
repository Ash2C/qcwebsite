import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RainKind, RainPlan, Reach, Sealed } from "@/lib/monsoon/rain/types";
import * as api from "../api";
import type { Todo } from "../api";
import { RainSession } from "./rainSession";
import { NEEDS_OBJECTIVES, type Material, type RainAction, type RainRow, type RainState } from "./rainState";
import * as store from "./rainStore";

vi.mock("../api", () => ({ rainPlan: vi.fn(), rainDirect: vi.fn(), rainWork: vi.fn(), researchContact: vi.fn() }));
vi.mock("./rainStore", () => ({ loadRain: vi.fn(), keepRain: vi.fn() }));
const m = vi.mocked(api);
const kept = vi.mocked(store);

/** One call to a mocked route, answered by the test when it wants to. */
type Call = { args: unknown[]; reply(status: number, body: unknown): Promise<void>; lose(): Promise<void> };
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function held(fn: { mockImplementation(f: never): unknown }): Call[] {
  const calls: Call[] = [];
  const impl = (...args: unknown[]) =>
    new Promise((resolve, reject) => {
      calls.push({
        args,
        reply: (status, body) => (resolve({ status, body }), flush()),
        lose: () => (reject(new Error("network")), flush()),
      });
    });
  fn.mockImplementation(impl as never);
  return calls;
}

const reach: Reach = { gmail: true, email: true, whatsapp: null, linkedin: null, mailto: null };
/** For the contact of `withPerson`. */
const FOR_JOE = { memberId: "m", personId: "p1" };
const sealed = (todoId: string, title = `Title ${todoId}`, over: Partial<Sealed> = {}): Sealed => ({
  customer: "c", estate: "traxo", todoId, title, memberId: null, personId: null, personPlace: null,
  result: { kind: "points", method: "Points", points: ["One"] }, expires: 1, seal: "s", ...over,
});
const done = (id: string, title?: string) => ({ sealed: sealed(id, title), reach });
const contact = (over: object = {}) => ({ memberId: "m", personId: "p1", aboutPersonId: null, orgId: null, name: "Joe", ...over });
const todo = (id: string, over: Partial<Todo> = {}): Todo => ({ id, title: `Title ${id}`, contact: null, ...over }) as Todo;
const withPerson = (id: string) => todo(id, { contact: contact() as never });
const plan = (todoId: string, kind: RainKind = "message", text = "The plan"): RainPlan => ({ todoId, kind, plan: text, needsFile: false });
const found = (over: object = {}) => ({
  status: "findings", summary: "Partner at Acme",
  signed: { proposal: { kind: "apply_research", person: { id: "p1" }, expires: Date.now() + 30 * 60_000, ...over }, signature: "sig" },
});
const row = (todoId: string, over: Partial<RainRow> = {}): RainRow => ({
  todoId, title: `Title ${todoId}`, plan: plan(todoId), direction: null, material: null, phase: "idle",
  sealed: null, reach: null, research: null, change: null, problem: null, handed: null, turn: null, own: false,
  contact: null, planned: null, madeAt: null, trying: null, ...over,
});
const stateOf = (...rows: RainRow[]): RainState => ({
  estate: "traxo", personId: "me", savedAt: 5, rows: Object.fromEntries(rows.map((r) => [r.todoId, r])), undo: null, stopped: null,
});

let plans: Call[], directs: Call[], works: Call[], researches: Call[];
let view: { onUnauthorized: ReturnType<typeof vi.fn<() => void>>; onChanged: ReturnType<typeof vi.fn<() => void>> };
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("navigator", {}); // Node has Web Locks of its own, which would outlive a test
  plans = held(m.rainPlan);
  directs = held(m.rainDirect);
  works = held(m.rainWork);
  researches = held(m.researchContact);
  kept.loadRain.mockResolvedValue(null);
  kept.keepRain.mockResolvedValue(undefined);
  view = { onUnauthorized: vi.fn<() => void>(), onChanged: vi.fn<() => void>() };
});

/** A session opened on these rows, as they were kept, with their to-dos in the list. */
async function opened(rows: RainRow[], todos: Todo[] = rows.map((r) => todo(r.todoId, { title: r.title }))) {
  kept.loadRain.mockResolvedValue(stateOf(...rows));
  const s = new RainSession("me", "traxo");
  const close = s.open(view);
  s.list(todos);
  await flush();
  return { s, close, at: (id: string) => s.snapshot().state.rows[id] };
}
const phases = (s: RainSession) => Object.values(s.snapshot().state.rows).map((r) => r.phase).join(" ");
const many = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);
const bodyOf = (call: Call) => call.args[1] as Record<string, unknown>;
const direct = (id: string, direction = "Go"): RainAction => ({ type: "direct", ids: [id], direction });

describe("opening", () => {
  it("loads once, resumes, syncs, then asks for plans and works", async () => {
    const { s, at } = await opened(
      [row("a", { phase: "working", direction: "Go" }), row("gone")],
      [todo("a"), todo("new")],
    );
    expect(kept.loadRain.mock.calls).toEqual([["me", "traxo"]]);
    expect(at("gone")).toBeUndefined();
    expect(plans[0].args).toEqual(["traxo", ["new"]]);
    expect(works.map((c) => bodyOf(c).id)).toEqual(["a"]);
    expect(phases(s)).toBe("working idle");
  });

  it("starts nothing and closes nothing while there is no list", async () => {
    kept.loadRain.mockResolvedValue(stateOf(row("a", { phase: "queued", direction: "Go" })));
    const s = new RainSession("me", "traxo");
    s.open(view);
    s.list(null);
    await flush();
    expect([plans.length, works.length]).toEqual([0, 0]);
    expect(kept.keepRain).not.toHaveBeenCalled();
    s.list([todo("a")]);
    await flush();
    expect(works).toHaveLength(1);
  });

  it("keeps what the user did before loading ended, on top of what was loaded", async () => {
    let load!: (s: RainState) => void;
    kept.loadRain.mockReturnValue(new Promise((r) => (load = r)));
    const s = new RainSession("me", "traxo");
    s.open(view);
    s.act(direct("a", "Mine"));
    s.list([todo("a"), todo("b")]);
    s.act({ type: "start" });
    expect(works).toHaveLength(0);
    load(stateOf(row("a", { direction: "Old" }), row("b", { phase: "ready", sealed: sealed("b"), reach })));
    await flush();
    expect(s.snapshot().state.rows.a).toMatchObject({ direction: "Mine", phase: "working" });
    expect(s.snapshot().state.rows.b.phase).toBe("ready");
    expect(works).toHaveLength(1);
  });

  it("keeps an early action until the first list is in, and does not run what was undone by a later one", async () => {
    const s = new RainSession("me", "traxo");
    s.open(view);
    s.act(direct("a"));
    s.act(direct("b"));
    s.act({ type: "start" });
    s.act({ type: "skip", ids: ["b"] });
    await flush();
    s.list([todo("a"), todo("b")]);
    await flush();
    expect(phases(s)).toBe("working skipped");
    expect(works.map((c) => bodyOf(c).id)).toEqual(["a"]);
  });

  it("does not stamp the kept state again when opening changed nothing", async () => {
    await opened([row("a", { contact: { memberId: null, personId: null } })]);
    expect(kept.keepRain).not.toHaveBeenCalled();
  });
});

describe("keeping", () => {
  it("merges writes, and the last one lands also after the view closed", async () => {
    const { s, close } = await opened([row("a")]);
    let release!: () => void;
    kept.keepRain.mockClear().mockReturnValueOnce(new Promise((r) => (release = () => r())));
    s.act(direct("a", "One"));
    s.act(direct("a", "Two"));
    s.act(direct("a", "Three"));
    close();
    expect(kept.keepRain).toHaveBeenCalledTimes(1);
    release();
    await flush();
    expect(kept.keepRain).toHaveBeenCalledTimes(2);
    expect(kept.keepRain.mock.calls[1][0].rows.a.direction).toBe("Three");
  });

  it("writes nothing more once dropped", async () => {
    const { s } = await opened([row("a", { phase: "queued", direction: "Go" })]);
    kept.keepRain.mockClear();
    s.drop();
    await works[0].reply(200, done("a"));
    s.act(direct("a"));
    expect(kept.keepRain).not.toHaveBeenCalled();
    expect(view.onChanged).not.toHaveBeenCalled();
  });
});

describe("plans", () => {
  it("asks 25 at a time, one batch after another, only for rows without a plan", async () => {
    const ids = many(60);
    const { s, at } = await opened([row("t0")], ids.map((id) => todo(id)));
    expect(plans).toHaveLength(1);
    expect(plans[0].args[1]).toEqual(ids.slice(1, 26));
    expect(s.snapshot().planning).toBe(true);
    await plans[0].reply(200, { plans: ids.slice(1, 26).map((id) => plan(id)) });
    expect(plans[1].args[1]).toEqual(ids.slice(26, 51));
    await plans[1].reply(502, { error: "No" });
    expect(plans[2].args[1]).toEqual(ids.slice(51));
    await plans[2].lose();
    expect(plans).toHaveLength(3);
    expect(s.snapshot().planning).toBe(false);
    expect(at("t1").plan).toEqual(plan("t1"));
    s.act(direct("t30"));
    expect(at("t30")).toMatchObject({ plan: null, direction: "Go" });
  });

  it("asks a failed batch again only when the view is next opened", async () => {
    const { s, close } = await opened([], [todo("a")]);
    await plans[0].reply(502, { error: "No" });
    s.list([todo("a")]);
    await flush();
    expect(plans).toHaveLength(1);
    close();
    s.open(view);
    s.list([todo("a")]);
    expect(plans).toHaveLength(2);
  });

  it("drops the plan of a to-do retitled since, and asks for it afresh", async () => {
    const { s, at } = await opened([], [todo("a"), todo("b")]);
    s.list([todo("a", { title: "New" }), todo("b")]);
    await plans[0].reply(200, { plans: [plan("a"), plan("b")] });
    expect(at("a").plan).toBeNull();
    expect(at("b").plan).toEqual(plan("b"));
    expect(plans[1].args[1]).toEqual(["a"]);
  });

  it("lets rows be directed and worked on while planning", async () => {
    const { s } = await opened([], [todo("a")]);
    s.act(direct("a"));
    s.act({ type: "start" });
    expect(bodyOf(works[0])).toEqual({ id: "a", kind: "message", direction: "Go" });
    expect(s.snapshot().planning).toBe(true);
  });
});

describe("the queue", () => {
  const queued = (n: number) => many(n).map((id) => row(id, { phase: "queued", direction: "Go" }));

  it("runs three at a time; one that fails does not stop the others", async () => {
    const { s } = await opened(queued(5));
    expect(works).toHaveLength(3);
    await works[1].reply(502, { error: "Could not reach the Traxo CRM" });
    expect(works).toHaveLength(4);
    await works[0].reply(200, done("t0"));
    await works[2].lose();
    expect(works).toHaveLength(5);
    await works[3].reply(200, done("t3"));
    await works[4].reply(200, done("t4"));
    expect(phases(s)).toBe("ready failed failed ready ready");
    expect(s.snapshot().state.rows.t1.problem).toBe("Could not reach the Traxo CRM");
    expect(s.snapshot().state.rows.t2.problem).toBe("Could not work on this To Do. Try again.");
  });

  it("holds the slot of a skipped row until its request ends, and drops the late reply", async () => {
    const { s, at } = await opened(queued(4));
    s.act({ type: "skip", ids: ["t0"] });
    expect(works).toHaveLength(3);
    await works[0].reply(200, done("t0"));
    expect(at("t0")).toMatchObject({ phase: "skipped", sealed: null });
    expect(works).toHaveLength(4);
  });

  it("counts only the newest request of a row skipped and started again", async () => {
    const { s, at } = await opened([row("a", { phase: "queued", direction: "Old" })]);
    s.act({ type: "skip", ids: ["a"] });
    s.act(direct("a", "New"));
    s.act({ type: "start" });
    expect(works.map((c) => bodyOf(c).direction)).toEqual(["Old", "New"]);
    await works[0].reply(200, done("a"));
    expect(at("a")).toMatchObject({ phase: "working", sealed: null });
    await works[1].reply(200, done("a"));
    expect(at("a").phase).toBe("ready");
  });

  it("counts a skipped row's request towards the three when it is started again", async () => {
    const { s } = await opened(queued(3));
    for (const id of many(3)) s.act({ type: "skip", ids: [id] });
    for (const id of many(3)) s.act(direct(id));
    s.act({ type: "start" });
    expect(works).toHaveLength(3);
    await works[0].lose();
    expect(works).toHaveLength(4);
    expect(phases(s)).toBe("working queued queued");
  });

  it("fails a result made under another title and has the list read again", async () => {
    const { at } = await opened(queued(1));
    await works[0].reply(200, done("t0", "Another"));
    expect(at("t0")).toMatchObject({ phase: "failed", problem: "This To Do changed. Refresh and try again." });
    expect(view.onChanged).toHaveBeenCalledTimes(1);
  });

  it.each([
    [404, "That to-do is no longer there.", 1],
    [409, "This To Do changed since. Start it again.", 1],
    [502, "Could not reach the Traxo CRM", 0],
  ])("on %i shows the server's words, and reads the list again when the to-do moved on", async (status, error, times) => {
    const { at } = await opened(queued(1));
    await works[0].reply(status, { error });
    expect(at("t0")).toMatchObject({ phase: "failed", problem: error });
    expect(view.onChanged).toHaveBeenCalledTimes(times);
  });


  it("sends a link as link and an upload as its name only", async () => {
    const material = { kind: "upload", file: new File(["secret"], "deck.pdf") } satisfies Material;
    await opened([
      row("a", { phase: "queued", direction: "Go", material: { kind: "link", url: "https://a.co/" } }),
      row("b", { phase: "queued", direction: "Go", material }),
    ]);
    expect(bodyOf(works[0])).toEqual({ id: "a", kind: "message", direction: "Go", link: "https://a.co/" });
    expect(bodyOf(works[1])).toEqual({ id: "b", kind: "message", direction: "Go", fileName: "deck.pdf" });
  });

  it("sends a Change with the earlier result, the words, and the row's direction and research", async () => {
    const research = { personId: "p1", summary: "Old find", signed: found({ expires: 1 }).signed as never };
    const joes = sealed("a", undefined, FOR_JOE);
    const { s } = await opened([row("a", { phase: "ready", direction: "Go", sealed: joes, reach, research, plan: plan("a", "research") })], [withPerson("a")]);
    s.act({ type: "change", id: "a", words: "Shorter" });
    expect(researches).toHaveLength(0);
    const { summary, signed } = research;
    expect(bodyOf(works[0])).toEqual({ id: "a", kind: "research", direction: "Go", research: { summary, signed }, previous: joes, change: "Shorter" });
  });

  it("says when an earlier result is too old to change, and a new direction starts without it", async () => {
    const { s, at } = await opened([row("a", { phase: "ready", direction: "Go", sealed: sealed("a"), reach })]);
    s.act({ type: "change", id: "a", words: "Shorter" });
    await works[0].reply(400, { error: "Invalid earlier result", reason: "previous" });
    expect(at("a")).toMatchObject({ phase: "failed", problem: "This result is too old to change. Direct this To Do again." });
    s.act(direct("a", "Again"));
    s.act({ type: "start" });
    expect(bodyOf(works[1])).toEqual({ id: "a", kind: "message", direction: "Again" });
  });

  it("syncs after start, so a finished to-do that is still open can be directed again", async () => {
    const { s, at } = await opened([row("a", { phase: "closed" }), row("b")]);
    expect(at("a").phase).toBe("idle"); // a closed row leaves on opening, and the list brings it back
    s.act(direct("a"));
    s.act({ type: "start" });
    await works[0].reply(200, done("a"));
    s.act({ type: "applied", id: "a" });
    expect(at("a").phase).toBe("closed");
    s.act(direct("b"));
    s.act({ type: "start" });
    expect(at("a")).toMatchObject({ phase: "idle", direction: null });
  });
});

describe("Claude itself cannot help", () => {
  const queued = (n: number) => many(n).map((id) => row(id, { phase: "queued", direction: "Go" }));
  const busy = { error: "claude_busy" };
  const minute = async () => {
    vi.advanceTimersByTime(60_000);
    await flush();
  };
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));

  it("busy: no row fails, the run waits a minute, tries one, and goes on three at a time once that works", async () => {
    const { s } = await opened(queued(40));
    for (const call of [...works]) await call.reply(503, busy);
    expect(works).toHaveLength(3);
    expect(new Set(phases(s).split(" "))).toEqual(new Set(["queued"]));
    expect(s.snapshot()).toMatchObject({ pausing: true, state: { stopped: null } });
    vi.advanceTimersByTime(59_999);
    await flush();
    expect(works).toHaveLength(3);
    vi.advanceTimersByTime(1);
    await flush();
    expect(works.map((c) => bodyOf(c).id)).toEqual(["t0", "t1", "t2", "t0"]);
    expect(s.snapshot().pausing).toBe(false);
    await works[3].reply(200, done("t0"));
    expect(works).toHaveLength(7);
  });

  it("busy after three pauses in a row: it stops, says so once, and only Try again goes on", async () => {
    const { s, close } = await opened(queued(40));
    for (const call of [...works]) await call.reply(503, busy);
    for (let i = 0; i < 3; i++) {
      await minute();
      await works[3 + i].reply(503, busy);
    }
    expect(works).toHaveLength(6);
    expect(s.snapshot().state.stopped).toMatch(/Claude is busy/);
    expect(new Set(phases(s).split(" "))).toEqual(new Set(["queued"]));
    await minute();
    close();
    s.open(view);
    s.list(many(40).map((id) => todo(id)));
    await minute();
    expect(works).toHaveLength(6);
    s.resume();
    expect(s.snapshot().state.stopped).toBeNull();
    expect(works).toHaveLength(9);
  });

  it("a success in between starts the count of pauses afresh", async () => {
    const { s } = await opened(queued(8));
    for (const call of [...works]) await call.reply(503, busy);
    await minute();
    await works[3].reply(503, busy);
    await minute();
    await works[4].reply(200, done("t0"));
    for (const call of works.slice(5)) await call.reply(503, busy);
    await minute();
    await works.at(-1)!.reply(503, busy);
    expect(s.snapshot()).toMatchObject({ pausing: true, state: { stopped: null } });
  });

  it("an answer the server gave without Claude is no success: still one row at a time", async () => {
    const t = (id: string) => row(id, { phase: "queued", direction: "Judge it", plan: plan(id, "triage", "Judge it") });
    await opened([t("t0"), ...queued(6).slice(1)]);
    for (const call of [...works]) await call.reply(503, busy);
    await minute();
    await works[3].reply(200, { needs: "objectives" });
    expect(works).toHaveLength(5);
  });

  it("a press during the pause does not cut it short, and leaving the page ends in no request", async () => {
    const { s, close } = await opened([...queued(1), row("z")]);
    await works[0].reply(503, busy);
    s.act(direct("z"));
    s.act({ type: "start" });
    expect(works).toHaveLength(1);
    close();
    await minute();
    expect(works).toHaveLength(1);
    s.open(view);
    s.list([todo("t0"), todo("z")]);
    expect(works).toHaveLength(2);
    s.drop();
  });

  it.each(["claude_key_missing", "claude_key_rejected", "claude_no_credit", "claude_spend_limit", "claude_trial_paused"])(
    "%s stops the queue at once, in words, and the rest stays waiting", async (error) => {
      const { s, at } = await opened([row("r", { phase: "ready", sealed: sealed("r"), reach }), ...queued(5)]);
      await works[0].reply(200, done("t0"));
      await works[1].reply(409, { error });
      await works[2].reply(409, { error });
      await works[3].reply(409, { error });
      expect(works).toHaveLength(4);
      expect(phases(s)).toBe("ready ready queued queued queued queued");
      expect(at("t1").problem).toBeNull();
      expect(s.snapshot().state.stopped).toMatch(/Claude/);
      expect(s.snapshot().state.stopped).not.toContain("claude_");
      expect(view.onChanged).not.toHaveBeenCalled();
      s.act({ type: "skip", ids: ["r"] });
      expect(works).toHaveLength(4);
    },
  );

  it("counts from research too, and is still so after the page is loaded again", async () => {
    const first = await opened([row("a", { phase: "queued", direction: "Go", plan: plan("a", "research") })], [withPerson("a")]);
    await researches[0].reply(409, { error: "claude_no_credit" });
    expect(first.at("a")).toMatchObject({ phase: "queued", problem: null });
    const { stopped } = first.s.snapshot().state;
    kept.loadRain.mockResolvedValue({ ...stateOf(...queued(2)), stopped });
    const s = new RainSession("me", "traxo");
    s.open(view);
    s.list(many(2).map((id) => todo(id)));
    await flush();
    expect(works).toHaveLength(0);
    s.act(direct("t0", "x"));
    expect(works).toHaveLength(0);
    s.act({ type: "start" });
    expect([works.length, s.snapshot().state.stopped]).toEqual([2, null]);
  });

  describe("a key refused", () => {
    const refusal = { error: "claude_key_rejected" };
    const search = (id: string) => row(id, { phase: "queued", direction: "Go", plan: plan(id, "research") });

    it("for research only fails those rows, so the message behind them runs after Try again", async () => {
      const ids = ["r1", "r2", "r3"];
      const { s, at } = await opened([...ids.map(search), row("m", { phase: "queued", direction: "Go" })], [...ids.map(withPerson), todo("m")]);
      for (const call of [...researches]) await call.reply(409, refusal);
      expect(phases(s)).toBe("failed failed failed queued");
      expect(at("r1").problem).toMatch(/did not accept/);
      expect(works).toHaveLength(0);
      expect(s.snapshot().state.stopped).toMatch(/did not accept/);
      s.resume();
      expect(works.map((c) => bodyOf(c).id)).toEqual(["m"]);
      await works[0].reply(200, done("m"));
      expect(at("m").phase).toBe("ready");
      expect(researches).toHaveLength(3);
    });

    it("for everything stops at once, with no more than three rows failed", async () => {
      const ids = many(6);
      const { s } = await opened(ids.map(search), ids.map(withPerson));
      for (const call of [...researches]) await call.reply(409, refusal);
      expect(researches).toHaveLength(3);
      expect(phases(s)).toBe("failed failed failed queued queued queued");
      expect(s.snapshot().state.stopped).not.toBeNull();
    });
  });

  it("does not use up the one Try again a row has for its objectives", async () => {
    const t = (id: string) => row(id, { phase: "queued", direction: "Judge it", plan: plan(id, "triage", "Judge it") });
    const { s, at } = await opened([t("a"), t("b")]);
    for (const call of [...works]) await call.reply(200, { needs: "objectives" });
    s.act({ type: "retry", id: "a" });
    await works[2].reply(503, busy);
    await minute();
    expect(works).toHaveLength(4);
    expect(at("a").phase).toBe("working");
  });
});

describe("a to-do given to another contact", () => {
  const other = contact({ memberId: "m2", personId: "p2" });

  it("starts afresh, and a result made for the first one is not taken", async () => {
    const ready = row("a", { phase: "ready", direction: "Go", sealed: sealed("a", undefined, FOR_JOE), reach });
    const { s, at } = await opened([ready, row("b", { phase: "queued", direction: "Go" })], [withPerson("a"), withPerson("b")]);
    expect(at("a").phase).toBe("ready");
    s.list([todo("a", { contact: other as never }), withPerson("b")]);
    expect(at("a")).toMatchObject({ phase: "idle", sealed: null });
    await works[0].reply(200, { sealed: sealed("b", undefined, { memberId: "m2", personId: "p2" }), reach });
    expect(at("b")).toMatchObject({ phase: "failed", problem: "This To Do changed. Refresh and try again." });
    expect(view.onChanged).toHaveBeenCalledTimes(1);
  });

  it("asks for a plan again, and drops the one made for the first", async () => {
    const { s, at } = await opened([], [withPerson("a")]);
    s.list([todo("a", { contact: other as never })]);
    await plans[0].reply(200, { plans: [plan("a")] });
    expect(at("a").plan).toBeNull();
    expect(plans).toHaveLength(2);
  });
});

describe("ages", () => {
  const DAY = 24 * 60 * 60_000;

  it("a plan for another date, or over three days old, is asked for again; not of a directed row", async () => {
    const at = Date.now();
    const p = (id: string, over: Partial<RainRow>) => row(id, { planned: { at, due: "2026-12-30" }, ...over });
    const { at: get } = await opened(
      [p("same", {}), p("moved", {}), p("old", { planned: { at: at - 3 * DAY - 1, due: "2026-12-30" } }), p("mine", { direction: "Go", planned: { at: 0, due: null } })],
      ["same", "moved", "old", "mine"].map((id) => todo(id, { dueDate: id === "moved" ? "2027-01-05" : "2026-12-30" })),
    );
    expect(plans[0].args[1]).toEqual(["moved", "old"]);
    expect(get("moved").plan).toEqual(plan("moved"));
    await plans[0].reply(200, { plans: [plan("moved", "call", "Prepare"), plan("old", "call", "Prepare")] });
    expect(get("moved")).toMatchObject({ plan: { plan: "Prepare" }, planned: { due: "2027-01-05" } });
    expect(plans).toHaveLength(1);
  });

  it("a result over seven days old goes when the list is next read, however often the page was used", async () => {
    const { at } = await opened([row("a", { phase: "ready", direction: "Go", sealed: sealed("a"), reach, madeAt: Date.now() - 7 * DAY - 1 }), row("b", { phase: "ready", sealed: sealed("b"), reach, madeAt: Date.now() - DAY })]);
    expect(at("a")).toMatchObject({ phase: "idle", sealed: null, plan: plan("a") });
    expect(at("b").phase).toBe("ready");
  });
});

describe("an attempt under way", () => {
  it("is written down before attempting() ends", async () => {
    const { s, at } = await opened([row("a", { phase: "ready", direction: "Go", sealed: sealed("a"), reach })]);
    let release!: () => void;
    kept.keepRain.mockClear().mockReturnValueOnce(new Promise((r) => (release = () => r())));
    const trying = { kind: "draft", subject: "Hi", body: "Hello" } as const;
    let written = false;
    void s.attempting("a", trying).then(() => (written = true));
    expect(at("a").trying).toEqual(trying);
    expect(kept.keepRain.mock.calls[0][0].rows.a.trying).toEqual(trying);
    await flush();
    expect(written).toBe(false);
    release();
    await flush();
    expect(written).toBe(true);
  });

  it("does not wait for ever for a browser that does not write", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { s } = await opened([row("a", { phase: "ready", sealed: sealed("a"), reach })]);
    kept.keepRain.mockReturnValue(new Promise(() => {}));
    let written = false;
    void s.attempting("a", { kind: "draft", subject: null, body: "Hi" }).then(() => (written = true));
    vi.advanceTimersByTime(1000);
    await flush();
    expect(written).toBe(true);
  });
});

describe("words being typed", () => {
  it("outlive the view, are kept nowhere, and a direction that worked clears its own", async () => {
    const { s, close, at } = await opened([row("a")]);
    kept.keepRain.mockClear();
    s.type({ box: "Chase", goodFit: "Funds", words: { a: "My own" }, open: "a" });
    close();
    expect(s.snapshot().typing).toEqual({ box: "Chase", goodFit: "Funds", words: { a: "My own" }, open: "a" });
    expect(kept.keepRain).not.toHaveBeenCalled();
    s.open(view)();
    s.type({ words: { a: " " } });
    s.open(view)();
    expect(s.snapshot().typing.open).toBeNull(); // nothing typed in it
    s.open(view);
    s.list([todo("a")]);
    void s.directMany("Chase");
    await directs[0].reply(200, { matches: [{ todoId: "a", direction: "Chase" }], say: "Joe" });
    expect([at("a").direction, s.snapshot().typing.box]).toEqual(["Chase", ""]);
    s.type({ box: "Call" });
    void s.directMany("Call");
    s.type({ box: "Call them" });
    await directs[1].reply(200, { matches: [{ todoId: "a", direction: "Call" }], say: "Joe" });
    expect(s.snapshot().typing.box).toBe("Call them");
  });
});

describe("two tabs", () => {
  /** Web Locks as the browser has them: one holder for each name. */
  function locks() {
    const held = new Set<string>();
    const waiting: (() => void)[] = [];
    const request = async (name: string, o: { ifAvailable?: boolean; signal?: AbortSignal }, run: (lock: object | null) => unknown) => {
      if (held.has(name) && o.ifAvailable) return run(null);
      while (held.has(name)) {
        await new Promise<void>((go, no) => {
          waiting.push(go);
          o.signal?.addEventListener("abort", () => no(new Error("AbortError")));
        });
      }
      held.add(name);
      try {
        return await run({});
      } finally {
        held.delete(name);
        waiting.splice(0).forEach((go) => go());
      }
    };
    return { request };
  }
  const tab = (person = "me", estate = "traxo") => {
    const s = new RainSession(person, estate);
    s.open(view);
    s.list([todo("a")]);
    return s;
  };

  it("the second says so, neither runs nor writes, and takes over when the first is gone", async () => {
    vi.stubGlobal("navigator", { locks: locks() });
    kept.loadRain.mockResolvedValue(stateOf(row("a", { phase: "queued", direction: "Go" })));
    const first = tab();
    await flush();
    const second = tab();
    await flush();
    expect([first.snapshot().elsewhere, second.snapshot().elsewhere]).toEqual([false, true]);
    expect(second.snapshot().loaded).toBe(false);
    expect([works.length, kept.loadRain.mock.calls.length]).toEqual([1, 1]);
    const [other, crm] = [tab("you"), tab("me", "zero")];
    await flush();
    expect([other.snapshot().elsewhere, crm.snapshot().elsewhere]).toEqual([false, false]);
    first.drop();
    await flush();
    expect(second.snapshot()).toMatchObject({ elsewhere: false, loaded: true });
  });

  it("one dropped while it waits never loads; a browser that refuses locks works as one without", async () => {
    vi.stubGlobal("navigator", { locks: locks() });
    const first = tab();
    await flush();
    const second = tab();
    await flush();
    second.drop();
    await flush();
    first.drop();
    await flush();
    expect(kept.loadRain).toHaveBeenCalledTimes(1);
    vi.stubGlobal("navigator", { locks: { request: () => Promise.reject(new Error("SecurityError")) } });
    const third = tab();
    await flush();
    expect(third.snapshot()).toMatchObject({ elsewhere: false, loaded: true });
  });
});

describe("closing the view", () => {
  it("starts nothing more, keeps replies under way, and goes on when opened again", async () => {
    const { s, close, at } = await opened(many(5).map((id) => row(id, { phase: "queued", direction: "Go" })));
    close();
    await works[0].reply(200, done("t0"));
    expect(at("t0").phase).toBe("ready");
    expect(kept.keepRain.mock.calls.at(-1)?.[0].rows.t0.phase).toBe("ready");
    expect(works).toHaveLength(3);
    s.open(view);
    expect(works).toHaveLength(3);
    s.list(many(5).map((id) => todo(id)));
    expect(works).toHaveLength(4);
    expect(kept.loadRain).toHaveBeenCalledTimes(1);
  });

  it("keeps research that came in after closing, and goes straight to work with it later", async () => {
    const { s, close, at } = await opened([row("a", { phase: "queued", direction: "Go", plan: plan("a", "research") })], [withPerson("a")]);
    close();
    await researches[0].reply(200, found());
    expect(at("a")).toMatchObject({ phase: "queued", research: { summary: "Partner at Acme" } });
    expect(works).toHaveLength(0);
    s.open(view);
    s.list([withPerson("a")]);
    expect(researches).toHaveLength(1);
    expect(works).toHaveLength(1);
  });

  it("asks for no further batch of plans", async () => {
    const { close } = await opened([], many(30).map((id) => todo(id)));
    close();
    await plans[0].reply(200, { plans: [] });
    expect(plans).toHaveLength(1);
  });

  it("does not let an old view close a newer one", async () => {
    const { s, close } = await opened([row("a")]);
    s.open({ ...view });
    close();
    s.list([todo("a")]);
    s.act(direct("a"));
    s.act({ type: "start" });
    expect(works).toHaveLength(1);
  });
});

describe("a session that expired", () => {
  it("says so once with three requests out, and leaves the rows queued", async () => {
    const { s } = await opened(many(5).map((id) => row(id, { phase: "queued", direction: "Go" })));
    for (const call of [...works]) await call.reply(401, { error: "unauthorized" });
    expect(view.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(works).toHaveLength(3);
    expect(phases(s)).toBe("queued queued queued queued queued");
  });

  it("puts back only the row it answered; what is still out keeps working and counts", async () => {
    const rows = many(4).map((id) => row(id, { phase: "queued", direction: "Go" }));
    const { s, at } = await opened([row("r", { phase: "queued", direction: "Go", plan: plan("r", "research") }), ...rows],
      [withPerson("r"), ...many(4).map((id) => todo(id))]);
    await works[0].reply(401, null);
    expect(phases(s)).toBe("working queued working queued queued");
    await works[1].reply(200, done("t1"));
    expect(at("t1").phase).toBe("ready");
    await researches[0].reply(200, found());
    expect(at("r")).toMatchObject({ phase: "queued", research: { summary: "Partner at Acme" } });
    expect(works).toHaveLength(2);
    expect(view.onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("does not put back a row that no longer waits for that request", async () => {
    const { s, at } = await opened([row("a", { phase: "queued", direction: "Old" })]);
    s.act({ type: "skip", ids: ["a"] });
    s.act(direct("a", "New"));
    s.act({ type: "start" });
    await works[0].reply(401, null);
    expect(at("a").phase).toBe("working");
    await works[1].reply(200, done("a"));
    expect(at("a").phase).toBe("ready");
  });

  it("goes on when opened again, and an old 401 does not sign out a second time", async () => {
    const { s, close, at } = await opened(many(3).map((id) => row(id, { phase: "queued", direction: "Go" })));
    await works[0].reply(401, null);
    close();
    s.open(view);
    s.list(many(3).map((id) => todo(id)));
    expect(works).toHaveLength(4);
    await works[1].reply(401, null);
    await works[2].reply(401, null);
    expect(view.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(works).toHaveLength(6);
    await works[3].reply(200, done("t0"));
    expect(at("t0").phase).toBe("ready");
  });

  it("counts for research, plans and the top box too", async () => {
    const a = await opened([row("a", { phase: "queued", direction: "Go", plan: plan("a", "triage") })], [withPerson("a")]);
    await researches[0].reply(401, null);
    expect(a.at("a").phase).toBe("queued");
    await opened([], many(30).map((id) => todo(id)));
    await plans[0].reply(401, null);
    expect(plans).toHaveLength(1);
    const c = await opened([row("a")]);
    void c.s.directMany("All");
    await directs[0].reply(401, null);
    expect(view.onUnauthorized).toHaveBeenCalledTimes(3);
  });

  it("tells nobody when the view is closed", async () => {
    const { s, close } = await opened([row("a", { phase: "queued", direction: "Go" })]);
    close();
    await works[0].reply(401, null);
    expect(view.onUnauthorized).not.toHaveBeenCalled();
    expect(phases(s)).toBe("queued");
  });
});

describe("research", () => {
  const start = (over: Partial<RainRow> = {}, t = withPerson("a")) =>
    opened([row("a", { phase: "queued", direction: "Go", plan: plan("a", "research"), ...over })], [t]);

  it.each(["triage", "research"] as const)("comes first for %s, and goes with the work", async (kind) => {
    const { at } = await start({ plan: plan("a", kind) });
    expect(researches[0].args).toEqual([{ estate: "traxo", personId: "p1" }]);
    expect(works).toHaveLength(0);
    const reply = found();
    await researches[0].reply(200, reply);
    const research = { summary: reply.summary, signed: reply.signed };
    expect(at("a").research).toEqual({ personId: "p1", ...research });
    expect(bodyOf(works[0])).toEqual({ id: "a", kind, direction: "Go", research });
  });

  it("that finds nothing still leads to the work", async () => {
    await start();
    await researches[0].reply(200, { status: "none", message: "Nothing I'd trust." });
    expect(bodyOf(works[0]).research).toEqual({ summary: "Nothing I'd trust.", signed: null });
  });

  it("that ran out of time fails the row and stores nothing, so Try again searches again", async () => {
    const { s, at } = await start();
    await researches[0].reply(200, { status: "none", message: "Research took too long. Try again.", timedOut: true });
    expect(at("a")).toMatchObject({ phase: "failed", problem: "Research took too long. Try again.", research: null });
    expect(works).toHaveLength(0);
    expect(view.onChanged).not.toHaveBeenCalled();
    s.act({ type: "retry", id: "a" });
    expect(researches).toHaveLength(2);
  });

  it("whose signature expired is made again when the row is directed again", async () => {
    const { s } = await start({ phase: "failed", research: { personId: "p1", summary: "Kept", signed: found({ expires: Date.now() - 1 }).signed as never } });
    s.act(direct("a", "Another way"));
    s.act({ type: "start" });
    expect(researches).toHaveLength(1);
    expect(works).toHaveLength(0);
  });

  it("the server refuses is dropped; the fresh list's contact starts the row afresh", async () => {
    const { s, at } = await start({ research: { personId: "p1", summary: "Kept", signed: found().signed as never } });
    await works[0].reply(400, { error: "Invalid research", reason: "research" });
    expect(at("a")).toMatchObject({ phase: "failed", problem: "This contact changed. Try again.", research: null });
    expect(view.onChanged).toHaveBeenCalledTimes(1);
    s.list([todo("a", { contact: contact({ personId: "p2" }) as never })]);
    expect(at("a")).toMatchObject({ phase: "idle", direction: null, contact: { personId: "p2" } });
  });

  it("is about the person the to-do is about, as the server reads it", async () => {
    await start({}, todo("a", { contact: contact({ personId: null, aboutPersonId: "p2" }) as never }));
    expect(researches[0].args).toEqual([{ estate: "traxo", personId: "p2" }]);
  });

  it("is skipped for a company, for no contact, and for other kinds", async () => {
    await start({}, todo("a", { contact: contact({ personId: null, orgId: "o" }) as never }));
    await start({}, todo("a"));
    await start({ plan: plan("a", "message") });
    expect(researches).toHaveLength(0);
    expect(works).toHaveLength(3);
  });

  it("that fails fails the row with its words, and a retry asks again", async () => {
    const { s, at } = await start();
    await researches[0].reply(502, { error: "Could not run research. Check signal and try again." });
    expect(at("a")).toMatchObject({ phase: "failed", problem: "Could not run research. Check signal and try again." });
    expect(works).toHaveLength(0);
    s.act({ type: "retry", id: "a" });
    expect(researches).toHaveLength(2);
  });

  it("of a row skipped meanwhile leads to no work", async () => {
    const { s, at } = await start();
    s.act({ type: "skip", ids: ["a"] });
    await researches[0].reply(200, found());
    expect(works).toHaveLength(0);
    expect(at("a").phase).toBe("skipped");
  });

  it("is used again after a failure while its signature holds, and made again after", async () => {
    const fresh = await start({ research: { personId: "p1", summary: "Kept", signed: found().signed as never } });
    expect(researches).toHaveLength(0);
    expect(bodyOf(works[0]).research).toMatchObject({ summary: "Kept" });
    fresh.s.drop();
    await start({ research: { personId: "p1", summary: "Kept", signed: found({ expires: Date.now() - 1 }).signed as never } });
    expect(researches).toHaveLength(1);
  });

  it("about somebody else is not used, also when it found nothing", async () => {
    await start({ research: { personId: "p1", summary: "Kept", signed: found({ person: { id: "other" } }).signed as never } });
    expect(researches).toHaveLength(1);
    await start({ research: { personId: "other", summary: "Nothing I'd trust.", signed: null } });
    expect(researches).toHaveLength(2);
    expect(works).toHaveLength(0);
  });

  it("that found nothing is used again for the same person", async () => {
    await start({ research: { personId: "p1", summary: "Nothing I'd trust.", signed: null } });
    expect(researches).toHaveLength(0);
    expect(bodyOf(works[0]).research).toEqual({ summary: "Nothing I'd trust.", signed: null });
  });

  it("is not paid for before a Change the server will refuse, as the contact is another", async () => {
    const old = sealed("a", undefined, { memberId: "m", personId: "p0" });
    const { s } = await start(
      { phase: "ready", sealed: old, reach, research: { personId: "p0", summary: "Kept", signed: null } },
      todo("a", { contact: contact({ personId: "p0" }) as never }),
    );
    s.approving("b"); // another card's approval still holds the new list back
    s.list([withPerson("a")]);
    s.act({ type: "change", id: "a", words: "Shorter" });
    expect(researches).toHaveLength(0);
    expect(bodyOf(works[0])).toEqual({ id: "a", kind: "research", direction: "Go", previous: old, change: "Shorter" });
  });
});

describe("objectives", () => {
  const triage = (id: string, over: Partial<RainRow> = {}) =>
    row(id, { phase: "queued", direction: "Judge it", plan: plan(id, "triage", "Judge it"), ...over });

  it("sends a blank direction for the plan's own words, and any others as typed", async () => {
    await opened([triage("a"), triage("b", { direction: "Judge it hard" }), triage("c", { plan: plan("c", "message", "Judge it") })]);
    expect(works.map((c) => bodyOf(c).direction)).toEqual(["", "Judge it hard", "Judge it"]);
  });

  it("asks once: further triage rows on their plan's words fail without a request", async () => {
    const { s, at } = await opened([triage("a"), triage("b"), triage("c"), triage("d"), triage("e", { direction: "European LPs" })],
      [todo("a"), todo("b"), todo("c"), withPerson("d"), todo("e")]);
    await works[1].reply(200, { needs: "objectives" });
    expect(s.snapshot().needsObjectives).toBe("b");
    expect(at("b")).toMatchObject({ phase: "failed", problem: NEEDS_OBJECTIVES });
    expect(at("d")).toMatchObject({ phase: "failed", problem: NEEDS_OBJECTIVES });
    expect(researches).toHaveLength(0);
    expect(works.map((c) => bodyOf(c).id)).toEqual(["a", "b", "c", "e"]);
    s.act({ type: "direct", ids: ["b", "d"], direction: "Family offices" });
    expect(s.snapshot().needsObjectives).toBeNull();
    s.act({ type: "start" });
    await works[0].reply(200, done("a"));
    expect(bodyOf(works[4])).toMatchObject({ id: "b", direction: "Family offices" });
  });

  it("does not pay for the research again when the answer is given", async () => {
    const { s } = await opened([triage("a")], [withPerson("a")]);
    await researches[0].reply(200, found());
    await works[0].reply(200, { needs: "objectives" });
    s.act(direct("a", "Family"));
    s.act(direct("a", "Family offices")); // put right before the press
    s.act({ type: "start" });
    expect(researches).toHaveLength(1);
    expect(bodyOf(works[1])).toMatchObject({ direction: "Family offices", research: { summary: "Partner at Acme" } });
  });

  it("lets Try again ask the server, as the user may have filled in their page", async () => {
    const { s, at } = await opened([triage("a"), triage("b")]);
    await works[0].reply(200, { needs: "objectives" });
    await works[1].reply(200, { needs: "objectives" });
    s.act({ type: "retry", id: "a" });
    expect(works).toHaveLength(3);
    await works[2].reply(200, done("a"));
    expect(at("a").phase).toBe("ready");
    expect(s.snapshot().needsObjectives).toBe("b");
  });
});

describe("the top box", () => {
  it("an answer that comes after its visit is not told to the next one; its directions stay", async () => {
    const { s, at } = await opened([row("a")]);
    const close = s.open({ onUnauthorized: vi.fn(), onChanged: vi.fn() });
    void s.directMany("Chase");
    close();
    s.open({ onUnauthorized: vi.fn(), onChanged: vi.fn() });
    await directs[0].reply(200, { matches: [{ todoId: "a", direction: "Chase" }], say: "Old" });
    expect(s.snapshot().say).toBeNull();
    expect(at("a").direction).toBe("Chase");
  });

  it("directs the matched rows and shows what the server says; nothing runs", async () => {
    const { s, at } = await opened([row("a"), row("b"), row("c", { phase: "ready", sealed: sealed("c"), reach })]);
    const pressed = s.directMany("Chase them all");
    expect(directs[0].args).toEqual(["traxo", "Chase them all", ["a", "b"]]);
    void s.directMany("Again");
    expect(directs).toHaveLength(1);
    await directs[0].reply(200, { matches: [{ todoId: "a", direction: "Chase" }], say: "Joe" });
    await pressed;
    expect(at("a").direction).toBe("Chase");
    expect(s.snapshot().say).toBe("Joe");
    expect(works).toHaveLength(0);
    void s.directMany("Now it can");
    expect(directs).toHaveLength(2);
    await directs[1].reply(200, { matches: [{ todoId: "b", direction: "Call" }], say: "Two" });
    s.act({ type: "undoDirect" }); // the words were about what is undone
    expect(s.snapshot()).toMatchObject({ say: null, state: { undo: null } });
  });

  it("sends skipped rows last, and says so when some did not fit", async () => {
    const { s } = await opened([row("s1", { phase: "skipped" }), ...many(199).map((id) => row(id)), row("s2", { phase: "skipped" })]);
    void s.directMany("Chase");
    const ids = directs[0].args[2] as string[];
    expect(ids).toHaveLength(200);
    expect([ids[0], ids[198], ids[199]]).toEqual(["t0", "t198", "s1"]);
    await directs[0].reply(200, { matches: [], say: "Nobody." });
    expect(s.snapshot().say).toBe("Nobody. Only the first 200 To Dos were looked at.");
    void s.directMany("Chase");
    await directs[1].reply(502, { error: "No" });
    expect(s.snapshot().say).toBe("No");
  });

  it("shows why it failed and changes nothing", async () => {
    const { s } = await opened([row("a")]);
    const before = s.snapshot().state;
    void s.directMany("Chase");
    await directs[0].reply(502, { error: "Could not read that direction. Try again." });
    expect(s.snapshot()).toMatchObject({ state: before, say: "Could not read that direction. Try again." });
    void s.directMany("Chase");
    await directs[1].lose();
    expect(s.snapshot().say).toBe("Could not read that direction. Try again.");
  });

  it("leaves alone a row retitled, or directed by the user, while it was asked", async () => {
    const { s, at } = await opened([row("a"), row("b"), row("c")]);
    void s.directMany("Chase");
    s.list([todo("a", { title: "New" }), todo("b"), todo("c")]);
    s.act(direct("b", "My own"));
    await directs[0].reply(200, { matches: ["a", "b", "c"].map((todoId) => ({ todoId, direction: "Chase" })), say: "Three" });
    expect([at("a").direction, at("b").direction, at("c").direction]).toEqual([null, "My own", "Chase"]);
  });
});

describe("an approval", () => {
  it("holds the list back, then applies the newest after the outcome", async () => {
    const { s, at } = await opened([row("a", { phase: "ready", direction: "Go", sealed: sealed("a"), reach }), row("b"), row("c")]);
    s.approving("a");
    s.list([todo("b"), todo("c")]);
    s.list([todo("c")]);
    expect(phases(s)).toBe("ready idle idle");
    s.act({ type: "applied", id: "a" });
    s.approvalEnded("a");
    expect(at("a")).toMatchObject({ phase: "closed", problem: null });
    expect(at("b")).toBeUndefined();
  });

  it("ends only itself: the list waits until none is left", async () => {
    const ready = (id: string) => row(id, { phase: "ready", direction: "Go", sealed: sealed(id), reach });
    const { s, at } = await opened([ready("a"), ready("b")]);
    s.approving("a");
    s.approving("b");
    s.list([]);
    s.act({ type: "applied", id: "a" });
    s.approvalEnded("a");
    expect(at("b").phase).toBe("ready");
    s.act({ type: "applied", id: "b" });
    s.approvalEnded("b");
    expect(at("b")).toMatchObject({ phase: "closed", problem: null });
  });

  it("does not stop the queue", async () => {
    const { s } = await opened([row("a", { phase: "ready", sealed: sealed("a"), reach }), row("b")]);
    s.approving("a");
    s.act(direct("b"));
    s.act({ type: "start" });
    expect(works).toHaveLength(1);
  });

  it("that ends after the view closed still lands, and the next list is applied", async () => {
    const { s, close, at } = await opened([row("a", { phase: "ready", direction: "Go", sealed: sealed("a"), reach })]);
    s.approving("a");
    close();
    s.open(view);
    s.list([]);
    expect(at("a").phase).toBe("ready");
    s.act({ type: "applied", id: "a" });
    s.approvalEnded("a");
    expect(at("a")).toMatchObject({ phase: "closed", problem: null });
  });
});
