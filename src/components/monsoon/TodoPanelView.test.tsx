// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TodoPanel, { EMPTY_TODOS, doneThisWeek, grouped, type TodosState } from "./TodoPanel";
import * as api from "./api";
import type { Todo } from "./api";
import { addDays, formatDay, localToday } from "./todoDates";

vi.mock("./api", () => ({ loadTodos: vi.fn(), todoAction: vi.fn(), searchContacts: vi.fn(), todoHelp: vi.fn() }));
const m = vi.mocked(api);

const ESTATE = { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", available: true, todos: true, roles: [{ key: "lp_prospect", label: "LP prospect" }] };
const CONTACT = {
  memberId: "m1", memberKind: "person" as const, name: "Alex Chen", company: "Acme", personId: "p1", orgId: "o1",
  aboutPersonId: null, aboutName: null, stage: "meeting_held", stageLabel: "Meeting held", priority: null as "high" | "medium" | "low" | null, lastAction: null,
};
const TODAY = localToday();
let n = 0;
function todo(over: Partial<Todo> = {}): Todo {
  n += 1;
  return { id: `t${n}`, title: `Task ${n}`, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null, ...over };
}
const reply = (open: Todo[], done: Todo[] = []) => ({ status: 200, body: { ready: true, open, done } }) as never;
const written = (t: Todo) => ({ status: 200, body: { status: "ok", todo: t } }) as never;

const onOpenContact = vi.fn();
const onPrepare = vi.fn();
function Harness() {
  const [state, setState] = useState<TodosState>(EMPTY_TODOS);
  // The app's top row holds the switch between the view and the list; here a plain button stands in for it.
  return (
    <>
      <button type="button" onClick={() => setState((s) => ({ ...s, view: (s.view ?? "monsoon") === "monsoon" ? "list" : "monsoon", card: null }))}>
        Switch view
      </button>
      <TodoPanel estate={ESTATE} state={state} onState={setState} onUnauthorized={() => {}} onOpenContact={onOpenContact} onPrepare={onPrepare} />
    </>
  );
}
const row = (name: RegExp) => screen.getByRole("button", { name }).parentElement as HTMLElement;
function swipe(el: Element, from: [number, number], to: [number, number]) {
  fireEvent.touchStart(el, { touches: [{ clientX: from[0], clientY: from[1] }] });
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
}

// Overdue (late), today (high priority first), this week, and one with no date.
function five() {
  const late = todo({ title: "Chase the NDA", dueDate: addDays(TODAY, -3), movedCount: 2, contact: CONTACT });
  const plain = todo({ title: "Book a room", dueDate: TODAY });
  const high = todo({ title: "Send the term sheet", dueDate: TODAY, contact: { ...CONTACT, memberId: "m2", name: "Sarah Lin", company: "Harbour Capital", priority: "high" } });
  const week = todo({ title: "Draft the update", dueDate: addDays(TODAY, 3) });
  const loose = todo({ title: "Tidy the notes" });
  return { late, plain, high, week, loose, all: [plain, loose, week, high, late] };
}

function memoryStorage() {
  const kept = new Map<string, string>();
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, String(v)),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("localStorage", memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the To do view", () => {
  it("orders the open to-dos by stretch of time, a high-priority contact's first within a day", () => {
    const t = five();
    const groups = grouped(t.all, TODAY);
    expect(groups.map((g) => [g.heading, g.todos.map((x) => x.title)])).toEqual([
      ["Overdue", ["Chase the NDA"]],
      ["Today", ["Send the term sheet", "Book a room"]],
      ["This week", ["Draft the update"]],
      ["Later", []],
      ["No date", ["Tidy the notes"]],
    ]);
  });

  it("on the phone the tab starts on the view: a line and its dots for each stretch of time, and no list", async () => {
    const t = five();
    const done = [todo({ status: "done", closedAt: new Date().toISOString() }), todo({ status: "done", closedAt: "2020-01-01T00:00:00Z" }), todo({ status: "dropped", closedAt: new Date().toISOString() })];
    m.loadTodos.mockResolvedValue(reply(t.all, done));
    render(<Harness />);
    const view = await screen.findByRole("region", { name: "To do view" });
    // The panel has no row of its own above the view: the app adds and switches from its bars.
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    expect(within(view).getByRole("button", { name: "Overdue, 1 to-do" })).toBeInTheDocument();
    expect(within(view).getByRole("button", { name: "Today, 2 to-dos" })).toBeInTheDocument();
    expect(within(view).getByRole("button", { name: "Later, 0 to-dos" })).toBeDisabled();
    // Today's dots, the high-priority contact's first and marked.
    const dots = within(row(/^Today,/)).getAllByRole("button").slice(1);
    expect(dots.map((d) => d.getAttribute("aria-label"))).toEqual(["Send the term sheet", "Book a room"]);
    expect(dots[0].querySelector("[data-high]")).not.toBeNull();
    expect(dots[1].querySelector("[data-high]")).toBeNull();
    // Done in the last 7 days (not the old one, not the dropped one).
    expect(doneThisWeek(done)).toBe(1);
    expect(screen.queryByRole("button", { name: /^Mark done:/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Done (last 30 days)" })).toBeNull();
  });

  it("the switch steps to the list and back", async () => {
    const user = userEvent.setup();
    const t = five();
    m.loadTodos.mockResolvedValue(reply(t.all));
    render(<Harness />);
    await screen.findByRole("region", { name: "To do view" });
    await user.click(screen.getByRole("button", { name: "Switch view" }));
    expect(screen.queryByRole("region", { name: "To do view" })).toBeNull();
    expect(screen.getByRole("button", { name: "Mark done: Book a room" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Switch view" }));
    expect(screen.getByRole("region", { name: "To do view" })).toBeInTheDocument();
  });

  it("a tap on a dot names its to-do under it, and a tap on that opens the card", async () => {
    const user = userEvent.setup();
    const t = five();
    m.loadTodos.mockResolvedValue(reply(t.all));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Send the term sheet" }));
    const name = screen.getByRole("button", { name: "Open: Send the term sheet" });
    expect(name).toHaveTextContent("Send the term sheet · Sarah Lin");
    await user.click(name);
    expect(screen.getByRole("article", { name: "Send the term sheet" })).toBeInTheDocument();
    expect(screen.getByText("2 of 5")).toBeInTheDocument();
  });

  it("a line closes to a bar and opens again, and the choice is kept", async () => {
    const user = userEvent.setup();
    const t = five();
    m.loadTodos.mockResolvedValue(reply(t.all));
    const first = render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Today, 2 to-dos" }));
    expect(screen.queryByRole("button", { name: "Book a room" })).toBeNull();
    expect(row(/^Today,/).querySelector("[data-bar]")).not.toBeNull();
    first.unmount();
    render(<Harness />);
    await screen.findByRole("region", { name: "To do view" });
    expect(screen.queryByRole("button", { name: "Book a room" })).toBeNull();
  });
});

describe("to-dos as cards", () => {
  async function openFirst(open: Todo[], done: Todo[] = []) {
    m.loadTodos.mockResolvedValue(reply(open, done));
    render(<Harness />);
    await screen.findByRole("region", { name: "To do view" });
    // A swipe to the left anywhere on the view opens the very first to-do, whatever line it is on.
    swipe(screen.getByRole("button", { name: /^No date,/ }), [300, 200], [100, 205]);
    return userEvent.setup();
  }

  it("a swipe left anywhere opens the very first to-do: what, who, when and how often it was moved", async () => {
    const t = five();
    await openFirst(t.all);
    const card = screen.getByRole("article", { name: "Chase the NDA" });
    expect(within(card).getByRole("heading", { name: "Chase the NDA" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Alex Chen · Acme" })).toBeInTheDocument();
    expect(card).toHaveTextContent(/Overdue · .+ · moved twice/);
    expect(screen.getByText("1 of 5")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "To do view" })).toBeNull();
  });

  it("swipes step on through every stretch of time and back; a swipe down goes back to the view", async () => {
    const t = five();
    await openFirst(t.all);
    const step = (to: [number, number]) => swipe(screen.getByRole("article"), [200, 200], to);
    step([40, 205]);
    expect(screen.getByRole("article", { name: "Send the term sheet" })).toBeInTheDocument();
    step([40, 205]);
    expect(screen.getByRole("article", { name: "Book a room" })).toHaveTextContent("Due today");
    step([360, 205]);
    expect(screen.getByRole("article", { name: "Send the term sheet" })).toBeInTheDocument();
    step([205, 330]);
    expect(screen.getByRole("region", { name: "To do view" })).toBeInTheDocument();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("Done ticks it, moves straight on to the next card, and offers Undo and what happened (no sheet)", async () => {
    const t = five();
    const user = await openFirst(t.all);
    m.todoAction.mockResolvedValue(written({ ...t.late, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "complete", id: t.late.id });
    expect(screen.getByRole("article", { name: "Send the term sheet" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^Done/);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("1 of 4")).toBeInTheDocument();
    // What happened is one tap away.
    await user.click(screen.getByRole("button", { name: "Add what happened" }));
    expect(screen.getByRole("dialog", { name: "Done: Chase the NDA" })).toBeInTheDocument();
  });

  it("a to-do with no contact is not offered what happened; Undo reopens it and brings its card back", async () => {
    const t = five();
    const user = await openFirst([t.plain, t.week]);
    m.todoAction.mockResolvedValueOnce(written({ ...t.plain, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByRole("button", { name: "Undo" });
    expect(screen.queryByRole("button", { name: "Add what happened" })).toBeNull();
    expect(screen.getByRole("article", { name: "Draft the update" })).toBeInTheDocument();
    m.todoAction.mockResolvedValueOnce(written(t.plain));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(m.todoAction).toHaveBeenLastCalledWith("traxo", { action: "reopen", id: t.plain.id });
    expect(await screen.findByRole("article", { name: "Book a room" })).toBeInTheDocument();
  });

  it("Later moves it to tomorrow or next week in one tap and goes on; Undo moves it back", async () => {
    const t = five();
    const user = await openFirst(t.all);
    const tomorrow = addDays(TODAY, 1);
    m.todoAction.mockResolvedValueOnce(written({ ...t.late, dueDate: tomorrow, movedCount: 3 }));
    await user.click(screen.getByRole("button", { name: "Later" }));
    await user.click(screen.getByRole("button", { name: "Tomorrow" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "edit", id: t.late.id, dueDate: tomorrow });
    expect(screen.getByRole("article", { name: "Send the term sheet" })).toBeInTheDocument();
    expect(await screen.findByText("Moved to tomorrow")).toBeInTheDocument();
    // Still five open; it now sits after today's two.
    expect(screen.getByText("1 of 5")).toBeInTheDocument();
    m.todoAction.mockResolvedValueOnce(written(t.late));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(m.todoAction).toHaveBeenLastCalledWith("traxo", { action: "edit", id: t.late.id, dueDate: t.late.dueDate });
    expect(await screen.findByRole("article", { name: "Chase the NDA" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/^Moved to/)).toBeNull());

    await user.click(screen.getByRole("button", { name: "Later" }));
    m.todoAction.mockResolvedValueOnce(written({ ...t.late, dueDate: addDays(TODAY, 7) }));
    await user.click(screen.getByRole("button", { name: "Next week" }));
    expect(m.todoAction).toHaveBeenLastCalledWith("traxo", { action: "edit", id: t.late.id, dueDate: addDays(TODAY, 7) });
  });

  it("Later takes a picked date", async () => {
    const t = five();
    const user = await openFirst(t.all);
    const day = addDays(TODAY, 20);
    m.todoAction.mockResolvedValueOnce(written({ ...t.late, dueDate: day }));
    await user.click(screen.getByRole("button", { name: "Later" }));
    const box = screen.getByLabelText("Pick a date");
    // An iPhone fills an empty date box with today, and says so, the moment its calendar opens.
    fireEvent.change(box, { target: { value: TODAY } });
    expect(m.todoAction).not.toHaveBeenCalled();
    expect(screen.getByRole("article", { name: "Chase the NDA" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Move to/ })).toBeNull();
    // Browsing the days saves nothing either: only Move to does.
    fireEvent.change(box, { target: { value: addDays(TODAY, 9) } });
    fireEvent.change(box, { target: { value: day } });
    expect(box).toHaveValue(day);
    expect(m.todoAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: `Move to ${formatDay(day)}` }));
    expect(m.todoAction).toHaveBeenCalledTimes(1);
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "edit", id: t.late.id, dueDate: day });
    expect(await screen.findByText(/^Moved to (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d/)).toBeInTheDocument();
  });

  it("a move the server refuses puts the day back and says why", async () => {
    const t = five();
    const user = await openFirst(t.all);
    m.todoAction.mockResolvedValueOnce({ status: 409, body: { error: "It changed." } } as never);
    await user.click(screen.getByRole("button", { name: "Later" }));
    await user.click(screen.getByRole("button", { name: "Tomorrow" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("It changed.");
    // Back in Overdue: stepping back from today's first card finds it.
    swipe(screen.getByRole("article"), [200, 200], [360, 205]);
    expect(screen.getByRole("article", { name: "Chase the NDA" })).toHaveTextContent(/Overdue/);
  });

  it("the last card acted on leaves the view; the contact, Help me do it and Edit are on the card, and Prepare me is not", async () => {
    const t = five();
    const user = await openFirst([t.late]);
    await user.click(screen.getByRole("button", { name: "Alex Chen · Acme" }));
    expect(onOpenContact).toHaveBeenCalledWith({ personId: "p1" });
    expect(screen.queryByRole("button", { name: "Prepare me" })).toBeNull();
    // The briefing Prepare me gave is under the points Help me do it returns for a call or a meeting.
    m.todoHelp.mockResolvedValue({ status: 200, body: { kind: "points", points: ["Ask about the NDA."], phone: null, note: null } } as never);
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(m.todoHelp).toHaveBeenCalledWith("traxo", t.late.id, undefined);
    await user.click(await screen.findByRole("button", { name: "Full briefing" }));
    expect(onPrepare).toHaveBeenCalledWith(t.late);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("heading", { name: "Edit to-do" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("article", { name: "Chase the NDA" })).toBeInTheDocument();
    // Later's choices close again with Cancel.
    await user.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    m.todoAction.mockResolvedValue(written({ ...t.late, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.queryByRole("article")).toBeNull();
  });

  const DRAFT = {
    kind: "message", channel: "email", subject: "NDA", body: "Hi Alex, any news on the NDA?",
    to: { name: "Alex Chen", email: "alex@acme.com", phone: null }, other: null, note: null,
  };
  /** Help me do it on the open card, then Open in Mail (without leaving the page). */
  async function helpAndOpen(user: ReturnType<typeof userEvent.setup>) {
    m.todoHelp.mockResolvedValue({ status: 200, body: DRAFT } as never);
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    const link = await screen.findByRole("link", { name: "Open in Mail" });
    link.addEventListener("click", (e) => e.preventDefault());
    await user.click(link);
  }

  it("Sent, done ticks with the outcome in one write, moves on, and offers Undo with nothing more to ask", async () => {
    const t = five();
    const user = await openFirst(t.all);
    await helpAndOpen(user);
    m.todoAction.mockResolvedValue(written({ ...t.late, status: "done", outcome: "Emailed Alex Chen: NDA" }));
    await user.click(screen.getByRole("button", { name: "Sent, done" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "complete", id: t.late.id, outcome: "Emailed Alex Chen: NDA" });
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add what happened" })).toBeNull();
    // The next card is a fresh one: no draft carried over, and a plain Done.
    expect(screen.queryByRole("article", { name: "Chase the NDA" })).toBeNull();
    expect(screen.queryByText("Hi Alex, any news on the NDA?")).toBeNull();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeInTheDocument();
  });

  it("an already-done to-do on Sent, done shows the notice and keeps the card usable", async () => {
    const t = five();
    const user = await openFirst(t.all);
    await helpAndOpen(user);
    m.todoAction.mockResolvedValue({ status: 404, body: { error: "That to-do is no longer there." } } as never);
    m.loadTodos.mockResolvedValue(reply(t.all.slice(1)));
    await user.click(screen.getByRole("button", { name: "Sent, done" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That to-do is no longer there.");
    expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Later" })).toBeEnabled();
  });

  it("a help request that fails shows why on the card, and the card still works", async () => {
    const t = five();
    const user = await openFirst(t.all);
    m.todoHelp.mockResolvedValue({ status: 502, body: { error: "Could not help with this to-do. Try again." } } as never);
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not help with this to-do. Try again.");
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
  });

  it("stepping to another card and back drops the draft", async () => {
    const t = five();
    const user = await openFirst(t.all);
    await helpAndOpen(user);
    const card = () => document.querySelector("[data-full-bleed]") as HTMLElement;
    swipe(card(), [300, 300], [100, 305]);
    expect(screen.queryByText("Hi Alex, any news on the NDA?")).toBeNull();
    swipe(card(), [100, 300], [300, 305]);
    expect(screen.getByRole("article", { name: "Chase the NDA" })).toBeInTheDocument();
    expect(screen.queryByText("Hi Alex, any news on the NDA?")).toBeNull();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("a swipe left in the space under the view opens the first to-do too, and a picked dot opens that one", async () => {
    const t = five();
    m.loadTodos.mockResolvedValue(reply(t.all));
    const { container } = render(<Harness />);
    await screen.findByRole("region", { name: "To do view" });
    const area = container.querySelector("[data-swipe-area]") as HTMLElement;
    swipe(area, [300, 600], [100, 605]);
    expect(screen.getByRole("article", { name: "Chase the NDA" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to To do" }));
    fireEvent.click(screen.getByRole("button", { name: "Draft the update" }));
    swipe(container.querySelector("[data-swipe-area]") as HTMLElement, [300, 600], [100, 605]);
    expect(screen.getByRole("article", { name: "Draft the update" })).toBeInTheDocument();
  });

  it("a swipe right on the first card goes back to the view", async () => {
    const t = five();
    await openFirst(t.all);
    swipe(screen.getByRole("article"), [200, 200], [360, 205]);
    expect(screen.getByRole("region", { name: "To do view" })).toBeInTheDocument();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("the card is a layer over the whole screen: its run along the top, Undo above its buttons, and Ask on it", async () => {
    const t = five();
    const onAsk = vi.fn();
    m.loadTodos.mockResolvedValue(reply(t.all));
    function WithAsk() {
      const [state, setState] = useState<TodosState>(EMPTY_TODOS);
      return <TodoPanel estate={ESTATE} state={state} onState={setState} onUnauthorized={() => {}} onOpenContact={onOpenContact} onPrepare={onPrepare} onAsk={onAsk} />;
    }
    const { container } = render(<WithAsk />);
    await screen.findByRole("region", { name: "To do view" });
    swipe(screen.getByRole("button", { name: /^Today,/ }), [300, 200], [100, 205]);
    const user = userEvent.setup();
    // Overdue holds one to-do: one segment. Stepping on to Today's two: two segments.
    const layer = container.querySelector("[data-full-bleed]") as HTMLElement;
    expect(layer.className).toContain("fixed inset-0");
    expect(container.querySelectorAll("[data-run] > span")).toHaveLength(1);
    swipe(screen.getByRole("article"), [200, 200], [40, 205]);
    expect(container.querySelectorAll("[data-run] > span")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    expect(onAsk).toHaveBeenCalledTimes(1);
    // Undo sits on the card, not fixed over the page.
    m.todoAction.mockResolvedValue(written({ ...t.high, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    const bar = (await screen.findByRole("button", { name: "Undo" })).parentElement as HTMLElement;
    expect(bar.className).not.toContain("fixed");
    expect(container.querySelector("[data-full-bleed]")).toContainElement(bar);
    // Above Done and Later, where the thumb finds it.
    expect(bar.compareDocumentPosition(screen.getByRole("button", { name: "Done" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a left swipe anywhere on the page opens the first to-do, but not one that starts on what stands over the page", async () => {
    const t = five();
    m.loadTodos.mockResolvedValue(reply(t.all));
    render(
      <>
        <main data-testid="page">
          <Harness />
        </main>
        <nav data-testid="bar" />
      </>,
    );
    await screen.findByRole("region", { name: "To do view" });
    swipe(screen.getByTestId("bar"), [300, 700], [100, 705]);
    expect(screen.queryByRole("article")).toBeNull();
    // The page's own padding, outside the view and its panel.
    swipe(screen.getByTestId("page"), [300, 700], [100, 705]);
    expect(screen.getByRole("article", { name: "Chase the NDA" })).toBeInTheDocument();
  });

  it("the cross goes back to the view", async () => {
    const t = five();
    const user = await openFirst(t.all);
    await user.click(screen.getByRole("button", { name: "Back to To do" }));
    expect(screen.getByRole("region", { name: "To do view" })).toBeInTheDocument();
  });
});

describe("the To do view on the desktop layout", () => {
  type Focus = { bucket: null; ids: string[]; nonce: number };
  function Desk({ focus }: { focus?: Focus }) {
    const [state, setState] = useState<TodosState>(EMPTY_TODOS);
    return (
      <>
        <input aria-label="Elsewhere" />
        <TodoPanel estate={ESTATE} state={state} onState={setState} onUnauthorized={() => {}} onOpenContact={onOpenContact} onPrepare={onPrepare} inline personId="me" focus={focus} />
      </>
    );
  }
  async function show(open: Todo[]) {
    m.loadTodos.mockResolvedValue(reply(open));
    const view = render(<Desk />);
    await screen.findByRole("region", { name: "To do view" });
    return { ...view, user: userEvent.setup() };
  }
  const dots = () => screen.getByRole("region", { name: "To do view" });
  const dot = (title: string) => within(dots()).getByRole("button", { name: title });
  const shown = (title: string) => expect(screen.getByRole("region", { name: title })).toBeInTheDocument();
  const theCard = () => document.querySelector("[data-todo-card]") as HTMLElement;

  it("starts on the dots; a click puts the card under them, and the same dot closes it", async () => {
    const t = five();
    const { user, container } = await show(t.all);
    expect(screen.queryByRole("article")).toBeNull();
    await user.click(dot("Send the term sheet"));
    shown("Send the term sheet");
    const card = container.querySelector("[data-todo-card]") as HTMLElement;
    expect(dots().compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector("[data-full-bleed]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask Monsoon" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    expect(dot("Send the term sheet")).toHaveAttribute("aria-pressed", "true");
    await user.click(dot("Send the term sheet"));
    expect(screen.queryByRole("article")).toBeNull();
    expect(dots()).toBeInTheDocument();
  });

  it("Make it Rain stands under the dots, and under the card and its Undo bar while one is open", async () => {
    const t = five();
    const { user } = await show(t.all);
    const rain = () => screen.getByRole("button", { name: "Make it Rain" });
    const follows = (el: Element) => expect(el.compareDocumentPosition(rain()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const column = dots().closest("[data-swipe-area]")!.parentElement;
    follows(dots());
    expect(rain().parentElement).toBe(column);
    expect(rain()).toHaveClass("min-h-[44px]");
    await user.click(dot("Send the term sheet"));
    expect(theCard()).not.toContainElement(rain());
    follows(theCard());
    expect(rain().parentElement).toBe(column);
    m.todoAction.mockResolvedValue(written({ ...t.high, status: "done" }));
    await user.click(within(theCard()).getByRole("button", { name: "Done" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(theCard()).toContainElement(undo);
    follows(undo);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(theCard()).toBeNull();
    follows(dots());
    expect(screen.getAllByRole("button", { name: "Make it Rain" })).toHaveLength(1);
  });

  it("the Undo bar stands under the Make it Rain button, never over it, and is brought into view", async () => {
    const t = five();
    const { user } = await show(t.all);
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    m.todoAction.mockResolvedValue(written({ ...t.high, status: "done" }));
    await user.click(dot("Send the term sheet"));
    await user.click(within(theCard()).getByRole("button", { name: "Done" }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    const bar = (await screen.findByRole("button", { name: "Undo" })).closest('[role="status"]')!;
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    expect(bar).not.toHaveClass("fixed");
    expect(screen.getByRole("button", { name: "Make it Rain" }).compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("Back from Make it Rain gives its button the focus, without scrolling", async () => {
    const { user } = await show(five().all);
    await user.click(screen.getByRole("button", { name: "Make it Rain" }));
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Make it Rain" })).toHaveFocus();
    expect(focus.mock.calls.at(-1)).toEqual([{ preventScroll: true }]);
    focus.mockRestore();
  });

  it("Make it Rain opened from an open card takes the place of both, and Back shows the dots", async () => {
    const t = five();
    const { user } = await show(t.all);
    await user.click(dot("Send the term sheet"));
    await user.click(screen.getByRole("button", { name: "Make it Rain" }));
    expect(await screen.findByRole("heading", { level: 2, name: "Make it Rain" })).toBeInTheDocument();
    expect(theCard()).toBeNull();
    // The card's keys are gone with it.
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(dots()).toBeInTheDocument();
    expect(theCard()).toBeNull();
  });

  it("steps with the buttons and the arrow keys, stops at the first, and Escape closes", async () => {
    const t = five();
    const { user } = await show(t.all);
    await user.click(dot("Chase the NDA"));
    // There is none before the first: the card stays.
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    shown("Chase the NDA");
    await user.click(screen.getByRole("button", { name: "Next to-do" }));
    shown("Send the term sheet");
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    shown("Book a room");
    expect(screen.getByRole("article").className).not.toContain("animate");
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    shown("Send the term sheet");
    expect(dots().className).not.toContain("animate");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("article")).toBeNull();
    expect(dots()).toBeInTheDocument();
    expect(dots().className).not.toContain("animate");
  });

  it("leaves the keys alone when they are typed in a box or come with a modifier", async () => {
    const t = five();
    const { user, container } = await show(t.all);
    await user.click(dot("Chase the NDA"));
    const others = ["textarea", "select"].map((tag) => container.appendChild(document.createElement(tag)));
    const editable = container.appendChild(document.createElement("div"));
    editable.setAttribute("contenteditable", "true");
    for (const box of [screen.getByRole("textbox", { name: "Elsewhere" }), ...others, editable]) {
      fireEvent.keyDown(box, { key: "ArrowRight" });
      fireEvent.keyDown(box, { key: "Escape" });
      shown("Chase the NDA");
    }
    for (const held of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      fireEvent.keyDown(document.body, { key: "ArrowRight", ...held });
      shown("Chase the NDA");
    }
    await user.click(screen.getByRole("button", { name: "Later" }));
    fireEvent.keyDown(screen.getByLabelText("Pick a date"), { key: "Escape" });
    shown("Chase the NDA");
  });

  it("leaves the keys alone while the what-happened sheet is open", async () => {
    const t = five();
    const { user } = await show(t.all);
    await user.click(dot("Chase the NDA"));
    m.todoAction.mockResolvedValue(written({ ...t.late, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await user.click(await screen.findByRole("button", { name: "Add what happened" }));
    expect(screen.getByRole("dialog", { name: "Done: Chase the NDA" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    shown("Send the term sheet");
  });

  it("Done ticks the card's to-do and shows the next one, with one Undo bar", async () => {
    const t = five();
    const { user } = await show(t.all);
    await user.click(dot("Chase the NDA"));
    m.todoAction.mockResolvedValue(written({ ...t.late, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "complete", id: t.late.id });
    shown("Send the term sheet");
    expect(dots()).toBeInTheDocument();
    expect(await screen.findAllByRole("button", { name: "Undo" })).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the Undo bar stands inside the open card, and there is only one", async () => {
    const t = five();
    const { user } = await show(t.all);
    await user.click(dot("Chase the NDA"));
    m.todoAction.mockResolvedValue(written({ ...t.late, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(theCard()).toContainElement(undo);
    expect(theCard()).toContainElement(screen.getByRole("button", { name: "Add what happened" }));
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    // With the card closed the bar moves to its place over the page.
    await user.click(screen.getByRole("button", { name: "Back to To do" }));
    expect(theCard()).toBeNull();
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
  });

  it("a card that opens or changes is scrolled into view", async () => {
    const t = five();
    const scrolled: [Element, unknown][] = [];
    Element.prototype.scrollIntoView = function (this: Element, how?: unknown) {
      scrolled.push([this, how]);
    };
    try {
      const { user } = await show(t.all);
      await user.click(dot("Chase the NDA"));
      expect(scrolled).toEqual([[theCard(), { block: "nearest" }]]);
      await user.click(screen.getByRole("button", { name: "Next to-do" }));
      expect(scrolled).toHaveLength(2);
      expect(scrolled[1]).toEqual([theCard(), { block: "nearest" }]);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("focus that was inside the card follows it to the next one", async () => {
    const t = five();
    const { user } = await show(t.all);
    await user.click(dot("Chase the NDA"));
    // Opened from a dot: focus stays on the dot.
    expect(dot("Chase the NDA")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Next to-do" }));
    expect(screen.getByRole("region", { name: "Send the term sheet" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Previous to-do" }));
    expect(screen.getByRole("region", { name: "Chase the NDA" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowRight" });
    expect(screen.getByRole("region", { name: "Send the term sheet" })).toHaveFocus();
    m.todoAction.mockResolvedValue(written({ ...t.week, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("region", { name: "Book a room" })).toHaveFocus();
  });

  it("Done on the only open to-do closes the card and shows the empty words", async () => {
    const t = five();
    const { user } = await show([t.plain]);
    await user.click(dot("Book a room"));
    m.todoAction.mockResolvedValue(written({ ...t.plain, status: "done" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByText("Nothing to do yet. Add your first to-do.")).toBeInTheDocument();
    expect(await screen.findAllByRole("button", { name: "Undo" })).toHaveLength(1);
    expect(theCard()).toBeNull();
  });

  it("a failed write is said once, on the open card", async () => {
    const t = five();
    const { user, container } = await show(t.all);
    await user.click(dot("Chase the NDA"));
    m.todoAction.mockResolvedValue({ status: 409, body: { error: "It changed." } } as never);
    await user.click(screen.getByRole("button", { name: "Later" }));
    await user.click(screen.getByRole("button", { name: "Tomorrow" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("It changed.");
    expect(container.querySelector("[data-todo-card]")).toContainElement(alert);
  });

  it("a new focus from Ask switches to the list with the rows highlighted, once", async () => {
    const t = five();
    m.loadTodos.mockResolvedValue(reply(t.all));
    const view = render(<Desk />);
    await screen.findByRole("region", { name: "To do view" });
    const user = userEvent.setup();
    await user.click(dot("Chase the NDA"));
    view.rerender(<Desk focus={{ bucket: null, ids: [t.week.id], nonce: 1 }} />);
    expect(screen.queryByRole("region", { name: "To do view" })).toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
    const marked = view.container.querySelector('[data-highlight="true"]') as HTMLElement;
    expect(marked).toHaveTextContent("Draft the update");
  });

  it("scrolls to the highlighted row, not to the dots' line, when Ask points at a to-do", async () => {
    const t = five();
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      m.loadTodos.mockResolvedValue(reply(t.all));
      const view = render(<Desk />);
      await screen.findByRole("region", { name: "To do view" });
      view.rerender(<Desk focus={{ bucket: "week" as never, ids: [t.week.id], nonce: 1 }} />);
      await waitFor(() => expect(scrolled).toHaveLength(1));
      expect(scrolled[0]).toHaveAttribute("data-highlight", "true");
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("Edit opens the form and saving returns to the dots", async () => {
    const t = five();
    const { user } = await show(t.all);
    await user.click(dot("Book a room"));
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("heading", { name: "Edit to-do" })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    m.todoAction.mockResolvedValue(written({ ...t.plain, title: "Book the big room" }));
    const what = screen.getByDisplayValue("Book a room");
    await user.clear(what);
    await user.type(what, "Book the big room");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("region", { name: "To do view" })).toBeInTheDocument();
    shown("Book the big room");
  });
});
