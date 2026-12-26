// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TodoForm from "./TodoForm";
import * as api from "./api";

vi.mock("./api", () => ({ todoAction: vi.fn(), searchContacts: vi.fn(), todoHelp: vi.fn() }));
const m = vi.mocked(api);

const ESTATE = { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", available: true, todos: true, roles: [] } as never;
const person = (id: string, name: string, company: string | null = null) => ({
  kind: "person", personId: id, orgId: null, name, title: null, company, email: null,
  member: { memberId: `m-${id}`, memberKind: "person", role: "lp_prospect", stage: "met" }, memberOf: "self", work: null,
});
const found = (...contacts: unknown[]) => ({ status: 200, body: { contacts, total: contacts.length } }) as never;
const saved = { status: 200, body: { todo: { id: "t1", title: "x", dueDate: null, contact: null } } } as never;

function view() {
  const onDone = vi.fn();
  render(<TodoForm estate={ESTATE} onDone={onDone} />);
  return { onDone };
}
const what = () => screen.getByLabelText("What");

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("TodoForm: a contact named in the to-do", () => {
  it("fills in Who by itself when the text names one contact, and saves the to-do under them", async () => {
    const user = userEvent.setup();
    m.searchContacts.mockImplementation(async (_estate, q) => (q === "Sarah" ? found(person("p1", "Sarah Lin", "Harbour Capital")) : found()));
    m.todoAction.mockResolvedValue(saved);
    const { onDone } = view();
    await user.type(what(), "Please call Sarah about the deck");
    expect(await screen.findByText("Sarah Lin")).toBeInTheDocument();
    expect(screen.getByText("Who (from the to-do)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(m.todoAction).toHaveBeenCalledWith("traxo", expect.objectContaining({ action: "add", target: { personId: "p1" } }));
  });

  it("ignores a contact whose name only contains the word", async () => {
    const user = userEvent.setup();
    m.searchContacts.mockResolvedValue(found(person("p2", "Sarahjane Poole")));
    view();
    await user.type(what(), "Please call Sarah about the deck");
    await waitFor(() => expect(m.searchContacts).toHaveBeenCalledWith("traxo", "Sarah"));
    expect(screen.queryByText("Sarahjane Poole")).toBeNull();
    expect(screen.getByLabelText("Who (optional)")).toBeInTheDocument();
  });

  it("offers the choices when more than one contact fits, and links none by itself", async () => {
    const user = userEvent.setup();
    m.searchContacts.mockResolvedValue(found(person("p1", "Sarah Lin"), person("p3", "Sarah Chen")));
    m.todoAction.mockResolvedValue(saved);
    view();
    await user.type(what(), "Please call Sarah about the deck");
    expect(await screen.findByText("In the to-do")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Sarah Chen/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.todoAction).toHaveBeenCalledWith("traxo", expect.objectContaining({ target: { personId: "p3" } })));
  });

  it("once the contact is removed, it is not filled in again", async () => {
    const user = userEvent.setup();
    m.searchContacts.mockResolvedValue(found(person("p1", "Sarah Lin")));
    m.todoAction.mockResolvedValue(saved);
    view();
    await user.type(what(), "Please call Sarah");
    await user.click(await screen.findByRole("button", { name: "Remove Sarah Lin" }));
    await user.type(what(), " about the deck");
    await new Promise((r) => setTimeout(r, 900));
    expect(screen.queryByText("Sarah Lin")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.todoAction).toHaveBeenCalled());
    expect(m.todoAction.mock.calls[0][1]).not.toHaveProperty("target");
  });

  it("takes the contact away again when the name is deleted from the text", async () => {
    const user = userEvent.setup();
    m.searchContacts.mockResolvedValue(found(person("p1", "Sarah Lin")));
    view();
    await user.type(what(), "Please call Sarah");
    expect(await screen.findByText("Sarah Lin")).toBeInTheDocument();
    await user.clear(what());
    await user.type(what(), "Please call the bank");
    await waitFor(() => expect(screen.queryByText("Sarah Lin")).toBeNull());
  });

  it("does not look anything up when the form was opened for a contact", async () => {
    const user = userEvent.setup();
    render(<TodoForm estate={ESTATE} contact={{ target: { personId: "p9" }, name: "Mei Tanaka" }} onDone={vi.fn()} />);
    await user.type(what(), "Please call Sarah");
    await new Promise((r) => setTimeout(r, 900));
    expect(m.searchContacts).not.toHaveBeenCalled();
    expect(screen.getByText("Mei Tanaka")).toBeInTheDocument();
  });
});

describe("TodoForm: Help me do it on an open to-do", () => {
  const CONTACT = {
    memberId: "m1", memberKind: "person" as const, name: "Anna Lee", company: "Acme", personId: "p1", orgId: "o1",
    aboutPersonId: null, aboutName: null, stage: "met", stageLabel: "Met", priority: null, lastAction: null,
  };
  const OPEN = { id: "t1", title: "Send Anna the Q1 deck", dueDate: null, firstDueDate: null, movedCount: 0, status: "open" as const, outcome: null, closedAt: null, owner: null, mine: true, due: "undated" as const, contact: CONTACT };
  const DRAFT = {
    kind: "message", channel: "email", subject: "Q1 deck", body: "Hi Anna, here is the Q1 deck.",
    to: { name: "Anna Lee", email: "anna@acme.com", phone: null }, other: null, note: null,
  };
  function edit(over: Record<string, unknown> = {}) {
    const props = { onDone: vi.fn(), onPrepare: vi.fn(), ...over };
    render(<TodoForm estate={ESTATE} initial={OPEN} {...props} />);
    return props;
  }

  it("a new to-do has no Help button; an open one has it beside Prepare me", () => {
    view();
    expect(screen.queryByRole("button", { name: "Help me do it" })).not.toBeInTheDocument();
    cleanup();
    edit();
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Prepare me" })).toBeInTheDocument();
  });

  it("a to-do that is done has no Help button", () => {
    render(<TodoForm estate={ESTATE} initial={{ ...OPEN, status: "done" }} onDone={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Help me do it" })).not.toBeInTheDocument();
  });

  it("shows the draft, and after Open in Mail offers Sent, done, which ticks with the outcome", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue({ status: 200, body: DRAFT } as never);
    const done = { ...OPEN, status: "done" as const, outcome: "Emailed Anna Lee: Q1 deck" };
    m.todoAction.mockResolvedValue({ status: 200, body: { status: "ok", todo: done } } as never);
    const { onDone } = edit();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(m.todoHelp).toHaveBeenCalledWith("traxo", "t1", undefined);
    expect(await screen.findByText("Hi Anna, here is the Q1 deck.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Help me do it" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sent, done" })).not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Open in Mail" });
    link.addEventListener("click", (e) => e.preventDefault());
    await user.click(link);
    expect(m.todoAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Sent, done" }));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "complete", id: "t1", outcome: "Emailed Anna Lee: Q1 deck" });
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(done));
  });

  it("with a screen that ticks, Sent, done hands it the to-do and the outcome and writes nothing itself", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue({ status: 200, body: DRAFT } as never);
    const onSentDone = vi.fn();
    const { onDone } = edit({ onSentDone });
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    const link = await screen.findByRole("link", { name: "Open in Mail" });
    link.addEventListener("click", (e) => e.preventDefault());
    await user.click(link);
    await user.click(screen.getByRole("button", { name: "Sent, done" }));
    expect(onSentDone).toHaveBeenCalledWith(OPEN, "Emailed Anna Lee: Q1 deck");
    expect(m.todoAction).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("a help request that fails says why in the form and brings the button back", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue({ status: 502, body: { error: "Could not help with this to-do. Try again." } } as never);
    edit();
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not help with this to-do. Try again.");
    expect(screen.getByRole("button", { name: "Help me do it" })).toBeEnabled();
  });

  it("Sent, done on a to-do that is gone says so and tells the list", async () => {
    const user = userEvent.setup();
    m.todoHelp.mockResolvedValue({ status: 200, body: DRAFT } as never);
    m.todoAction.mockResolvedValue({ status: 404, body: { error: "That to-do is no longer there." } } as never);
    const onGone = vi.fn();
    const { onDone } = edit({ onGone });
    await user.click(screen.getByRole("button", { name: "Help me do it" }));
    const link = await screen.findByRole("link", { name: "Open in Mail" });
    link.addEventListener("click", (e) => e.preventDefault());
    await user.click(link);
    await user.click(screen.getByRole("button", { name: "Sent, done" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That to-do is no longer there.");
    expect(onGone).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });
});
