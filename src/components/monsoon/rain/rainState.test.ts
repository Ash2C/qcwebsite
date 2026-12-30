import { describe, expect, it } from "vitest";
import type { RainPlan, Reach, Sealed } from "@/lib/monsoon/rain/types";
import {
  nextQueued, rainReducer, resume, selectedIds,
  KEEP_MS, needsPlan, type Handed, type Material, type RainAction, type Trying, type RainResearch, type RainRow, type RainState, type RowPhase,
} from "./rainState";

const PHASES: RowPhase[] = ["idle", "skipped", "queued", "working", "ready", "failed", "to_send", "closed"];
const reach: Reach = { gmail: true, email: true, whatsapp: null, linkedin: null, mailto: null };
const research: RainResearch = { personId: "p1", summary: "Partner at Acme", signed: null };
const handed: Handed = { via: "gmail", subject: "Hi", body: "Hello there", link: "https://mail.google.com/mail/u/me/#drafts" };
const link: Material = { kind: "link", url: "https://example.com/deck" };
const upload = (): Material => ({ kind: "upload", file: new File(["abc"], "deck.pdf", { type: "application/pdf" }) });
const plan = (todoId: string, text = "Short email"): RainPlan => ({ todoId, kind: "message", plan: text, needsFile: false });
const sealed = (todoId: string, over: Partial<Sealed> = {}): Sealed => ({
  customer: "c", estate: "traxo", todoId, title: `Title ${todoId}`, memberId: null, personId: null, personPlace: null,
  result: { kind: "points", method: "Points", points: ["One"] }, expires: 1, seal: "s", ...over,
});
const message = (todoId: string) => sealed(todoId, {
  result: { kind: "message", method: "Short", channel: "email", subject: "Hi", body: "Hello", to: null, found: false, threadId: null, note: null },
});
const NOBODY = { memberId: null, personId: null };
const JOE = { memberId: "m1", personId: "p1" };
const NOW = 1_000_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const trying: Trying = { kind: "draft", subject: "Hi", body: "Hello" };
const row = (todoId: string, over: Partial<RainRow> = {}): RainRow => ({
  todoId, title: `Title ${todoId}`, plan: null, direction: null, material: null, phase: "idle",
  sealed: null, reach: null, research: null, change: null, problem: null, handed: null, turn: null, own: false,
  contact: NOBODY, planned: null, madeAt: null, trying: null, ...over,
});
/** A row with something in every field, so a test sees what an action clears and keeps. */
const full = (todoId: string, phase: RowPhase, over: Partial<RainRow> = {}): RainRow =>
  row(todoId, {
    phase, plan: plan(todoId), direction: "Do it", own: true, material: link, sealed: sealed(todoId), reach,
    research, change: "Shorter", problem: "Oops", ...over,
  });
const state = (...rows: RainRow[]): RainState => ({
  estate: "traxo", personId: "me", savedAt: 5, rows: Object.fromEntries(rows.map((r) => [r.todoId, r])), undo: null, stopped: null,
});
const run = (s: RainState, ...actions: RainAction[]) => actions.reduce(rainReducer, s);
const todo = (id: string, title = `Title ${id}`, contact: typeof NOBODY | typeof JOE = NOBODY) => ({ id, title, ...contact });
const EMPTIED = { sealed: null, reach: null, research: null, change: null, problem: null, handed: null };

/** The action leaves a row in each of these phases as it is, and gives back the same state. */
function ignoredIn(phases: RowPhase[], action: RainAction) {
  for (const phase of phases) {
    const s = state(full("a", phase));
    expect(rainReducer(s, action), phase).toBe(s);
  }
}
const except = (...phases: RowPhase[]) => PHASES.filter((p) => !phases.includes(p));

describe("sync", () => {
  it("adds new to-dos idle, unselected and in list order, after those already there", () => {
    const s = run(state(row("z")), { type: "sync", todos: [todo("c"), todo("z"), todo("b"), todo("c")] });
    expect(Object.keys(s.rows)).toEqual(["z", "c", "b"]);
    expect(s.rows.c).toEqual(row("c"));
    expect(selectedIds(s)).toEqual([]);
  });

  it("removes a row whose to-do is gone when it was not in the run", () => {
    const s = run(state(full("a", "idle"), full("b", "skipped"), row("c")), { type: "sync", todos: [todo("c")] });
    expect(Object.keys(s.rows)).toEqual(["c"]);
  });

  it.each(["queued", "working", "ready", "failed", "to_send"] as const)("closes a %s row whose to-do is gone", (phase) => {
    const s = run(state(full("a", phase)), { type: "sync", todos: [] });
    expect(s.rows.a).toMatchObject({ phase: "closed", problem: "Changed elsewhere." });
  });

  it.each(["queued", "working", "ready", "failed", "to_send"] as const)("drops the upload of a %s row it closes, and keeps a link", (phase) => {
    const closed = (material: Material) => run(state(full("a", phase, { material })), { type: "sync", todos: [] }).rows.a.material;
    expect(closed(upload())).toBeNull();
    expect(closed(link)).toEqual(link);
  });

  it("leaves a closed row as it is, gone or retitled", () => {
    const s = state(full("a", "closed", { problem: null }));
    expect(run(s, { type: "sync", todos: [] })).toBe(s);
    expect(run(s, { type: "sync", todos: [todo("a", "New")] })).toBe(s);
  });

  it.each(["idle", "skipped", "queued", "working", "ready", "failed"] as const)("starts a retitled %s row afresh", (phase) => {
    const s = run(state(full("a", phase)), { type: "sync", todos: [todo("a", "New")] });
    expect(s.rows.a).toEqual(row("a", { title: "New" }));
  });

  it("gives a retitled row that was handed over only its new title", () => {
    const s = run(state(full("a", "to_send")), { type: "sync", todos: [todo("a", "New")] });
    expect(s.rows.a).toEqual(full("a", "to_send", { title: "New" }));
  });

  it("returns the same state when the list says nothing new", () => {
    const s = state(...PHASES.map((p) => full(p, p)));
    expect(run(s, { type: "sync", todos: PHASES.map((p) => todo(p)) })).toBe(s);
  });
});

describe("a to-do given to another contact", () => {
  const given = (r: RainRow, contact = JOE) => run(state(r), { type: "sync", todos: [todo("a", "Title a", contact)] });
  const BOB = { memberId: "m2", personId: "p2" };

  it.each(["idle", "skipped", "queued", "working", "ready", "failed"] as const)("starts a %s row afresh", (phase) => {
    expect(given(full("a", phase, { contact: BOB })).rows.a).toEqual(row("a", { contact: JOE }));
    // The same pipeline contact, but the to-do is now about another of its people.
    expect(given(full("a", phase, { contact: { ...JOE, personId: "p3" } })).rows.a).toEqual(row("a", { contact: JOE }));
  });

  it("keeps a message already handed over", () => {
    expect(given(full("a", "to_send", { contact: BOB })).rows.a).toEqual(full("a", "to_send", { contact: JOE }));
  });

  it("a row kept without its contact is judged by its result, and takes the contact on", () => {
    const made = (over: Partial<Sealed>) => full("a", "ready", { contact: null, sealed: sealed("a", over) });
    expect(given(made(BOB)).rows.a).toEqual(row("a", { contact: JOE }));
    expect(given(made(JOE)).rows.a).toEqual({ ...made(JOE), contact: JOE });
    // A company's only person: the list does not name them.
    expect(given(made(JOE), { memberId: "m1", personId: null } as never).rows.a.phase).toBe("ready");
    expect(given(row("a", { contact: null, direction: "Go" })).rows.a).toEqual(row("a", { contact: JOE, direction: "Go" }));
  });

  it("does not take a result made for another contact than the list's", () => {
    const s = state(full("a", "working", { contact: JOE }));
    expect(run(s, { type: "ready", id: "a", sealed: sealed("a", BOB), reach, at: NOW })).toBe(s);
    expect(run(s, { type: "ready", id: "a", sealed: sealed("a", JOE), reach, at: NOW }).rows.a.phase).toBe("ready");
  });
});

describe("expire", () => {
  const later = (r: RainRow, at = NOW + KEEP_MS + 1) => run(state(r), { type: "expire", at });

  it.each(["ready", "failed"] as const)("takes a result over 7 days old from a %s row, and keeps the plan", (phase) => {
    const old = full("a", phase, { madeAt: NOW, planned: { at: NOW } });
    expect(later(old).rows.a).toEqual(row("a", { plan: plan("a"), planned: { at: NOW } }));
    const s = state(old);
    expect(run(s, { type: "expire", at: NOW + KEEP_MS })).toBe(s);
  });

  it("takes only old research from a row without a result", () => {
    const r = full("a", "idle", { madeAt: NOW, sealed: null });
    expect(later(r).rows.a).toEqual({ ...r, research: null, madeAt: null });
  });

  it.each<[string, RainRow]>([
    ["a Change that waits its turn", full("a", "queued", { madeAt: NOW, change: "Shorter" })],
    ["research of a row that waits its turn", full("a", "queued", { madeAt: NOW, sealed: null })],
    ["a draft that may have been saved", full("a", "ready", { madeAt: NOW, sealed: message("a"), trying })],
    ["a change that may have been made", full("a", "ready", { madeAt: NOW, trying: { kind: "changes", items: [] } })],
    ["a message that waits to be sent", full("a", "to_send", { madeAt: NOW, sealed: message("a"), handed })],
  ])("spares %s", (_, r) => {
    const s = state(r);
    expect(run(s, { type: "expire", at: NOW + 9 * KEEP_MS })).toBe(s);
  });

  it("leaves rows at work, closed ones and those without a stamp", () => {
    for (const r of [full("a", "working", { madeAt: NOW }), full("a", "closed", { madeAt: NOW }), full("a", "ready")]) {
      const s = state(r);
      expect(run(s, { type: "expire", at: NOW + 2 * KEEP_MS })).toBe(s);
    }
  });
});

describe("an attempt under way", () => {
  it("is noted on a ready row only, and goes with approval, a change or a skip", () => {
    const s = run(state(full("a", "ready", { sealed: message("a") })), { type: "trying", id: "a", trying });
    expect(s.rows.a.trying).toEqual(trying);
    expect(run(s, { type: "trying", id: "a", trying: null }).rows.a.trying).toBeNull();
    for (const action of [{ type: "approved", id: "a", handed }, { type: "change", id: "a", words: "x" }, { type: "skip", ids: ["a"] }] as RainAction[]) {
      expect(run(s, action).rows.a.trying, action.type).toBeNull();
    }
    ignoredIn(except("ready"), { type: "trying", id: "a", trying });
  });
});

it("a stopped run says why until it goes on", () => {
  const s = run(state(row("a")), { type: "stopped", words: "No credit" });
  expect(s.stopped).toBe("No credit");
  expect(run(s, { type: "stopped", words: "No credit" })).toBe(s);
  expect(run(s, { type: "stopped", words: null }).stopped).toBeNull();
});

describe("plans", () => {
  it("fills only rows that are there and selects nothing", () => {
    const s = run(state(row("a"), row("b", { direction: "Mine" })), { type: "plans", plans: [plan("a"), plan("b"), plan("x")], at: NOW, dues: new Map([["a", "2026-12-30"]]) });
    expect(s.rows).toEqual({
      a: row("a", { plan: plan("a"), planned: { at: NOW, due: "2026-12-30" } }), b: row("b", { plan: plan("b"), direction: "Mine", planned: { at: NOW, due: null } }),
    });
    expect(selectedIds(s)).toEqual(["b"]);
  });

  it("returns the same state for equal plans", () => {
    const s = state(row("a", { plan: plan("a"), planned: { at: NOW, due: null } }));
    expect(run(s, { type: "plans", plans: [plan("a")], at: NOW, dues: new Map() })).toBe(s);
  });

  it("a new plan replaces an old one only where the user has not decided", () => {
    const again: RainAction = { type: "plans", plans: [plan("a", "New plan")], at: NOW, dues: new Map() };
    for (const phase of ["idle", "skipped"] as const) expect(run(state(row("a", { plan: plan("a"), phase })), again).rows.a.plan).toEqual(plan("a", "New plan"));
    const mine = state(row("a", { plan: plan("a"), direction: "Mine" }));
    expect(run(mine, again)).toBe(mine);
    ignoredIn(except("idle", "skipped"), again);
  });

  it("is needed when there is none, its date changed, or it is over 3 days old; not once directed or in the run", () => {
    const old = (over: Partial<RainRow> = {}) => row("a", { plan: plan("a"), planned: { at: NOW, due: "2026-12-30" }, ...over });
    expect(needsPlan(row("a"), null, NOW)).toBe(true);
    expect(needsPlan(old(), "2026-12-30", NOW + 3 * DAY)).toBe(false);
    expect(needsPlan(old(), "2026-12-30", NOW + 3 * DAY + 1)).toBe(true);
    expect(needsPlan(old(), "2027-01-05", NOW)).toBe(true);
    expect(needsPlan(old(), null, NOW)).toBe(true);
    expect(needsPlan(old({ planned: { at: NOW } }), "2027-01-05", NOW)).toBe(false); // kept before the date was
    expect(needsPlan(old({ direction: "Mine" }), null, NOW + 9 * DAY)).toBe(false);
    for (const phase of except("idle", "skipped")) expect(needsPlan(old({ phase }), null, NOW + 9 * DAY), phase).toBe(false);
  });
});

describe("direct", () => {
  it("selects a row with its plan as the direction", () => {
    const s = run(state(row("a", { plan: plan("a") }), row("b")), { type: "direct", ids: ["a"], direction: "Short email" });
    expect(s.rows.a).toMatchObject({ direction: "Short email", own: true, phase: "idle" });
    expect(selectedIds(s)).toEqual(["a"]);
  });

  it("keeps a member's own direction when its group is directed later", () => {
    const s = run(
      state(row("a"), row("b")),
      { type: "direct", ids: ["a"], direction: "Mine" },
      { type: "direct", ids: ["a", "b"], direction: "Group", group: true },
      { type: "direct", ids: ["a", "b"], direction: "Group 2", group: true },
    );
    expect(s.rows.a).toMatchObject({ direction: "Mine", own: true });
    expect(s.rows.b).toMatchObject({ direction: "Group 2", own: false });
  });

  it("lets a member's direction replace its group's", () => {
    const s = run(state(row("a")), { type: "direct", ids: ["a"], direction: "Group", group: true }, { type: "direct", ids: ["a"], direction: "Mine" });
    expect(s.rows.a).toMatchObject({ direction: "Mine", own: true });
  });

  it("deselects with a blank direction, after which the group's applies again", () => {
    const off = run(state(row("a", { direction: "Mine", own: true })), { type: "direct", ids: ["a"], direction: "  " });
    expect(off.rows.a).toEqual(row("a"));
    expect(run(off, { type: "direct", ids: ["a"], direction: "Group", group: true }).rows.a.direction).toBe("Group");
  });

  it("returns a skipped row to idle", () => {
    const s = run(state(row("a", { phase: "skipped" })), { type: "direct", ids: ["a"], direction: "Go" });
    expect(s.rows.a).toEqual(row("a", { direction: "Go", own: true }));
  });

  it("leaves skipped members skipped when their group is directed", () => {
    const skipped = state(row("a", { phase: "skipped" }));
    for (const direction of ["Group", " "]) expect(run(skipped, { type: "direct", ids: ["a"], direction, group: true })).toBe(skipped);
    const s = run(skipped, { type: "directMany", matches: [{ todoId: "a", direction: "Go" }] });
    expect(s.rows.a).toEqual(row("a", { direction: "Go", own: true }));
  });

  it("returns a failed row to idle without its old result and change", () => {
    const s = run(state(full("a", "failed")), { type: "direct", ids: ["a"], direction: "Go" });
    expect(s.rows.a).toEqual(full("a", "idle", { direction: "Go", ...EMPTIED, research }));
  });

  it("keeps the research however often the direction changes, until a skip or a new title", () => {
    const s = run(
      state(full("a", "failed")), { type: "direct", ids: ["a"], direction: "One" }, { type: "direct", ids: ["a"], direction: " " },
      { type: "directMany", matches: [{ todoId: "a", direction: "Two" }] }, { type: "direct", ids: ["a"], direction: "Three" },
    );
    expect(s.rows.a).toMatchObject({ phase: "idle", direction: "Three", research });
    expect(run(s, { type: "start" }).rows.a.research).toEqual(research);
    expect(run(s, { type: "skip", ids: ["a"] }).rows.a.research).toBeNull();
    expect(run(s, { type: "sync", todos: [todo("a", "New")] }).rows.a.research).toBeNull();
  });

  it("leaves rows in the run alone, for one or for many", () => {
    const inRun = except("idle", "skipped", "failed");
    ignoredIn(inRun, { type: "direct", ids: ["a"], direction: "Go" });
    ignoredIn(inRun, { type: "directMany", matches: [{ todoId: "a", direction: "Go" }] });
  });

  it("returns the same state when the direction is already that", () => {
    const s = state(row("a", { direction: "Go", own: true }));
    expect(run(s, { type: "direct", ids: ["a"], direction: "Go" })).toBe(s);
  });
});

describe("directMany and undoDirect", () => {
  const many = (...pairs: [string, string][]): RainAction => ({
    type: "directMany", matches: pairs.map(([todoId, direction]) => ({ todoId, direction })),
  });

  it("changes only matched rows, and undo restores them once", () => {
    const before = state(row("a", { direction: "Old" }), row("b"), row("c", { phase: "skipped" }), full("d", "failed"));
    const s = run(before, many(["a", "New"], ["c", "Go"], ["d", "Go"], ["x", "Go"]));
    expect(s.rows.a).toMatchObject({ direction: "New", own: true });
    expect(s.rows.b).toBe(before.rows.b);
    expect(s.rows.c).toMatchObject({ direction: "Go", phase: "idle" });
    expect(s.rows.d).toEqual(full("d", "idle", { direction: "Go", ...EMPTIED, research }));
    const undone = run(s, { type: "undoDirect" });
    expect(undone).toEqual(before);
    expect(run(undone, { type: "undoDirect" })).toBe(undone);
  });

  it("deselects a match with a blank direction, and undo selects it again", () => {
    const before = state(row("a", { direction: "Old" }));
    const s = run(before, many(["a", " "]));
    expect(selectedIds(s)).toEqual([]);
    expect(run(s, { type: "undoDirect" })).toEqual(before);
  });

  it("takes the last of two directions for one row, and undoes to before both", () => {
    const before = state(row("a"));
    const s = run(before, many(["a", "One"], ["a", "Two"]));
    expect(s.rows.a.direction).toBe("Two");
    expect(run(s, { type: "undoDirect" })).toEqual(before);
  });

  it("returns the same state, with the undo it had, when nothing matches", () => {
    const s = run(state(row("a")), many(["a", "New"]));
    expect(run(s, many(["x", "Go"]))).toBe(s);
    expect(run(s, many())).toBe(s);
  });

  it("undo keeps a plan and material that came meanwhile", () => {
    const s = run(
      state(row("a")), many(["a", "New"]), { type: "plans", plans: [plan("a")], at: NOW, dues: new Map() },
      { type: "material", ids: ["a"], material: link }, { type: "undoDirect" },
    );
    expect(s.rows.a).toEqual(row("a", { plan: plan("a"), planned: { at: NOW, due: null }, material: link }));
  });

  it("undo leaves the research as it is now: none is lost, and none that was dropped returns", () => {
    const directed = run(state(full("a", "failed"), full("b", "failed")), many(["a", "Top"], ["b", "Top"]));
    const dropped = { ...directed, rows: { ...directed.rows, b: { ...directed.rows.b, research: null } } };
    const s = run(dropped, { type: "undoDirect" });
    expect(s.rows.a).toEqual(full("a", "failed"));
    expect(s.rows.b).toEqual(full("b", "failed", { research: null }));
    const skipped = run(directed, { type: "skip", ids: ["a"] }, { type: "undoDirect" });
    expect(skipped.rows.a).toMatchObject({ phase: "skipped", research: null });
  });

  it("undo does not reverse what was done to a row afterwards", () => {
    const s = run(
      state(row("a"), row("b"), row("c"), row("d")), many(["a", "Top"], ["b", "Top"], ["c", "Top"], ["d", "Top"]),
      { type: "direct", ids: ["a"], direction: "Later" }, { type: "skip", ids: ["b"] },
      { type: "sync", todos: [todo("a"), todo("b"), todo("c", "New"), todo("d")] }, { type: "undoDirect" },
    );
    expect(s.rows.a.direction).toBe("Later");
    expect(s.rows.b.phase).toBe("skipped");
    expect(s.rows.c).toEqual(row("c", { title: "New" }));
    expect(s.rows.d).toEqual(row("d"));
  });

  it("undo forgets a row that left the list, even when it returns", () => {
    const s = run(
      state(row("a", { direction: "Old" })), many(["a", "Top"]),
      { type: "sync", todos: [] }, { type: "sync", todos: [todo("a")] }, { type: "undoDirect" },
    );
    expect(s.rows.a).toEqual(row("a"));
  });

  it("holds no second copy of an upload for undo", () => {
    const s = run(state(row("a", { material: upload() })), many(["a", "Top"]));
    expect(s.undo?.a.material).toBeNull();
    expect(run(s, { type: "undoDirect" }).rows.a.material?.kind).toBe("upload");
  });

  it("drops an upload when undo makes the row skipped again", () => {
    const s = run(state(row("a", { phase: "skipped" })), many(["a", "Top"]), { type: "material", ids: ["a"], material: upload() }, { type: "undoDirect" });
    expect(s.rows.a).toEqual(row("a", { phase: "skipped" }));
  });

  it("a kept undo never touches a row in the run", () => {
    for (const phase of except("idle", "skipped", "failed")) {
      const s = run({ ...state(full("a", phase)), undo: { a: row("a") } }, { type: "undoDirect" });
      expect(s.rows.a).toEqual(full("a", phase));
      expect(s.undo).toBeNull();
    }
  });

  it("starting a run clears the undo; a press that starts nothing does not", () => {
    const s = run(state(row("a")), many(["a", "Top"]));
    expect(run(s, { type: "start" }).undo).toBeNull();
    const none = run(state(row("a", { direction: "Old" })), many(["a", ""]));
    expect(run(none, { type: "start" })).toBe(none);
  });
});

describe("skip", () => {
  it.each(["idle", "queued", "working", "ready", "failed"] as const)("folds a %s row away and clears it, keeping its plan and link", (phase) => {
    const s = run(state(full("a", phase)), { type: "skip", ids: ["a"] });
    expect(s.rows.a).toEqual(row("a", { phase: "skipped", plan: plan("a"), material: link }));
  });

  it("has no effect on a row handed over or closed", () => ignoredIn(["to_send", "closed"], { type: "skip", ids: ["a"] }));
});

describe("material", () => {
  it("is set and cleared on several rows", () => {
    const s = run(state(row("a"), row("b"), row("c")), { type: "material", ids: ["a", "b"], material: link });
    expect([s.rows.a.material, s.rows.b.material, s.rows.c.material]).toEqual([link, link, null]);
    expect(run(s, { type: "material", ids: ["a"], material: null }).rows.a.material).toBeNull();
  });

  it("changes on idle and failed rows, alone or with others", () => {
    for (const phase of ["idle", "failed"] as const) for (const material of [upload(), null]) {
      const s = run(state(full("a", phase), full("b", phase)), { type: "material", ids: ["a", "b"], material });
      expect([s.rows.a, s.rows.b]).toEqual([full("a", phase, { material }), full("b", phase, { material })]);
    }
  });

  it("never changes on a row that is being worked on or done with", () => {
    for (const phase of ["queued", "working", "skipped", "to_send", "closed"] as const) for (const from of [null, upload(), link]) for (const material of [null, upload(), link]) {
      const s = state(full("a", phase, { material: from }));
      expect(run(s, { type: "material", ids: ["a"], material }), phase).toBe(s);
    }
  });

  it("changes on a ready row between files and nothing, when only that row is named", () => {
    const drive: Material = { kind: "drive", id: "f", name: "deck.pdf", modifiedTime: "2026-12-01", url: "https://drive.google.com/f" };
    const file = upload();
    for (const [from, to] of [[null, file], [file, null], [file, drive], [drive, file], [null, drive]]) {
      const s = state(full("a", "ready", { material: from }), row("b"));
      expect(run(s, { type: "material", ids: ["a"], material: to }).rows.a).toEqual(full("a", "ready", { material: to }));
      const both = run(s, { type: "material", ids: ["a", "b"], material: file });
      expect(both.rows.a).toBe(s.rows.a);
      expect(both.rows.b.material).toBe(file);
    }
  });

  it("does not change on a ready row from or to a link", () => {
    const other: Material = { kind: "link", url: "https://example.com/other" };
    for (const [from, to] of [[link, null], [link, upload()], [link, other], [null, link], [upload(), link]]) {
      const s = state(full("a", "ready", { material: from }));
      expect(run(s, { type: "material", ids: ["a"], material: to })).toBe(s);
    }
  });

  it("returns the same state for the same link, but takes another file of the same name", () => {
    const s = state(row("a", { material: link }));
    expect(run(s, { type: "material", ids: ["a"], material: { ...link } })).toBe(s);
    const one = state(row("a", { material: upload() }));
    const other = upload();
    expect(run(one, { type: "material", ids: ["a"], material: other }).rows.a.material).toBe(other);
  });

  it.each([["ready", "approved"], ["ready", "applied"], ["ready", "skip"]] as const)("an upload on a %s row is dropped on %s, a link is kept", (phase, type) => {
    const act: RainAction = type === "skip" ? { type, ids: ["a"] } : type === "approved" ? { type, id: "a", handed } : { type, id: "a" };
    const result = type === "approved" ? message("a") : sealed("a");
    expect(run(state(full("a", phase, { material: upload(), sealed: result })), act).rows.a.material).toBeNull();
    expect(run(state(full("a", phase, { sealed: result })), act).rows.a.material).toEqual(link);
  });
});

describe("a group directed as a whole", () => {
  it("covers members with words of their own, and leaves none of them its own", () => {
    const own = (id: string) => row(id, { direction: "Theirs", own: true });
    const s = run(state(own("a"), own("b"), row("s", { phase: "skipped" })), { type: "direct", ids: ["a", "b", "s"], direction: "Ours", group: "all" });
    expect(s.rows.a).toMatchObject({ direction: "Ours", own: false });
    expect(s.rows.b).toMatchObject({ direction: "Ours", own: false });
    expect(s.rows.s.phase).toBe("skipped");
    const next = run(s, { type: "direct", ids: ["a"], direction: "Mine" }, { type: "direct", ids: ["a", "b"], direction: "Again", group: true });
    expect([next.rows.a.direction, next.rows.b.direction]).toEqual(["Mine", "Again"]);
  });
});

describe("start and the queue", () => {
  it("queues only selected idle rows and clears their problem", () => {
    const rest = except("idle", "closed").map((p) => full(p, p));
    const s = run(state(row("a", { direction: "Go", problem: "Old" }), row("b"), ...rest), { type: "start" });
    expect(s.rows.a).toEqual(row("a", { direction: "Go", phase: "queued", turn: 1 }));
    expect(s.rows.b).toEqual(row("b"));
    for (const r of rest) expect(s.rows[r.todoId]).toBe(r);
  });

  it("start removes closed rows, which come back idle while their to-do is open", () => {
    const s = run(state(full("a", "closed"), row("b", { direction: "Go" })), { type: "start" });
    expect(Object.keys(s.rows)).toEqual(["b"]);
    expect(run(s, { type: "sync", todos: [todo("a"), todo("b")] }).rows.a).toEqual(row("a"));
    expect(run(state(full("a", "closed"), row("b")), { type: "start" }).rows).toEqual({ b: row("b") });
  });

  it("start takes the rows in the order given, after those already queued", () => {
    const go = (id: string) => row(id, { direction: "Go" });
    const s = run(state(go("a"), go("b"), go("c"), row("q", { direction: "Go", phase: "queued", turn: 1 }), row("idle")), { type: "start", order: ["c", "a", "idle", "gone"] });
    expect(Object.keys(s.rows)).toEqual(["a", "b", "c", "q", "idle"]); // the list stays as it is
    const queue: string[] = [];
    for (let now = s, next = nextQueued(now)[0]; next; next = nextQueued(now)[0]) {
      queue.push(next);
      now = run(now, { type: "working", id: next }, { type: "failed", id: next, problem: "x" });
    }
    expect(queue).toEqual(["q", "c", "a", "b"]);
    const ids = Array.from({ length: 41 }, (_, i) => `t${i}`);
    const many = run(state(...ids.map(go)), { type: "start", order: [...ids].reverse() });
    expect(many.rows.t0.phase).toBe("idle");
    expect(many.rows.t40.phase).toBe("queued");
  });

  it("takes the first 40 in row order and leaves the rest selected", () => {
    const ids = Array.from({ length: 43 }, (_, i) => `t${i}`);
    const s = run(state(...ids.map((id) => row(id, { direction: "Go" }))), { type: "start" });
    expect(ids.filter((id) => s.rows[id].phase === "queued")).toEqual(ids.slice(0, 40));
    expect(selectedIds(s)).toEqual(ids.slice(40));
  });

  it("returns the same state when nothing is selected", () => {
    const s = state(row("a"));
    expect(run(s, { type: "start" })).toBe(s);
  });

  it("fills up to three at a time", () => {
    const queued = ["a", "b", "c", "d"].map((id) => row(id, { phase: "queued" }));
    const working = ["w1", "w2", "w3", "w4"].map((id) => row(id, { phase: "working" }));
    expect(nextQueued(state(...queued))).toEqual(["a", "b", "c"]);
    expect(nextQueued(state(...queued, working[0]))).toEqual(["a", "b"]);
    expect(nextQueued(state(...queued, ...working.slice(0, 3)))).toEqual([]);
    expect(nextQueued(state(...queued, ...working))).toEqual([]);
  });

  it("resume queues what was working, removes closed rows and touches nothing else", () => {
    const s = resume(state(...PHASES.map((p) => full(p, p))));
    expect(s.rows.working).toEqual(full("working", "queued"));
    expect(Object.keys(s.rows)).toEqual(except("closed"));
    for (const p of except("working", "closed")) expect(s.rows[p]).toEqual(full(p, p));
    expect(resume(s)).toBe(s);
  });
});

describe("one row's work", () => {
  const good: RainAction = { type: "ready", id: "a", sealed: sealed("a"), reach, at: NOW };

  it("goes from queued to working to ready, keeping its research", () => {
    const s = run(
      state(row("a", { direction: "Go", phase: "queued" })),
      { type: "working", id: "a" }, { type: "research", id: "a", research, at: NOW - 1 }, good,
    );
    expect(s.rows.a).toEqual(row("a", { direction: "Go", phase: "ready", research, sealed: sealed("a"), reach, madeAt: NOW }));
  });

  it("ignores a late start, reply, failure or research", () => {
    ignoredIn(except("queued"), { type: "working", id: "a" });
    ignoredIn(except("working"), { type: "ready", id: "a", sealed: sealed("a", { seal: "new" }), reach, at: NOW });
    ignoredIn(except("working"), { type: "failed", id: "a", problem: "Late" });
    ignoredIn(except("working"), { type: "research", id: "a", research: { personId: "p1", summary: "Late", signed: null }, at: NOW });
  });

  it("refuses a result for another to-do or another title", () => {
    const s = state(full("a", "working"));
    expect(run(s, { ...good, sealed: sealed("b", { title: "Title a" }) })).toBe(s);
    expect(run(s, { ...good, sealed: sealed("a", { title: "Old" }) })).toBe(s);
  });

  it("a failure says why, and retry repeats the same request", () => {
    const s = run(state(full("a", "working", { problem: null })), { type: "failed", id: "a", problem: "Too long" });
    expect(s.rows.a).toEqual(full("a", "failed", { problem: "Too long" }));
    expect(run(s, { type: "retry", id: "a" }).rows.a).toEqual(full("a", "queued", { problem: null }));
  });

  it("retry counts only for a failed row", () => ignoredIn(except("failed"), { type: "retry", id: "a" }));
});

describe("failed", () => {
  it("drops the kept research only when told to", () => {
    const s = state(full("a", "working"));
    expect(run(s, { type: "failed", id: "a", problem: "No" }).rows.a.research).toEqual(research);
    expect(run(s, { type: "failed", id: "a", problem: "No", dropResearch: true }).rows.a).toEqual({ ...s.rows.a, phase: "failed", problem: "No", research: null });
  });
});

describe("requeue", () => {
  it("puts one working row back in the queue with what it had, and counts in no other phase", () => {
    const s = state(full("a", "working"), full("b", "working"));
    const next = rainReducer(s, { type: "requeue", id: "a" });
    expect(next.rows).toEqual({ a: { ...s.rows.a, phase: "queued" }, b: s.rows.b });
    ignoredIn(except("working"), { type: "requeue", id: "a" });
  });
});

describe("change", () => {
  const ask: RainAction = { type: "change", id: "a", words: " Warmer " };

  it.each(["ready", "failed"] as const)("queues a %s row again with its result, research, material and direction", (phase) => {
    expect(run(state(full("a", phase)), ask).rows.a).toEqual(full("a", "queued", { change: "Warmer", problem: null }));
  });

  it("is cleared, and the result replaced, by the next ready", () => {
    const next = sealed("a", { seal: "new" });
    const s = run(state(full("a", "ready")), ask, { type: "working", id: "a" }, { type: "ready", id: "a", sealed: next, reach, at: NOW });
    expect(s.rows.a).toEqual(full("a", "ready", { sealed: next, change: null, problem: null, madeAt: NOW }));
  });

  it("survives a failure and a retry", () => {
    const s = run(state(full("a", "ready")), ask, { type: "working", id: "a" }, { type: "failed", id: "a", problem: "No" }, { type: "retry", id: "a" });
    expect(s.rows.a).toEqual(full("a", "queued", { change: "Warmer", problem: null }));
  });

  it("needs a result, some words, and a row that waits for the user", () => {
    const s = state(full("a", "failed", { sealed: null }));
    expect(run(s, ask)).toBe(s);
    ignoredIn(["ready"], { type: "change", id: "a", words: "  " });
    ignoredIn(except("ready", "failed"), ask);
  });
});

describe("approving", () => {
  it("a message handed over waits to be sent with its final words, then closes", () => {
    const s = run(state(full("a", "ready", { sealed: message("a") })), { type: "approved", id: "a", handed });
    expect(s.rows.a).toEqual(full("a", "to_send", { sealed: message("a"), handed }));
    expect(run(s, { type: "sent", id: "a" }).rows.a).toEqual(full("a", "closed", { sealed: message("a"), handed }));
  });

  it("applied closes", () => {
    expect(run(state(full("a", "ready")), { type: "applied", id: "a" }).rows.a.phase).toBe("closed");
  });

  it("only a message is handed over, and only another result is applied", () => {
    ignoredIn(["ready"], { type: "approved", id: "a", handed });
    const s = state(full("a", "ready", { sealed: message("a") }));
    expect(run(s, { type: "applied", id: "a" })).toBe(s);
  });

  it("counts only in its own phase", () => {
    for (const phase of except("ready")) {
      const s = state(full("a", phase, { sealed: message("a") }));
      expect(run(s, { type: "approved", id: "a", handed }), phase).toBe(s);
    }
    ignoredIn(except("ready"), { type: "applied", id: "a" });
    ignoredIn(except("to_send"), { type: "sent", id: "a" });
  });
});

describe("ids", () => {
  const actionsOn = (id: string): RainAction[] => [
    { type: "plans", plans: [plan(id)], at: NOW, dues: new Map() }, { type: "direct", ids: [id], direction: "Go" },
    { type: "directMany", matches: [{ todoId: id, direction: "Go" }] }, { type: "skip", ids: [id] },
    { type: "material", ids: [id], material: link }, { type: "working", id }, { type: "ready", id, sealed: sealed(id), reach, at: NOW },
    { type: "failed", id, problem: "No" }, { type: "research", id, research, at: NOW }, { type: "trying", id, trying }, { type: "change", id, words: "x" },
    { type: "retry", id }, { type: "approved", id, handed }, { type: "applied", id }, { type: "sent", id },
  ];

  it.each(["nobody", "__proto__", "constructor", "toString"])("ignores the unknown id %s", (id) => {
    const s = state(row("a"));
    for (const action of actionsOn(id)) expect(rainReducer(s, action), action.type).toBe(s);
  });

  it("treats __proto__ as any other id once it is on the list", () => {
    const s = run(state(), { type: "sync", todos: [todo("__proto__")] }, { type: "directMany", matches: [{ todoId: "__proto__", direction: "Go" }] });
    expect(Object.keys(s.rows)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(s.rows)).toBe(Object.prototype);
    expect(selectedIds(s)).toEqual(["__proto__"]);
    expect(selectedIds(run(s, { type: "undoDirect" }))).toEqual([]);
    expect(nextQueued(run(s, { type: "start" }))).toEqual(["__proto__"]);
  });

  it("never alters the state it is given", () => {
    const freeze = <T,>(v: T): T => {
      if (v && typeof v === "object" && !(v instanceof File)) Object.values(Object.freeze(v)).forEach(freeze);
      return v;
    };
    for (const phase of PHASES) for (const action of actionsOn("a")) expect(() => rainReducer(freeze(state(full("a", phase))), action)).not.toThrow();
  });
});
