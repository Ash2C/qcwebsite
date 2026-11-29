// @vitest-environment jsdom
import { reportClaudeStatus } from "./claudeStatus";
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MonsoonApp from "./MonsoonApp";
import * as api from "./api";
import { fakeMatchMedia } from "./testing/matchMedia";
import { downsizeImage } from "./image";

vi.mock("./api", () => ({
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

let screenWidth: ReturnType<typeof fakeMatchMedia>;

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  localStorage.setItem("monsoon.code", "acme");
  vi.resetAllMocks();
  vi.mocked(downsizeImage).mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  signedInWith(TRAXO, ZEROONE);
  m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [] } } as never);
  m.searchContacts.mockResolvedValue({ status: 200, body: { results: [] } } as never);
  m.loadClaudeKey.mockResolvedValue({ status: 200, body: {} } as never);
  m.loadUserPage.mockResolvedValue({ status: 200, body: {} } as never);
  screenWidth = fakeMatchMedia(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function ready() {
  await screen.findByRole("button", { name: "Save" });
}
const pane = () => screen.getByRole("complementary", { name: "Ask Monsoon" });
const left = () => screen.getByTestId("desktop-left");
const header = () => screen.getByRole("banner");
const askBox = () => screen.getByRole("textbox", { name: "Your question" });
const answer = (text: string) => ({ status: 200, body: { answer: text, refs: [], proposals: [] } }) as never;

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
    for (const name of ["Capture", "To do", "Contacts"]) expect(within(header()).getByRole("button", { name })).toHaveAttribute("aria-pressed", "false");
    await user.click(within(header()).getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("menuitem", { name: "Claude key" }));
    await waitFor(() => expect(m.loadClaudeKey).toHaveBeenCalled());
    await user.click(within(header()).getByRole("button", { name: "Capture" }));
    expect(await within(left()).findByRole("button", { name: "Save" })).toBeInTheDocument();
    expect(within(pane()).getByRole("textbox", { name: "Your question" })).toBeInTheDocument();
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
    await user.click(within(header()).getByRole("button", { name: "To do" }));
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
      await user.click(within(header()).getByRole("button", { name: "To do" }));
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
      await user.click(within(header()).getByRole("button", { name: "Capture" }));
      expect(within(pane()).queryByText(/Looking at/)).not.toBeInTheDocument();
    });

    it("while the page is writing, the header's tabs, CRM select and name menu are disabled", async () => {
      const user = userEvent.setup();
      const row = { ...ROW, contact: null };
      m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [row], done: [] } } as never);
      m.todoAction.mockReturnValue(new Promise(() => {}) as never);
      render(<MonsoonApp />);
      await ready();
      await user.click(within(header()).getByRole("button", { name: "To do" }));
      await user.click(await screen.findByRole("button", { name: "Mark done: Send deck" }));
      await waitFor(() => expect(within(header()).getByRole("button", { name: "Capture" })).toBeDisabled());
      expect(within(header()).getByRole("button", { name: "Contacts" })).toBeDisabled();
      expect(within(header()).getByRole("combobox", { name: "CRM" })).toBeDisabled();
      expect(within(header()).getByRole("button", { name: "Dana Lee" })).toBeDisabled();
    });
  });
});
