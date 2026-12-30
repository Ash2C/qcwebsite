// @vitest-environment jsdom
import { reportClaudeStatus } from "./claudeStatus";
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MonsoonApp from "./MonsoonApp";
import * as api from "./api";
import * as rainStore from "./rain/rainStore";
import { fakeMatchMedia } from "./testing/matchMedia";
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
  actOnCrmBatch: vi.fn(),
  searchContacts: vi.fn(),
  loadExplore: vi.fn(),
  loadProfile: vi.fn(),
  proposeChange: vi.fn(),
  researchContact: vi.fn(),
  loadClaudeKey: vi.fn(),
  saveClaudeKey: vi.fn(),
  testClaudeKey: vi.fn(),
  loadUserPage: vi.fn(),
  fetchGroups: vi.fn(),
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

/** Contacts and To do open on their Monsoon view; this goes to the list (on the phone with its search box open), where these tests work. Nothing to do on a profile. */
async function toList(user: { click(el: Element): Promise<void> }) {
  const chip = screen.queryByRole("button", { name: "Monsoon view" });
  if (chip?.getAttribute("aria-pressed") === "true") await user.click(chip);
  // On the phone layout the search box is opened from the Search button beside Ask.
  const search = screen.queryByRole("button", { name: "Search contacts" });
  if (chip && search && !(search as HTMLButtonElement).disabled && !screen.queryByRole("textbox", { name: "Search contacts" })) await user.click(search);
}

const TRAXO = { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", available: true, todos: true, roles: [{ key: "lp_prospect", label: "LP prospect" }] };
const ZEROONE = { key: "zeroone", label: "Zero One", defaultRole: "investor", available: true, todos: true, roles: [{ key: "investor", label: "investor" }] };
const signedInWith = (...estates: unknown[]) =>
  m.loadEstates.mockResolvedValue({ status: 200, body: { estates, person: { id: "p1", name: "Dana Lee" }, customer: { name: "Acme" } } } as never);

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

// What the desktop's Contacts list reads: Jane Tan, in the CRM's one active stage.
const EXPLORE = {
  rows: [{ memberId: "m1", personId: "p1", orgId: "o1", name: "Jane Tan", company: "Acme Capital", country: null, role: "lp_prospect", stage: "lead", group: null, priority: null, next: null, last: null, recentAt: null }],
  stages: [{ key: "lead", label: "Lead" }],
  total: 1,
};
/** Opens Jane Tan's profile from the desktop list. */
async function openJane(user: { click(el: Element): Promise<void> }) {
  await user.click(await within(screen.getByTestId("desktop-left")).findByRole("button", { name: /^Jane Tan/ }));
  await user.click(await screen.findByRole("button", { name: "Open profile" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open profile" })).not.toBeInTheDocument());
}

let screenWidth: ReturnType<typeof fakeMatchMedia>;

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  localStorage.setItem("monsoon.code", "acme");
  vi.resetAllMocks();
  m.loadBoard.mockResolvedValue({ status: 200, body: { board: [] } } as never);
  vi.mocked(downsizeImage).mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  signedInWith(TRAXO, ZEROONE);
  m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [] } } as never);
  m.searchContacts.mockResolvedValue({ status: 200, body: { results: [] } } as never);
  m.loadExplore.mockResolvedValue({ status: 200, body: { explore: EXPLORE } } as never);
  m.loadClaudeKey.mockResolvedValue({ status: 200, body: {} } as never);
  m.loadUserPage.mockResolvedValue({ status: 200, body: {} } as never);
  screenWidth = fakeMatchMedia(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function ready() {
  // The app opens on To do; these tests start from the capture screen, behind Add (the header's, or the phone's bottom bar).
  const bar = () => screen.queryByRole("navigation", { name: "Main" }) ?? screen.queryByRole("banner");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" }) ?? bar()).not.toBeNull());
  if (!screen.queryByRole("button", { name: "Save" })) {
    fireEvent.click(within(bar()!).getByRole("button", { name: "Add" }));
    const item = screen.queryByRole("menuitem", { name: "New contact" });
    if (item) fireEvent.click(item);
  }
  await screen.findByRole("button", { name: "Save" });
}
const pane = () => screen.getByRole("complementary", { name: "Ask Monsoon" });
const left = () => screen.getByTestId("desktop-left");
const header = () => screen.getByRole("banner");
const askBox = () => screen.getByRole("textbox", { name: "Your question" });
const answer = (text: string) => ({ status: 200, body: { answer: text, refs: [], proposals: [] } }) as never;
type User = ReturnType<typeof userEvent.setup>;
const addButton = () => within(header()).getByRole("button", { name: "Add" });
const headerTab = (name: string) => within(header()).getByRole("button", { name });
const viewSwitch = () => within(header()).getByRole("button", { name: "Monsoon view" });
const dots = () => within(left()).queryByRole("region", { name: "To do view" });
async function addFromHeader(user: User, item: "New contact" | "New to-do") {
  await user.click(addButton());
  await user.click(screen.getByRole("menuitem", { name: item }));
}
/** To do from the header, then its list. */
async function todoList(user: User) {
  await user.click(headerTab("To do"));
  await toList(user);
}
/** The app as it opens, on To do: the dots, or the words for a list with nothing on it. */
async function opened() {
  render(<MonsoonApp />);
  await waitFor(() => expect(dots() ?? screen.queryByText(/Nothing to do yet/)).toBeInTheDocument());
}

describe("the desktop layout", () => {
  it("shows the header, the panel on the left and Ask open on the right", async () => {
    render(<MonsoonApp />);
    await ready();
    expect(within(header()).getByRole("group", { name: "Mode" })).toBeInTheDocument();
    expect(within(left()).getByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(within(pane()).getByText("Try asking")).toBeInTheDocument();
    expect(within(pane()).getByRole("textbox", { name: "Your question" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask Monsoon" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Ask" })).not.toBeInTheDocument();
    // The phone's own top blocks are not repeated in the left pane.
    expect(screen.getAllByRole("group", { name: "Mode" })).toHaveLength(1);
  });

  it("the desktop starters show, and the to-do one only for a CRM with to-dos", async () => {
    const { unmount } = render(<MonsoonApp />);
    await ready();
    expect(within(pane()).getByRole("button", { name: "Who should I follow up with this week?" })).toBeInTheDocument();
    expect(within(pane()).getByRole("button", { name: "Who's missing a to-do?" })).toBeInTheDocument();
    unmount();
    signedInWith({ ...TRAXO, todos: false });
    render(<MonsoonApp />);
    await ready();
    expect(within(pane()).getByRole("button", { name: "Who should I follow up with this week?" })).toBeInTheDocument();
    expect(within(pane()).queryByRole("button", { name: "Who's missing a to-do?" })).not.toBeInTheDocument();
  });

  it("a tab in the header switches the left pane", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await user.click(within(header()).getByRole("button", { name: "To do" }));
    expect(await within(left()).findByText(/Nothing to do yet/)).toBeInTheDocument();
    expect(within(header()).getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Enter in the Ask box sends the question", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValue(answer("Jane is warm."));
    render(<MonsoonApp />);
    await ready();
    await user.type(askBox(), "Who is warm?{Enter}");
    expect(await within(pane()).findByText("Jane is warm.")).toBeInTheDocument();
  });

  it("Ctrl+K moves the cursor to the Ask box and the Name field keeps its text", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await user.type(screen.getByLabelText("Name"), "Jane");
    await user.keyboard("{Control>}k{/Control}");
    expect(askBox()).toHaveFocus();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane");
  });

  it("the name menu opens Your page and Claude key in the left pane; a tab returns to the panel", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Your page" }));
    await waitFor(() => expect(m.loadUserPage).toHaveBeenCalled());
    expect(within(left()).queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    for (const name of ["To do", "Contacts"]) expect(headerTab(name)).toHaveAttribute("aria-pressed", "false");
    expect(within(header()).queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
    await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Claude key" }));
    await waitFor(() => expect(m.loadClaudeKey).toHaveBeenCalled());
    await addFromHeader(user, "New contact");
    expect(await within(left()).findByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(within(pane()).getByRole("textbox", { name: "Your question" })).toBeInTheDocument();
  });

  it("menu item opens the screen", async () => {
    const user = userEvent.setup();
    m.fetchGroups.mockResolvedValue({
      status: 200,
      body: {
        ready: true,
        counts: { relationship: 5, intel: 1, audience: 2 },
        switches: {
          relationship: { contacts: true, nudges: true, ask: true, email_log: true },
          intel: { contacts: false, nudges: false, ask: false, email_log: true },
          audience: { contacts: false, nudges: false, ask: false, email_log: true },
        },
        moveUps: [],
        moveUpTotal: 0,
      },
    } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Groups" }));
    expect(await within(left()).findByRole("heading", { name: "Groups — Traxo" })).toBeInTheDocument();
    await addFromHeader(user, "New contact");
    expect(await within(left()).findByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("while Ask is answering, the other header tabs, the CRM select and the name menu are disabled", async () => {
    const user = userEvent.setup();
    m.askCrm.mockReturnValue(new Promise(() => {}) as never);
    render(<MonsoonApp />);
    await ready();
    await user.type(askBox(), "Who is warm?{Enter}");
    await within(pane()).findByText("Looking...");
    expect(within(header()).getByRole("button", { name: "To do" })).toBeDisabled();
    expect(within(header()).getByRole("button", { name: "Contacts" })).toBeDisabled();
    expect(within(header()).getByRole("combobox", { name: "CRM" })).toBeDisabled();
    expect(within(header()).getByRole("button", { name: "Dana Lee" })).toBeDisabled();
    expect(addButton()).toBeDisabled();
  });

  it("with no usable CRM there is no Ask pane", async () => {
    signedInWith({ ...TRAXO, available: false }, { ...ZEROONE, available: false });
    render(<MonsoonApp />);
    await screen.findByRole("banner");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(left()).toBeInTheDocument();
  });

  it("narrowing below 1024px keeps the conversation, the Ask draft and the capture form", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValue(answer("Jane is warm."));
    render(<MonsoonApp />);
    await ready();
    await user.type(askBox(), "Who is warm?{Enter}");
    await within(pane()).findByText("Jane is warm.");
    await user.type(askBox(), "next q");
    await user.type(screen.getByLabelText("Name"), "Jane Tan");

    act(() => screenWidth.set(false));
    expect(screen.queryByRole("banner")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
    // On the phone layout the window is open or behind the Ask button; either way the conversation is there.
    if (!screen.queryByRole("dialog", { name: "Ask" })) await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    const dialog = screen.getByRole("dialog", { name: "Ask" });
    expect(within(dialog).getByText("Jane is warm.")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "Your question" })).toHaveValue("next q");

    act(() => screenWidth.set(true));
    expect(within(pane()).getByText("Jane is warm.")).toBeInTheDocument();
    expect(askBox()).toHaveValue("next q");
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
  });

  it("the Undo bar sits inside the left pane", async () => {
    const user = userEvent.setup();
    const row = { id: "t1", title: "Sort files", dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null };
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [row], done: [] } } as never);
    m.todoAction.mockResolvedValue({ status: 200, body: { status: "ok", todo: { ...row, status: "done" } } } as never);
    render(<MonsoonApp />);
    await ready();
    await todoList(user);
    await user.click(await screen.findByRole("button", { name: "Mark done: Sort files" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    const bar = undo.closest('[role="status"]') as HTMLElement;
    expect(left().contains(bar)).toBe(true);
    expect(bar).toHaveClass("bottom-4");
  });

  describe("review fixes", () => {
    const ROW = {
      id: "t1", title: "Send deck", dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null,
      closedAt: null, owner: null, mine: true, due: "undated",
      contact: {
        memberId: "m1", memberKind: "person", name: "Jane Tan", company: "Acme Capital", personId: "p1", orgId: "o1",
        aboutPersonId: null, aboutName: null, stage: "lead", stageLabel: "Lead", priority: null, lastAction: null,
      },
    };

    async function prepareOnDesktop(user: ReturnType<typeof userEvent.setup>) {
      m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [ROW], done: [] } } as never);
      m.askCrm.mockResolvedValue(answer("Here is where things stand."));
      render(<MonsoonApp />);
      await ready();
      await todoList(user);
      // Prepare me is on the to-do's own view.
      await user.click(await screen.findByRole("button", { name: /^Send deck/ }));
      await user.click(screen.getByRole("button", { name: "Prepare me" }));
      await within(pane()).findByText("Here is where things stand.");
    }

    it("a Prepare me request is sent once, even when the layout changes afterwards", async () => {
      const user = userEvent.setup();
      await prepareOnDesktop(user);
      expect(m.askCrm).toHaveBeenCalledTimes(1);
      act(() => screenWidth.set(false));
      act(() => screenWidth.set(true));
      await act(async () => {});
      expect(m.askCrm).toHaveBeenCalledTimes(1);
    });

    it("the Prepare me contact stops being looked at when another tab is chosen", async () => {
      const user = userEvent.setup();
      await prepareOnDesktop(user);
      expect(within(pane()).getByText("Looking at Jane Tan · Acme Capital")).toBeInTheDocument();
      await addFromHeader(user, "New contact");
      expect(within(pane()).queryByText(/Looking at/)).not.toBeInTheDocument();
    });

    it("while the page is writing, the header's tabs, CRM select and name menu are disabled", async () => {
      const user = userEvent.setup();
      const row = { ...ROW, contact: null };
      m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [row], done: [] } } as never);
      m.todoAction.mockReturnValue(new Promise(() => {}) as never);
      render(<MonsoonApp />);
      await ready();
      await todoList(user);
      await user.click(await screen.findByRole("button", { name: "Mark done: Send deck" }));
      await waitFor(() => expect(addButton()).toBeDisabled());
      expect(within(header()).getByRole("button", { name: "Contacts" })).toBeDisabled();
      expect(within(header()).getByRole("combobox", { name: "CRM" })).toBeDisabled();
      expect(within(header()).getByRole("button", { name: "Dana Lee" })).toBeDisabled();
    });
  });
});

describe("opening on To do, with the view switch and Add in the header", () => {
  const todo = (id: string, title: string) => ({ id, title, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null });
  const withTodos = () =>
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [todo("t1", "Send deck"), todo("t2", "Sort files")], done: [] } } as never);
  const card = (title: string) => within(left()).queryByRole("region", { name: title });
  async function openCard(user: User, title = "Send deck") {
    await opened();
    await user.click(await within(left()).findByRole("button", { name: title }));
    expect(card(title)).toBeInTheDocument();
  }

  it("opens on To do with the dots for a CRM with to-dos", async () => {
    withTodos();
    await opened();
    expect(headerTab("To do")).toHaveAttribute("aria-pressed", "true");
    expect(await within(left()).findByRole("button", { name: "Send deck" })).toBeInTheDocument();
    expect(viewSwitch()).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    // The list's own Add is the header's now.
    expect(screen.getAllByRole("button", { name: "Add" })).toHaveLength(1);
  });

  it("opens on the capture screen for a CRM without to-dos", async () => {
    signedInWith({ ...TRAXO, todos: false });
    render(<MonsoonApp />);
    expect(await within(await screen.findByTestId("desktop-left")).findByRole("button", { name: "Save" })).toBeInTheDocument();
    for (const name of ["To do", "Contacts"]) expect(headerTab(name)).toHaveAttribute("aria-pressed", "false");
    expect(within(header()).queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
  });

  it("Add, then New contact, shows the capture screen with no tab pressed, and a tab leaves it", async () => {
    const user = userEvent.setup();
    await opened();
    await addFromHeader(user, "New contact");
    expect(within(left()).getByText("Snap or choose a photo")).toBeInTheDocument();
    for (const name of ["To do", "Contacts"]) expect(headerTab(name)).toHaveAttribute("aria-pressed", "false");
    expect(within(header()).queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
    await user.click(headerTab("Contacts"));
    expect(screen.queryByText("Snap or choose a photo")).not.toBeInTheDocument();
    expect(headerTab("Contacts")).toHaveAttribute("aria-pressed", "true");
  });

  it("Add, then New to-do, opens the to-do form, from a page too", async () => {
    const user = userEvent.setup();
    await opened();
    await user.click(headerTab("Contacts"));
    await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Your page" }));
    await addFromHeader(user, "New to-do");
    expect(await within(left()).findByRole("heading", { name: "New to-do" })).toBeInTheDocument();
    expect(headerTab("To do")).toHaveAttribute("aria-pressed", "true");
    // The form has no Monsoon view.
    expect(within(header()).queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
  });

  it("a CRM without to-dos: Add goes straight to capture, and To do has no view switch", async () => {
    const user = userEvent.setup();
    signedInWith({ ...TRAXO, todos: false });
    render(<MonsoonApp />);
    await screen.findByRole("button", { name: "Save" });
    await user.click(headerTab("To do"));
    expect(within(header()).queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
    await user.click(addButton());
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(within(left()).getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("the header switch toggles To do between the dots and the list, and Contacts between the view and the list", async () => {
    const user = userEvent.setup();
    withTodos();
    await opened();
    await within(left()).findByRole("button", { name: "Send deck" });
    await user.click(viewSwitch());
    expect(dots()).not.toBeInTheDocument();
    expect(within(left()).getByRole("button", { name: "Mark done: Send deck" })).toBeInTheDocument();
    expect(viewSwitch()).toHaveAttribute("aria-pressed", "false");
    await user.click(viewSwitch());
    expect(dots()).toBeInTheDocument();

    await user.click(headerTab("Contacts"));
    expect(viewSwitch()).toHaveAttribute("aria-pressed", "true");
    expect(within(left()).queryByRole("textbox", { name: "Search contacts" })).toBeInTheDocument();
    await waitFor(() => expect(m.loadBoard).toHaveBeenCalled());
    await user.click(viewSwitch());
    expect(viewSwitch()).toHaveAttribute("aria-pressed", "false");
    expect(within(left()).getByRole("button", { name: "High priority" })).toBeInTheDocument();
    await user.click(viewSwitch());
    expect(within(left()).queryByRole("button", { name: "High priority" })).not.toBeInTheDocument();
  });

  it("changing CRM stays on the list, and on the view", async () => {
    const user = userEvent.setup();
    signedInWith(TRAXO, ZEROONE);
    await opened();
    await user.click(headerTab("Contacts"));
    await user.selectOptions(within(header()).getByRole("combobox", { name: "CRM" }), "zeroone");
    expect(viewSwitch()).toHaveAttribute("aria-pressed", "true");
    await user.click(viewSwitch());
    await user.selectOptions(within(header()).getByRole("combobox", { name: "CRM" }), "traxo");
    expect(viewSwitch()).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(m.loadExplore).toHaveBeenLastCalledWith("traxo", expect.anything()));
  });

  it("desktop Contacts has one Monsoon view button, the header's", async () => {
    const user = userEvent.setup();
    await opened();
    await user.click(headerTab("Contacts"));
    expect(screen.getAllByRole("button", { name: "Monsoon view" })).toHaveLength(1);
    expect(header().contains(viewSwitch())).toBe(true);
    await user.click(viewSwitch());
    expect(screen.getAllByRole("button", { name: "Monsoon view" })).toHaveLength(1);
  });

  it("a click on a dot opens the card in the left pane, with Ask still there", async () => {
    const user = userEvent.setup();
    withTodos();
    await openCard(user);
    expect(dots()).toBeInTheDocument();
    expect(within(pane()).getByRole("textbox", { name: "Your question" })).toBeInTheDocument();
    // The switch stays, and takes the card with the dots.
    await user.click(viewSwitch());
    expect(card("Send deck")).not.toBeInTheDocument();
    await user.click(viewSwitch());
    expect(card("Send deck")).not.toBeInTheDocument();
  });

  it("narrowing below 1024px with a card open and widening again keeps that to-do open", async () => {
    const user = userEvent.setup();
    withTodos();
    await openCard(user, "Sort files");
    act(() => screenWidth.set(false));
    expect(await screen.findByRole("article", { name: "Sort files" })).toBeInTheDocument();
    act(() => screenWidth.set(true));
    await waitFor(() => expect(card("Sort files")).toBeInTheDocument());
  });

  it("one Escape with the Add menu open closes the menu and leaves the card", async () => {
    const user = userEvent.setup();
    withTodos();
    await openCard(user);
    await user.click(addButton());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(card("Send deck")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(card("Send deck")).not.toBeInTheDocument();
  });

  it("one Escape with the name menu open closes the menu and leaves the card", async () => {
    const user = userEvent.setup();
    withTodos();
    await openCard(user);
    await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(card("Send deck")).toBeInTheDocument();
  });

  it("the To do tab, clicked while on To do, closes the open card", async () => {
    const user = userEvent.setup();
    withTodos();
    await openCard(user);
    await user.click(headerTab("To do"));
    expect(card("Send deck")).not.toBeInTheDocument();
    expect(dots()).toBeInTheDocument();
  });

  it("the Contacts tab, clicked with a contact open, goes back to the list", async () => {
    const user = userEvent.setup();
    m.loadProfile.mockReturnValue(new Promise(() => {}) as never);
    await opened();
    await user.click(headerTab("Contacts"));
    await toList(user);
    await openJane(user);
    expect(within(left()).queryByRole("searchbox")).not.toBeInTheDocument();
    await user.click(headerTab("Contacts"));
    expect(await within(left()).findByRole("searchbox", { name: "Search name or firm" })).toBeInTheDocument();
  });

  it("a capture in progress is still there after a visit to To do", async () => {
    const user = userEvent.setup();
    await opened();
    await addFromHeader(user, "New contact");
    await user.type(screen.getByLabelText("Name"), "Jane Tan");
    await user.click(headerTab("To do"));
    expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
    await addFromHeader(user, "New contact");
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
  });

  it("an Ask list on Contacts has no view switch", async () => {
    const user = userEvent.setup();
    const view = { kind: "contacts", note: "Showed 1 contact", label: "1 contact · Warm", title: "Warm", contacts: [{ ref: { memberId: "m1", name: "Jane Tan", company: null, kind: "person" }, stage: "lead", lastActionAt: null, reason: null }] };
    m.askCrm.mockResolvedValue({ status: 200, body: { answer: "One.", refs: [], proposals: [], view } } as never);
    await opened();
    await user.type(askBox(), "Who is warm?{Enter}");
    await within(left()).findByText("From Ask:");
    expect(within(header()).queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
  });
});

describe("Make it Rain on the desktop", () => {
  const row = (id: string, title: string) => ({ id, title, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null });
  const page = () => within(left()).queryByRole("heading", { level: 2, name: "Make it Rain" });
  const scroller = () => left().firstElementChild as HTMLDivElement;
  const scrolledTo = (top: number) => Object.defineProperty(scroller(), "scrollTop", { value: top, writable: true, configurable: true });
  async function openIt(user: User) {
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [row("t1", "Send deck"), row("t2", "Sort files")], done: [] } } as never);
    await opened();
    const button = await within(left()).findByRole("button", { name: "Make it Rain" });
    scrolledTo(640);
    await user.click(button);
    expect(page()).toBeInTheDocument();
  }

  it("hides the view switch while open; To do in the header closes it and brings the switch back", async () => {
    const user = userEvent.setup();
    await openIt(user);
    expect(within(header()).queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
    await user.click(headerTab("To do"));
    expect(page()).not.toBeInTheDocument();
    expect(dots()).toBeInTheDocument();
    expect(viewSwitch()).toHaveAttribute("aria-pressed", "true");
  });

  it("starts at its top, wherever the pane stood", async () => {
    await openIt(userEvent.setup());
    expect(scroller().scrollTop).toBe(0);
  });

  it("the heading has the focus on opening", async () => {
    await openIt(userEvent.setup());
    expect(page()).toHaveFocus();
  });

  it("what others kept of it goes at sign-in, once the server has said who it is and not before", async () => {
    const sweep = vi.spyOn(rainStore, "sweepRain").mockResolvedValue(undefined);
    localStorage.setItem("monsoon.boot.v1", JSON.stringify({ estates: [TRAXO], person: { id: "old", name: "Old" } }));
    let answer!: (v: unknown) => void;
    m.loadEstates.mockReturnValue(new Promise((r) => (answer = r)) as never);
    render(<MonsoonApp />);
    await waitFor(() => expect(m.loadTodos).toHaveBeenCalled());
    expect(sweep).not.toHaveBeenCalled();
    answer({ status: 200, body: { estates: [TRAXO], person: { id: "p1", name: "Dana Lee" } } });
    await waitFor(() => expect(sweep.mock.calls).toEqual([["p1"]]));
    sweep.mockRestore();
  });

  it("another CRM closes it", async () => {
    const user = userEvent.setup();
    await openIt(user);
    await user.selectOptions(within(header()).getByRole("combobox", { name: "CRM" }), "zeroone");
    expect(page()).not.toBeInTheDocument();
  });

  it("is still open, where it stood, after a contact an answer showed over it", async () => {
    const user = userEvent.setup();
    await openIt(user);
    m.loadProfile.mockReturnValue(new Promise(() => {}) as never);
    m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Jane.", refs: [], proposals: [], view: { kind: "contact", note: "Opened Jane Tan on the left", label: "Jane Tan", ref: { memberId: "m1", personId: "p1", name: "Jane Tan", company: "Acme Capital", kind: "person" } } } } as never);
    scrolledTo(300);
    await user.type(askBox(), "Show Jane{Enter}");
    await user.click(await within(left()).findByRole("button", { name: "‹ To do" }));
    expect(page()).toBeInTheDocument();
    expect(scroller().scrollTop).toBe(300);
  });

  it("gives way to the to-dos an answer points at", async () => {
    const user = userEvent.setup();
    await openIt(user);
    m.askCrm.mockResolvedValue({ status: 200, body: { answer: "One.", refs: [], proposals: [], view: { kind: "todos", note: "Opened To do on the left", label: "To do", bucket: null, todoIds: ["t2"] } } } as never);
    await user.type(askBox(), "What should I do?{Enter}");
    expect((await within(left()).findByText("Sort files")).closest("li")).toHaveAttribute("data-highlight", "true");
    expect(page()).not.toBeInTheDocument();
  });
});

describe("the left pane follows the conversation", () => {
  const JANE_REF = { memberId: "m1", name: "Jane Tan", company: "Acme Capital", kind: "person" as const, personId: "p1" };
  const RAVI_REF = { memberId: "22222222-2222-4222-8222-222222222222", name: "Ravi Patel", company: "Lumen AM", kind: "person" as const };
  const M1 = "11111111-1111-4111-8111-111111111111";
  const LIST_VIEW = {
    kind: "contacts",
    note: "Showed 2 contacts in Contacts on the left",
    label: "2 contacts · Quiet investors",
    title: "Quiet investors",
    contacts: [
      { ref: { ...JANE_REF, memberId: M1 }, stage: "lead", lastActionAt: null, reason: "Asked for the deck" },
      { ref: RAVI_REF, stage: "lead", lastActionAt: null, reason: null },
    ],
  };
  const withView = (text: string, view: unknown) => ({ status: 200, body: { answer: text, refs: [], proposals: [], view } }) as never;
  const PROFILE = {
    kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
    email: null, phone: null, linkedin: null, country: null, website: null, notes: null,
    member: { memberId: "m1", memberKind: "person", role: "lp_prospect", stage: "lead", owner: null, priority: null, nextAction: null, nextActionDate: null, due: "later", notes: null },
    memberOf: "self", timelineOf: null, timeline: [], timelineTotal: 0, people: [],
    stages: [{ key: "lead", label: "Lead", terminal: false }, { key: "won", label: "Won", terminal: true }],
  };
  const tabPressed = (name: string) => within(header()).getByRole("button", { name }).getAttribute("aria-pressed") === "true";
  async function askIt(user: ReturnType<typeof userEvent.setup>, text = "Who has gone quiet?") {
    await user.type(askBox(), `${text}{Enter}`);
  }

  it("a contacts view opens Contacts with the Ask list, and the chat shows the note", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValue(withView("Two investors have gone quiet.", LIST_VIEW));
    render(<MonsoonApp />);
    await ready();
    await askIt(user);
    expect(await within(left()).findByText("From Ask:")).toBeInTheDocument();
    expect(within(left()).getByRole("status")).toHaveTextContent("From Ask: Quiet investors · 2");
    expect(within(left()).getByText("Jane Tan")).toBeInTheDocument();
    expect(within(left()).getByText("Ravi Patel")).toBeInTheDocument();
    expect(tabPressed("Contacts")).toBe(true);
    expect(within(pane()).getByTestId("action-note")).toHaveTextContent("Showed 2 contacts in Contacts on the left");
    expect(m.searchContacts).not.toHaveBeenCalled();
  });

  it("the question carries surface and the screen", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValueOnce(withView("Two.", LIST_VIEW)).mockResolvedValueOnce({ status: 200, body: { answer: "Only Ravi.", refs: [], proposals: [] } } as never);
    render(<MonsoonApp />);
    await ready();
    await askIt(user);
    await within(left()).findByText("From Ask:");
    expect(m.askCrm.mock.calls[0][0]).toMatchObject({ surface: "desktop", screen: { tab: "capture" } });
    await askIt(user, "Who of these has no to-do?");
    await within(pane()).findByText("Only Ravi.");
    expect(m.askCrm.mock.calls[1][0].screen).toEqual({ tab: "contacts", listTitle: "Quiet investors", listMemberIds: [M1, RAVI_REF.memberId] });
  });

  it("a contact view opens that profile; Back returns to the Ask list", async () => {
    const user = userEvent.setup();
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    m.askCrm
      .mockResolvedValueOnce(withView("Two.", LIST_VIEW))
      .mockResolvedValueOnce(withView("Here is Jane.", { kind: "contact", note: "Opened Jane Tan on the left", label: "Jane Tan", ref: JANE_REF }));
    render(<MonsoonApp />);
    await ready();
    await askIt(user);
    await within(left()).findByText("From Ask:");
    await askIt(user, "Open Jane");
    expect(await within(left()).findByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(m.loadProfile.mock.calls[0][1]).toEqual({ memberId: undefined, personId: "p1", orgId: undefined });
    expect(within(pane()).getAllByTestId("action-note").at(-1)).toHaveTextContent("Opened Jane Tan on the left");
    await user.click(within(left()).getByRole("button", { name: "‹ Contacts" }));
    expect(await within(left()).findByText("From Ask:")).toBeInTheDocument();
  });

  it("Ask about this contact puts the contact's line in the question box without sending, and only once", async () => {
    const user = userEvent.setup();
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    m.askCrm.mockResolvedValueOnce(withView("Here is Jane.", { kind: "contact", note: "Opened Jane Tan on the left", label: "Jane Tan", ref: JANE_REF }));
    render(<MonsoonApp />);
    await ready();
    await askIt(user, "Open Jane");
    await within(left()).findByRole("heading", { name: "Jane Tan" });
    await user.type(askBox(), "Who is warm?");
    const about = await within(left()).findByRole("button", { name: "Ask about this contact" });
    await user.click(about);
    expect(askBox()).toHaveValue("Who is warm?\nAbout Jane Tan: ");
    await user.click(about);
    expect(askBox()).toHaveValue("Who is warm?\nAbout Jane Tan: ");
    expect(m.askCrm).toHaveBeenCalledTimes(1);
  });

  it("a to-do view opens To do with the rows highlighted", async () => {
    const user = userEvent.setup();
    const row = (id: string, title: string) => ({ id, title, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null });
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [row("t1", "Send deck"), row("t2", "Sort files")], done: [] } } as never);
    m.askCrm.mockResolvedValue(withView("One stands out.", { kind: "todos", note: "Opened To do on the left", label: "To do", bucket: null, todoIds: ["t2"] }));
    render(<MonsoonApp />);
    await ready();
    await askIt(user, "What should I do?");
    const sort = (await within(left()).findByText("Sort files")).closest("li") as HTMLElement;
    expect(sort).toHaveAttribute("data-highlight", "true");
    expect(within(left()).getByText("Send deck").closest("li")).not.toHaveAttribute("data-highlight");
    expect(tabPressed("To do")).toBe(true);
    expect(within(pane()).getByTestId("action-note")).toHaveTextContent("Opened To do on the left");
  });

  it("a second contacts view replaces the first list", async () => {
    const user = userEvent.setup();
    const second = { ...LIST_VIEW, note: "Showed 1 contact in Contacts on the left", label: "1 contact · Warm", title: "Warm", contacts: [LIST_VIEW.contacts[1]] };
    m.askCrm.mockResolvedValueOnce(withView("Two.", LIST_VIEW)).mockResolvedValueOnce(withView("One.", second));
    render(<MonsoonApp />);
    await ready();
    await askIt(user);
    await within(left()).findByText("From Ask:");
    await askIt(user, "Who is warm?");
    await waitFor(() => expect(within(left()).getByRole("status")).toHaveTextContent("From Ask: Warm · 1"));
    expect(within(left()).queryByText("Jane Tan")).not.toBeInTheDocument();
  });

  it("with unsaved profile edits the view is held: nothing moves, the chat says Ready on the left, and Show asks before discarding", async () => {
    const user = userEvent.setup();
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    m.askCrm.mockResolvedValue(withView("Two.", LIST_VIEW));
    render(<MonsoonApp />);
    await ready();
    await user.click(within(header()).getByRole("button", { name: "Contacts" }));
    await toList(user);
    await openJane(user);
    await user.click(await within(left()).findByRole("button", { name: "Add note" }));
    await user.type(within(left()).getByPlaceholderText("Type or dictate a note"), "Half a note");

    await askIt(user);
    await within(pane()).findByText("Two.");
    expect(within(left()).getByPlaceholderText("Type or dictate a note")).toHaveValue("Half a note");
    expect(within(left()).queryByText("From Ask:")).not.toBeInTheDocument();
    expect(within(pane()).getByTestId("action-note")).toHaveTextContent("Ready on the left: 2 contacts · Quiet investors");

    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    await user.click(within(pane()).getByRole("button", { name: "Show" }));
    expect(confirm).toHaveBeenCalledWith("Discard your unsaved edits and show this?");
    expect(within(left()).getByPlaceholderText("Type or dictate a note")).toHaveValue("Half a note");

    confirm.mockReturnValue(true);
    await user.click(within(pane()).getByRole("button", { name: "Show" }));
    expect(await within(left()).findByText("From Ask:")).toBeInTheDocument();
    expect(within(pane()).getByTestId("action-note")).toHaveTextContent("Showed 2 contacts in Contacts on the left");
    expect(within(pane()).queryByRole("button", { name: "Show" })).not.toBeInTheDocument();
  });

  it("the CRM cannot be switched while Ask is answering, so a view always matches the screen", async () => {
    const user = userEvent.setup();
    m.askCrm.mockReturnValue(new Promise(() => {}) as never);
    render(<MonsoonApp />);
    await ready();
    await askIt(user);
    await within(pane()).findByText("Looking...");
    expect(within(header()).getByRole("combobox", { name: "CRM" })).toBeDisabled();
  });

  it("Add to-do on an Ask list row opens the add form for that contact", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValue(withView("Two.", LIST_VIEW));
    render(<MonsoonApp />);
    await ready();
    await askIt(user);
    await user.click(await within(left()).findByRole("button", { name: "Add a to-do for Jane Tan" }));
    expect(await within(left()).findByRole("heading", { name: "New to-do" })).toBeInTheDocument();
    expect(within(left()).getByText("Jane Tan")).toBeInTheDocument();
    expect(tabPressed("To do")).toBe(true);
  });

  it("on the phone layout nothing is sent and a view in the reply is ignored", async () => {
    const user = userEvent.setup();
    screenWidth.set(false);
    m.askCrm.mockResolvedValue(withView("Two.", LIST_VIEW));
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(screen.getByRole("textbox", { name: "Your question" }), "Who has gone quiet?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await screen.findByText("Two.");
    const body = m.askCrm.mock.calls[0][0];
    expect("surface" in body).toBe(false);
    expect("screen" in body).toBe(false);
    expect(screen.queryByTestId("action-note")).not.toBeInTheDocument();
    expect(screen.queryByText("From Ask:")).not.toBeInTheDocument();
    // Still on the capture screen.
    expect(screen.getByText("Snap or choose a photo")).toBeInTheDocument();
  });

  describe("a used to-do focus", () => {
    const row = (id: string, title: string) => ({ id, title, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null });
    const dots = () => within(left()).queryByRole("region", { name: "To do view" });
    const card = () => screen.queryByRole("region", { name: "Send deck" });
    const toDots = (user: ReturnType<typeof userEvent.setup>) => user.click(within(header()).getByRole("button", { name: "Monsoon view" }));

    /** Ask shows a to-do in the list; the user goes back to the dots and opens a card. */
    async function cardAfterFocus(user: ReturnType<typeof userEvent.setup>) {
      m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [row("t1", "Send deck"), row("t2", "Sort files")], done: [] } } as never);
      m.askCrm.mockResolvedValue(withView("One stands out.", { kind: "todos", note: "Opened To do on the left", label: "To do", bucket: null, todoIds: ["t2"] }));
      render(<MonsoonApp />);
      await ready();
      await askIt(user, "What should I do?");
      await waitFor(() => expect(within(left()).getByText("Sort files").closest("li")).toHaveAttribute("data-highlight", "true"));
      await toDots(user);
      await user.click(await within(left()).findByRole("button", { name: "Send deck" }));
      expect(card()).toBeInTheDocument();
    }

    it("is not replayed by narrowing and widening: the card stays open on the dots", async () => {
      const user = userEvent.setup();
      await cardAfterFocus(user);
      act(() => screenWidth.set(false));
      act(() => screenWidth.set(true));
      await act(async () => {});
      expect(dots()).toBeInTheDocument();
      expect(card()).toBeInTheDocument();
    });

    it("is not replayed after Groups and Back: the card stays open on the dots", async () => {
      const user = userEvent.setup();
      m.fetchGroups.mockReturnValue(new Promise(() => {}) as never);
      await cardAfterFocus(user);
      await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
      await user.click(screen.getByRole("menuitem", { name: "Groups" }));
      await user.click(await within(left()).findByRole("button", { name: /Back/ }));
      expect(dots()).toBeInTheDocument();
      expect(card()).toBeInTheDocument();
    });

    it("does not swallow the next one: Ask showing to-dos again brings the list back", async () => {
      const user = userEvent.setup();
      await cardAfterFocus(user);
      await askIt(user, "Show me again");
      await waitFor(() => expect(within(left()).getByText("Sort files").closest("li")).toHaveAttribute("data-highlight", "true"));
      expect(dots()).not.toBeInTheDocument();
    });
  });

  describe("review fixes", () => {
    it("a to-do being typed is not lost when a contacts view arrives: the view is held", async () => {
      const user = userEvent.setup();
      m.askCrm.mockResolvedValue(withView("Two.", LIST_VIEW));
      render(<MonsoonApp />);
      await ready();
      await addFromHeader(user, "New to-do");
      await user.type(within(left()).getByLabelText("What"), "Call the bank");
      await askIt(user);
      await within(pane()).findByText("Two.");
      expect(within(left()).getByLabelText("What")).toHaveValue("Call the bank");
      expect(tabPressed("To do")).toBe(true);
      expect(within(pane()).getByTestId("action-note")).toHaveTextContent("Ready on the left: 2 contacts · Quiet investors");
    });

    it("with Your page open the view is held, so nothing typed there is lost", async () => {
      const user = userEvent.setup();
      m.askCrm.mockResolvedValue(withView("Two.", LIST_VIEW));
      render(<MonsoonApp />);
      await ready();
      await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
      await user.click(screen.getByRole("menuitem", { name: "Your page" }));
      await waitFor(() => expect(m.loadUserPage).toHaveBeenCalled());
      await askIt(user);
      await within(pane()).findByText("Two.");
      expect(within(left()).queryByText("From Ask:")).not.toBeInTheDocument();
      expect(tabPressed("Contacts")).toBe(false);
      expect(within(pane()).getByTestId("action-note")).toHaveTextContent("Ready on the left: 2 contacts · Quiet investors");
    });

    it("a to-do highlight is shown once: leaving To do and coming back shows the plain list", async () => {
      const user = userEvent.setup();
      const row = (id: string, title: string) => ({ id, title, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null });
      m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [row("t1", "Send deck"), row("t2", "Sort files")], done: [] } } as never);
      m.askCrm.mockResolvedValue(withView("One stands out.", { kind: "todos", note: "Opened To do on the left", label: "To do", bucket: null, todoIds: ["t2"] }));
      render(<MonsoonApp />);
      await ready();
      await askIt(user, "What should I do?");
      expect((await within(left()).findByText("Sort files")).closest("li")).toHaveAttribute("data-highlight", "true");
      await addFromHeader(user, "New contact");
      await user.click(headerTab("To do"));
      expect((await within(left()).findByText("Sort files")).closest("li")).not.toHaveAttribute("data-highlight");
    });
  });
});

describe("changing several contacts from the Ask list", () => {
  const M1 = "11111111-1111-4111-8111-111111111111";
  const M2 = "22222222-2222-4222-8222-222222222222";
  const LIST_VIEW = {
    kind: "contacts", note: "Showed 2 contacts in Contacts on the left", label: "2 contacts · Quiet investors", title: "Quiet investors",
    contacts: [
      { ref: { memberId: M1, name: "Jane Tan", company: "Acme Capital", kind: "person" }, stage: "lead", lastActionAt: null, reason: null },
      { ref: { memberId: M2, name: "Ravi Patel", company: "Lumen AM", kind: "person" }, stage: "lead", lastActionAt: null, reason: null },
    ],
  };
  const move = (memberId: string, memberName: string) => ({
    proposal: { kind: "move_stage", customer: "c", estate: "traxo", memberId, memberKind: "person", memberName, company: null, about: null, fromStage: "lead", toStage: "in_talks", expires: 1 },
    signature: `sig-${memberId}`,
  });
  const GROUP = { title: "Move 2 contacts to In talks", proposals: [move(M1, "Jane Tan"), move(M2, "Ravi Patel")] };
  const reply = (extra: Record<string, unknown>) => ({ status: 200, body: { answer: "Here.", refs: [], proposals: [], ...extra } }) as never;
  const stagePill = (name: string) => within(within(left()).getByText(name).closest("li") as HTMLElement);

  it("confirming the ticked ones sends one batch, and the list shows the new stage only for those saved", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValueOnce(reply({ view: LIST_VIEW })).mockResolvedValueOnce(reply({ bulk: GROUP }));
    m.actOnCrmBatch.mockResolvedValue({ status: 200, body: { results: [{ status: "moved", message: "Done. Jane Tan moved to In talks." }] } } as never);
    render(<MonsoonApp />);
    await ready();
    await user.type(askBox(), "Who has gone quiet?{Enter}");
    await within(left()).findByText("From Ask:");
    await user.type(askBox(), "Move them to in talks{Enter}");
    await within(pane()).findByText("Move 2 contacts to In talks");
    const todoReads = m.loadTodos.mock.calls.length;

    await user.click(within(pane()).getByRole("checkbox", { name: "Ravi Patel" }));
    await user.click(within(pane()).getByRole("button", { name: "Confirm 1" }));
    await within(pane()).findByText("1 of 1 saved");

    expect(m.actOnCrmBatch).toHaveBeenCalledTimes(1);
    expect(m.actOnCrmBatch).toHaveBeenCalledWith({ estate: "traxo", batch: [GROUP.proposals[0]] });
    expect(stagePill("Jane Tan").getByText("In talks")).toBeInTheDocument();
    expect(stagePill("Ravi Patel").getByText("Lead")).toBeInTheDocument();
    // What is underneath is read again: the To do list.
    await waitFor(() => expect(m.loadTodos.mock.calls.length).toBeGreaterThan(todoReads));
  });

  it("while the batch is being saved, the header waits like for any Ask change", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValueOnce(reply({ bulk: GROUP }));
    m.actOnCrmBatch.mockReturnValue(new Promise(() => {}) as never);
    render(<MonsoonApp />);
    await ready();
    await user.type(askBox(), "Move them to in talks{Enter}");
    await user.click(await within(pane()).findByRole("button", { name: "Confirm 2" }));
    await waitFor(() => expect(within(header()).getByRole("button", { name: "Contacts" })).toBeDisabled());
    expect(within(header()).getByRole("combobox", { name: "CRM" })).toBeDisabled();
  });

  it("a single stage change confirmed in Ask also updates the list", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValueOnce(reply({ view: LIST_VIEW })).mockResolvedValueOnce(reply({ proposals: [move(M2, "Ravi Patel")] }));
    m.actOnCrm.mockResolvedValue({ status: 200, body: { status: "moved", message: "Done. Ravi Patel moved to In talks." } } as never);
    render(<MonsoonApp />);
    await ready();
    await user.type(askBox(), "Who has gone quiet?{Enter}");
    await within(left()).findByText("From Ask:");
    await user.type(askBox(), "Move Ravi to in talks{Enter}");
    await user.click(await within(pane()).findByRole("button", { name: "Confirm" }));
    await within(pane()).findByText("Done. Ravi Patel moved to In talks.");
    expect(stagePill("Ravi Patel").getByText("In talks")).toBeInTheDocument();
    expect(stagePill("Jane Tan").getByText("Lead")).toBeInTheDocument();
  });
});

describe("the done count in the header", () => {
  const done = (id: string, daysAgo: number) => ({
    id, title: `Done ${id}`, dueDate: null, firstDueDate: null, movedCount: 0, status: "done", outcome: null,
    closedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(), owner: null, mine: true, due: "undated", contact: null,
  });
  const count = () => header().querySelector("[data-done-week]");

  it("shows on To do's Monsoon view only", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [done("a", 1), done("b", 3), done("c", 30)] } } as never);
    render(<MonsoonApp />);
    await waitFor(() => expect(count()).toHaveTextContent("✓2"));
    expect(count()).toHaveAttribute("title", "2 done in the last 7 days");
    await user.click(viewSwitch());
    expect(count()).toBeNull();
    await user.click(viewSwitch());
    expect(count()).toHaveTextContent("✓2");
    await user.click(headerTab("Contacts"));
    expect(count()).toBeNull();
  });
});

describe("closing a contact goes back to where it was opened from", () => {
  const ROW = {
    id: "t1", title: "Send deck", dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null,
    closedAt: null, owner: null, mine: true, due: "undated",
    contact: {
      memberId: "m1", memberKind: "person", name: "Jane Tan", company: "Acme Capital", personId: "p1", orgId: "o1",
      aboutPersonId: null, aboutName: null, stage: "lead", stageLabel: "Lead", priority: null, lastAction: null,
    },
  };
  const PERSON = {
    kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
    email: null, phone: null, linkedin: null, country: null, website: null, notes: null,
    member: null, memberOf: null, timelineOf: null, timeline: [], timelineTotal: 0, people: [],
  };
  const COMPANY = {
    ...PERSON, kind: "company", personId: null, name: "Acme Capital", title: null, company: null,
    people: [{ personId: "p2", name: "Ravi Patel", title: "Analyst" }],
  };
  const HIT = { kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital", email: null, member: null, memberOf: null };
  const profiles = () =>
    m.loadProfile.mockImplementation((async (_estate: string, target: { personId?: string }) => ({
      status: 200,
      body: { profile: target.personId === "p1" ? PERSON : target.personId === "p2" ? { ...PERSON, personId: "p2", name: "Ravi Patel" } : COMPANY },
    })) as never);
  const card = () => within(left()).queryByRole("region", { name: "Send deck" });
  const back = (label: string) => within(left()).findByRole("button", { name: label });
  const searchBox = () => within(left()).queryByRole("textbox", { name: "Search contacts" }) ?? within(left()).queryByRole("searchbox");
  const refAnswer = () =>
    m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Jane.", refs: [{ memberId: "m1", personId: "p1", name: "Jane Tan", company: "Acme Capital", kind: "person" }], proposals: [] } } as never);

  /** A to-do's card on To do, then its contact by the name on the card. */
  async function fromTodoCard(user: User) {
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [ROW], done: [] } } as never);
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [HIT] } } as never);
    profiles();
    await opened();
    await user.click(await within(left()).findByRole("button", { name: "Send deck" }));
    await user.click(within(card()!).getByRole("button", { name: /Jane Tan/ }));
    expect(await within(left()).findByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
  }

  it("from a to-do card: the link says To do, and the same card is still open", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    expect(within(left()).queryByRole("button", { name: "‹ Contacts" })).not.toBeInTheDocument();
    await user.click(await back("‹ To do"));
    expect(headerTab("To do")).toHaveAttribute("aria-pressed", "true");
    expect(card()).toBeInTheDocument();
  });

  it("from the capture screen: the link says Back, and what was typed is kept", async () => {
    const user = userEvent.setup();
    profiles();
    refAnswer();
    render(<MonsoonApp />);
    await ready();
    await user.type(screen.getByLabelText("Name"), "Ravi Patel");
    await user.type(askBox(), "Who is Jane?{Enter}");
    await user.click(await within(pane()).findByRole("button", { name: /Jane Tan/ }));
    await user.click(await back("‹ Back"));
    expect(screen.getByLabelText("Name")).toHaveValue("Ravi Patel");
    for (const name of ["To do", "Contacts"]) expect(headerTab(name)).toHaveAttribute("aria-pressed", "false");
  });

  it("a header tab forgets where the contact was opened from", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    // The profile has a header element of its own, so the tabs are found by their group.
    const tab = (name: string) => within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name });
    await user.click(tab("To do"));
    await user.click(tab("Contacts"));
    await user.click(await back("‹ Contacts"));
    await toList(user);
    expect(tab("Contacts")).toHaveAttribute("aria-pressed", "true");
    expect(searchBox()).toBeInTheDocument();
  });

  it("another contact opened from the first one's company still goes back to To do", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    await user.click(await within(left()).findByRole("button", { name: "Acme Capital" }));
    await user.click(await within(left()).findByRole("button", { name: /Ravi Patel/ }));
    expect(await within(left()).findByRole("heading", { name: "Ravi Patel" })).toBeInTheDocument();
    await user.click(await back("‹ To do"));
    expect(card()).toBeInTheDocument();
  });

  it("a contact opened from the Contacts list goes back to the list", async () => {
    const user = userEvent.setup();
    profiles();
    await opened();
    await user.click(headerTab("Contacts"));
    await toList(user);
    await openJane(user);
    await user.click(await back("‹ Contacts"));
    expect(searchBox()).toBeInTheDocument();
  });

  it("an Ask list that replaces the contact forgets where it was opened from", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    const view = { kind: "contacts", note: "Showed 1 contact", label: "1 contact", title: "Warm", contacts: [{ ref: { memberId: "m1", personId: "p1", name: "Jane Tan", company: "Acme Capital", kind: "person" }, stage: "lead", lastActionAt: null, reason: null }] };
    m.askCrm.mockResolvedValue({ status: 200, body: { answer: "One.", refs: [], proposals: [], view } } as never);
    await user.type(askBox(), "Who is warm?{Enter}");
    await within(left()).findByText("From Ask:");
    await user.click(within(left()).getByRole("button", { name: "Open Jane Tan" }));
    expect(await back("‹ Contacts")).toBeInTheDocument();
  });

  const mainOf = () => left().querySelector("main")!;
  const narrow = () => {
    expect(mainOf()).toHaveClass("max-w-3xl");
    expect(mainOf()).not.toHaveClass("xl:max-w-5xl");
  };

  it("an open contact widens the column from xl, and To do keeps its width", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    // Below xl the old width still holds.
    expect(mainOf()).toHaveClass("max-w-3xl", "xl:max-w-5xl");
    await user.click(await back("‹ To do"));
    narrow();
  });

  it("the contact list has the wider column, and the edit form sits in the left column", async () => {
    const user = userEvent.setup();
    profiles();
    await opened();
    await user.click(headerTab("Contacts"));
    await toList(user);
    await screen.findByRole("searchbox");
    expect(mainOf()).toHaveClass("max-w-5xl");
    await openJane(user);
    expect(mainOf()).toHaveClass("xl:max-w-5xl");
    await user.click(await within(left()).findByRole("button", { name: "Edit" }));
    const form = within(left()).getByRole("button", { name: "Review changes" });
    expect(left().querySelector("[data-profile-main]")).toContainElement(form);
    expect(left().querySelector("[data-profile-side]")).not.toContainElement(form);
  });

  it("Your page open over a contact keeps the usual width", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    // The profile has a header element of its own, so the name menu is found on the whole screen.
    await user.click(screen.getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Your page" }));
    await waitFor(() => expect(m.loadUserPage).toHaveBeenCalled());
    narrow();
  });

  // The left pane scrolls in one box that stays across screens; jsdom lays nothing out, so its
  // scrollTop is a plain number here.
  const scroller = () => left().firstElementChild as HTMLDivElement;
  const scrolledTo = (top: number) => Object.defineProperty(scroller(), "scrollTop", { value: top, writable: true, configurable: true });
  const JANE_VIEW = { kind: "contact", note: "Opened Jane Tan", label: "Jane Tan", ref: { memberId: "m1", personId: "p1", name: "Jane Tan", company: "Acme Capital", kind: "person" } };
  const askShows = (extra: object) => m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Here.", refs: [], proposals: [], ...extra } } as never);

  it("an Ask contact view shown from To do closes back to To do", async () => {
    const user = userEvent.setup();
    profiles();
    askShows({ view: JANE_VIEW });
    await opened();
    await user.type(askBox(), "Show Jane{Enter}");
    // The back link is drawn again once the profile has loaded, so wait for the name first.
    await within(left()).findByRole("heading", { name: "Jane Tan" });
    await user.click(await back("‹ To do"));
    expect(within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true");
  });

  it("Run research from Ask on To do closes back to To do", async () => {
    const user = userEvent.setup();
    profiles();
    askShows({ research: { personId: "p1", name: "Jane Tan", company: "Acme Capital" } });
    m.researchContact.mockReturnValue(new Promise(() => {}) as never);
    await opened();
    await user.type(askBox(), "Research Jane{Enter}");
    await user.click(await within(pane()).findByRole("button", { name: "Run research" }));
    expect(await back("‹ To do")).toBeInTheDocument();
  });

  it("a contact left through New to-do leaves no origin for the next one", async () => {
    const user = userEvent.setup();
    profiles();
    refAnswer();
    render(<MonsoonApp />);
    await ready();
    await user.type(askBox(), "Who is Jane?{Enter}");
    await user.click(await within(pane()).findByRole("button", { name: /Jane Tan/ }));
    expect(await back("‹ Back")).toBeInTheDocument();
    // The profile has a header element of its own, so Add is found on the whole screen.
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.click(screen.getByRole("menuitem", { name: "New to-do" }));
    const tab = () => within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name: "Contacts" });
    // The contact is still open behind: the first tap shows it, the second goes to the list.
    await user.click(tab());
    await user.click(tab());
    await toList(user);
    await openJane(user);
    expect(await back("‹ Contacts")).toBeInTheDocument();
  });

  it("both of the desktop's scrollers have a thin scrollbar that is dark in the dark theme", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    for (const el of [scroller(), left().querySelector("[data-profile-side]")]) {
      expect(el).toHaveClass("[scrollbar-width:thin]", "dark:[color-scheme:dark]");
    }
  });

  it("a contact opened from far down To do shows from the top, and Back returns to the same place", async () => {
    const user = userEvent.setup();
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [ROW], done: [] } } as never);
    profiles();
    await opened();
    await user.click(await within(left()).findByRole("button", { name: "Send deck" }));
    scrolledTo(640);
    await user.click(within(card()!).getByRole("button", { name: /Jane Tan/ }));
    await within(left()).findByRole("heading", { name: "Jane Tan" });
    expect(scroller().scrollTop).toBe(0);
    scroller().scrollTop = 90;
    // With the card's own scroll silent, the remembered place is what stands.
    await user.click(await back("‹ To do"));
    expect(scroller().scrollTop).toBe(640);
  });

  it("back on To do, the open card's own scroll has the last word", async () => {
    const user = userEvent.setup();
    await fromTodoCard(user);
    scrolledTo(0);
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () {
      scroller().scrollTop = 123;
    };
    try {
      await user.click(await back("‹ To do"));
      expect(scroller().scrollTop).toBe(123);
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  it("an Ask contact view also shows from the top and gives the place back", async () => {
    const user = userEvent.setup();
    profiles();
    askShows({ view: JANE_VIEW });
    await opened();
    scrolledTo(300);
    await user.type(askBox(), "Show Jane{Enter}");
    await within(left()).findByRole("heading", { name: "Jane Tan" });
    expect(scroller().scrollTop).toBe(0);
    await user.click(await back("‹ To do"));
    expect(scroller().scrollTop).toBe(300);
  });

  it("a contact opened from the Contacts list starts at the top", async () => {
    const user = userEvent.setup();
    profiles();
    await opened();
    await user.click(headerTab("Contacts"));
    await toList(user);
    await screen.findByRole("button", { name: /^Jane Tan/ });
    scrolledTo(500);
    await openJane(user);
    await within(left()).findByRole("heading", { name: "Jane Tan" });
    expect(scroller().scrollTop).toBe(0);
  });

  /** The Contacts list, scrolled far down, and Jane opened from it. */
  async function fromFarDownList(user: User) {
    m.loadExplore.mockResolvedValue({ status: 200, body: { explore: { ...EXPLORE, rows: [EXPLORE.rows[0], { ...EXPLORE.rows[0], memberId: "m2", personId: "p2", name: "Ravi Patel" }], total: 2 } } } as never);
    profiles();
    await opened();
    await user.click(headerTab("Contacts"));
    await toList(user);
    await screen.findByRole("button", { name: /^Jane Tan/ });
    scrolledTo(900);
    await openJane(user);
    await within(left()).findByRole("heading", { name: "Jane Tan" });
  }

  it("the Contacts list keeps its place after a contact is closed", async () => {
    const user = userEvent.setup();
    await fromFarDownList(user);
    expect(scroller().scrollTop).toBe(0);
    scroller().scrollTop = 40;
    await user.click(await back("‹ Contacts"));
    expect(searchBox()).toBeInTheDocument();
    expect(scroller().scrollTop).toBe(900);
  });

  it("stepping shows each contact from the top and Back still returns to the list's place", async () => {
    const user = userEvent.setup();
    await fromFarDownList(user);
    scroller().scrollTop = 40;
    await user.click(within(left()).getByRole("button", { name: "Next contact" }));
    await within(left()).findByRole("heading", { name: "Ravi Patel" });
    expect(scroller().scrollTop).toBe(0);
    await user.click(await back("‹ Contacts"));
    expect(scroller().scrollTop).toBe(900);
  });

  it("a page opened over the contact still gives the list its place back", async () => {
    const user = userEvent.setup();
    await fromFarDownList(user);
    // The profile has a header element of its own, so the name menu is found on the whole screen.
    await user.click(screen.getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Your page" }));
    await waitFor(() => expect(m.loadUserPage).toHaveBeenCalled());
    await user.click(within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name: "Contacts" }));
    await within(left()).findByRole("heading", { name: "Jane Tan" });
    await user.click(await back("‹ Contacts"));
    expect(scroller().scrollTop).toBe(900);
  });

  it("a contact closed on the narrow layout leaves no place to restore on the wide one", async () => {
    const user = userEvent.setup();
    await fromFarDownList(user);
    act(() => screenWidth.set(false));
    await user.click(await screen.findByRole("button", { name: "Close contact" }));
    act(() => screenWidth.set(true));
    scrolledTo(5);
    await user.click(headerTab("To do"));
    // To do starts at its top: the list's old place (900) is not given to it.
    expect(scroller().scrollTop).toBe(0);
  });

  it("a contact opened from Ask while Groups shows takes the place of the Groups page", async () => {
    const user = userEvent.setup();
    profiles();
    refAnswer();
    m.fetchGroups.mockReturnValue(new Promise(() => {}) as never);
    await opened();
    await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Groups" }));
    scrolledTo(700);
    await user.type(askBox(), "Who is Jane?{Enter}");
    await user.click(await within(pane()).findByRole("button", { name: /Jane Tan/ }));
    // The contact shows at once, not hidden behind Groups, and Groups' place is not taken for To do's.
    await within(left()).findByRole("heading", { name: "Jane Tan" });
    await user.click(await back("‹ To do"));
    expect(scroller().scrollTop).toBe(0);
  });

  it("asks before a name chip takes a typed to-do off screen", async () => {
    const user = userEvent.setup();
    profiles();
    refAnswer();
    await opened();
    await addFromHeader(user, "New to-do");
    await within(left()).findByRole("heading", { name: "New to-do" });
    await user.type(askBox(), "Who is Jane?{Enter}");
    const chip = await within(pane()).findByRole("button", { name: /Jane Tan/ });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      await user.click(chip);
      // Staying keeps the form, and what is typed in it, on screen.
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(within(left()).getByRole("heading", { name: "New to-do" })).toBeInTheDocument();
      expect(within(left()).queryByRole("heading", { name: "Jane Tan" })).toBeNull();
      confirm.mockReturnValue(true);
      await user.click(chip);
      await within(left()).findByRole("heading", { name: "Jane Tan" });
    } finally {
      confirm.mockRestore();
    }
  });
});
