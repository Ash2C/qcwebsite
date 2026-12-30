// @vitest-environment jsdom
import { reportClaudeStatus } from "./claudeStatus";
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MonsoonApp from "./MonsoonApp";
import * as api from "./api";
import { downsizeImage } from "./image";

vi.mock("./api", () => ({
  loadBoard: vi.fn(),
  signIn: vi.fn(),
  loadEstates: vi.fn(),
  readCards: vi.fn(),
  saveCard: vi.fn(),
  refineCard: vi.fn(),
  askCrm: vi.fn(),
  actOnCrm: vi.fn(),
  searchContacts: vi.fn(),
  loadProfile: vi.fn(),
  proposeChange: vi.fn(),
  researchContact: vi.fn(),
  loadClaudeKey: vi.fn(),
  saveClaudeKey: vi.fn(),
  testClaudeKey: vi.fn(),
  loadUserPage: vi.fn(),
  saveUserPage: vi.fn(),
  addUserNote: vi.fn(),
  loadGranolaKey: vi.fn(),
  saveGranolaKey: vi.fn(),
  testGranolaKey: vi.fn(),
  disconnectGranolaKey: vi.fn(),
  loadSignInOptions: vi.fn(),
  loadRequests: vi.fn(),
  actOnRequest: vi.fn(),
  mapImportColumns: vi.fn(),
  checkImportRows: vi.fn(),
  saveImportRows: vi.fn(),
  finishImport: vi.fn(),
  loadImports: vi.fn(),
  loadImportContacts: vi.fn(),
  loadTodos: vi.fn(),
  todoAction: vi.fn(),
}));
vi.mock("./image", () => ({
  downsizeImage: vi.fn(),
}));
// These suites cover the Ask button and window as on a computer; voice on phones is in MonsoonApp.voice.test.tsx.
vi.mock("./askDevice", async (actual) => ({ ...(await actual<typeof import("./askDevice")>()), useIsPhone: () => false }));


const m = vi.mocked(api);

/** Contacts opens on the Monsoon view; this goes to the list with its search box open, where these tests work. Nothing to do on a profile. */
async function toList(user: { click(el: Element): Promise<void> }) {
  const chip = screen.queryByRole("button", { name: "Monsoon view" });
  if (chip?.getAttribute("aria-pressed") === "true") await user.click(chip);
  // On the phone layout the search box is opened from the Search button beside Ask.
  const search = screen.queryByRole("button", { name: "Search contacts" });
  if (chip && search && !(search as HTMLButtonElement).disabled && !screen.queryByRole("textbox", { name: "Search contacts" })) await user.click(search);
}

// The phone layout as it was before the desktop work (2026-11-29). These snapshots must never be
// updated to make a change pass: a difference here means the phone layout changed.
const ESTATES = {
  estates: [
    { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", available: true, todos: true, roles: [{ key: "lp_prospect", label: "LP prospect" }] },
    { key: "zeroone", label: "Zero One", defaultRole: "investor", available: true, todos: true, roles: [{ key: "investor", label: "investor" }] },
  ],
  person: { id: "p1", name: "Dana Lee" },
  customer: { name: "Acme" },
};

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  localStorage.setItem("monsoon.code", "acme");
  vi.resetAllMocks();
  m.loadBoard.mockResolvedValue({ status: 200, body: { board: [] } } as never);
  vi.mocked(downsizeImage).mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  m.loadEstates.mockResolvedValue({ status: 200, body: ESTATES } as never);
  m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [] } } as never);
  m.searchContacts.mockResolvedValue({ status: 200, body: { results: [] } } as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function ready() {
  // The phone opens on To do; these tests start from the capture screen, behind Add in the bottom bar.
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" }) ?? screen.queryByRole("navigation", { name: "Main" })).not.toBeNull());
  if (!screen.queryByRole("button", { name: "Save" })) {
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Add" }));
    const item = screen.queryByRole("menuitem", { name: "New contact" });
    if (item) fireEvent.click(item);
  }
  await screen.findByRole("button", { name: "Save" });
  // The background To do read has settled, so nothing changes under the snapshot.
  await waitFor(() => expect(m.loadTodos).toHaveBeenCalled());
  await act(async () => {});
}

describe("the phone layout is unchanged", () => {
  it("capture screen", async () => {
    const { container } = render(<MonsoonApp />);
    await ready();
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("to do tab", async () => {
    const user = userEvent.setup();
    const { container } = render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "To do" }));
    await screen.findByText(/Nothing to do yet/);
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("contacts tab", async () => {
    const user = userEvent.setup();
    const { container } = render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await user.click(screen.getByRole("button", { name: "Monsoon view" }));
    await screen.findByRole("button", { name: "High priority" });
    await waitFor(() => expect(m.searchContacts).toHaveBeenCalled());
    await act(async () => {});
    expect(container.innerHTML).toMatchSnapshot();
  });

  it("ask window open", async () => {
    const user = userEvent.setup();
    const { container } = render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await screen.findByText("Try asking");
    expect(container.innerHTML).toMatchSnapshot();
  });
});

describe("Make it Rain on the phone", () => {
  const row = (title: string) => ({
    id: title, title, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null,
  });
  const page = () => screen.queryByRole("heading", { level: 2, name: "Make it Rain" });
  beforeEach(() => {
    m.loadTodos.mockImplementation((async (key: string) => ({ status: 200, body: { ready: true, open: [row(`One of ${key}`)], done: [] } })) as never);
  });
  async function openIt(user: ReturnType<typeof userEvent.setup>) {
    render(<MonsoonApp />);
    await user.click(await screen.findByRole("button", { name: "Make it Rain" }));
    await screen.findByText("One of traxo");
  }

  it("opens under the dots, hides the view switch, and To do in the bar leads back", async () => {
    const user = userEvent.setup();
    await openIt(user);
    expect(page()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "To do" }));
    expect(page()).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "To do view" })).toBeInTheDocument();
  });

  it("another CRM closes it", async () => {
    const user = userEvent.setup();
    await openIt(user);
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(page()).not.toBeInTheDocument();
    expect(screen.queryByText("One of traxo")).not.toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Make it Rain" }));
    expect(await screen.findByText("One of zeroone")).toBeInTheDocument();
  });
});
