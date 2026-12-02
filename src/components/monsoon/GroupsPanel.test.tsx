// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import GroupsPanel from "./GroupsPanel";

vi.mock("./api", () => ({
  fetchGroups: vi.fn(),
  setGroupSwitch: vi.fn(),
  dismissMoveUp: vi.fn(),
  proposeChange: vi.fn(),
  actOnCrm: vi.fn(),
}));
const m = vi.mocked(api);

const ESTATE = { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", available: true, todos: true, roles: [] };
const SWITCHES = {
  relationship: { contacts: true, nudges: true, ask: true, email_log: true },
  intel: { contacts: false, nudges: false, ask: false, email_log: true },
  audience: { contacts: false, nudges: false, ask: false, email_log: true },
};
const MOVE = { memberId: "m1", name: "Jo Park", company: "Acme", group: "intel", reason: "two_way_email", emails: 4, lastAt: "2026-11-20T09:00:00Z" };
const reply = (over: object = {}) =>
  ({
    status: 200,
    body: { ready: true, counts: { relationship: 12, intel: 3, audience: 40 }, switches: SWITCHES, moveUps: [MOVE], moveUpTotal: 1, ...over },
  }) as never;

let onBack: ReturnType<typeof vi.fn>;
let onUnauthorized: ReturnType<typeof vi.fn>;
const open = () => render(<GroupsPanel estate={ESTATE} onBack={onBack} onUnauthorized={onUnauthorized} />);

beforeEach(() => {
  onBack = vi.fn();
  onUnauthorized = vi.fn();
  m.fetchGroups.mockResolvedValue(reply());
  m.setGroupSwitch.mockResolvedValue({ status: 200, body: { ok: true } } as never);
  m.dismissMoveUp.mockResolvedValue({ status: 200, body: { status: "ok" } } as never);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("GroupsPanel", () => {
  it("renders counts and switches from the API", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "Groups — Traxo" })).toBeInTheDocument();
    expect(screen.getByText("Relationships")).toBeInTheDocument();
    expect(screen.getByText("12")).toBeInTheDocument();
    expect(screen.getByText("40")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Relationships: Contacts" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Intel: Nudges" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Audience: Email log" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Audience: Ask answers" })).toBeInTheDocument();
  });

  it("toggling a switch posts it", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("switch", { name: "Intel: Contacts" }));
    expect(m.setGroupSwitch).toHaveBeenCalledWith("traxo", "intel", "contacts", true);
    await waitFor(() => expect(screen.getByRole("switch", { name: "Intel: Contacts" })).toBeChecked());
  });

  it("relationship off shows the warning", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("switch", { name: "Relationships: Nudges" }));
    expect(await screen.findByText("This hides your relationships from Nudges.")).toBeInTheDocument();
  });

  it("email log off for intel shows the flag warning", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("switch", { name: "Intel: Email log" }));
    expect(await screen.findByText("Move-up flags for intel stop while its emails are not logged.")).toBeInTheDocument();
  });

  it("a failed save puts the switch back", async () => {
    const user = userEvent.setup();
    m.setGroupSwitch.mockResolvedValue({ status: 500, body: { error: "x" } } as never);
    open();
    await user.click(await screen.findByRole("switch", { name: "Intel: Contacts" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Intel: Contacts" })).not.toBeChecked());
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save");
  });

  it("shows the move up section", async () => {
    open();
    expect(await screen.findByText(/Move up\?\s+1 contacts in intel or audience are engaging with you/)).toBeInTheDocument();
    expect(screen.getByText("Jo Park")).toBeInTheDocument();
    expect(screen.getByText(/4 emails, last/)).toBeInTheDocument();
  });

  it("Make relationship proposes set_group", async () => {
    const user = userEvent.setup();
    const signed = { proposal: { kind: "set_group" }, signature: "sig", text: "t" };
    m.proposeChange.mockResolvedValue({ status: 200, body: { ok: true, signed } } as never);
    m.actOnCrm.mockResolvedValue({ status: 200, body: { status: "ok", message: "Done" } } as never);
    m.fetchGroups.mockResolvedValueOnce(reply()).mockResolvedValue(reply({ moveUps: [], moveUpTotal: 0 }));
    open();
    await user.click(await screen.findByRole("button", { name: "Make relationship" }));
    expect(m.proposeChange).toHaveBeenCalledWith({ estate: "traxo", kind: "set_group", target: { memberId: "m1" }, group: "relationship" });
    await waitFor(() => expect(m.actOnCrm).toHaveBeenCalledWith(expect.objectContaining({ estate: "traxo", signature: "sig" })));
    await waitFor(() => expect(screen.queryByText("Jo Park")).not.toBeInTheDocument());
  });

  it("Not now dismisses", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    expect(m.dismissMoveUp).toHaveBeenCalledWith("traxo", "m1");
    await waitFor(() => expect(screen.queryByText("Jo Park")).not.toBeInTheDocument());
  });

  it("not ready shows the upgrade line", async () => {
    m.fetchGroups.mockResolvedValue(reply({ ready: false, moveUps: [], moveUpTotal: 0 }));
    open();
    expect(await screen.findByText("This CRM needs an upgrade before groups can be used.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("Back calls onBack and a 401 calls onUnauthorized", async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalled();
    cleanup();
    m.fetchGroups.mockResolvedValue({ status: 401, body: { error: "x" } } as never);
    open();
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
  });
});
