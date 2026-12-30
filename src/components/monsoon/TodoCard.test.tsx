// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import type { Help, Todo } from "./api";
import TodoCard from "./TodoCard";
import { addDays, localToday } from "./todoDates";

vi.mock("./api", () => ({ todoHelp: vi.fn() }));
const m = vi.mocked(api);

const CONTACT = {
  memberId: "m1", memberKind: "person" as const, name: "Anna Lee", company: "Acme", personId: "p1", orgId: "o1",
  aboutPersonId: null, aboutName: null, stage: "meeting_held", stageLabel: "Meeting held", priority: null, lastAction: null,
};
const TODO: Todo = { id: "t1", title: "Send Anna the Q1 deck", dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: CONTACT };
const MESSAGE: Help = {
  kind: "message", channel: "email", subject: "Q1 deck", body: "Hi Anna, here is the Q1 deck.",
  to: { name: "Anna Lee", email: "anna@acme.com", phone: null }, other: null, note: null,
};
const ok = (help: Help) => ({ status: 200, body: help }) as never;

function show(over: Partial<React.ComponentProps<typeof TodoCard>> = {}) {
  const props = {
    todo: TODO, index: 0, total: 3, run: { index: 0, count: 3 }, from: null,
    onDone: vi.fn(), onLater: vi.fn(), onNext: vi.fn(), onPrev: vi.fn(), onBack: vi.fn(), onEdit: vi.fn(), onPrepare: vi.fn(),
    help: { estateKey: "traxo", onProblem: vi.fn(), onUnauthorized: vi.fn() },
    ...over,
  };
  render(<TodoCard {...props} />);
  return props;
}
/** Opens the drafted email without leaving the page. */
async function openInMail(user: ReturnType<typeof userEvent.setup>) {
  const link = await screen.findByRole("link", { name: "Open in Mail" });
  link.addEventListener("click", (e) => e.preventDefault());
  await user.click(link);
}

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("TodoCard: Help me do it", () => {
  it("has Help me do it and no Prepare me, with or without a contact", () => {
    show({ todo: { ...TODO, contact: null } });
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare me" })).not.toBeInTheDocument();
    cleanup();
    show();
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prepare me" })).not.toBeInTheDocument();
  });

  it("without the help setup the card has no Help button", () => {
    show({ help: undefined });
    expect(screen.queryByRole("button", { name: "Help me do it" })).not.toBeInTheDocument();
  });

  it("asks for this to-do, says it is working, then shows the draft in place of the button", async () => {
    const user = userEvent.setup();
    let release: (v: never) => void = () => {};
    m.todoHelp.mockReturnValue(new Promise((r) => (release = r as never)));
    show();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(m.todoHelp).toHaveBeenCalledWith("traxo", "t1", undefined);
    expect(screen.getByRole("status")).toHaveTextContent("Working on it…");
    expect(screen.queryByRole("button", { name: "Help me do it" })).not.toBeInTheDocument();
    await act(async () => release(ok(MESSAGE)));
    expect(screen.getByText("Email to Anna Lee")).toBeInTheDocument();
    expect(screen.getByText("Hi Anna, here is the Q1 deck.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Help me do it" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();
  });

  it("before anything is opened, Done is a plain Done", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue(ok(MESSAGE));
    const p = show();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    await screen.findByRole("link", { name: "Open in Mail" });
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(p.onDone).toHaveBeenCalledWith(undefined);
  });

  it("after Open in Mail, Done reads Sent, done and carries the outcome", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue(ok(MESSAGE));
    const p = show();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    await openInMail(user);
    expect(screen.queryByRole("button", { name: "Done" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sent, done" }));
    expect(p.onDone).toHaveBeenCalledWith("Emailed Anna Lee: Q1 deck");
  });

  it("opening the message does not tick the to-do", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue(ok(MESSAGE));
    const p = show();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    await openInMail(user);
    expect(p.onDone).not.toHaveBeenCalled();
  });

  it("nothing it can do shows the reason and leaves the card as it was", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue(ok({ kind: "none", reason: "Only you can sign this." }));
    const p = show();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(await screen.findByText("Only you can sign this.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(p.onDone).toHaveBeenCalledWith(undefined);
  });

  it("points offer Full briefing, which is what Prepare me did; without a contact there is none", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue(ok({ kind: "points", points: ["Ask about the Q1 deck."], phone: null, note: null }));
    const p = show();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    await user.click(await screen.findByRole("button", { name: "Full briefing" }));
    expect(p.onPrepare).toHaveBeenCalled();
    cleanup();
    show({ todo: { ...TODO, contact: null } });
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(await screen.findByText("Ask about the Q1 deck.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Full briefing" })).not.toBeInTheDocument();
  });

  it("a failure is handed to the card's notices and the button comes back", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue({ status: 502, body: { error: "Could not help with this to-do. Try again." } } as never);
    const p = show();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(await screen.findByRole("button", { name: "Help me do it" })).toBeInTheDocument();
    expect(p.help?.onProblem).toHaveBeenLastCalledWith("Could not help with this to-do. Try again.");
    expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
  });

  it("waits, like Done and Later, while Ask is busy", () => {
    show({ disabled: true });
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeDisabled();
  });
});

describe("TodoCard: the phone's classes", () => {
  it("keep their order", () => {
    show();
    expect(screen.getByRole("article", { name: TODO.title }).className).toBe("flex flex-1 flex-col gap-6 pt-6 ");
  });
});

describe("TodoCard: inline, the desktop form", () => {
  it("sits in the page: no full-screen layer, no run bar", () => {
    show({ inline: true });
    expect(document.querySelector("[data-full-bleed]")).toBeNull();
    expect(document.querySelector("[data-run]")).toBeNull();
    const root = document.querySelector("[data-todo-card]");
    expect(root?.tagName).toBe("SECTION");
    expect(root).not.toHaveClass("fixed");
    expect(screen.getByRole("heading", { name: TODO.title })).toHaveClass("text-[22px]");
  });

  it("Previous and Next step, and stop at the ends", async () => {
    const user = userEvent.setup();
    const first = show({ inline: true, index: 0, total: 3 });
    expect(screen.getByRole("button", { name: "Previous to-do" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next to-do" }));
    expect(first.onNext).toHaveBeenCalledTimes(1);
    cleanup();
    const last = show({ inline: true, index: 2, total: 3 });
    expect(screen.getByRole("button", { name: "Next to-do" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Previous to-do" }));
    expect(last.onPrev).toHaveBeenCalledTimes(1);
  });

  it("puts the Undo bar last, under Edit, so Done does not move when it appears", () => {
    const props = { todo: TODO, index: 0, total: 3, run: { index: 0, count: 3 }, from: null, inline: true, onDone: vi.fn(), onLater: vi.fn(), onNext: vi.fn(), onPrev: vi.fn(), onBack: vi.fn(), onEdit: vi.fn() };
    const { rerender, container } = render(<TodoCard {...props} />);
    const before = () => {
      const all = [...container.querySelectorAll("*")];
      return all.indexOf(screen.getByRole("button", { name: "Done" }));
    };
    const at = before();
    rerender(<TodoCard {...props} undo={<button type="button">Undo</button>} />);
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(screen.getByRole("button", { name: "Edit" }).compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(before()).toBe(at);
  });

  it("scrolls into view again when the Undo bar arrives", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      const props = { todo: TODO, index: 0, total: 3, run: { index: 0, count: 3 }, from: null, inline: true, onDone: vi.fn(), onLater: vi.fn(), onNext: vi.fn(), onPrev: vi.fn(), onBack: vi.fn(), onEdit: vi.fn() };
      const { rerender } = render(<TodoCard {...props} />);
      expect(scroll).toHaveBeenCalledTimes(1);
      rerender(<TodoCard {...props} undo={<span>Undo</span>} />);
      expect(scroll).toHaveBeenCalledTimes(2);
      expect(scroll).toHaveBeenLastCalledWith({ block: "nearest" });
      // Still there, or gone again: no further scroll.
      rerender(<TodoCard {...props} undo={<span>Undo</span>} />);
      rerender(<TodoCard {...props} />);
      expect(scroll).toHaveBeenCalledTimes(2);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("has no Ask button, though Ask is offered to it", () => {
    show({ inline: true, onAsk: vi.fn() });
    expect(screen.queryByRole("button", { name: "Ask Monsoon" })).not.toBeInTheDocument();
  });

  it("Done, Later, Help me do it, Edit and the cross call what they call on the phone", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue(ok(MESSAGE));
    const p = show({ inline: true });
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(p.onDone).toHaveBeenCalledWith(undefined);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(p.onEdit).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Back to To do" }));
    expect(p.onBack).toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Later" }));
    await user.click(screen.getByRole("button", { name: "Tomorrow" }));
    expect(p.onLater).toHaveBeenCalledWith(addDays(localToday(), 1), "tomorrow");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(m.todoHelp).toHaveBeenCalledWith("traxo", "t1", undefined);
  });
});
