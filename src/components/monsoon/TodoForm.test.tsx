// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TodoForm from "./TodoForm";
import * as api from "./api";

vi.mock("./api", () => ({ todoAction: vi.fn(), searchContacts: vi.fn() }));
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
