// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import type { Help, Todo } from "./api";
import TodoCard from "./TodoCard";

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
