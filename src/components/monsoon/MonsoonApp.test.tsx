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
  fetchGroups: vi.fn(),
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

/** The bottom bar is under the expanded Ask window: minimising the window shows it. */
async function showBar(user: { click(el: Element): Promise<void> }) {
  // An open contact takes the whole screen on the phone, and so does an expanded Ask window.
  const minimise = screen.queryByRole("button", { name: "Minimise Ask and keep reading" });
  if (minimise) await user.click(minimise);
  const close = screen.queryByRole("button", { name: "Close contact" });
  if (close && !screen.queryByRole("navigation", { name: "Main" })) await user.click(close);
}

/** The capture screen is behind Add in the bottom bar: Add, then New contact. */
async function toCapture(user: { click(el: Element): Promise<void> }) {
  await showBar(user);
  await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Add" }));
  const item = screen.queryByRole("menuitem", { name: "New contact" });
  if (item) await user.click(item);
}

/** A new to-do starts from Add in the bottom bar too. */
async function newTodo(user: { click(el: Element): Promise<void> }) {
  await showBar(user);
  await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Add" }));
  await user.click(screen.getByRole("menuitem", { name: "New to-do" }));
}

/** On the phone the To do tab starts on the To do view; these tests are about the list. */
async function todoList(user: { click(el: Element): Promise<void> }) {
  const chip = screen.queryByRole("button", { name: "Monsoon view" });
  if (chip?.getAttribute("aria-pressed") === "true") await user.click(chip);
}

const ESTATES = {
  estates: [
    {
      key: "traxo",
      label: "Traxo",
      defaultRole: "lp_prospect",
      available: true,
      todos: true,
      roles: [
        { key: "lp_prospect", label: "LP prospect" },
        { key: "introducer", label: "Introducer" },
      ],
    },
    {
      key: "zeroone",
      label: "Zero One",
      defaultRole: "investor",
      available: true,
      todos: true,
      roles: [
        { key: "investor", label: "investor" },
        { key: "reader", label: "Reader" },
      ],
    },
  ],
};

const CARD = {
  name: "Jane Tan",
  title: "Partner",
  org: "Acme Capital",
  email: "jane@acme.com",
  phone: "",
  linkedin: "",
  raw_text: "Jane Tan Partner Acme Capital",
  kind: "card" as const,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type User = ReturnType<typeof userEvent.setup>;

function signedIn() {
  m.loadEstates.mockResolvedValue({ status: 200, body: ESTATES });
}

async function pickPhoto(user: User) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, new File(["img"], "card.jpg", { type: "image/jpeg" }));
}

async function ready() {
  // The phone opens on To do; these tests start from the capture screen, behind Add in the bottom bar.
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" }) ?? screen.queryByRole("navigation", { name: "Main" })).not.toBeNull());
  if (!screen.queryByRole("button", { name: "Save" })) {
    fireEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Add" }));
    const item = screen.queryByRole("menuitem", { name: "New contact" });
    if (item) fireEvent.click(item);
  }
  await screen.findByRole("button", { name: "Save" });
}

async function typeName(user: User, name = "Jane Tan") {
  await user.type(screen.getByLabelText("Name"), name);
}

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
  // Node's own experimental localStorage can shadow jsdom's; use a fixed fake.
  vi.stubGlobal("localStorage", memoryStorage());
  localStorage.setItem("monsoon.code", "acme");
  vi.resetAllMocks();
  m.loadBoard.mockResolvedValue({ status: 200, body: { board: [] } } as never);
  vi.mocked(downsizeImage).mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  // A profile on a to-do CRM reads its contact's to-dos; most tests have none.
  m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [] } } as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MonsoonApp", () => {
  it("shows the passcode screen when estates returns 401, then the app after sign-in", async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    render(<MonsoonApp />);
    const field = await screen.findByLabelText("Passcode");
    signedIn();
    await user.type(field, "a-long-passcode-here");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(m.signIn).toHaveBeenCalledWith("acme", "a-long-passcode-here");
    await ready();
  });

  describe("Sign in with Google on the passcode screen", () => {
    const locked = () => m.loadEstates.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
    const googleLink = () => screen.queryByRole("link", { name: "Sign in with Google" });

    it("with Google off the passcode screen is exactly as before: no button, no extra line", async () => {
      locked();
      m.loadSignInOptions.mockResolvedValue({ google: false, signups: false });
      render(<MonsoonApp />);
      const form = (await screen.findByLabelText("Passcode")).closest("form") as HTMLElement;
      await waitFor(() => expect(m.loadSignInOptions).toHaveBeenCalledTimes(1));
      expect(googleLink()).not.toBeInTheDocument();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(screen.queryByText("or use a company code")).not.toBeInTheDocument();
      expect(screen.queryByText(/Google/)).not.toBeInTheDocument();
      // Logo, the two fields in their card, and Unlock: nothing else.
      expect(form.children).toHaveLength(3);
      expect(screen.getByLabelText("Company code")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Unlock" })).toBeDisabled();
    });

    it("stays as before when the answer does not come, is not a clear yes, or fails", async () => {
      locked();
      for (const answer of [undefined, null, { google: "yes" }, {}]) {
        m.loadSignInOptions.mockResolvedValue(answer as never);
        render(<MonsoonApp />);
        await screen.findByLabelText("Passcode");
        await waitFor(() => expect(m.loadSignInOptions).toHaveBeenCalled());
        await act(async () => {});
        expect(googleLink()).not.toBeInTheDocument();
        cleanup();
        m.loadSignInOptions.mockClear();
      }
      m.loadSignInOptions.mockRejectedValue(new Error("net"));
      render(<MonsoonApp />);
      await screen.findByLabelText("Passcode");
      await waitFor(() => expect(m.loadSignInOptions).toHaveBeenCalled());
      await act(async () => {});
      expect(googleLink()).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Unlock" })).toBeInTheDocument();
    });

    it("with Google on, shows a full-width link to start, above the code fields, with the or line between", async () => {
      locked();
      m.loadSignInOptions.mockResolvedValue({ google: true, signups: false });
      render(<MonsoonApp />);
      const link = await screen.findByRole("link", { name: "Sign in with Google" });
      expect(link).toHaveAttribute("href", "/api/monsoon/google/start");
      expect(link.className).toMatch(/\bw-full\b/);
      expect(link.className).toMatch(/min-h-\[52px\]/);
      // Readable in both modes: its own colours for light and for dark.
      expect(link.className).toMatch(/\bbg-ms-blue/);
      expect(link.className).toMatch(/dark:bg-ms-marigold/);
      expect(link).not.toHaveAttribute("target");
      const or = screen.getByText("or use a company code");
      const code = screen.getByLabelText("Company code");
      expect(link.compareDocumentPosition(or) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(or.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(document.querySelector("img[src*='google' i]")).toBeNull();
    });

    it("the passcode fields still sign in with the Google button showing", async () => {
      const user = userEvent.setup();
      m.loadEstates.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
      m.loadSignInOptions.mockResolvedValue({ google: true, signups: true });
      m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
      render(<MonsoonApp />);
      await screen.findByRole("link", { name: "Sign in with Google" });
      signedIn();
      await user.type(screen.getByLabelText("Passcode"), "pw-123");
      await user.click(screen.getByRole("button", { name: "Unlock" }));
      expect(m.signIn).toHaveBeenCalledWith("acme", "pw-123");
      await ready();
      expect(googleLink()).not.toBeInTheDocument();
    });

    it("is not asked while signed in", async () => {
      signedIn();
      render(<MonsoonApp />);
      await ready();
      expect(m.loadSignInOptions).not.toHaveBeenCalled();
    });
  });

  describe("company code sign-in", () => {
    it("prefills the code from localStorage and posts both fields; stores the code after success", async () => {
      const user = userEvent.setup();
      localStorage.setItem("monsoon.code", "stored");
      m.loadEstates.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
      m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
      render(<MonsoonApp />);
      const code = await screen.findByLabelText("Company code");
      expect(code).toHaveValue("stored");
      expect(code).toHaveAttribute("autocapitalize", "none");
      expect(code).toHaveAttribute("autocomplete", "organization");
      await user.clear(code);
      await user.type(code, "  NewCo ");
      await user.type(screen.getByLabelText("Passcode"), "pw-123");
      signedIn();
      await user.click(screen.getByRole("button", { name: "Unlock" }));
      expect(m.signIn).toHaveBeenCalledWith("newco", "pw-123");
      await ready();
      expect(localStorage.getItem("monsoon.code")).toBe("newco");
    });

    it("shows the server message for a 429", async () => {
      const user = userEvent.setup();
      m.loadEstates.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
      m.signIn.mockResolvedValue({
        status: 429,
        body: { error: "Wrong company code or passcode. Try again later." },
      });
      render(<MonsoonApp />);
      await user.type(await screen.findByLabelText("Passcode"), "x");
      await user.click(screen.getByRole("button", { name: "Unlock" }));
      expect(await screen.findByText("Wrong company code or passcode. Try again later.")).toBeInTheDocument();
    });

    it("keeps Unlock disabled until both fields are filled", async () => {
      const user = userEvent.setup();
      localStorage.removeItem("monsoon.code");
      m.loadEstates.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
      render(<MonsoonApp />);
      const unlock = await screen.findByRole("button", { name: "Unlock" });
      expect(unlock).toBeDisabled();
      await user.type(screen.getByLabelText("Passcode"), "pw");
      expect(unlock).toBeDisabled();
      await user.type(screen.getByLabelText("Company code"), "acme");
      expect(unlock).toBeEnabled();
    });

    it("shows the signed-in person's name in the header", async () => {
      signedIn();
      m.loadEstates.mockResolvedValue({
        status: 200,
        body: { ...ESTATES, person: { id: "p1", name: "Dana Lee" }, customer: { name: "Acme" } },
      } as never);
      render(<MonsoonApp />);
      // Their initials, on the round button to their page.
      expect(await screen.findByRole("button", { name: "Dana Lee, your page" })).toHaveTextContent("DL");
    });
  });

  it('wrong passcode shows "Wrong passcode"', async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
    m.signIn.mockResolvedValue({ status: 401, body: { error: "Wrong passcode" } });
    render(<MonsoonApp />);
    await user.type(await screen.findByLabelText("Passcode"), "nope");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText("Wrong passcode")).toBeInTheDocument();
  });

  it("remembers the estate", async () => {
    localStorage.setItem("monsoon.estate", "zeroone");
    signedIn();
    render(<MonsoonApp />);
    await ready();
    expect(screen.getByRole("button", { name: "Zero One" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Role")).toHaveValue("investor");
  });

  it("defaults to traxo when localStorage throws", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    signedIn();
    render(<MonsoonApp />);
    await ready();
    expect(screen.getByRole("button", { name: "Traxo" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.setup().click(screen.getByRole("button", { name: "Zero One" }));
    expect(screen.getByLabelText("Role")).toHaveValue("investor");
  });

  it("unavailable estate is disabled", async () => {
    m.loadEstates.mockResolvedValue({
      status: 200,
      body: {
        estates: [ESTATES.estates[0], { ...ESTATES.estates[1], available: false }],
      },
    });
    render(<MonsoonApp />);
    await ready();
    expect(screen.getByRole("button", { name: "Zero One (unavailable)" })).toBeDisabled();
  });

  it("the header chip shows the Claude key status from the server and opens the key screen", async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValue({ status: 200, body: { ...ESTATES, claude: { status: "ok" } } });
    m.loadClaudeKey.mockResolvedValue({
      status: 200,
      body: { key: { status: "key_rejected", last4: "4f2A", checkedAt: null, setAt: null, setBy: null, keyPerson: "Ann", canChange: true } },
    });
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Connected" }));
    expect(await screen.findByRole("heading", { name: "Claude key" })).toBeInTheDocument();
    expect(await screen.findByText("Not connected")).toBeInTheDocument();
    // What the key screen learned is what the chip shows after Back.
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Key refused" })).toBeInTheDocument();
    expect(screen.getByText("Snap or choose a photo")).toBeInTheDocument();
  });

  it("the chip turns red when a photo read says the key is missing", async () => {
    signedIn();
    render(<MonsoonApp />);
    await ready();
    expect(screen.getByRole("button", { name: "API key" })).toBeInTheDocument();
    act(() => reportClaudeStatus("missing"));
    expect(screen.getByRole("button", { name: "Key needed" })).toBeInTheDocument();
  });

  it("one estate is only named; two are small text on the one top row, with the person's page at its end", async () => {
    m.loadEstates.mockResolvedValue({ status: 200, body: { estates: [ESTATES.estates[0]], person: { id: "p1", name: "Dana Lee" } } });
    const one = render(<MonsoonApp />);
    await ready();
    expect(screen.queryByRole("group", { name: "Estate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Traxo" })).toBeNull();
    expect(screen.getByText("Traxo")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dana Lee, your page" })).toBeInTheDocument();
    one.unmount();

    m.loadEstates.mockResolvedValue({ status: 200, body: { ...ESTATES, person: { id: "p1", name: "Dana Lee" } } });
    render(<MonsoonApp />);
    await ready();
    const group = screen.getByRole("group", { name: "Estate" });
    // On the same row as the way to the person's page, not a bar of its own.
    expect(group.parentElement?.parentElement).toContainElement(screen.getByRole("button", { name: "Dana Lee, your page" }));
    expect(within(group).getByRole("button", { name: "Traxo" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.setup().click(within(group).getByRole("button", { name: "Zero One" }));
    expect(within(group).getByRole("button", { name: "Zero One" })).toHaveAttribute("aria-pressed", "true");
  });

  it("fills the form from a photo", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD] } });
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan"));
    expect(m.readCards).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Company")).toHaveValue("Acme Capital");
    expect(screen.getByLabelText("Email")).toHaveValue("jane@acme.com");
  });

  it("read failure keeps the form usable", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 502, body: { error: "x" } });
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    expect(
      await screen.findByText("Could not read the photo. Try again or type the details."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await typeName(user);
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("a read refused for a missing Claude key says so instead of blaming the photo", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 409, body: { error: "claude_key_missing" } });
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    expect(
      await screen.findByText(
        "Photos cannot be read yet: this account has no Claude API key. To add one, tap the status chip at the top of Monsoon. You can type the details instead.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Could not read the photo/)).not.toBeInTheDocument();
  });

  it("a read refused because Claude rejected the key says so", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 409, body: { error: "claude_key_rejected" } });
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    expect(
      await screen.findByText(
        "Photos cannot be read: Claude did not accept this account's API key. It may have expired, been revoked or lack permission. You can type the details instead.",
      ),
    ).toBeInTheDocument();
  });

  it("a photo read that fails by network or timeout shows the failure and releases the locks", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    expect(
      await screen.findByText("Could not read the photo. Try again or type the details."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zero One" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeEnabled();
    expect(document.querySelector('input[type="file"]')).toBeEnabled();
    expect(screen.getByText("Snap or choose a photo")).toBeInTheDocument();
  });

  it("a save that fails by timeout shows the failure and the Save button works again", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard
      .mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"))
      .mockResolvedValueOnce({ status: 200, body: { outcome: "added", person: "p", org: null } } as never);
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Could not save. Check signal and try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(2));
  });

  it("a sign-in that fails by timeout shows the message and the form works again", async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
    m.signIn.mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"));
    render(<MonsoonApp />);
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText("Could not sign in. Check signal and try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unlock" })).toBeEnabled();
  });

  it("the big Ask button at the bottom opens Ask, with a guess about the person just saved", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({
      status: 200,
      body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: null, role: "lp_prospect", filled: [] },
    });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Jane Tan added to Traxo. Open contact" });
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    const sheet = within(screen.getByRole("dialog", { name: "Ask" }));
    expect(sheet.getByRole("button", { name: "Tell me about Jane Tan" })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: "Speak your question" })).toBeInTheDocument();
    // While the sheet is open the big button is gone: the question box is there.
    expect(screen.queryByRole("button", { name: "Ask Monsoon" })).toBeNull();
    // The page underneath is still there.
    expect(screen.getByRole("button", { name: "Jane Tan added to Traxo. Open contact" })).toBeInTheDocument();
    await user.click(sheet.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeInTheDocument();
  });

  it("the saved line opens that person's contact card", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({
      status: 200,
      body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: "Acme Capital", role: "lp_prospect", filled: [] },
    });
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [] } } as never);
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Jane Tan added to Traxo. Open contact" }));
    await waitFor(() =>
      expect(m.loadProfile).toHaveBeenCalledWith("traxo", { personId: "6f1c2a3e-0000-4000-8000-000000000001" }, expect.any(String)),
    );
    // The contact takes the whole screen; the bottom bar is behind it.
    expect(screen.getByRole("button", { name: "Close contact" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("a saved line for another estate, or a batch summary, is plain text", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({
      status: 200,
      body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: null, role: "lp_prospect", filled: [] },
    });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Jane Tan added to Traxo. Open contact" });
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(screen.queryByRole("button", { name: /Open contact/ })).toBeNull();
    expect(screen.getByText("Jane Tan added to Traxo.")).toBeInTheDocument();
  });

  it("saves and clears", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD] } });
    m.saveCard.mockResolvedValue({
      status: 200,
      body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: "Acme Capital", role: "lp_prospect", filled: [] },
    });
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Jane Tan added to Traxo.")).toBeInTheDocument();
    expect(m.saveCard).toHaveBeenCalledWith({
      estate: "traxo",
      role: "lp_prospect",
      captureId: expect.stringMatching(UUID),
      fields: {
        name: "Jane Tan",
        title: "Partner",
        org: "Acme Capital",
        email: "jane@acme.com",
        phone: "",
        linkedin: "",
        notes: "",
      },
      extracted: CARD,
      kind: "card",
    });
    expect(screen.getByLabelText("Name")).toHaveValue("");
  });

  it("existing outcome uses the role label and lists filled fields", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValueOnce({
      status: 200,
      body: { outcome: "existing", person: "6f1c2a3e-0000-4000-8000-000000000001", org: null, role: "lp_prospect", filled: ["email", "phone"] },
    });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Jane Tan is already in Traxo as LP prospect; filled in email, phone."),
    ).toBeInTheDocument();
  });

  it("disables Save while saving", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockReturnValue(new Promise(() => {}));
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    const save = screen.getByRole("button", { name: /Save/ });
    await user.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    await user.click(save);
    expect(m.saveCard).toHaveBeenCalledTimes(1);
  });

  it("org lookalike: choosing an existing company re-saves with that name and the same captureId", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard
      .mockResolvedValueOnce({ status: 200, body: { outcome: "org_lookalike", similar: ["Acme Capital Ltd"] } })
      .mockResolvedValueOnce({
        status: 200,
        body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: "Acme Capital Ltd", role: "lp_prospect", filled: [] },
      });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.type(screen.getByLabelText("Company"), "Acme Capital");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Acme Capital looks like Acme Capital Ltd, already on file.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use Acme Capital Ltd" }));
    await screen.findByText("Jane Tan added to Traxo.");
    const [first, second] = m.saveCard.mock.calls.map((c) => c[0]);
    expect(second.captureId).toBe(first.captureId);
    expect(second.fields.org).toBe("Acme Capital Ltd");
    expect(second.newOrg).toBeUndefined();
  });

  it("org lookalike: \"It's a different company\" re-saves with newOrg true", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard
      .mockResolvedValueOnce({ status: 200, body: { outcome: "org_lookalike", similar: ["Acme Capital Ltd"] } })
      .mockResolvedValueOnce({
        status: 200,
        body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: "Acme Capital", role: "lp_prospect", filled: [] },
      });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.type(screen.getByLabelText("Company"), "Acme Capital");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "It's a different company" }));
    await screen.findByText("Jane Tan added to Traxo.");
    expect(m.saveCard.mock.calls[1][0]).toMatchObject({ newOrg: true });
    expect(m.saveCard.mock.calls[1][0].captureId).toBe(m.saveCard.mock.calls[0][0].captureId);
  });

  it('same name: "Same person" re-saves with that personId; "Different person" with false', async () => {
    const user = userEvent.setup();
    signedIn();
    const sameName: Awaited<ReturnType<typeof api.saveCard>> = {
      status: 200,
      body: { outcome: "same_name", matches: [{ personId: "p1", org: "Beta" }] },
    };
    m.saveCard
      .mockResolvedValueOnce(sameName)
      .mockResolvedValueOnce({
        status: 200,
        body: { outcome: "existing", person: "6f1c2a3e-0000-4000-8000-000000000001", org: "Beta", role: "lp_prospect", filled: [] },
      })
      .mockResolvedValueOnce(sameName)
      .mockResolvedValueOnce({
        status: 200,
        body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: null, role: "lp_prospect", filled: [] },
      });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Jane Tan is already on file at Beta. Same person?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Same person (Beta)" }));
    await screen.findByText("Jane Tan is already in Traxo as LP prospect; nothing new.");
    expect(m.saveCard.mock.calls[1][0]).toMatchObject({ samePerson: "p1" });

    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Different person" }));
    await screen.findByText("Jane Tan added to Traxo.");
    expect(m.saveCard.mock.calls[3][0]).toMatchObject({ samePerson: false });
  });

  it("ambiguous asks for the company and keeps the fields", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({ status: 200, body: { outcome: "ambiguous", orgs: ["A", null] } });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText("Several people are named Jane Tan. Add the company to say which one."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
  });

  it("duplicate says saved", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({ status: 200, body: { outcome: "duplicate", person: "6f1c2a3e-0000-4000-8000-000000000001", org: null } });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Jane Tan saved to Traxo.")).toBeInTheDocument();
  });

  it("changing estate keeps fields and resets role", async () => {
    const user = userEvent.setup();
    signedIn();
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.selectOptions(screen.getByLabelText("Role"), "introducer");
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
    expect(screen.getByLabelText("Role")).toHaveValue("investor");
    expect(localStorage.getItem("monsoon.estate")).toBe("zeroone");
  });

  it("keeps the form across a 401", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await ready();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
  });

  it("save failure keeps the fields and shows the save-failure message", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValueOnce({ status: 502, body: { error: "x" } });
    m.saveCard.mockRejectedValueOnce(new Error("network"));
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Could not save. Check signal and try again.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Could not save. Check signal and try again.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
  });

  it("a 400 invalid save shows the server error and keeps the fields", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({ status: 400, body: { outcome: "invalid", error: "unknown role: x" } });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("unknown role: x")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
  });

  it("a non-401 estates failure shows Retry, not the passcode form; Retry reloads", async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValueOnce({ status: 502, body: { error: "x" } });
    render(<MonsoonApp />);
    expect(await screen.findByText("Could not load. Check signal.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Passcode")).not.toBeInTheDocument();
    signedIn();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await ready();
  });

  it("a network error on load also shows Retry", async () => {
    m.loadEstates.mockRejectedValueOnce(new Error("offline"));
    render(<MonsoonApp />);
    expect(await screen.findByText("Could not load. Check signal.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Passcode")).not.toBeInTheDocument();
  });

  it("after sign-in, a non-401 reload failure shows the retry message", async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
    m.loadEstates.mockResolvedValueOnce({ status: 500, body: { error: "x" } });
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    render(<MonsoonApp />);
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText("Could not load. Check signal.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Passcode")).not.toBeInTheDocument();
  });

  it("the file input offers the photo library: no capture attribute", async () => {
    signedIn();
    render(<MonsoonApp />);
    await ready();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toHaveAttribute("capture");
    expect(input).toHaveAttribute("accept", "image/*");
    expect(input).toHaveAttribute("hidden");
  });

  it("re-login keeps the chosen role when it is still offered", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.selectOptions(screen.getByLabelText("Role"), "introducer");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await ready();
    expect(screen.getByLabelText("Role")).toHaveValue("introducer");
  });

  it("selects roles[0] when the estate default role is not in its list", async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValue({
      status: 200,
      body: {
        estates: [
          { ...ESTATES.estates[0], defaultRole: "gone" },
          ESTATES.estates[1],
        ],
      },
    });
    m.saveCard.mockResolvedValue({
      status: 200,
      body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: null, role: "lp_prospect", filled: [] },
    });
    render(<MonsoonApp />);
    await ready();
    expect(screen.getByLabelText("Role")).toHaveValue("lp_prospect");
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Jane Tan added to Traxo.");
    expect(m.saveCard.mock.calls[0][0].role).toBe("lp_prospect");
  });

  it("keeps an earlier same-name answer when re-saving from the company prompt", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard
      .mockResolvedValueOnce({ status: 200, body: { outcome: "same_name", matches: [{ personId: "p1", org: "Beta" }] } })
      .mockResolvedValueOnce({ status: 200, body: { outcome: "org_lookalike", similar: ["Acme Capital Ltd"] } })
      .mockResolvedValueOnce({
        status: 200,
        body: { outcome: "added", person: "6f1c2a3e-0000-4000-8000-000000000001", org: "Acme Capital Ltd", role: "lp_prospect", filled: [] },
      });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.type(screen.getByLabelText("Company"), "Acme Capital");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Different person" }));
    await user.click(await screen.findByRole("button", { name: "Use Acme Capital Ltd" }));
    await screen.findByText("Jane Tan added to Traxo.");
    expect(m.saveCard.mock.calls[1][0]).toMatchObject({ samePerson: false });
    expect(m.saveCard.mock.calls[2][0]).toMatchObject({ samePerson: false });
  });

  it("a new photo keeps Notes the user already typed", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD] } });
    render(<MonsoonApp />);
    await ready();
    await user.type(screen.getByLabelText("Notes"), "met at SFF");
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan"));
    expect(screen.getByLabelText("Notes")).toHaveValue("met at SFF");
  });

  it("editing a field or changing estate clears the prompt message and its buttons", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue({ status: 200, body: { outcome: "org_lookalike", similar: ["Acme Capital Ltd", "Acme Cap"] } });
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.type(screen.getByLabelText("Company"), "Acme Capital");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Acme Capital looks like a company already on file.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Title"), "x");
    expect(screen.queryByText("Acme Capital looks like a company already on file.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use Acme Capital Ltd" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Acme Capital looks like a company already on file.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(screen.queryByText("Acme Capital looks like a company already on file.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "It's a different company" })).not.toBeInTheDocument();
  });

  const BOB = { ...CARD, name: "Bob Lee", org: "", email: "bob@x.com", raw_text: "Bob Lee" };
  const ADDED = { status: 200, body: { outcome: "added", person: "p", org: null } } as never;

  async function openBatch(user: User) {
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD, BOB] } });
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await screen.findByText("2 cards found");
  }

  it("two or more cards open the batch review", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD, BOB] } });
    render(<MonsoonApp />);
    await ready();
    await user.type(screen.getByLabelText("Notes"), "demo day");
    await user.selectOptions(screen.getByLabelText("Role"), "introducer");
    await pickPhoto(user);
    expect(await screen.findByText("2 cards found")).toBeInTheDocument();
    expect(screen.getByText("Jane Tan · Acme Capital")).toBeInTheDocument();
    expect(screen.getByLabelText("Role")).toHaveValue("introducer");
    expect(screen.getByLabelText("Note")).toHaveValue("demo day");
    expect(screen.getByRole("group", { name: "Estate" })).toBeInTheDocument();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("matches from the read go to the batch rows, and Open profile switches to Contacts with the batch kept", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    const exact = {
      match: "exact",
      candidates: [
        { personId: "p1", name: "Jane Tan", title: null, company: "Acme Capital", email: null, member: null, memberOf: null, by: "name_company", nameAgrees: true },
      ],
    };
    m.readCards.mockResolvedValue({
      status: 200,
      body: { cards: [CARD, BOB], matches: [exact, { match: "none", candidates: [] }] },
    } as never);
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await screen.findByText("2 cards found");
    expect(screen.getByText("On file")).toBeInTheDocument();
    expect(screen.getByText("New")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await user.click(screen.getByRole("button", { name: "Open profile" }));
    await waitFor(() => expect(m.loadProfile).toHaveBeenCalled());
    // Closing the contact goes back to where it was opened from: the batch.
    await user.click(screen.getByRole("button", { name: "Close contact" }));
    expect(await screen.findByText("2 cards found")).toBeInTheDocument();
  });

  it("a read with matches null opens the batch without tags", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD, BOB], matches: null } } as never);
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await screen.findByText("2 cards found");
    expect(screen.queryByText("New")).toBeNull();
    expect(screen.queryByText("Check")).toBeNull();
  });

  it("one card still fills the single form", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD] } });
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan"));
    expect(screen.queryByText(/cards found/)).toBeNull();
  });

  it("zero cards leaves the form usable", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards: [] } });
    render(<MonsoonApp />);
    await ready();
    await user.type(screen.getByLabelText("Name"), "Old");
    await user.type(screen.getByLabelText("Notes"), "keep me");
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue(""));
    expect(screen.getByLabelText("Notes")).toHaveValue("keep me");
    expect(screen.queryByText(/cards found/)).toBeNull();
    await typeName(user);
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("keeps the batch across a 401", async () => {
    const user = userEvent.setup();
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    m.saveCard
      .mockResolvedValueOnce(ADDED)
      .mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    await openBatch(user);
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText("2 cards found")).toBeInTheDocument();
    expect(screen.getByText("Jane Tan added to Traxo.")).toBeInTheDocument();
    expect(screen.getByText("Bob Lee · bob@x.com")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save all (1)" })).toBeEnabled();
  });

  it("estate buttons are disabled once a batch card is saved", async () => {
    const user = userEvent.setup();
    m.saveCard
      .mockResolvedValueOnce(ADDED)
      .mockResolvedValueOnce({ status: 400, body: { error: "bad" } } as never);
    await openBatch(user);
    expect(screen.getByRole("button", { name: "Zero One" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await screen.findByText("bad");
    expect(screen.getByRole("button", { name: "Zero One" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Traxo" })).toBeDisabled();
  });

  it("switching estate before saving resets the batch role", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED);
    await openBatch(user);
    await user.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await user.selectOptions(screen.getByLabelText("Card role"), "introducer");
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(screen.getByLabelText("Role")).toHaveValue("investor");
    expect(screen.getByLabelText("Card role")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await screen.findByText("2 saved to Zero One.");
    expect(m.saveCard.mock.calls.map((c) => [c[0].estate, c[0].role])).toEqual([
      ["zeroone", "investor"],
      ["zeroone", "investor"],
    ]);
  });

  it("Done returns to the single form with the summary message", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED);
    await openBatch(user);
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await user.click(await screen.findByRole("button", { name: "Done" }));
    expect(await screen.findByText("2 saved to Traxo.")).toBeInTheDocument();
    expect(screen.queryByText(/cards found/)).toBeNull();
    expect(screen.getByLabelText("Name")).toHaveValue("");
    expect(document.querySelector('input[type="file"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Zero One" })).toBeEnabled();
  });

  it("the estate buttons are locked while a batch save is running and free again afterwards", async () => {
    const user = userEvent.setup();
    const resolvers: ((v: never) => void)[] = [];
    m.saveCard.mockImplementation(() => new Promise((r) => resolvers.push(r as never)));
    await openBatch(user);
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Zero One" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Traxo" })).toBeDisabled();
    const bad = { status: 400, body: { error: "bad" } } as never;
    resolvers[0](bad);
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Zero One" })).toBeDisabled();
    resolvers[1](bad);
    await waitFor(() => expect(screen.getByRole("button", { name: "Zero One" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Traxo" })).toBeEnabled();
  });

  it("the estate buttons are locked while a photo is being read", async () => {
    const user = userEvent.setup();
    signedIn();
    let resolve!: (v: never) => void;
    m.readCards.mockImplementation(() => new Promise((r) => (resolve = r as never)));
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await waitFor(() => expect(m.readCards).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Zero One" })).toBeDisabled();
    resolve({ status: 200, body: { cards: [CARD] } } as never);
    await waitFor(() => expect(screen.getByRole("button", { name: "Zero One" })).toBeEnabled());
  });

  it("a spoken-notes tidy on a batch card locks the Ask switch and the estate buttons until it finishes", async () => {
    const user = userEvent.setup();
    let resolve!: (v: never) => void;
    m.refineCard.mockImplementation(() => new Promise((r) => (resolve = r as never)));
    await openBatch(user);
    expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await user.click(screen.getByRole("button", { name: "Speak notes" }));
    await user.type(screen.getByRole("textbox", { name: "Spoken notes" }), "likes tea");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(m.refineCard).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Zero One" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Traxo" })).toBeDisabled();
    resolve({
      status: 200,
      body: { fields: { name: "Jane Tan", title: "Partner", org: "Acme Capital", email: "jane@acme.com", phone: "", linkedin: "" }, notes: "likes tea" },
    } as never);
    await waitFor(() => expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeEnabled());
    expect(screen.getByRole("button", { name: "Zero One" })).toBeEnabled();
  });

  it("a reload of estates keeps the estate an open batch was started in, even if it is now unavailable", async () => {
    const user = userEvent.setup();
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    m.saveCard.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    await openBatch(user);
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.loadEstates.mockResolvedValue({
      status: 200,
      body: { estates: [{ ...ESTATES.estates[0], available: false }, ESTATES.estates[1]] },
    });
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByText("2 cards found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Traxo (unavailable)" })).toHaveAttribute("aria-pressed", "true");
    m.saveCard.mockResolvedValue(ADDED);
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await screen.findByText("2 saved to Traxo.");
    expect(m.saveCard.mock.calls.at(-1)![0].estate).toBe("traxo");
  });

  it("with no batch open, a reload may pick another estate when the stored one is unavailable", async () => {
    localStorage.setItem("monsoon.estate", "traxo");
    m.loadEstates.mockResolvedValue({
      status: 200,
      body: { estates: [{ ...ESTATES.estates[0], available: false }, ESTATES.estates[1]] },
    });
    render(<MonsoonApp />);
    await ready();
    expect(screen.getByRole("button", { name: "Zero One" })).toHaveAttribute("aria-pressed", "true");
  });

  describe("spoken notes", () => {
    const FIELDS = { name: "Jane Tan", title: "Partner", org: "Acme Capital", email: "jane@acme.com", phone: "", linkedin: "" };
    const refined = (fields: Record<string, string>, notes: string) =>
      ({ status: 200, body: { fields, notes } }) as never;

    async function loadCard(user: User) {
      signedIn();
      m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD] } });
      render(<MonsoonApp />);
      await ready();
      await pickPhoto(user);
      await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan"));
    }

    async function speak(user: User, text: string) {
      if (!screen.queryByRole("textbox", { name: "Spoken notes" })) {
        await user.click(screen.getByRole("button", { name: "Speak notes" }));
      }
      const box = screen.getByRole("textbox", { name: "Spoken notes" });
      await user.clear(box);
      await user.type(box, text);
      await user.click(screen.getByRole("button", { name: "Apply" }));
    }

    it("applying spoken notes updates notes and a corrected field, highlighted with the old value", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue(refined({ ...FIELDS, title: "CIO" }, "Now CIO.\nCall next week."));
      await loadCard(user);
      await speak(user, "she is CIO now, call next week");
      await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue("CIO"));
      expect(m.refineCard).toHaveBeenCalledWith({
        fields: FIELDS,
        notes: "",
        spoken: "she is CIO now, call next week",
      });
      expect(screen.getByLabelText("Notes")).toHaveValue("Now CIO.\nCall next week.");
      expect(screen.getByText("was: Partner")).toBeInTheDocument();
      expect(screen.getByText("was empty")).toBeInTheDocument();
      expect(screen.getByLabelText("Title").closest("[data-changed]")).not.toBeNull();
      expect(screen.getByLabelText("Notes").closest("[data-changed]")).not.toBeNull();
      expect(screen.getByLabelText("Name").closest("[data-changed]")).toBeNull();
      expect(m.saveCard).not.toHaveBeenCalled();
    });

    it("Undo restores the form", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue(refined({ ...FIELDS, title: "CIO" }, "Now CIO."));
      await loadCard(user);
      await speak(user, "x");
      await user.click(await screen.findByRole("button", { name: "Undo" }));
      expect(screen.getByLabelText("Title")).toHaveValue("Partner");
      expect(screen.getByLabelText("Notes")).toHaveValue("");
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
      expect(screen.queryByText("was: Partner")).toBeNull();
    });

    it("editing a highlighted field clears only its highlight", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue(refined({ ...FIELDS, title: "CIO" }, "Now CIO."));
      await loadCard(user);
      await speak(user, "x");
      await screen.findByText("was: Partner");
      await user.type(screen.getByLabelText("Title"), "!");
      expect(screen.getByLabelText("Title").closest("[data-changed]")).toBeNull();
      expect(screen.queryByText("was: Partner")).toBeNull();
      expect(screen.getByLabelText("Notes").closest("[data-changed]")).not.toBeNull();
      expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    });

    it("a second apply keeps the original snapshot for Undo", async () => {
      const user = userEvent.setup();
      m.refineCard
        .mockResolvedValueOnce(refined({ ...FIELDS, title: "CIO" }, "Now CIO."))
        .mockResolvedValueOnce(refined({ ...FIELDS, title: "CEO" }, "Now CEO."));
      await loadCard(user);
      await speak(user, "first");
      await screen.findByText("was: Partner");
      await speak(user, "second");
      await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue("CEO"));
      expect(m.refineCard).toHaveBeenLastCalledWith({
        fields: { ...FIELDS, title: "CIO" },
        notes: "Now CIO.",
        spoken: "second",
      });
      expect(screen.getByText("was: Partner")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(screen.getByLabelText("Title")).toHaveValue("Partner");
      expect(screen.getByLabelText("Notes")).toHaveValue("");
    });

    it("spoken draft survives a 401", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
      m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
      await loadCard(user);
      await speak(user, "keep this");
      await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
      await user.click(screen.getByRole("button", { name: "Unlock" }));
      await ready();
      expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
      await user.click(screen.getByRole("button", { name: "Speak notes" }));
      expect(screen.getByRole("textbox", { name: "Spoken notes" })).toHaveValue("keep this");
    });

    it("the save body after an apply carries the refined fields and notes", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue(refined({ ...FIELDS, title: "CIO" }, "Now CIO.\nCall next week."));
      m.saveCard.mockResolvedValue({ status: 200, body: { outcome: "added", person: "p", org: null } } as never);
      await loadCard(user);
      await speak(user, "x");
      await screen.findByText("was: Partner");
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      const body = m.saveCard.mock.calls[0][0];
      expect(body.fields).toMatchObject({ ...FIELDS, title: "CIO", notes: "Now CIO.\nCall next week." });
      expect(body.extracted).toEqual(CARD);
      // A successful save clears the highlights and the snapshot.
      await screen.findByText(/Saved|saved|Added|added/);
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });

    describe("offered to-dos", () => {
      const SEND = { title: "Send the deck", due: "2026-11-27" };
      const CALL = { title: "Call back", due: null };
      const withTodos = (todos: { title: string; due: string | null }[], notes = "Now CIO.") =>
        ({ status: 200, body: { fields: { ...FIELDS, title: "CIO" }, notes, todos } }) as never;
      const added = { status: 200, body: { outcome: "added", person: "p", org: null } } as never;

      it("shows what the tidy offered, and saving sends the ones left", async () => {
        const user = userEvent.setup();
        m.refineCard.mockResolvedValue(withTodos([SEND, CALL]));
        m.saveCard.mockResolvedValue(added);
        await loadCard(user);
        await speak(user, "x");
        expect(await screen.findByText("Send the deck · 27 Nov")).toBeInTheDocument();
        expect(screen.getByText("Call back · no date")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Remove to-do: Call back" }));
        await user.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
        expect(m.saveCard.mock.calls[0][0].todos).toEqual([SEND]);
        await screen.findByText(/Saved|saved|Added|added/);
        expect(screen.queryByRole("heading", { name: "To do" })).toBeNull();
        expect(screen.queryByText("Send the deck · 27 Nov")).toBeNull();
      });

      it("Undo brings a removed to-do back", async () => {
        const user = userEvent.setup();
        m.refineCard.mockResolvedValue(withTodos([SEND, CALL]));
        m.saveCard.mockResolvedValue(added);
        await loadCard(user);
        await speak(user, "x");
        await user.click(await screen.findByRole("button", { name: "Remove to-do: Send the deck" }));
        const undos = screen.getAllByRole("button", { name: "Undo" });
        await user.click(undos[0]);
        await user.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
        expect(m.saveCard.mock.calls[0][0].todos).toEqual([SEND, CALL]);
      });

      it("a second tidy offering the same title does not duplicate it", async () => {
        const user = userEvent.setup();
        m.refineCard
          .mockResolvedValueOnce(withTodos([SEND]))
          .mockResolvedValueOnce(withTodos([SEND, CALL], "More."));
        await loadCard(user);
        await speak(user, "x");
        await screen.findByText("Send the deck · 27 Nov");
        await speak(user, "y");
        await screen.findByText("Call back · no date");
        expect(screen.getAllByText("Send the deck · 27 Nov")).toHaveLength(1);
      });

      it("undoing the tidy takes the to-dos it offered away", async () => {
        const user = userEvent.setup();
        m.refineCard.mockResolvedValue(withTodos([SEND]));
        await loadCard(user);
        await speak(user, "x");
        await screen.findByText("Send the deck · 27 Nov");
        await user.click(screen.getByRole("button", { name: "Undo" }));
        expect(screen.queryByText("Send the deck · 27 Nov")).toBeNull();
      });

      it("a failed save keeps them on screen, and the retry sends them again", async () => {
        const user = userEvent.setup();
        m.refineCard.mockResolvedValue(withTodos([SEND]));
        m.saveCard
          .mockResolvedValueOnce({ status: 500, body: { error: "no" } } as never)
          .mockResolvedValueOnce(added);
        await loadCard(user);
        await speak(user, "x");
        await screen.findByText("Send the deck · 27 Nov");
        await user.click(screen.getByRole("button", { name: "Save" }));
        await screen.findByText(/Could not save/);
        expect(screen.getByText("Send the deck · 27 Nov")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(2));
        expect(m.saveCard.mock.calls[1][0].todos).toEqual([SEND]);
      });

      it("keeps them when switching tab and back", async () => {
        const user = userEvent.setup();
        m.refineCard.mockResolvedValue(withTodos([SEND]));
        m.searchContacts.mockResolvedValue({ status: 200, body: { results: [] } } as never);
        await loadCard(user);
        await speak(user, "x");
        await screen.findByText("Send the deck · 27 Nov");
        await user.click(screen.getByRole("button", { name: "Contacts" }));
        await toList(user);
        await toCapture(user);
        expect(await screen.findByText("Send the deck · 27 Nov")).toBeInTheDocument();
      });

      it("shows nothing and sends nothing when the estate has no to-dos", async () => {
        const user = userEvent.setup();
        m.loadEstates.mockResolvedValue({
          status: 200,
          body: { ...ESTATES, estates: [{ ...ESTATES.estates[0], todos: false }, ESTATES.estates[1]] },
        });
        m.refineCard.mockResolvedValue(withTodos([SEND]));
        m.saveCard.mockResolvedValue(added);
        m.readCards.mockResolvedValue({ status: 200, body: { cards: [CARD] } });
        render(<MonsoonApp />);
        await ready();
        await pickPhoto(user);
        await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan"));
        await speak(user, "x");
        await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue("CIO"));
        expect(screen.queryByText("Send the deck · 27 Nov")).toBeNull();
        await user.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
        expect(m.saveCard.mock.calls[0][0]).not.toHaveProperty("todos");
      });
    });

    // Starts a tidy and leaves it pending; returns the function that finishes it.
    async function pendingTidy(user: User) {
      let resolve!: (v: never) => void;
      m.refineCard.mockImplementation(() => new Promise((r) => (resolve = r as never)));
      await loadCard(user);
      await user.click(screen.getByRole("button", { name: "Speak notes" }));
      await user.type(screen.getByRole("textbox", { name: "Spoken notes" }), "x");
      await user.click(screen.getByRole("button", { name: "Apply" }));
      await waitFor(() => expect(m.refineCard).toHaveBeenCalled());
      return (body: unknown) => resolve({ status: 200, body } as never);
    }

    it("Save, the photo input, the estate buttons and the fields are locked while a tidy is pending", async () => {
      const user = userEvent.setup();
      const finish = await pendingTidy(user);
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      expect(document.querySelector('input[type="file"]')).toBeDisabled();
      expect(screen.getByRole("button", { name: "Zero One" })).toBeDisabled();
      expect(screen.getByLabelText("Name")).toHaveAttribute("readonly");
      expect(screen.getByLabelText("Notes")).toHaveAttribute("readonly");
      expect(screen.getByLabelText("Role")).toBeDisabled();
      finish({ fields: FIELDS, notes: "n" });
      await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
      expect(screen.getByLabelText("Name")).not.toHaveAttribute("readonly");
    });

    it("a tidy result arriving after the form was replaced is ignored", async () => {
      const user = userEvent.setup();
      const finish = await pendingTidy(user);
      // The lock is bypassed on purpose: fire the change event on the disabled input.
      m.readCards.mockResolvedValue({
        status: 200,
        body: { cards: [{ ...CARD, name: "Bob Lee", title: "Analyst" }] },
      });
      fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
        target: { files: [new File(["img"], "b.jpg", { type: "image/jpeg" })] },
      });
      await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Bob Lee"));
      finish({ fields: { ...FIELDS, title: "CIO" }, notes: "Now CIO." });
      await waitFor(() => expect(screen.getByRole("button", { name: "Speak notes" })).toBeInTheDocument());
      expect(screen.getByLabelText("Name")).toHaveValue("Bob Lee");
      expect(screen.getByLabelText("Title")).toHaveValue("Analyst");
      expect(screen.getByLabelText("Notes")).toHaveValue("");
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });

    it("a hand edit to a field is not overwritten when the model returns it unchanged", async () => {
      const user = userEvent.setup();
      const finish = await pendingTidy(user);
      // The lock is bypassed on purpose: fire the change event on the read-only input.
      fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Chief" } });
      finish({ fields: { ...FIELDS, org: "Acme Group" }, notes: "Tidy." });
      await waitFor(() => expect(screen.getByLabelText("Company")).toHaveValue("Acme Group"));
      expect(screen.getByLabelText("Title")).toHaveValue("Chief");
      expect(screen.getByLabelText("Notes")).toHaveValue("Tidy.");
    });

    it("the same-name answer buttons are disabled while a tidy is pending", async () => {
      const user = userEvent.setup();
      let resolve!: (v: never) => void;
      m.refineCard.mockImplementation(() => new Promise((r) => (resolve = r as never)));
      m.saveCard.mockResolvedValueOnce({
        status: 200,
        body: { outcome: "same_name", matches: [{ personId: "p1", org: "Beta" }] },
      } as never);
      await loadCard(user);
      await user.click(screen.getByRole("button", { name: "Save" }));
      const same = await screen.findByRole("button", { name: "Same person (Beta)" });
      expect(same).toBeEnabled();
      await user.click(screen.getByRole("button", { name: "Speak notes" }));
      await user.type(screen.getByRole("textbox", { name: "Spoken notes" }), "x");
      await user.click(screen.getByRole("button", { name: "Apply" }));
      await waitFor(() => expect(m.refineCard).toHaveBeenCalled());
      expect(screen.getByRole("button", { name: "Same person (Beta)" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Different person" })).toBeDisabled();
      resolve({ status: 200, body: { fields: FIELDS, notes: "n" } } as never);
      await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
    });

    it("Undo is disabled while a tidy is pending", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValueOnce(refined({ ...FIELDS, title: "CIO" }, "Now CIO."));
      await loadCard(user);
      await speak(user, "first");
      await screen.findByRole("button", { name: "Undo" });
      expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
      let resolve!: (v: never) => void;
      m.refineCard.mockImplementation(() => new Promise((r) => (resolve = r as never)));
      await speak(user, "second");
      await waitFor(() => expect(m.refineCard).toHaveBeenCalledTimes(2));
      expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
      resolve({ status: 200, body: { fields: { ...FIELDS, title: "CIO" }, notes: "Now CIO." } } as never);
      await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
    });

    it("a new photo clears the snapshot and the draft", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue(refined({ ...FIELDS, title: "CIO" }, "Now CIO."));
      await loadCard(user);
      await speak(user, "x");
      await screen.findByRole("button", { name: "Undo" });
      await user.click(screen.getByRole("button", { name: "Speak notes" }));
      await user.type(screen.getByRole("textbox", { name: "Spoken notes" }), "leftover");
      await pickPhoto(user);
      await waitFor(() => expect(m.readCards).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
      expect(screen.getByRole("textbox", { name: "Spoken notes" })).toHaveValue("");
    });
  });

  describe("Ask mode", () => {
    const ANSWER = { status: 200, body: { answer: "Jane is hot.", refs: [], proposals: [] } } as never;

    async function openAsk(user: User) {
      signedIn();
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      await screen.findByRole("textbox", { name: "Your question" });
    }

    async function question(user: User, text: string) {
      await user.type(screen.getByRole("textbox", { name: "Your question" }), text);
      await user.click(screen.getByRole("button", { name: "Send question" }));
    }

    it("opens Ask over Capture, and Close leaves the capture form as it was", async () => {
      const user = userEvent.setup();
      signedIn();
      render(<MonsoonApp />);
      await ready();
      await typeName(user);
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      // A floating window, not modal: the page behind stays reachable.
      expect(screen.getByRole("dialog", { name: "Ask" })).not.toHaveAttribute("aria-modal");
      expect(document.querySelector("[inert]")).toBeNull();
      // The form is still mounted underneath, not replaced.
      expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
      expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
      expect(screen.getByRole("button", { name: "Add" })).toHaveAttribute("aria-pressed", "true");
    });

    it("closing puts the keyboard focus back on the Ask button", async () => {
      const user = userEvent.setup();
      await openAsk(user);
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ask Monsoon" }));
    });

    it("cannot be closed while an answer is on its way", async () => {
      const user = userEvent.setup();
      let resolve!: (v: never) => void;
      m.askCrm.mockImplementationOnce(() => new Promise((r) => (resolve = r as never)));
      await openAsk(user);
      await question(user, "Who?");
      await waitFor(() => expect(screen.getByRole("button", { name: "Close" })).toBeDisabled());
      await user.keyboard("{Escape}");
      expect(screen.getByRole("dialog", { name: "Ask" })).toBeInTheDocument();
      resolve(ANSWER);
      await screen.findByText("Jane is hot.");
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("keeps the conversation when switching modes", async () => {
      const user = userEvent.setup();
      m.askCrm.mockResolvedValue(ANSWER);
      await openAsk(user);
      await question(user, "Who?");
      await screen.findByText("Jane is hot.");
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByText("Jane is hot.")).toBeNull();
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      expect(screen.getByText("Jane is hot.")).toBeInTheDocument();
    });

    it("switching estate clears the conversation", async () => {
      const user = userEvent.setup();
      m.askCrm.mockResolvedValue(ANSWER);
      await openAsk(user);
      await question(user, "Who?");
      await screen.findByText("Jane is hot.");
      await user.click(screen.getByRole("button", { name: "Zero One" }));
      expect(screen.queryByText("Jane is hot.")).toBeNull();
      expect(screen.getByPlaceholderText("Ask about Zero One...")).toBeInTheDocument();
    });

    it("the conversation survives the passcode screen", async () => {
      const user = userEvent.setup();
      m.askCrm.mockResolvedValueOnce(ANSWER);
      await openAsk(user);
      await question(user, "Who?");
      await screen.findByText("Jane is hot.");
      m.askCrm.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
      await question(user, "Again?");
      await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
      m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
      await user.click(screen.getByRole("button", { name: "Unlock" }));
      await screen.findByRole("textbox", { name: "Your question" });
      expect(screen.getByText("Jane is hot.")).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Your question" })).toHaveValue("Again?");
    });

    it("locks the estate buttons and the switch while a question is pending, then frees them", async () => {
      const user = userEvent.setup();
      let resolve!: (v: never) => void;
      m.askCrm.mockImplementation(() => new Promise((r) => (resolve = r as never)));
      await openAsk(user);
      await question(user, "Who?");
      await waitFor(() => expect(screen.getByRole("button", { name: "Zero One" })).toBeDisabled());
      expect(screen.getByRole("button", { name: "Traxo" })).toBeDisabled();
      await showBar(user);
      expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
      resolve(ANSWER);
      await screen.findByText("Jane is hot.");
      await waitFor(() => expect(screen.getByRole("button", { name: "Zero One" })).toBeEnabled());
      expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
    });

    it("clears the conversation when unlocking lands on a different estate, by any path", async () => {
      const user = userEvent.setup();
      m.askCrm.mockResolvedValueOnce(ANSWER);
      await openAsk(user);
      await question(user, "Who?");
      await screen.findByText("Jane is hot.");
      m.askCrm.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
      await question(user, "Again?");
      await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
      m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
      m.loadEstates.mockResolvedValue({
        status: 200,
        body: { estates: [{ ...ESTATES.estates[0], available: false }, ESTATES.estates[1]] },
      });
      await user.click(screen.getByRole("button", { name: "Unlock" }));
      expect(await screen.findByPlaceholderText("Ask about Zero One...")).toBeInTheDocument();
      expect(screen.queryByText("Jane is hot.")).toBeNull();
    });

    it("the Ask switch is disabled while a capture read is in flight", async () => {
      const user = userEvent.setup();
      signedIn();
      m.readCards.mockImplementation(() => new Promise(() => {}));
      render(<MonsoonApp />);
      await ready();
      await pickPhoto(user);
      await waitFor(() => expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeDisabled());
    });
  });
});

describe("Contacts mode", () => {
  const JANE = {
    kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
    email: null, member: null, memberOf: null,
  };
  const found = (...contacts: unknown[]) => ({ status: 200, body: { contacts } }) as never;

  it("the Contacts tab opens on the Monsoon view, and again after another CRM is chosen", async () => {
    const user = userEvent.setup();
    signedIn();
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [] } } as never);
    m.loadBoard.mockResolvedValue({
      status: 200,
      body: { board: [{ key: "lead", label: "Lead", count: 1, added: 0, movedIn: 0, dots: [{ memberId: "m1", personId: "p1", name: "Jane Tan", company: null, high: true, fresh: false }] }] },
    } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    expect(await screen.findByRole("region", { name: "Monsoon view" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Monsoon view" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Monsoon view" }));
    expect(screen.queryByRole("region", { name: "Monsoon view" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(await screen.findByRole("region", { name: "Monsoon view" })).toBeInTheDocument();
  });

  it("the Search button beside Ask opens Contacts with the search box up, from any tab; closing it puts the box away", async () => {
    const user = userEvent.setup();
    signedIn();
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [] } } as never);
    render(<MonsoonApp />);
    await ready();
    expect(screen.queryByRole("textbox", { name: "Search contacts" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Search contacts" }));
    expect(screen.getByRole("button", { name: "Contacts" })).toHaveAttribute("aria-pressed", "true");
    const box = await screen.findByRole("textbox", { name: "Search contacts" });
    expect(box).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Close search" }));
    expect(screen.queryByRole("textbox", { name: "Search contacts" })).toBeNull();
    // With something typed it stays, whatever has the focus.
    await user.click(screen.getByRole("button", { name: "Search contacts" }));
    await user.type(screen.getByRole("textbox", { name: "Search contacts" }), "ja");
    await user.click(document.body);
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toHaveValue("ja");
  });

  async function openContacts(user: User) {
    signedIn();
    m.searchContacts.mockResolvedValue(found(JANE));
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await toList(user);
    await screen.findByRole("textbox", { name: "Search contacts" });
  }

  it("has To do and Contacts in the bottom bar, and Ask opens over either without disturbing it", async () => {
    const user = userEvent.setup();
    signedIn();
    m.searchContacts.mockResolvedValue(found(JANE));
    render(<MonsoonApp />);
    await ready();
    expect(within(screen.getByRole("group", { name: "Mode" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["To do", "Contacts"]);
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await toList(user);
    await user.type(await screen.findByRole("textbox", { name: "Search contacts" }), "jane");
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(await screen.findByRole("textbox", { name: "Your question" }), "Who?");
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toHaveValue("jane");
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toHaveValue("jane");
    expect(screen.getByRole("button", { name: "Contacts" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    expect(screen.getByRole("textbox", { name: "Your question" })).toHaveValue("Who?");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await toCapture(user);
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
  });

  it("the cross on an open contact goes back to the list with its search and filters", async () => {
    const user = userEvent.setup();
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    await openContacts(user);
    await user.click(await screen.findByRole("button", { name: /Jane Tan/ }));
    await screen.findByText("That contact is no longer on file.");
    expect(screen.queryByRole("textbox", { name: "Search contacts" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Close contact" }));
    await toList(user);
    expect(await screen.findByRole("textbox", { name: "Search contacts" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "High priority" })).toBeInTheDocument();
    expect(screen.queryByText("That contact is no longer on file.")).toBeNull();
    expect(screen.getByRole("button", { name: "Contacts" })).toHaveAttribute("aria-pressed", "true");
  });

  it("an open contact takes the whole screen: no top row and no bottom bar until it is closed", async () => {
    const user = userEvent.setup();
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    await openContacts(user);
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Estate" })).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /Jane Tan/ }));
    await screen.findByText("That contact is no longer on file.");
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Estate" })).toBeNull();
    // Ask is still one tap away, from the contact's own top row.
    expect(screen.getByRole("button", { name: "Ask Monsoon" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close contact" }));
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Estate" })).toBeInTheDocument();
  });

  it("clears the search when the estate changes", async () => {
    const user = userEvent.setup();
    await openContacts(user);
    await user.type(screen.getByRole("textbox", { name: "Search contacts" }), "jane");
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    // The other CRM starts with the search box closed; opened, it is empty.
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Search contacts" })).toBeNull());
    await user.click(screen.getByRole("button", { name: "Search contacts" }));
    const box = await screen.findByPlaceholderText("Search Zero One");
    expect(box).toHaveValue("");
  });

  it("the Monsoon view kept in memory is dropped at the passcode screen", async () => {
    const user = userEvent.setup();
    signedIn();
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [] } } as never);
    m.loadBoard.mockResolvedValue({
      status: 200,
      body: { board: [{ key: "lead", label: "Lead", count: 1, added: 0, movedIn: 0, dots: [{ memberId: "m1", personId: "p1", name: "Jane Tan", company: null, high: true, fresh: false }] }] },
    } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await screen.findByRole("button", { name: "Jane Tan" });
    // The session ends on the next read; signed in again, the view starts from nothing.
    m.loadBoard.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    await user.click(screen.getByRole("button", { name: "Monsoon view" }));
    await user.click(screen.getByRole("button", { name: "Monsoon view" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    m.loadBoard.mockReturnValue(new Promise(() => {}) as never);
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(screen.queryByLabelText("Passcode")).toBeNull());
    expect(screen.queryByRole("button", { name: "Jane Tan" })).toBeNull();
  });

  it("survives the passcode screen on the same estate", async () => {
    const user = userEvent.setup();
    await openContacts(user);
    await user.type(screen.getByRole("textbox", { name: "Search contacts" }), "jane");
    m.searchContacts.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    await user.type(screen.getByRole("textbox", { name: "Search contacts" }), "x");
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    m.searchContacts.mockResolvedValue(found(JANE));
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("textbox", { name: "Search contacts" })).toHaveValue("janex");
  });

  it("the Contacts switch is disabled while a capture read is in flight", async () => {
    const user = userEvent.setup();
    signedIn();
    m.readCards.mockImplementation(() => new Promise(() => {}));
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByRole("button", { name: "Contacts" })).toBeDisabled());
  });

  it("the Contacts switch is disabled while a question is pending", async () => {
    const user = userEvent.setup();
    m.askCrm.mockImplementation(() => new Promise(() => {}));
    signedIn();
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(await screen.findByRole("textbox", { name: "Your question" }), "Who?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await showBar(user);
    await waitFor(() => expect(screen.getByRole("button", { name: "Contacts" })).toBeDisabled());
  });
});

describe("Profile actions and links", () => {
  const JANE = {
    kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
    email: null, member: null, memberOf: null,
  };
  const PROFILE = {
    kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
    email: null, phone: null, linkedin: null, country: null, website: null, notes: null,
    member: {
      memberId: "m1", memberKind: "person", role: "lp_prospect", stage: "lead", owner: null, priority: null,
      nextAction: null, nextActionDate: null, due: "later", notes: null,
    },
    memberOf: "self", timelineOf: null, timeline: [], timelineTotal: 0, people: [],
    stages: [{ key: "lead", label: "Lead", terminal: false }, { key: "won", label: "Won", terminal: true }],
  };

  async function openJane(user: User) {
    signedIn();
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [JANE] } } as never);
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await toList(user);
    await user.click(await screen.findByRole("button", { name: /Jane Tan/ }));
    await screen.findByRole("button", { name: "Add note" });
  }

  it("a chip under an answer opens that profile in Contacts and keeps the conversation", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    m.askCrm.mockResolvedValue({
      status: 200,
      body: {
        answer: "Jane is warm.",
        refs: [{ memberId: "m1", name: "Jane Tan", company: "Acme Capital", kind: "person", personId: "p1" }],
        proposals: [],
      },
    } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(await screen.findByRole("textbox", { name: "Your question" }), "Who is warm?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await user.click(await screen.findByRole("button", { name: "Jane Tan" }));
    expect(await screen.findByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(m.loadProfile).toHaveBeenCalledWith("traxo", { memberId: undefined, personId: "p1", orgId: undefined }, expect.any(String));
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    expect(await screen.findByText("Jane is warm.")).toBeInTheDocument();
    expect(screen.getByText("Who is warm?")).toBeInTheDocument();
  });

  describe("To do tab", () => {
    const TODAY = (() => {
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    })();
    const ROW = {
      id: "t1", title: "Send deck", dueDate: TODAY, firstDueDate: TODAY, movedCount: 0, status: "open", outcome: null,
      closedAt: null, owner: null, mine: true, due: "today",
      contact: {
        memberId: "m1", memberKind: "person", name: "Jane Tan", company: "Acme Capital", personId: "p1", orgId: "o1",
        aboutPersonId: null, aboutName: null, stage: "lead", stageLabel: "Lead", priority: null, lastAction: null,
      },
    };
    const listed = (...open: unknown[]) => ({ status: 200, body: { ready: true, open, done: [] } }) as never;

    it("Add in the bottom bar offers a new contact or a new to-do; the to-do opens its form on To do", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue(listed(ROW));
      render(<MonsoonApp />);
      await ready();
      const bar = within(screen.getByRole("navigation", { name: "Main" }));
      // The app starts on the capture screen, which is Add's.
      expect(bar.getByRole("button", { name: "Add" })).toHaveAttribute("aria-pressed", "true");
      expect(bar.getAllByRole("button").map((b) => b.textContent)).toEqual(["To do", "Contacts", "Ask", "Add", "Search"]);
      await user.click(bar.getByRole("button", { name: "Add" }));
      expect(screen.getByRole("menu", { name: "Add" })).toBeInTheDocument();
      await user.click(screen.getByRole("menuitem", { name: "New to-do" }));
      expect(screen.queryByRole("menu")).toBeNull();
      expect(await screen.findByLabelText("What")).toBeInTheDocument();
      expect(bar.getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true");
      // And back to a new contact.
      await user.click(bar.getByRole("button", { name: "Add" }));
      await user.click(screen.getByRole("menuitem", { name: "New contact" }));
      expect(screen.getByText("Snap or choose a photo")).toBeInTheDocument();
      // A tap away from the menu closes it.
      await user.click(bar.getByRole("button", { name: "Add" }));
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("the top row switches To do between the view and the list, and counts what was done this week", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue({
        status: 200,
        body: { ready: true, open: [ROW], done: [{ ...ROW, id: "d1", status: "done", closedAt: new Date().toISOString() }] },
      } as never);
      const { container } = render(<MonsoonApp />);
      await ready();
      // Nothing to switch on the capture screen.
      expect(screen.queryByRole("button", { name: "Monsoon view" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "To do" }));
      expect(await screen.findByRole("region", { name: "To do view" })).toBeInTheDocument();
      const toggle = screen.getByRole("button", { name: "Monsoon view" });
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      await waitFor(() => expect(container.querySelector("[data-done-week]")).toHaveTextContent("✓1"));
      await user.click(toggle);
      expect(screen.queryByRole("region", { name: "To do view" })).toBeNull();
      expect(screen.getByRole("button", { name: "Monsoon view" })).toHaveAttribute("aria-pressed", "false");
      expect(container.querySelector("[data-done-week]")).toBeNull();
    });

    it("reads the list when the tab opens and shows it", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue(listed(ROW));
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "To do" }));
      await todoList(user);
      expect(screen.getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true");
      expect(await screen.findByText("Send deck")).toBeInTheDocument();
      expect(m.loadTodos).toHaveBeenCalledWith("traxo");
    });

    it("the phone opens on To do, on its Monsoon view, not on the capture screen", async () => {
      signedIn();
      m.loadTodos.mockResolvedValue(listed(ROW));
      render(<MonsoonApp />);
      const bar = within(await screen.findByRole("navigation", { name: "Main" }));
      expect(bar.getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(await screen.findByRole("region", { name: "To do view" })).toBeInTheDocument();
    });

    it("reads the list in the background on opening, so it shows at once when To do is tapped", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue(listed(ROW));
      render(<MonsoonApp />);
      await ready();
      // Read before the tab is tapped.
      await waitFor(() => expect(m.loadTodos).toHaveBeenCalledWith("traxo"));
      // The tab's own read never answers: the list on screen is the one read in the background.
      m.loadTodos.mockReturnValue(new Promise(() => {}) as never);
      await user.click(screen.getByRole("button", { name: "To do" }));
      await todoList(user);
      expect(await screen.findByText("Send deck")).toBeInTheDocument();
      expect(screen.getByText("Send deck").closest("section")).not.toHaveClass("opacity-60");
    });

    it("a background reply that lands after the tab opened is left to the tab", async () => {
      const user = userEvent.setup();
      signedIn();
      let answer: (v: unknown) => void = () => {};
      m.loadTodos.mockReturnValueOnce(new Promise((r) => (answer = r)) as never);
      m.loadTodos.mockResolvedValue(listed());
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "To do" }));
      await todoList(user);
      expect(await screen.findByText(/Nothing to do yet/)).toBeInTheDocument();
      await act(async () => answer(listed(ROW)));
      expect(screen.queryByText("Send deck")).not.toBeInTheDocument();
    });

    it("keeps an open form when switching tabs and back", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue(listed());
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "To do" }));
      await todoList(user);
      await newTodo(user);
      await screen.findByLabelText("What");
      await toCapture(user);
      await user.click(screen.getByRole("button", { name: "To do" }));
      await todoList(user);
      expect(await screen.findByLabelText("What")).toBeInTheDocument();
    });

    it("tapping the contact's name opens that profile in Contacts", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue(listed(ROW));
      m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "To do" }));
      await todoList(user);
      await user.click(await screen.findByRole("button", { name: "Jane Tan" }));
      expect(await screen.findByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Close contact" })).toBeInTheDocument();
      // Closing it goes back to the To do tab it was opened from.
      await user.click(screen.getByRole("button", { name: "Close contact" }));
      expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true");
      expect(m.loadProfile).toHaveBeenCalledWith("traxo", { memberId: undefined, personId: "p1", orgId: undefined }, expect.any(String));
    });

    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const TODAY_LABEL = `${new Date().getDate()} ${MONTHS[new Date().getMonth()]}`;
    const MESSAGE = `Prepare me for this to-do with Jane Tan: "Send deck", due ${TODAY_LABEL}.`;

    async function prepareFromTab(user: User, row: unknown = ROW) {
      signedIn();
      m.loadTodos.mockResolvedValue(listed(row));
      m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Where things stand.", refs: [], proposals: [] } } as never);
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "To do" }));
      await todoList(user);
      await user.click(await screen.findByRole("button", { name: /^Send deck/ }));
      await user.click(screen.getByRole("button", { name: "Prepare me" }));
    }

    it("Prepare me opens Ask over the to-do and sends the fixed request once, viewing that contact", async () => {
      const user = userEvent.setup();
      await prepareFromTab(user);
      const sheet = within(await screen.findByRole("dialog", { name: "Ask" }));
      expect(await sheet.findByText("Where things stand.")).toBeInTheDocument();
      expect(sheet.getByText(MESSAGE)).toBeInTheDocument();
      expect(m.askCrm).toHaveBeenCalledTimes(1);
      const body = m.askCrm.mock.calls[0][0];
      expect(body.messages.at(-1)).toEqual({ role: "user", content: MESSAGE });
      expect(body.viewing).toEqual({ personId: "p1" });
      expect(sheet.getByText("Looking at Jane Tan · Acme Capital")).toBeInTheDocument();
    });

    it("closing and reopening the sheet does not send it again, and the contact is no longer being viewed", async () => {
      const user = userEvent.setup();
      await prepareFromTab(user);
      await screen.findByText("Where things stand.");
      await user.click(screen.getByRole("button", { name: "Close" }));
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      expect(m.askCrm).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/Looking at/)).toBeNull();
      // The conversation is still there.
      expect(screen.getByText("Where things stand.")).toBeInTheDocument();
    });

    it("a to-do about a person under a company asks about the person; an undated one has no due part", async () => {
      const user = userEvent.setup();
      await prepareFromTab(user, {
        ...ROW,
        dueDate: null,
        due: "undated",
        contact: { ...ROW.contact, name: "Acme Capital", personId: null, aboutPersonId: "p9", aboutName: "Bob Lee" },
      });
      await screen.findByText("Where things stand.");
      const body = m.askCrm.mock.calls[0][0];
      expect(body.messages.at(-1)?.content).toBe('Prepare me for this to-do with Bob Lee: "Send deck".');
      expect(body.viewing).toEqual({ personId: "p9" });
    });

    it("a profile shows its contact's to-dos, and Prepare me there asks about the same contact", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue(listed(ROW));
      m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [JANE] } } as never);
      m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
      m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Where things stand.", refs: [], proposals: [] } } as never);
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "Contacts" }));
      await toList(user);
      await user.click(await screen.findByRole("button", { name: /Jane Tan/ }));
      expect(await screen.findByRole("heading", { name: "Next" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Next action/ })).toBeNull();
      expect(m.loadTodos).toHaveBeenCalledWith("traxo", { member: "m1" });
      await user.click(await screen.findByRole("button", { name: /^Send deck/ }));
      await user.click(screen.getByRole("button", { name: "Prepare me" }));
      await screen.findByText("Where things stand.");
      expect(m.askCrm).toHaveBeenCalledTimes(1);
      expect(m.askCrm.mock.calls[0][0].messages.at(-1)?.content).toBe(MESSAGE);
    });

    it("a change made on a profile shows on the To do tab the next time it opens", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockImplementation(async (_estate, opts) =>
        (opts?.member ? listed(ROW) : { status: 200, body: { ready: true, open: [], done: [] } }) as never,
      );
      m.todoAction.mockResolvedValue({ status: 200, body: { status: "ok", todo: { ...ROW, status: "done" } } } as never);
      m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [JANE] } } as never);
      m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
      render(<MonsoonApp />);
      await ready();
      await user.click(screen.getByRole("button", { name: "Contacts" }));
      await toList(user);
      await user.click(await screen.findByRole("button", { name: /Jane Tan/ }));
      await user.click(await screen.findByRole("button", { name: "Mark done: Send deck" }));
      expect(await screen.findByRole("dialog", { name: "Done: Send deck" })).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Skip" }));
      m.loadTodos.mockClear();
      await user.click(screen.getByRole("button", { name: "Close contact" }));
      await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "To do" }));
      await todoList(user);
      await waitFor(() => expect(m.loadTodos).toHaveBeenCalledWith("traxo"));
    });

    it("a 401 from the list goes back to the passcode screen", async () => {
      const user = userEvent.setup();
      signedIn();
      m.loadTodos.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
      render(<MonsoonApp />);
      // The phone opens on To do, so the list is read at once.
      expect(await screen.findByLabelText("Passcode")).toBeInTheDocument();
    });
  });

  async function tapRunResearch(user: User) {
    m.askCrm.mockResolvedValue({
      status: 200,
      body: { answer: "I can look into her.", refs: [], proposals: [], research: { personId: "p1", name: "Jane Tan", company: "Acme Capital" } },
    } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(await screen.findByRole("textbox", { name: "Your question" }), "Research Jane");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await user.click(await screen.findByRole("button", { name: "Run research" }));
  }
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it("a Run research tap does not start research when the user opens Ask before the profile loads and closes it again", async () => {
    const user = userEvent.setup();
    signedIn();
    let release: (v: never) => void = () => {};
    m.loadProfile.mockReturnValueOnce(new Promise((r) => (release = r as never)) as never);
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "x" } } as never);
    await tapRunResearch(user);
    await waitFor(() => expect(m.loadProfile).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    // The profile arrives while Ask is expanded over it; inside act, since it changes what is shown.
    await act(async () => {
      release({ status: 200, body: { profile: PROFILE } } as never);
      await settle();
    });
    await user.click(screen.getByRole("button", { name: "Close" }));
    await screen.findByRole("heading", { name: "Jane Tan" });
    await settle();
    expect(m.researchContact).not.toHaveBeenCalled();
  });

  it("a Run research tap does not start research after a failed profile load and a retry", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadProfile.mockResolvedValueOnce({ status: 500, body: { error: "x" } } as never);
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "x" } } as never);
    await tapRunResearch(user);
    await screen.findByRole("alert");
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    await user.click(screen.getByRole("button", { name: /Retry|Try again/ }));
    await screen.findByRole("heading", { name: "Jane Tan" });
    await settle();
    expect(m.researchContact).not.toHaveBeenCalled();
  });

  it("a Run research tap does not start research after a not-found profile", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadProfile.mockResolvedValueOnce({ status: 404, body: { error: "Not found" } } as never);
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "x" } } as never);
    await tapRunResearch(user);
    await screen.findByText("That contact is no longer on file.");
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    await toCapture(user);
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await toList(user);
    await screen.findByRole("heading", { name: "Jane Tan" });
    await settle();
    expect(m.researchContact).not.toHaveBeenCalled();
  });

  it("a Run research tap interrupted by sign-in does not start research after unlocking", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadProfile.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "x" } } as never);
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    await tapRunResearch(user);
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await screen.findByRole("heading", { name: "Jane Tan" });
    await settle();
    expect(m.researchContact).not.toHaveBeenCalled();
  });

  it("a Run research tap does not follow the user to another estate", async () => {
    const user = userEvent.setup();
    signedIn();
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [JANE] } } as never);
    let release: (v: never) => void = () => {};
    m.loadProfile.mockReturnValueOnce(new Promise((r) => (release = r as never)) as never);
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "x" } } as never);
    await tapRunResearch(user);
    await user.click(screen.getByRole("button", { name: "Close contact" }));
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    release({ status: 200, body: { profile: PROFILE } } as never);
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    // The other estate's Contacts starts on the Monsoon view again.
    await toList(user);
    await user.click(await screen.findByRole("button", { name: /Jane Tan/ }));
    await screen.findByRole("heading", { name: "Jane Tan" });
    await settle();
    expect(m.researchContact).not.toHaveBeenCalled();
  });

  it("Run research on an offer opens the profile and starts research there once", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: PROFILE } } as never);
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "Nothing I'd trust. No changes suggested." } } as never);
    m.askCrm.mockResolvedValue({
      status: 200,
      body: { answer: "I can look into her.", refs: [], proposals: [], research: { personId: "p1", name: "Jane Tan", company: "Acme Capital" } },
    } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(await screen.findByRole("textbox", { name: "Your question" }), "Research Jane");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await user.click(await screen.findByRole("button", { name: "Run research" }));
    expect(await screen.findByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    await waitFor(() => expect(m.researchContact).toHaveBeenCalledTimes(1));
    expect(m.researchContact).toHaveBeenCalledWith({ estate: "traxo", personId: "p1" });
    expect(await screen.findByText("Nothing I'd trust. No changes suggested.")).toBeInTheDocument();
    // Leaving and returning does not start it again.
    await toCapture(user);
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await toList(user);
    await screen.findByRole("heading", { name: "Jane Tan" });
    await new Promise((r) => setTimeout(r, 20));
    expect(m.researchContact).toHaveBeenCalledTimes(1);
  });

  it("the full-screen contact has no Ask about this contact button: Ask is in its top row and opens empty", async () => {
    const user = userEvent.setup();
    await openJane(user);
    expect(screen.queryByRole("button", { name: "Ask about this contact" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    expect(await screen.findByRole("textbox", { name: "Your question" })).toHaveValue("");
    expect(screen.getByText(/Looking at Jane Tan/)).toBeInTheDocument();
  });

  it("keeps the edit form's typing through a 401 and the passcode screen", async () => {
    const user = userEvent.setup();
    await openJane(user);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type(screen.getByLabelText("Title"), "x");
    m.proposeChange.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    await user.click(screen.getByRole("button", { name: "Review changes" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByLabelText("Title")).toHaveValue("Partnerx");
  });

  it("keeps the note's text through a 401 at Save note", async () => {
    const user = userEvent.setup();
    await openJane(user);
    await user.click(screen.getByRole("button", { name: "Add note" }));
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Called her");
    m.proposeChange.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    await user.click(screen.getByRole("button", { name: "Save note" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByPlaceholderText("Type or dictate a note")).toHaveValue("Called her");
  });

  it("drops what was typed when another contact is opened or Back is pressed", async () => {
    const user = userEvent.setup();
    await openJane(user);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type(screen.getByLabelText("Title"), "x");
    await user.click(screen.getByRole("button", { name: "Close contact" }));
    await user.click(await screen.findByRole("button", { name: /Jane Tan/ }));
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Title")).toHaveValue("Partner");
  });

  describe("Ask over an open profile", () => {
    const NOTE = {
      proposal: {
        kind: "add_note", estate: "traxo", memberId: "m1", memberKind: "person", memberName: "Jane Tan",
        company: "Acme Capital", about: "the Q3 call", expires: 1,
      },
      signature: "sig-note",
      text: "Call went well",
    };

    it("says who is underneath and sends only that profile's id with the question", async () => {
      const user = userEvent.setup();
      await openJane(user);
      m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Last week.", refs: [], proposals: [] } } as never);
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      const sheet = within(screen.getByRole("dialog", { name: "Ask" }));
      expect(sheet.getByText("Looking at Jane Tan \u00b7 Acme Capital")).toBeInTheDocument();
      expect(sheet.getByRole("button", { name: "Tell me about Jane Tan" })).toBeInTheDocument();
      // The profile is still there underneath.
      expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
      await user.type(sheet.getByRole("textbox", { name: "Your question" }), "When did I last speak to them?");
      await user.click(sheet.getByRole("button", { name: "Send question" }));
      await sheet.findByText("Last week.");
      expect(m.askCrm.mock.calls[0][0].viewing).toEqual({ personId: "p1" });
    });

    it("sends no viewing from Capture, or from the Contacts list with no profile open", async () => {
      const user = userEvent.setup();
      await openJane(user);
      m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Hi.", refs: [], proposals: [] } } as never);
      await user.click(screen.getByRole("button", { name: "Close contact" }));
      await screen.findByRole("button", { name: "Monsoon view" });
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      expect(screen.queryByText(/Looking at/)).toBeNull();
      await user.type(screen.getByRole("textbox", { name: "Your question" }), "Who?");
      await user.click(screen.getByRole("button", { name: "Send question" }));
      await screen.findByText("Hi.");
      expect("viewing" in m.askCrm.mock.calls[0][0]).toBe(false);
      await user.click(screen.getByRole("button", { name: "Close" }));
      await toCapture(user);
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      expect(screen.queryByText(/Looking at/)).toBeNull();
    });

    it("re-reads the profile underneath as soon as a change is confirmed in Ask, and not otherwise", async () => {
      const user = userEvent.setup();
      await openJane(user);
      expect(m.loadProfile).toHaveBeenCalledTimes(1);
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(m.loadProfile).toHaveBeenCalledTimes(1);
      m.askCrm.mockResolvedValue({ status: 200, body: { answer: "Ready.", refs: [], proposals: [NOTE] } } as never);
      m.actOnCrm.mockResolvedValue({ status: 200, body: { status: "ok", message: "Note added to Jane Tan." } } as never);
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      await user.type(screen.getByRole("textbox", { name: "Your question" }), "Add a note");
      await user.click(screen.getByRole("button", { name: "Send question" }));
      await screen.findByText("Ready.");
      await user.click(within(screen.getByRole("dialog", { name: "Ask" })).getByRole("button", { name: "Confirm" }));
      await screen.findByText("Note added to Jane Tan.");
      // At once, with the window still open.
      await waitFor(() => expect(m.loadProfile).toHaveBeenCalledTimes(2));
      expect(screen.getByRole("dialog", { name: "Ask" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
      // Only once: closing, opening and closing again does not read it a third time.
      await user.click(screen.getByRole("button", { name: "Close" }));
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(m.loadProfile).toHaveBeenCalledTimes(2);
    });

    it("a sign-in needed while the sheet is open keeps the conversation and the profile underneath", async () => {
      const user = userEvent.setup();
      await openJane(user);
      m.askCrm.mockResolvedValueOnce({ status: 200, body: { answer: "Last week.", refs: [], proposals: [] } } as never);
      await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
      await user.type(screen.getByRole("textbox", { name: "Your question" }), "When?");
      await user.click(screen.getByRole("button", { name: "Send question" }));
      await screen.findByText("Last week.");
      m.askCrm.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
      await user.type(screen.getByRole("textbox", { name: "Your question" }), "And before that?");
      await user.click(screen.getByRole("button", { name: "Send question" }));
      const field = await screen.findByLabelText("Passcode");
      expect(screen.queryByRole("dialog")).toBeNull();
      m.signIn.mockResolvedValue({ status: 200, body: { ok: true } } as never);
      await user.type(field, "a-long-passcode-here");
      await user.click(screen.getByRole("button", { name: "Unlock" }));
      const sheet = within(await screen.findByRole("dialog", { name: "Ask" }));
      expect(sheet.getByText("Last week.")).toBeInTheDocument();
      expect(sheet.getByRole("textbox", { name: "Your question" })).toHaveValue("And before that?");
      expect(await screen.findByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    });
  });

  it("locks the way out of the contact and Ask while a profile action is pending, then releases them", async () => {
    const user = userEvent.setup();
    await openJane(user);
    let resolve!: (v: never) => void;
    m.proposeChange.mockImplementationOnce(() => new Promise((r) => (resolve = r as never)));
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type(screen.getByLabelText("Title"), "x");
    await user.click(screen.getByRole("button", { name: "Review changes" }));
    for (const name of ["Close contact", "Ask Monsoon"]) {
      await waitFor(() => expect(screen.getByRole("button", { name })).toBeDisabled());
    }
    resolve({ status: 200, body: { ok: false, reason: "Nope." } } as never);
    await screen.findByText("Nope.");
    for (const name of ["Close contact", "Ask Monsoon"]) {
      await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
    }
    // Back on the list, the tabs and the CRMs are free too.
    await user.click(screen.getByRole("button", { name: "Close contact" }));
    for (const name of ["To do", "Contacts", "Zero One"]) {
      await waitFor(() => expect(screen.getByRole("button", { name })).toBeEnabled());
    }
  });
});

describe("Match line on the single form", () => {
  const CAND = {
    personId: "p1", name: "Jane Tan", title: "Partner", company: "Acme Capital", email: "jane@acme.com",
    member: { memberId: "m1", memberKind: "person", role: "lp_prospect", stage: "lead" }, memberOf: "self", by: "name_company", nameAgrees: true,
  };
  const CAND_2 = { ...CAND, personId: "p2", company: null, member: null, memberOf: null, by: "name", nameAgrees: true };
  const ADDED_OK = { status: 200, body: { outcome: "added", person: "p", org: null } } as never;
  const exact = { match: "exact", candidates: [CAND] };

  async function read(user: User, cards: unknown[], matches: unknown) {
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards, matches } } as never);
    render(<MonsoonApp />);
    await ready();
    await user.type(screen.getByLabelText("Name"), "Old");
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue(cards.length ? "Jane Tan" : ""));
  }

  it("has the new photo button label and sends the estate with the read", async () => {
    const user = userEvent.setup();
    await read(user, [CARD], null);
    expect(m.readCards).toHaveBeenCalledWith(expect.any(Blob), "traxo");
    expect(screen.getByText("Snap or choose a photo")).toBeInTheDocument();
  });

  it("shows no match line when matching did not run", async () => {
    const user = userEvent.setup();
    await read(user, [CARD], null);
    expect(screen.queryByText("New contact")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open profile" })).toBeNull();
  });

  it("shows New contact when nobody matches", async () => {
    const user = userEvent.setup();
    await read(user, [CARD], [{ match: "none", candidates: [] }]);
    expect(screen.getByText("New contact")).toBeInTheDocument();
  });

  it("an exact match preselects Add what's new and Save sends that person and the kind", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [{ ...CARD, kind: "badge" }], [exact]);
    expect(screen.getByText("Already on file: Jane Tan, Acme Capital")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add what's new" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0]).toMatchObject({ samePerson: "p1", kind: "badge" });
  });

  it("Different person sends samePerson false", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [exact]);
    await user.click(screen.getByRole("button", { name: "Different person" }));
    expect(screen.getByRole("button", { name: "Different person" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0].samePerson).toBe(false);
  });

  it("a same-name match with nothing chosen sends no samePerson", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [{ match: "same_name", candidates: [CAND_2] }]);
    expect(screen.getByRole("button", { name: "Add what's new" })).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0]).not.toHaveProperty("samePerson");
  });

  it("several matches: This one sends that person", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [{ match: "several", candidates: [CAND, CAND_2] }]);
    await user.click(within(screen.getByRole("group", { name: "Jane Tan, no company" })).getByRole("button", { name: "This one" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0].samePerson).toBe("p2");
  });

  it("editing Name hides the line and clears the choice", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [exact]);
    await user.type(screen.getByLabelText("Name"), "x");
    expect(screen.queryByText(/Already on file/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0]).not.toHaveProperty("samePerson");
  });

  it("editing Company hides the line", async () => {
    const user = userEvent.setup();
    await read(user, [CARD], [exact]);
    await user.type(screen.getByLabelText("Company"), "x");
    expect(screen.queryByText(/Already on file/)).toBeNull();
  });

  it("editing Email hides the line and drops the choice", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [exact]);
    await user.type(screen.getByLabelText("Email"), "x");
    expect(screen.queryByText(/Already on file/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0]).not.toHaveProperty("samePerson");
  });

  it("editing Phone keeps the line and the choice", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [exact]);
    await user.type(screen.getByLabelText("Phone"), "5");
    expect(screen.getByText(/Already on file/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0].samePerson).toBe("p1");
  });

  it("Open profile switches to Contacts and the form is still there on return", async () => {
    const user = userEvent.setup();
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    await read(user, [CARD], [exact]);
    await user.type(screen.getByLabelText("Phone"), "55");
    await user.click(screen.getByRole("button", { name: "Open profile" }));
    await waitFor(() =>
      expect(m.loadProfile).toHaveBeenCalledWith("traxo", { memberId: undefined, personId: "p1", orgId: undefined }, expect.any(String)),
    );
    // Closing the contact goes back to the form it was opened from.
    await user.click(screen.getByRole("button", { name: "Close contact" }));
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
    expect(screen.getByLabelText("Phone")).toHaveValue("55");
    expect(screen.getByText(/Already on file/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add what's new" })).toHaveAttribute("aria-pressed", "true");
  });

  it("zero entries clear the form for typing and say so", async () => {
    const user = userEvent.setup();
    await read(user, [], [] as never);
    expect(screen.getByText("No name found in that photo.")).toBeInTheDocument();
    expect(screen.queryByText("New contact")).toBeNull();
  });

  it("a name-only read shows the company hint until Company is filled", async () => {
    const user = userEvent.setup();
    await read(user, [{ ...CARD, org: "" }], null);
    expect(screen.getByText("Add their company if you know it.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Company"), "A");
    expect(screen.queryByText("Add their company if you know it.")).toBeNull();
  });

  it("no company hint when the read had a company", async () => {
    const user = userEvent.setup();
    await read(user, [CARD], null);
    expect(screen.queryByText("Add their company if you know it.")).toBeNull();
  });

  it("a typed entry sends no kind", async () => {
    const user = userEvent.setup();
    signedIn();
    m.saveCard.mockResolvedValue(ADDED_OK);
    render(<MonsoonApp />);
    await ready();
    await typeName(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(m.saveCard.mock.calls[0][0]).not.toHaveProperty("kind");
  });

  it("locks the match buttons while saving", async () => {
    const user = userEvent.setup();
    m.saveCard.mockImplementation(() => new Promise(() => {}));
    await read(user, [CARD], [exact]);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Different person" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Open profile" })).toBeDisabled();
  });

  it("a filed result shows its text", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue({
      status: 200,
      body: { outcome: "filed", created: true, org: "Acme Capital", filled: [] },
    } as never);
    await read(user, [CARD], [{ match: "none", candidates: [] }]);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Jane Tan filed under Acme Capital.")).toBeInTheDocument();
  });

  it("needs_company shows its text, keeps the form and the choice, and focuses Company", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue({ status: 200, body: { outcome: "needs_company" } } as never);
    await read(user, [{ ...CARD, org: "" }], [{ match: "same_name", candidates: [CAND_2] }]);
    await user.click(screen.getByRole("button", { name: "Different person" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Add their company so I can tell them apart.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan");
    expect(screen.getByRole("button", { name: "Different person" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(screen.getByLabelText("Company")).toHaveFocus());
  });
});

describe("Match choice on the single form", () => {
  const CAND = {
    personId: "p1", name: "Jane Tan", title: "Partner", company: "Acme Capital", email: "jane@acme.com",
    member: null, memberOf: null, by: "name_company", nameAgrees: true,
  };
  const CAND_NAME = { ...CAND, company: null, by: "name" };
  const ADDED_OK = { status: 200, body: { outcome: "added", person: "p", org: null } } as never;
  const exact = { match: "exact", candidates: [CAND] };
  const sameName = { match: "same_name", candidates: [CAND_NAME] };
  const NEEDS_HINT = 'Choose a match or "Different person" first.';

  async function read(user: User, cards: unknown[], matches: unknown) {
    signedIn();
    m.readCards.mockResolvedValue({ status: 200, body: { cards, matches } } as never);
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Jane Tan"));
  }
  const save = (user: User) => user.click(screen.getByRole("button", { name: "Save" }));
  const body = (n: number) => m.saveCard.mock.calls[n][0];

  describe("Different person across a Company edit", () => {
    it("the choice survives a Company edit and the save sends false", async () => {
      const user = userEvent.setup();
      m.saveCard.mockResolvedValue(ADDED_OK);
      await read(user, [CARD], [exact]);
      await user.click(screen.getByRole("button", { name: "Different person" }));
      await user.type(screen.getByLabelText("Company"), " Group");
      expect(screen.queryByText(/Already on file/)).toBeNull();
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      expect(body(0).samePerson).toBe(false);
    });

    it("needs_company, then typing the company and saving does not ask again", async () => {
      const user = userEvent.setup();
      m.saveCard
        .mockResolvedValueOnce({ status: 200, body: { outcome: "needs_company" } } as never)
        .mockResolvedValue(ADDED_OK);
      await read(user, [{ ...CARD, org: "" }], [sameName]);
      await user.click(screen.getByRole("button", { name: "Different person" }));
      await save(user);
      await screen.findByText("Add their company so I can tell them apart.");
      await user.type(screen.getByLabelText("Company"), "Z Co");
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(2));
      expect(body(1).samePerson).toBe(false);
      expect(body(1).fields.org).toBe("Z Co");
      expect(screen.queryByText(/Same person\?/)).toBeNull();
    });

    it("a positive choice does not survive a Company edit", async () => {
      const user = userEvent.setup();
      m.saveCard.mockResolvedValue(ADDED_OK);
      await read(user, [CARD], [exact]);
      await user.type(screen.getByLabelText("Company"), "x");
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      expect(body(0)).not.toHaveProperty("samePerson");
    });

    it("Different person does not survive a Name edit", async () => {
      const user = userEvent.setup();
      m.saveCard.mockResolvedValue(ADDED_OK);
      await read(user, [CARD], [exact]);
      await user.click(screen.getByRole("button", { name: "Different person" }));
      await user.type(screen.getByLabelText("Name"), "x");
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      expect(body(0)).not.toHaveProperty("samePerson");
    });
  });

  describe("a name-only match with no company", () => {
    it("blocks Save with a hint until a choice is made", async () => {
      const user = userEvent.setup();
      m.saveCard.mockResolvedValue(ADDED_OK);
      await read(user, [{ ...CARD, org: "" }], [sameName]);
      expect(screen.getByText(NEEDS_HINT)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Add what's new" }));
      expect(screen.queryByText(NEEDS_HINT)).toBeNull();
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      expect(body(0).samePerson).toBe("p1");
    });

    it("typing a company lifts the block (the match is stale then)", async () => {
      const user = userEvent.setup();
      await read(user, [{ ...CARD, org: "" }], [sameName]);
      await user.type(screen.getByLabelText("Company"), "A");
      expect(screen.queryByText(NEEDS_HINT)).toBeNull();
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("is not blocked when the card has a company", async () => {
      const user = userEvent.setup();
      await read(user, [CARD], [sameName]);
      expect(screen.queryByText(NEEDS_HINT)).toBeNull();
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });
  });

  describe("an email-only match under another name", () => {
    const byEmail = (nameAgrees: boolean) => ({
      match: "exact",
      candidates: [{ ...CAND, name: "Jonathan Poe", by: "email", nameAgrees }],
    });

    it("is not preselected and needs an explicit tap", async () => {
      const user = userEvent.setup();
      m.saveCard.mockResolvedValue(ADDED_OK);
      await read(user, [CARD], [byEmail(false)]);
      expect(screen.getByRole("button", { name: "Add what's new" })).toHaveAttribute("aria-pressed", "false");
      await user.click(screen.getByRole("button", { name: "Add what's new" }));
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      expect(body(0).samePerson).toBe("p1");
    });

    it("with no company blocks Save with the hint until a choice is made", async () => {
      const user = userEvent.setup();
      await read(user, [{ ...CARD, org: "" }], [byEmail(false)]);
      expect(screen.getByText(NEEDS_HINT)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Different person" }));
      expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    });

    it("goes out unchosen without the tap when the card has a company", async () => {
      const user = userEvent.setup();
      m.saveCard.mockResolvedValue(ADDED_OK);
      await read(user, [CARD], [byEmail(false)]);
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      expect(body(0)).not.toHaveProperty("samePerson");
    });

    it("is preselected when the name agrees", async () => {
      const user = userEvent.setup();
      await read(user, [CARD], [byEmail(true)]);
      expect(screen.getByRole("button", { name: "Add what's new" })).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("a server same-name prompt hides the match line until the form changes", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValueOnce({
      status: 200,
      body: { outcome: "same_name", matches: [{ personId: "p1", org: "Beta" }] },
    } as never);
    await read(user, [CARD], [sameName]);
    await save(user);
    await screen.findByRole("button", { name: "Same person (Beta)" });
    expect(screen.queryByRole("button", { name: "Add what's new" })).toBeNull();
  });

  it("a tap on the match line replaces an earlier prompt answer that failed to save", async () => {
    const user = userEvent.setup();
    m.saveCard
      .mockResolvedValueOnce({ status: 200, body: { outcome: "same_name", matches: [{ personId: "p1", org: "Beta" }] } } as never)
      .mockResolvedValueOnce({ status: 500, body: {} } as never)
      .mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [exact]);
    await save(user);
    await user.click(await screen.findByRole("button", { name: "Different person" }));
    await screen.findByText(/Could not save/);
    await user.click(await screen.findByRole("button", { name: "Add what's new" }));
    await save(user);
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(3));
    expect(body(2).samePerson).toBe("p1");
  });

  it("changing the estate drops the match and the choice", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue(ADDED_OK);
    await read(user, [CARD], [exact]);
    expect(screen.getByText(/Already on file/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(screen.queryByText(/Already on file/)).toBeNull();
    await save(user);
    await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
    expect(body(0)).toMatchObject({ estate: "zeroone" });
    expect(body(0)).not.toHaveProperty("samePerson");
  });

  describe("a tidy that changes who the card is", () => {
    const FIELDS = { name: "Jane Tan", title: "Partner", org: "Acme Capital", email: "jane@acme.com", phone: "", linkedin: "" };
    const refined = (fields: Record<string, string>, notes: string) => ({ status: 200, body: { fields, notes } }) as never;
    async function speak(user: User, text: string) {
      await user.click(screen.getByRole("button", { name: "Speak notes" }));
      await user.type(screen.getByRole("textbox", { name: "Spoken notes" }), text);
      await user.click(screen.getByRole("button", { name: "Apply" }));
    }

    it("changing the company drops the match; Undo leaves it dropped", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue(refined({ ...FIELDS, org: "Borealis" }, ""));
      m.saveCard.mockResolvedValue(ADDED_OK);
      await read(user, [CARD], [exact]);
      await speak(user, "now at Borealis");
      await waitFor(() => expect(screen.getByLabelText("Company")).toHaveValue("Borealis"));
      expect(screen.queryByText(/Already on file/)).toBeNull();
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(screen.getByLabelText("Company")).toHaveValue("Acme Capital");
      expect(screen.queryByText(/Already on file/)).toBeNull();
      await save(user);
      await waitFor(() => expect(m.saveCard).toHaveBeenCalledTimes(1));
      expect(body(0)).not.toHaveProperty("samePerson");
    });

    it("changing only the title keeps the match and the choice", async () => {
      const user = userEvent.setup();
      m.refineCard.mockResolvedValue(refined({ ...FIELDS, title: "CIO" }, ""));
      await read(user, [CARD], [exact]);
      await speak(user, "she is CIO");
      await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue("CIO"));
      expect(screen.getByRole("button", { name: "Add what's new" })).toHaveAttribute("aria-pressed", "true");
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(screen.getByRole("button", { name: "Add what's new" })).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("the saved toast uses the name on file", async () => {
    const user = userEvent.setup();
    m.saveCard.mockResolvedValue({
      status: 200,
      body: { outcome: "existing", person: "p1", name: "Jonathan Poe", org: null, role: "lp_prospect", filled: [] },
    } as never);
    await read(user, [CARD], [{ match: "none", candidates: [] }]);
    await save(user);
    expect(await screen.findByText("Jonathan Poe is already in Traxo as LP prospect; nothing new.")).toBeInTheDocument();
  });
});

describe("Match choice in the batch after an estate change", () => {
  it("changing the estate with a batch open drops every row's match and choice", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    const exact = {
      match: "exact",
      candidates: [{ personId: "p1", name: "Jane Tan", title: null, company: "Acme Capital", email: null, member: null, memberOf: null, by: "name_company", nameAgrees: true }],
    };
    m.readCards.mockResolvedValue({
      status: 200,
      body: { cards: [CARD, { ...CARD, name: "Bob Lee", org: "", email: "bob@x.com" }], matches: [exact, exact] },
    } as never);
    m.saveCard.mockResolvedValue({ status: 200, body: { outcome: "added", person: "p", org: null } } as never);
    render(<MonsoonApp />);
    await ready();
    await pickPhoto(user);
    await screen.findByText("2 cards found");
    expect(screen.getAllByText("On file")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Zero One" }));
    expect(screen.queryByText("On file")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save all (2)" }));
    await screen.findByText("2 saved to Zero One.");
    expect(m.saveCard.mock.calls.map((c) => c[0].samePerson)).toEqual([undefined, undefined]);
  });
});

describe("The user's own page", () => {
  const DANA = { id: "p-dana", name: "Dana Lee" };
  const BO = { id: "p-bo", name: "Bo Chen" };
  const PAGE = {
    person: { name: "Dana Lee", phone: "+31 6 1234 5678", email: null },
    work: { company: "Acme Ltd", website: null, roleObjectives: null, writingStyle: null },
    notes: [{ id: "n1", body: "Prefers short answers.", at: "2026-11-20T09:00:00Z" }],
    notesTotal: 1,
  };
  const as = (person: { id: string; name: string }) => m.loadEstates.mockResolvedValue({ status: 200, body: { ...ESTATES, person } });
  const pageHeading = () => screen.queryByRole("heading", { name: "Your page" });

  async function openPage(user: User, name = "Dana Lee") {
    await user.click(await screen.findByRole("button", { name: `${name}, your page` }));
    await screen.findByRole("heading", { name: "You" });
  }

  // A save refused with a 401 brings up the passcode screen; this signs back in from it.
  async function lockAndUnlock(user: User) {
    m.saveUserPage.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    await user.click(screen.getByRole("button", { name: "Unlock" }));
  }

  beforeEach(() => {
    as(DANA);
    m.loadUserPage.mockResolvedValue({ status: 200, body: { page: PAGE } });
  });

  it("a tab in the bottom bar leaves the page", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await openPage(user);
    expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Add" })).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    expect(pageHeading()).toBeNull();
    expect(screen.getByRole("button", { name: "Contacts" })).toHaveAttribute("aria-pressed", "true");
  });

  it("a Claude key that needs attention brings its chip out onto the main screen", async () => {
    const user = userEvent.setup();
    m.loadEstates.mockResolvedValue({ status: 200, body: { ...ESTATES, person: DANA, claude: { status: "missing" } } } as never);
    render(<MonsoonApp />);
    await ready();
    expect(screen.queryByRole("button", { name: "Dark mode" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Key needed" }));
    expect(screen.queryByRole("button", { name: "Dana Lee, your page" })).toBeNull();
  });

  it("the person's initials are a button that opens the page for the estate in use, and Back returns", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    const name = screen.getByRole("button", { name: "Dana Lee, your page" });
    expect(name).toHaveTextContent("DL");
    expect(name.className).toContain("h-11 w-11");
    // With a page to open, the light / dark switch and the Claude chip are on it, not on the main screen.
    expect(screen.queryByRole("button", { name: "Dark mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: "API key" })).toBeNull();
    await user.click(name);
    expect(screen.getByRole("button", { name: "Dark mode" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "API key" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Your work in Traxo" })).toBeInTheDocument();
    expect(m.loadUserPage).toHaveBeenCalledWith("traxo");
    // Its own screen: the capture form is not underneath, so "Phone" here is the user's own.
    expect(screen.queryByText("Snap or choose a photo")).toBeNull();
    expect(screen.getByLabelText("Phone")).toHaveValue("+31 6 1234 5678");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(pageHeading()).toBeNull();
    expect(screen.getByText("Snap or choose a photo")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dana Lee, your page" })).toBeInTheDocument();
  });

  it("the name stays plain text when the estate in use is unavailable", async () => {
    m.loadEstates.mockResolvedValue({
      status: 200,
      body: { estates: [{ ...ESTATES.estates[0], available: false }], person: DANA },
    });
    render(<MonsoonApp />);
    await ready();
    expect(screen.getByText("Dana Lee")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dana Lee, your page" })).toBeNull();
  });

  it("the Ask button stays at the bottom of the page and opens Ask over it", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await openPage(user);
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    expect(await screen.findByRole("dialog", { name: "Ask" })).toBeInTheDocument();
    expect(pageHeading()).toBeInTheDocument();
  });

  it("the page and its unsaved edits survive the passcode screen when the same person signs back in", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await openPage(user);
    await user.type(screen.getByLabelText("Phone"), "9");
    await user.type(screen.getByLabelText("New note"), "Half a note");
    await lockAndUnlock(user);
    await screen.findByRole("heading", { name: "You" });
    expect(screen.getByLabelText("Phone")).toHaveValue("+31 6 1234 56789");
    expect(screen.getByLabelText("New note")).toHaveValue("Half a note");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("a different person signing in on the same phone finds the page closed and the draft gone", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await openPage(user);
    await user.type(screen.getByLabelText("Phone"), "9");
    await user.type(screen.getByLabelText("New note"), "Half a note");
    as(BO);
    m.loadUserPage.mockResolvedValue({
      status: 200,
      body: { page: { ...PAGE, person: { name: "Bo Chen", phone: null, email: null }, notes: [], notesTotal: 0 } },
    });
    await lockAndUnlock(user);
    // The next person starts where the phone always starts, on To do; the capture screen is behind Add.
    await waitFor(() => expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true"));
    await ready();
    expect(pageHeading()).toBeNull();
    await openPage(user, "Bo Chen");
    expect(screen.getByLabelText("Name")).toHaveValue("Bo Chen");
    expect(screen.getByLabelText("Phone")).toHaveValue("");
    expect(screen.getByLabelText("New note")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("a different person signing in finds no Ask conversation, Ask draft or open contact from the last person", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValue({
      status: 200,
      body: { answer: "Given your objective, chase Jane.", refs: [], proposals: [] },
    } as never);
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [] } } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await toList(user);
    await user.type(await screen.findByRole("textbox", { name: "Search contacts" }), "jane");
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(screen.getByRole("textbox", { name: "Your question" }), "Who?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await screen.findByText("Given your objective, chase Jane.");
    // The session ends mid-question: the question goes back in the box and the passcode screen shows.
    m.askCrm.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    await user.type(screen.getByRole("textbox", { name: "Your question" }), "half a question");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    as(BO);
    await user.type(await screen.findByLabelText("Passcode"), "a-long-passcode-here");
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    // The next person starts where the phone always starts, on To do; the capture screen is behind Add.
    await waitFor(() => expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true"));
    await ready();
    // Back on Capture with no sheet: nothing of the last person's is on screen.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Given your objective, chase Jane.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    expect(screen.queryByText("Given your objective, chase Jane.")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Your question" })).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Contacts" }));
    await toList(user);
    expect(await screen.findByRole("textbox", { name: "Search contacts" })).toHaveValue("");
  });

  it("the name under the logo changes as soon as a new one is saved", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await openPage(user);
    await user.type(screen.getByLabelText("Name"), " Smith");
    m.saveUserPage.mockResolvedValue({
      status: 200,
      body: { page: { ...PAGE, person: { ...PAGE.person, name: "Dana Lee Smith" } } },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    expect(m.saveUserPage.mock.calls[0][0]).toBe("traxo");
    expect(m.saveUserPage.mock.calls[0][1].name).toBe("Dana Lee Smith");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Dana Lee Smith, your page" })).toBeInTheDocument();
  });

  it("Back with unsaved edits asks; saying yes leaves, and the page opens clean the next time", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      render(<MonsoonApp />);
      await ready();
      await openPage(user);
      await user.type(screen.getByLabelText("Phone"), "9");
      await user.click(screen.getByRole("button", { name: "Back" }));
      expect(confirm).toHaveBeenCalledWith("Discard your unsaved changes?");
      expect(pageHeading()).toBeNull();
      await openPage(user);
      expect(screen.getByLabelText("Phone")).toHaveValue("+31 6 1234 5678");
    } finally {
      confirm.mockRestore();
    }
  });

  it("a contact opened from Ask over the page shows in Contacts, not behind the page", async () => {
    const user = userEvent.setup();
    m.askCrm.mockResolvedValue({
      status: 200,
      body: {
        answer: "Jane is hot.",
        refs: [{ memberId: "m1", name: "Jane Tan", company: "Acme Capital", kind: "person", personId: "p1" }],
        proposals: [],
      },
    } as never);
    m.loadProfile.mockResolvedValue({ status: 502, body: { error: "x" } });
    render(<MonsoonApp />);
    await ready();
    await openPage(user);
    await user.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    await user.type(await screen.findByRole("textbox", { name: "Your question" }), "Who?");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    await user.click(await screen.findByRole("button", { name: "Jane Tan" }));
    await waitFor(() => expect(pageHeading()).toBeNull());
    expect(screen.getByRole("button", { name: "Contacts" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Monsoon branding", () => {
  it("shows the Monsoon logo as the screen heading, with a dark-mode version", async () => {
    render(<MonsoonApp />);
    const heading = await screen.findByRole("heading", { level: 1, name: "Monsoon" });
    const [light, dark] = Array.from(heading.querySelectorAll("img"));
    expect(light).toHaveAttribute("src", "/monsoon/brand/monsoon-logo-marigold-on-light.svg");
    expect(light.className).toContain("dark:hidden");
    expect(dark).toHaveAttribute("src", "/monsoon/brand/monsoon-logo-marigold-on-dark.svg");
    expect(dark.className).toMatch(/(^| )hidden( |$)/);
    expect(dark.className).toContain("dark:block");
  });
});

describe("Importing contacts", () => {
  const DANA = { id: "p-dana", name: "Dana Lee" };
  const BO = { id: "p-bo", name: "Bo Chen" };
  const PAGE = {
    person: { name: "Dana Lee", phone: null, email: null },
    work: { company: null, website: null, roleObjectives: null, writingStyle: null },
    notes: [],
    notesTotal: 0,
  };
  const as = (person: { id: string; name: string }) => m.loadEstates.mockResolvedValue({ status: 200, body: { ...ESTATES, person } });
  const FILE = () =>
    new File(["First Name,Last Name,Company,Connected On\nJane,Tan,Acme,12 Mar 2021\nRaj,Rao,Beta,13 Mar 2021\n"], "Connections.csv", { type: "text/csv" });
  const added = (body: { rows: { rowNumber: number }[] }) =>
    ({ status: 200, body: { results: body.rows.map((r) => ({ rowNumber: r.rowNumber, outcome: "added" })) } }) as never;

  /** From the app to an import stopped by a 401 on its first save, with the passcode screen showing. */
  async function importUntilSignedOut(user: User) {
    await user.click(await screen.findByRole("button", { name: "Dana Lee, your page" }));
    await user.click(await screen.findByRole("button", { name: "Import contacts" }));
    await user.upload(screen.getByLabelText("Choose a file"), FILE());
    await user.click(await screen.findByRole("button", { name: "Continue" }));
    m.saveImportRows.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    await user.click(await screen.findByRole("button", { name: "Import 2 contacts" }));
    await screen.findByLabelText("Passcode");
  }
  async function unlock(user: User) {
    await user.type(screen.getByLabelText("Passcode"), "a-long-passcode-here");
    m.signIn.mockResolvedValue({ status: 200, body: { ok: true } });
    await user.click(screen.getByRole("button", { name: "Unlock" }));
  }

  beforeEach(() => {
    as(DANA);
    m.loadUserPage.mockResolvedValue({ status: 200, body: { page: PAGE } });
    m.checkImportRows.mockImplementation(async (_pipeline, rows) => ({ status: 200, body: { classes: rows.map(() => "new") } }) as never);
    m.saveImportRows.mockImplementation(async (body) => added(body));
    m.finishImport.mockResolvedValue({ status: 200, body: { finished: true } });
  });

  it("opens from Your page for the pipeline in use, and Back returns to it", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await user.click(await screen.findByRole("button", { name: "Dana Lee, your page" }));
    await user.click(await screen.findByRole("button", { name: "Import contacts" }));
    expect(await screen.findByRole("heading", { name: "Import contacts" })).toBeInTheDocument();
    expect(screen.getByText(/The contacts go into Traxo\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("heading", { name: "Your page" })).toBeInTheDocument();
  });

  it("Groups opens from Your page (the phone's way in), and Back returns to Your page", async () => {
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
    await user.click(await screen.findByRole("button", { name: "Dana Lee, your page" }));
    await user.click(await screen.findByRole("button", { name: "Groups" }));
    expect(await screen.findByRole("heading", { name: "Groups — Traxo" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Your page" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("heading", { name: "Your page" })).toBeInTheDocument();
  });

  it("an import stopped by the passcode screen is still there after signing in, and carries on with the same rows", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await importUntilSignedOut(user);
    await unlock(user);
    await user.click(await screen.findByRole("button", { name: "Continue the import" }));
    expect(await screen.findByText("2 imported, 0 already here, 0 skipped, 0 could not be saved")).toBeInTheDocument();
    expect(m.saveImportRows).toHaveBeenCalledTimes(2);
    const [refused, sent] = m.saveImportRows.mock.calls.map(([b]) => b);
    expect(sent.importId).toBe(refused.importId);
    expect(sent.rows).toEqual(refused.rows);
    expect(sent).toMatchObject({ pipeline: "traxo", first: true, includePossible: false });
    expect(sent.label).toMatch(/^LinkedIn import, [A-Z][a-z]{2} \d{4}$/);
    expect(sent.rows[0]).toEqual({ rowNumber: 0, contact: { name: "Jane Tan", org: "Acme", connectedOn: "2021-03-12" } });
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("heading", { name: "Your page" })).toBeInTheDocument();
  });

  it("a different person signing in finds nothing of the last person's import", async () => {
    const user = userEvent.setup();
    render(<MonsoonApp />);
    await ready();
    await importUntilSignedOut(user);
    as(BO);
    await unlock(user);
    // The next person starts where the phone always starts, on To do; the capture screen is behind Add.
    await waitFor(() => expect(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "To do" })).toHaveAttribute("aria-pressed", "true"));
    await ready();
    await user.click(await screen.findByRole("button", { name: "Bo Chen, your page" }));
    await screen.findByRole("heading", { name: "You" });
    expect(screen.queryByRole("heading", { name: "Import contacts" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Import contacts" }));
    expect(await screen.findByLabelText("Choose a file")).toBeInTheDocument();
  });
});

describe("Opening on what was kept from last time", () => {
  const KEY = "monsoon.boot.v1";
  const KEPT = { estates: [ESTATES.estates[0]], person: { id: "p1", name: "Dana Lee" } };
  const never = () => new Promise<never>(() => {});

  it("a normal load keeps the answer for next time", async () => {
    m.loadEstates.mockResolvedValue({ status: 200, body: { ...ESTATES, person: { id: "p1", name: "Dana Lee" } } });
    render(<MonsoonApp />);
    await ready();
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "null");
    expect(kept.estates.map((e: { key: string }) => e.key)).toEqual(ESTATES.estates.map((e) => e.key));
    expect(kept.person).toEqual({ id: "p1", name: "Dana Lee" });
  });

  it("shows the app at once, before the server has answered", async () => {
    localStorage.setItem(KEY, JSON.stringify(KEPT));
    m.loadEstates.mockImplementation(never);
    render(<MonsoonApp />);
    await ready();
    expect(m.loadEstates).toHaveBeenCalledTimes(1);
    // The To do list is asked for straight away too, without waiting for the CRM list.
    await waitFor(() => expect(m.loadTodos).toHaveBeenCalledWith("traxo"));
  });

  it("the fresh answer replaces what was kept", async () => {
    localStorage.setItem(KEY, JSON.stringify(KEPT));
    m.loadEstates.mockResolvedValue({ status: 200, body: { ...ESTATES, person: { id: "p1", name: "Dana Lee" } } });
    render(<MonsoonApp />);
    await ready();
    await waitFor(() => expect(JSON.parse(localStorage.getItem(KEY) ?? "null").estates).toHaveLength(ESTATES.estates.length));
  });

  it("a session that has ended shows the passcode screen and drops what was kept", async () => {
    localStorage.setItem(KEY, JSON.stringify(KEPT));
    m.loadEstates.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
    render(<MonsoonApp />);
    expect(await screen.findByLabelText("Passcode")).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it("a refresh that fails leaves the app up instead of the Retry screen", async () => {
    localStorage.setItem(KEY, JSON.stringify(KEPT));
    m.loadEstates.mockRejectedValue(new Error("offline"));
    render(<MonsoonApp />);
    await ready();
    await waitFor(() => expect(m.loadEstates).toHaveBeenCalled());
    expect(screen.queryByText("Could not load. Check signal.")).not.toBeInTheDocument();
    expect(localStorage.getItem(KEY)).not.toBeNull();
  });

  it("something stored in the wrong shape is ignored", async () => {
    localStorage.setItem(KEY, JSON.stringify({ estates: [{ key: 4 }] }));
    m.loadEstates.mockResolvedValueOnce({ status: 502, body: { error: "x" } });
    render(<MonsoonApp />);
    expect(await screen.findByText("Could not load. Check signal.")).toBeInTheDocument();
  });
});

describe("To do kept from last time", () => {
  const KEPT_KEY = "monsoon.kept.v1";
  const TODAY = (() => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  })();
  const ROW = {
    id: "t1", title: "Send deck", dueDate: TODAY, firstDueDate: TODAY, movedCount: 0, status: "open", outcome: null,
    closedAt: null, owner: null, mine: true, due: "today",
    contact: {
      memberId: "m1", memberKind: "person", name: "Jane Tan", company: "Acme Capital", personId: "p1", orgId: "o1",
      aboutPersonId: null, aboutName: null, stage: "lead", stageLabel: "Lead", priority: null, lastAction: null,
    },
  };
  const DONE = { ...ROW, id: "t2", title: "Call Jane", status: "done", closedAt: `${TODAY}T09:00:00Z` };

  it("shows the kept to-do before the todos request has answered", async () => {
    const user = userEvent.setup();
    signedIn();
    localStorage.setItem(KEPT_KEY, JSON.stringify({ traxo: { todos: { open: [ROW], done: [] } } }));
    m.loadTodos.mockReturnValue(new Promise(() => {}) as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "To do" }));
    await todoList(user);
    expect(await screen.findByText("Send deck")).toBeInTheDocument();
  });

  it("keeps the list of a real todos reply for next time", async () => {
    const user = userEvent.setup();
    signedIn();
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [ROW], done: [DONE] } } as never);
    render(<MonsoonApp />);
    await ready();
    await user.click(screen.getByRole("button", { name: "To do" }));
    await todoList(user);
    await screen.findByText("Send deck");
    await waitFor(() => expect(JSON.parse(localStorage.getItem(KEPT_KEY) ?? "null")?.traxo?.todos).toBeTruthy());
    const stored = JSON.parse(localStorage.getItem(KEPT_KEY) ?? "null");
    expect(stored.traxo.todos.open).toEqual([ROW]);
    expect(stored.traxo.todos.done).toEqual([DONE]);
  });

  it("drops what was kept when the passcode screen shows", async () => {
    localStorage.setItem(KEPT_KEY, JSON.stringify({ traxo: { todos: { open: [ROW], done: [] } } }));
    m.loadEstates.mockResolvedValue({ status: 401, body: { error: "unauthorized" } });
    render(<MonsoonApp />);
    expect(await screen.findByLabelText("Passcode")).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(KEPT_KEY)).toBeNull());
  });
});
