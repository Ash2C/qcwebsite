// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TodoPanel, { EMPTY_TODOS, type TodosState } from "./TodoPanel";
import * as api from "./api";
import type { Todo } from "./api";
import { addDays, localToday } from "./todoDates";
import { resetRain } from "./rain/useRain";

vi.mock("./api", () => ({
  loadTodos: vi.fn(), todoAction: vi.fn(), searchContacts: vi.fn(),
  rainPlan: vi.fn(), rainDirect: vi.fn(), rainWork: vi.fn(), researchContact: vi.fn(), loadClaudeKey: vi.fn(),
}));
vi.mock("./rain/rainStore", () => ({ loadRain: async () => null, keepRain: async () => {} }));
const m = vi.mocked(api);

const ESTATE = { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", available: true, todos: true, roles: [{ key: "lp_prospect", label: "LP prospect" }] };
const TODAY = localToday();
const TOMORROW = addDays(TODAY, 1);

let n = 0;
function todo(over: Partial<Todo> = {}): Todo {
  n += 1;
  return {
    id: `t${n}`, title: `Task ${n}`, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null,
    closedAt: null, owner: null, mine: true, due: "undated", contact: null, ...over,
  };
}
const CONTACT = {
  memberId: "m1", memberKind: "person" as const, name: "Alex Chen", company: "Acme", personId: "p1", orgId: "o1",
  aboutPersonId: null, aboutName: null, stage: "meeting_held", stageLabel: "Meeting held", priority: null,
  lastAction: { kind: "call", at: new Date(new Date().getFullYear(), 10, 19, 12, 0).toISOString() },
};

const list = (open: Todo[]) => ({ status: 200, body: { ready: true, open, done: [] } }) as never;
const written = (t: Todo, status: "ok" | "already" = "ok") => ({ status: 200, body: { status, todo: t } }) as never;

function Harness({ estate = ESTATE, onUnauthorized = () => {}, onOpenContact = () => {}, onPrepare = () => {} }: {
  estate?: typeof ESTATE; onUnauthorized?: () => void; onOpenContact?: (t: unknown) => void; onPrepare?: (t: Todo) => void;
}) {
  const [state, setState] = useState<TodosState>(EMPTY_TODOS);
  // The list, not the dots. The app's own bars hold Add; here a plain button stands in for it.
  return (
    <>
      <button type="button" onClick={() => setState((s) => ({ ...s, estate: estate.key, form: { kind: "add" } }))}>
        Add
      </button>
      <TodoPanel estate={estate} state={{ ...state, view: "list" }} onState={setState} onUnauthorized={onUnauthorized} onOpenContact={onOpenContact} onPrepare={onPrepare} />
    </>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});
afterEach(cleanup);

const headings = () => screen.queryAllByRole("heading", { level: 3 }).map((h) => h.textContent);

describe("TodoPanel list", () => {
  it("shows a heading only for a group that has rows, in order", async () => {
    m.loadTodos.mockResolvedValue(
      list([
        todo({ title: "Later one", dueDate: addDays(TODAY, 30) }),
        todo({ title: "Late one", dueDate: addDays(TODAY, -2) }),
        todo({ title: "Whenever" }),
        todo({ title: "Now one", dueDate: TODAY }),
      ]),
    );
    render(<Harness />);
    await screen.findByText("Now one");
    expect(headings()).toEqual(["Overdue", "Today", "Later", "No date"]);
    expect(m.loadTodos).toHaveBeenCalledWith("traxo");
  });

  it("shows the empty line when there is nothing", async () => {
    m.loadTodos.mockResolvedValue(list([]));
    render(<Harness />);
    expect(await screen.findByText("Nothing to do yet. Add your first to-do.")).toBeInTheDocument();
  });

  it("shows only the not-ready line when the reply says ready: false", async () => {
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: false } } as never);
    render(<Harness />);
    expect(await screen.findByText("To do is being set up for this CRM.")).toBeInTheDocument();
  });

  it("shows the not-ready line without asking when the estate has no to-dos", async () => {
    render(<Harness estate={{ ...ESTATE, todos: false }} />);
    expect(await screen.findByText("To do is being set up for this CRM.")).toBeInTheDocument();
    expect(m.loadTodos).not.toHaveBeenCalled();
  });

  it("goes back to sign-in on a 401", async () => {
    m.loadTodos.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    const onUnauthorized = vi.fn();
    render(<Harness onUnauthorized={onUnauthorized} />);
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
  });

  it("says so when the list cannot be loaded, and Retry asks again", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValueOnce({ status: 0, body: null } as never);
    render(<Harness />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load to-dos. Check signal.");
    m.loadTodos.mockResolvedValue(list([todo({ title: "Back again" })]));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Back again")).toBeInTheDocument();
  });

  it("a row shows the contact line, a date, the moved hint from 2, and opens the contact from the name", async () => {
    const user = userEvent.setup();
    const onOpenContact = vi.fn();
    m.loadTodos.mockResolvedValue(
      list([
        todo({ title: "Send deck", dueDate: addDays(TODAY, -3), movedCount: 3, contact: CONTACT }),
        todo({ title: "Once moved", dueDate: TODAY, movedCount: 1 }),
      ]),
    );
    render(<Harness onOpenContact={onOpenContact} />);
    await screen.findByText("Send deck");
    expect(screen.getByText("Acme · Meeting held · last: call 19 Nov")).toBeInTheDocument();
    expect(screen.getByText("moved 3 times")).toBeInTheDocument();
    expect(screen.queryByText(/moved 1/)).not.toBeInTheDocument();
    expect(screen.getAllByText("(no contact)")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Alex Chen" }));
    expect(onOpenContact).toHaveBeenCalledWith({ personId: "p1" });
  });
});

describe("TodoPanel add", () => {
  it("adds with a date and files the row under the right heading", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.todoAction.mockResolvedValue(written(todo({ title: "Call Sarah", dueDate: TOMORROW })));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "Call Sarah");
    await user.click(screen.getByRole("button", { name: "Tomorrow" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "add", title: "Call Sarah", dueDate: TOMORROW });
    expect(await screen.findByText("Call Sarah")).toBeInTheDocument();
    expect(headings()).toEqual(["This week"]);
    expect(m.loadTodos).toHaveBeenCalledTimes(1);
  });

  it("offers the five date choices and sends null for No date", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.todoAction.mockResolvedValue(written(todo({ title: "Sort files" })));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    const when = screen.getByRole("group", { name: "When" });
    expect(within(when).getAllByRole("button").map((b) => b.textContent)).toEqual(["Today", "Tomorrow", "Next week", "Pick a date", "No date"]);
    await user.type(screen.getByLabelText("What"), "Sort files");
    await user.click(screen.getByRole("button", { name: "No date" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "add", title: "Sort files", dueDate: null });
    expect(await screen.findByText("Sort files")).toBeInTheDocument();
    expect(headings()).toEqual(["No date"]);
  });

  it("Next week is today plus seven and Pick a date takes a typed day", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.todoAction.mockResolvedValue(written(todo({ title: "x", dueDate: addDays(TODAY, 7) })));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "x");
    await user.click(screen.getByRole("button", { name: "Next week" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenLastCalledWith("traxo", { action: "add", title: "x", dueDate: addDays(TODAY, 7) });
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "y");
    await user.click(screen.getByRole("button", { name: "Pick a date" }));
    await user.type(screen.getByLabelText("Date"), "2027-02-03");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenLastCalledWith("traxo", { action: "add", title: "y", dueDate: "2027-02-03" });
  });

  it("will not save an empty title", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await user.type(screen.getByLabelText("What"), "   ");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("picks a person as a personId target and a company as a memberId target, and the chip can be removed", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.searchContacts.mockResolvedValue({
      status: 200,
      body: {
        contacts: [
          { kind: "person", personId: "p9", orgId: "o9", name: "Sarah Lin", title: null, company: "Beta", email: null, member: { memberId: "m9", memberKind: "person", role: "lp_prospect", stage: "lead" }, memberOf: "self", work: null },
          { kind: "company", personId: null, orgId: "o8", name: "Gamma Capital", title: null, company: null, email: null, member: { memberId: "m8", memberKind: "company", role: "lp_prospect", stage: "lead" }, memberOf: "self", work: null },
        ],
      },
    } as never);
    m.todoAction.mockResolvedValue(written(todo({ title: "Call" })));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "Call");
    await user.type(screen.getByLabelText("Who (optional)"), "sa");
    await user.click(await screen.findByRole("button", { name: /Sarah Lin/ }));
    expect(m.searchContacts).toHaveBeenCalledWith("traxo", "sa");
    expect(screen.getByRole("button", { name: "Remove Sarah Lin" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenLastCalledWith("traxo", expect.objectContaining({ action: "add", target: { personId: "p9" } }));

    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "Pitch");
    await user.type(screen.getByLabelText("Who (optional)"), "ga");
    await user.click(await screen.findByRole("button", { name: /Gamma Capital/ }));
    await user.click(screen.getByRole("button", { name: "Remove Gamma Capital" }));
    expect(screen.queryByRole("button", { name: "Remove Gamma Capital" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Who (optional)"), "ga");
    await user.click(await screen.findByRole("button", { name: /Gamma Capital/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenLastCalledWith("traxo", expect.objectContaining({ target: { memberId: "m8" } }));
  });

  it("leaves out search hits that are on file but not on the pipeline", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.searchContacts.mockResolvedValue({
      status: 200,
      body: {
        contacts: [
          { kind: "person", personId: "p7", orgId: null, name: "Sam Off", title: null, company: null, email: null, member: null, memberOf: null, work: null },
          { kind: "company", personId: null, orgId: "o7", name: "Samba Partners", title: null, company: null, email: null, member: null, memberOf: null, work: null },
          { kind: "person", personId: "p6", orgId: "o6", name: "Sami On", title: null, company: "Delta", email: null, member: { memberId: "m6", memberKind: "company", role: "lp_prospect", stage: "lead" }, memberOf: "company", work: null },
        ],
      },
    } as never);
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("Who (optional)"), "sa");
    expect(await screen.findByRole("button", { name: /Sami On/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Sam Off/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Samba Partners/ })).not.toBeInTheDocument();
  });

  it("a contact that is not on the pipeline shows the server's words and does not reload the list", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.searchContacts.mockResolvedValue({
      status: 200,
      body: { contacts: [{ kind: "person", personId: "p6", orgId: "o6", name: "Sami On", title: null, company: "Delta", email: null, member: { memberId: "m6", memberKind: "company", role: "lp_prospect", stage: "lead" }, memberOf: "company", work: null }] },
    } as never);
    m.todoAction.mockResolvedValue({ status: 400, body: { error: "That contact is not on this pipeline yet." } } as never);
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "Call Sami");
    await user.type(screen.getByLabelText("Who (optional)"), "sa");
    await user.click(await screen.findByRole("button", { name: /Sami On/ }));
    const loads = m.loadTodos.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That contact is not on this pipeline yet.");
    expect(m.loadTodos.mock.calls.length).toBe(loads);
  });

  it("a failed add shows the reply's words inline and keeps the form", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.todoAction.mockResolvedValue({ status: 400, body: { error: "Title is too long" } } as never);
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "Call Sarah");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Title is too long");
    expect(screen.getByLabelText("What")).toHaveValue("Call Sarah");
  });

  it("says Check signal when the write gets no reply, and 502 shows the server line", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    m.todoAction.mockResolvedValueOnce({ status: 0, body: null } as never);
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "A");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save. Check signal.");
    m.todoAction.mockResolvedValueOnce({ status: 502, body: { error: "Could not reach the Traxo CRM" } } as never);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the Traxo CRM"));
  });

  it("goes back to sign-in on a 401 from a write", async () => {
    const user = userEvent.setup();
    const onUnauthorized = vi.fn();
    m.loadTodos.mockResolvedValue(list([]));
    m.todoAction.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    render(<Harness onUnauthorized={onUnauthorized} />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.type(screen.getByLabelText("What"), "A");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
  });

  it("Cancel closes the form without writing", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([]));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: "Add" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(m.todoAction).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("What")).not.toBeInTheDocument();
  });
});

describe("TodoPanel edit", () => {
  it("changing the date posts only the date and moves the row to its new group", async () => {
    const user = userEvent.setup();
    const t = todo({ id: "e1", title: "Send deck", dueDate: addDays(TODAY, -2) });
    m.loadTodos.mockResolvedValue(list([t]));
    m.todoAction.mockResolvedValue(written({ ...t, dueDate: TOMORROW, movedCount: 1 }));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: /^Send deck/ }));
    expect(screen.getByLabelText("What")).toHaveValue("Send deck");
    await user.click(screen.getByRole("button", { name: "Tomorrow" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "edit", id: "e1", dueDate: TOMORROW });
    await screen.findByRole("heading", { level: 3, name: "This week" });
    expect(headings()).toEqual(["This week"]);
  });

  it("Save with nothing changed closes without writing", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([todo({ title: "Same", dueDate: TODAY })]));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: /^Same/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).not.toHaveBeenCalled();
    expect(await screen.findByText("Same")).toBeInTheDocument();
  });

  it("Drop posts drop and removes the row", async () => {
    const user = userEvent.setup();
    const t = todo({ id: "d1", title: "Old idea", dueDate: TODAY });
    m.loadTodos.mockResolvedValue(list([t, todo({ title: "Keep me", dueDate: TODAY })]));
    m.todoAction.mockResolvedValue(written({ ...t, status: "dropped" }));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: /^Old idea/ }));
    await user.click(screen.getByRole("button", { name: "Drop" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "drop", id: "d1" });
    await waitFor(() => expect(screen.queryByText("Old idea")).not.toBeInTheDocument());
    expect(screen.getByText("Keep me")).toBeInTheDocument();
  });

  it("after a Drop an Undo bar shows for 6 seconds, above the Ask button, and Undo posts reopen and puts the row back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const t = todo({ id: "d2", title: "Old idea", dueDate: TODAY, contact: CONTACT });
      m.loadTodos.mockResolvedValue(list([t]));
      m.todoAction.mockResolvedValueOnce(written({ ...t, status: "dropped" })).mockResolvedValueOnce(written(t));
      render(<Harness />);
      await user.click(await screen.findByRole("button", { name: /^Old idea/ }));
      await user.click(screen.getByRole("button", { name: "Drop" }));
      const bar = await screen.findByText("Dropped: Old idea");
      // Clear of the floating Ask button, which sits in the bottom 1rem plus its 60px.
      expect(bar.closest("[role=status]")).toHaveClass("bottom-[calc(6rem+env(safe-area-inset-bottom))]");
      expect(screen.queryByRole("button", { name: "Mark done: Old idea" })).not.toBeInTheDocument();
      await act(async () => void vi.advanceTimersByTime(5000));
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(m.todoAction).toHaveBeenLastCalledWith("traxo", { action: "reopen", id: "d2" });
      expect(await screen.findByRole("button", { name: "Mark done: Old idea" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the Drop Undo goes after 6 seconds, and does not follow to another estate", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const a = todo({ id: "d3", title: "First", dueDate: TODAY });
      const b = todo({ id: "d4", title: "Second", dueDate: TODAY });
      m.loadTodos.mockResolvedValue(list([a, b]));
      m.todoAction.mockResolvedValueOnce(written({ ...a, status: "dropped" }));
      const view = render(<Harness />);
      await user.click(await screen.findByRole("button", { name: /^First/ }));
      await user.click(screen.getByRole("button", { name: "Drop" }));
      await screen.findByText("Dropped: First");
      await act(async () => void vi.advanceTimersByTime(6500));
      expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();

      m.todoAction.mockResolvedValueOnce(written({ ...b, status: "dropped" }));
      await user.click(screen.getByRole("button", { name: /^Second/ }));
      await user.click(screen.getByRole("button", { name: "Drop" }));
      await screen.findByText("Dropped: Second");
      m.loadTodos.mockResolvedValue(list([todo({ id: "z9", title: "Zero One task" })]));
      view.rerender(<Harness estate={{ ...ESTATE, key: "zeroone", label: "Zero One" }} />);
      await screen.findByText("Zero One task");
      expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed edit shows the error and leaves the row as it was", async () => {
    const user = userEvent.setup();
    const t = todo({ id: "f1", title: "Stays", dueDate: TODAY });
    m.loadTodos.mockResolvedValue(list([t]));
    m.todoAction.mockResolvedValue({ status: 400, body: { error: "That date is not valid" } } as never);
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: /^Stays/ }));
    await user.click(screen.getByRole("button", { name: "Tomorrow" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That date is not valid");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(headings()).toEqual(["Today"]);
  });

  it("a 404 says the to-do is gone and reloads the list", async () => {
    const user = userEvent.setup();
    const t = todo({ id: "g1", title: "Vanished", dueDate: TODAY });
    m.loadTodos.mockResolvedValueOnce(list([t]));
    m.todoAction.mockResolvedValue({ status: 404, body: { error: "gone" } } as never);
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: /^Vanished/ }));
    m.loadTodos.mockResolvedValue(list([todo({ title: "Fresh row" })]));
    await user.click(screen.getByRole("button", { name: "Drop" }));
    expect(await screen.findByText("That to-do is no longer there.")).toBeInTheDocument();
    expect(await screen.findByText("Fresh row")).toBeInTheDocument();
    expect(screen.queryByText("Vanished")).not.toBeInTheDocument();
  });

  it("Prepare me is absent without a contact and calls onPrepare with one", async () => {
    const user = userEvent.setup();
    const onPrepare = vi.fn();
    const withContact = todo({ title: "Send deck", dueDate: TODAY, contact: CONTACT });
    m.loadTodos.mockResolvedValue(list([withContact, todo({ title: "Solo job", dueDate: TODAY })]));
    render(<Harness onPrepare={onPrepare} />);
    await user.click(await screen.findByRole("button", { name: /^Solo job/ }));
    expect(screen.queryByRole("button", { name: "Prepare me" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: /^Send deck/ }));
    await user.click(screen.getByRole("button", { name: "Prepare me" }));
    expect(onPrepare).toHaveBeenCalledWith(withContact);
  });

  it("removing the contact sends target null", async () => {
    const user = userEvent.setup();
    const t = todo({ id: "c1", title: "With contact", dueDate: TODAY, contact: CONTACT });
    m.loadTodos.mockResolvedValue(list([t]));
    m.todoAction.mockResolvedValue(written({ ...t, contact: null }));
    render(<Harness />);
    await user.click(await screen.findByRole("button", { name: /^With contact/ }));
    await user.click(screen.getByRole("button", { name: "Remove Alex Chen" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "edit", id: "c1", target: null });
  });
});

describe("TodoPanel estate", () => {
  it("reloads when the estate changes and does not show the old estate's rows", async () => {
    m.loadTodos.mockResolvedValueOnce(list([todo({ title: "Traxo task" })]));
    const { rerender } = render(<Harness />);
    await screen.findByText("Traxo task");
    m.loadTodos.mockResolvedValue(list([todo({ title: "Zero One task" })]));
    rerender(<Harness estate={{ ...ESTATE, key: "zeroone", label: "Zero One" }} />);
    expect(await screen.findByText("Zero One task")).toBeInTheDocument();
    expect(screen.queryByText("Traxo task")).not.toBeInTheDocument();
    expect(m.loadTodos).toHaveBeenLastCalledWith("zeroone");
  });

  describe("a reply that arrives after the estate was switched", () => {
    const ZERO = { ...ESTATE, key: "zeroone", label: "Zero One" };

    async function switchWhilePending(user: ReturnType<typeof userEvent.setup>, trigger: () => Promise<void>) {
      let release: (v: never) => void = () => {};
      m.todoAction.mockReturnValue(new Promise((r) => (release = r as never)));
      const view = render(<Harness />);
      await trigger();
      m.loadTodos.mockResolvedValue(list([todo({ id: "z1", title: "Zero One task", contact: CONTACT })]));
      view.rerender(<Harness estate={ZERO} />);
      await screen.findByText("Zero One task");
      void user;
      return release;
    }
    const settle = () => act(async () => {});

    // The reply is released while the new estate's own list is still on its way.
    async function releaseBeforeLoad(trigger: () => Promise<void>, reply: never) {
      let release: (v: never) => void = () => {};
      m.todoAction.mockReturnValue(new Promise((r) => (release = r as never)));
      const view = render(<Harness />);
      await trigger();
      let loaded: (v: never) => void = () => {};
      m.loadTodos.mockReturnValue(new Promise((r) => (loaded = r as never)));
      view.rerender(<Harness estate={ZERO} />);
      await act(async () => release(reply));
      await settle();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      await act(async () => loaded(list([todo({ id: "z1", title: "Zero One task" })])));
      expect(await screen.findByText("Zero One task")).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Done/ })).not.toBeInTheDocument();
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
    }

    it("a saved tick that lands while the new list is loading opens no sheet and no Undo bar", async () => {
      const user = userEvent.setup();
      const t = todo({ id: "b1", title: "Send deck", contact: CONTACT });
      m.loadTodos.mockResolvedValueOnce(list([t]));
      await releaseBeforeLoad(async () => {
        await user.click(await screen.findByRole("button", { name: "Mark done: Send deck" }));
      }, written({ ...t, status: "done" }));
    });

    it("a saved tick without a contact shows no Undo bar in the new estate", async () => {
      const user = userEvent.setup();
      const t = todo({ id: "b4", title: "Water plants" });
      m.loadTodos.mockResolvedValueOnce(list([t]));
      await releaseBeforeLoad(async () => {
        await user.click(await screen.findByRole("button", { name: "Mark done: Water plants" }));
      }, written({ ...t, status: "done" }));
    });

    it("a failed tick that lands while the new list is loading shows no error", async () => {
      const user = userEvent.setup();
      const t = todo({ id: "b2", title: "Send deck", contact: CONTACT });
      m.loadTodos.mockResolvedValueOnce(list([t]));
      await releaseBeforeLoad(async () => {
        await user.click(await screen.findByRole("button", { name: "Mark done: Send deck" }));
      }, { status: 409, body: { error: "It changed." } } as never);
    });

    it("a reopen that lands while the new list is loading adds nothing", async () => {
      const user = userEvent.setup();
      const d = todo({ id: "b3", title: "Old thing", status: "done", closedAt: new Date().toISOString() });
      m.loadTodos.mockResolvedValueOnce({ status: 200, body: { ready: true, open: [], done: [d] } } as never);
      await releaseBeforeLoad(async () => {
        await user.click(await screen.findByRole("button", { name: /^Done/ }));
        await user.click(screen.getByRole("button", { name: "Reopen: Old thing" }));
      }, written({ ...d, status: "open", closedAt: null }));
    });

    it("a saved tick does not open a sheet or change the new estate's list", async () => {
      const user = userEvent.setup();
      const t = todo({ id: "a1", title: "Send deck", contact: CONTACT });
      m.loadTodos.mockResolvedValueOnce(list([t]));
      const release = await switchWhilePending(user, async () => {
        await user.click(await screen.findByRole("button", { name: "Mark done: Send deck" }));
      });
      await act(async () => release(written({ ...t, status: "done" })));
      await settle();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByText("Zero One task")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Done/ })).not.toBeInTheDocument();
      expect(screen.queryByText("Send deck")).not.toBeInTheDocument();
    });

    it("a failed tick shows no error and puts no row back in the new estate", async () => {
      const user = userEvent.setup();
      const t = todo({ id: "a2", title: "Send deck", contact: CONTACT });
      m.loadTodos.mockResolvedValueOnce(list([t]));
      const release = await switchWhilePending(user, async () => {
        await user.click(await screen.findByRole("button", { name: "Mark done: Send deck" }));
      });
      await act(async () => release({ status: 409, body: { error: "It changed." } } as never));
      await settle();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.queryByText("Send deck")).not.toBeInTheDocument();
      expect(screen.getByText("Zero One task")).toBeInTheDocument();
    });

    it("a reopen does not add the old estate's to-do to the new list", async () => {
      const user = userEvent.setup();
      const d = todo({ id: "a3", title: "Old thing", status: "done", closedAt: new Date().toISOString() });
      m.loadTodos.mockResolvedValueOnce({ status: 200, body: { ready: true, open: [], done: [d] } } as never);
      const release = await switchWhilePending(user, async () => {
        await user.click(await screen.findByRole("button", { name: /^Done/ }));
        await user.click(screen.getByRole("button", { name: "Reopen: Old thing" }));
      });
      await act(async () => release(written({ ...d, status: "open", closedAt: null })));
      await settle();
      expect(screen.queryByText("Old thing")).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByText("Zero One task")).toBeInTheDocument();
    });
  });
});

describe("focus from Ask", () => {
  function Focused({ focus }: { focus?: { bucket: "overdue" | "today" | "week" | "later" | "undated" | null; ids: string[]; nonce: number } }) {
    const [state, setState] = useState<TodosState>(EMPTY_TODOS);
    return <TodoPanel estate={ESTATE} state={{ ...state, view: "list" }} onState={setState} onUnauthorized={() => {}} onOpenContact={() => {}} onPrepare={() => {}} focus={focus} />;
  }
  const li = (title: string) => screen.getByText(title).closest("li") as HTMLElement;

  it("focus highlights the given rows only", async () => {
    const a = todo({ title: "Send deck" });
    const b = todo({ title: "Sort files" });
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [a, b], done: [] } } as never);
    render(<Focused focus={{ bucket: null, ids: [a.id], nonce: 1 }} />);
    await screen.findByText("Send deck");
    expect(li("Send deck")).toHaveAttribute("data-highlight", "true");
    expect(li("Sort files")).not.toHaveAttribute("data-highlight");
  });

  it("a new nonce scrolls the first highlighted row into view", async () => {
    const scrolled: Element[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      const a = todo({ title: "Send deck" });
      const b = todo({ title: "Sort files" });
      m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [a, b], done: [] } } as never);
      const { rerender } = render(<Focused focus={{ bucket: null, ids: [b.id], nonce: 1 }} />);
      await screen.findByText("Sort files");
      await waitFor(() => expect(scrolled).toContain(li("Sort files")));
      scrolled.length = 0;
      rerender(<Focused focus={{ bucket: null, ids: [a.id], nonce: 2 }} />);
      await waitFor(() => expect(scrolled).toContain(li("Send deck")));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("without focus nothing is highlighted", async () => {
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [todo({ title: "Send deck" })], done: [] } } as never);
    render(<Focused />);
    await screen.findByText("Send deck");
    expect(document.querySelector("[data-highlight]")).toBeNull();
  });
});

describe("Make it Rain", () => {
  const OTHER = { ...ESTATE, key: "zeroone", label: "Zero One" };
  let shown: TodosState;
  function Rain({ estate = ESTATE, personId = "me", start = EMPTY_TODOS }: { estate?: typeof ESTATE; personId?: string | null; start?: TodosState }) {
    const [state, setState] = useState<TodosState>(start);
    shown = state;
    return (
      <TodoPanel estate={estate} personId={personId} state={state} onState={setState}
        onUnauthorized={() => {}} onOpenContact={() => {}} onPrepare={() => {}} />
    );
  }
  const entry = { name: "Make it Rain" };
  beforeEach(resetRain);

  it.each([undefined, "list" as const])("is offered with an open To Do of one's own (view %s), and goes back to where the user was", async (view) => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue(list([todo({ title: "Chase Joe" })]));
    render(<Rain start={{ ...EMPTY_TODOS, estate: "traxo", view }} />);
    await user.click(await screen.findByRole("button", entry));
    expect(await screen.findByRole("heading", { level: 2, name: "Make it Rain" })).toBeInTheDocument();
    expect(await screen.findByText("Chase Joe")).toBeInTheDocument();
    expect(m.loadTodos).toHaveBeenCalledTimes(2); // read again on opening
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("heading", { level: 2, name: "Make it Rain" })).not.toBeInTheDocument();
    expect(shown.view).toBe(view);
    expect(screen.getByRole("button", entry)).toBeInTheDocument();
  });

  it("is not offered without one, nor before the person is known", async () => {
    m.loadTodos.mockResolvedValue(list([todo({ title: "Theirs", mine: false })]));
    const start: TodosState = { ...EMPTY_TODOS, estate: "traxo", view: "list" };
    render(<Rain start={start} />);
    await screen.findByText("Theirs");
    expect(screen.queryByRole("button", entry)).not.toBeInTheDocument();
    cleanup();
    m.loadTodos.mockResolvedValue(list([todo({ title: "Mine" })]));
    render(<Rain personId={null} start={start} />);
    await screen.findByText("Mine");
    expect(screen.queryByRole("button", entry)).not.toBeInTheDocument();
  });

  it("the CRM changing under it shows nothing of the first, also in the render before the list is reset", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValueOnce(list([todo({ title: "Traxo one" })])).mockResolvedValueOnce(list([todo({ title: "Traxo one" })]));
    const view = render(<Rain />);
    await user.click(await screen.findByRole("button", entry));
    await screen.findByText("Traxo one");
    m.loadTodos.mockReturnValue(new Promise(() => {}) as never);
    view.rerender(<Rain estate={OTHER} />);
    expect(shown.estate).toBe("traxo"); // the old list, under the new key
    expect(screen.queryByText("Traxo one")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 2, name: "Make it Rain" })).not.toBeInTheDocument();
  });

  it("opened again in a tab come back to, it reads the list once", async () => {
    m.loadTodos.mockResolvedValue(list([todo({ title: "Mine" })]));
    render(<Rain start={{ ...EMPTY_TODOS, estate: "traxo", ready: true, rain: true }} />);
    expect(await screen.findByText("Mine")).toBeInTheDocument();
    expect(m.loadTodos).toHaveBeenCalledTimes(1);
  });
});
