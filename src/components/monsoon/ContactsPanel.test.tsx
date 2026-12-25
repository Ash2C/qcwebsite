// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ContactsPanel, { EMPTY_CONTACTS, type ContactsState } from "./ContactsPanel";
import * as api from "./api";

vi.mock("./api", () => ({ loadBoard: vi.fn(), searchContacts: vi.fn(), loadProfile: vi.fn(), loadImports: vi.fn(), loadImportContacts: vi.fn(), loadTodos: vi.fn(), todoAction: vi.fn() }));
const m = vi.mocked(api);

const ESTATE = {
  key: "traxo",
  label: "Traxo",
  defaultRole: "lp_prospect",
  available: true,
  todos: true,
  roles: [{ key: "lp_prospect", label: "LP prospect" }],
};

const SELF = {
  kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
  email: "jane@acme.com", member: { memberId: "m1", memberKind: "person", role: "lp_prospect", stage: "in_talks" }, memberOf: "self",
};
const FILED = {
  kind: "person", personId: "p2", orgId: "o1", name: "Raj Rao", title: null, company: "Acme Capital",
  email: null, member: { memberId: "m2", memberKind: "company", role: "lp_prospect", stage: "lead" }, memberOf: "company",
};
const LOOSE = {
  kind: "person", personId: "p3", orgId: null, name: "Sam Lee", title: "Analyst", company: null,
  email: null, member: null, memberOf: null,
};
const COMPANY = {
  kind: "company", personId: null, orgId: "o1", name: "Acme Capital", title: null, company: null,
  email: null, member: { memberId: "m2", memberKind: "company", role: "lp_prospect", stage: "lead" }, memberOf: "self",
};

const hits = (...contacts: unknown[]) => ({ status: 200, body: { contacts } }) as never;

const OTHER = { ...ESTATE, key: "zeroone", label: "Zero One" };

function Harness({
  onUnauthorized = () => {},
  estate = ESTATE,
  initial = EMPTY_CONTACTS,
  onViewing,
  reloadSignal,
}: {
  onViewing?: (v: unknown) => void;
  reloadSignal?: number;
  onUnauthorized?: () => void;
  estate?: typeof ESTATE;
  initial?: ContactsState;
}) {
  const [state, setState] = useState<ContactsState>(initial);
  return <ContactsPanel estate={estate} state={state} onChange={setState} onUnauthorized={onUnauthorized} onViewing={onViewing} reloadSignal={reloadSignal} />;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function type(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Search contacts" }), { target: { value: text } });
}
// Choose a sort in the "Sort by" select: "recent", or "next:0" / "next:1" (1 = reversed), etc.
async function sortBy(value: string) {
  fireEvent.change(screen.getByRole("combobox", { name: "Sort by" }), { target: { value } });
  await advance(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [] } } as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ContactsPanel", () => {
  it("every row shows its next action and last action, blank when there is none", async () => {
    const year = new Date().getFullYear();
    const busy = {
      ...SELF,
      work: { priority: "high", nextAction: "Send deck", nextActionDate: `${year}-03-05`, due: "overdue", lastKind: "meeting", lastAt: `${year}-02-20T10:00:00Z`, stageOrd: 2, recentAt: null },
    };
    m.searchContacts.mockResolvedValue(hits(busy, { ...COMPANY, work: null }));
    render(<Harness />);
    await advance(0);
    const rows = screen.getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("High");
    expect(rows[0]).toHaveTextContent("Next: Send deck · 5 Mar · overdue");
    expect(rows[0]).toHaveTextContent("Last: Meeting · 20 Feb");
    expect(rows[1]).toHaveTextContent("Next: —");
    expect(rows[1]).toHaveTextContent("Last: —");
    expect(rows[1]).not.toHaveTextContent("High");
  });

  it("High priority and the sorts ask the server again and stay switched on", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    render(<Harness />);
    await advance(0);
    const high = screen.getByRole("button", { name: "High priority" });
    expect(high).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(high);
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: true, sort: "recent" });
    expect(high).toHaveAttribute("aria-pressed", "true");

    await sortBy("next:0");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: true, sort: "next" });
    expect(screen.getByRole("combobox", { name: "Sort by" })).toHaveValue("next:0");
    expect(high).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(high);
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "next" });
  });

  it("says when nothing is high priority, and how many rows are not shown", async () => {
    m.searchContacts.mockResolvedValue(hits());
    render(<Harness />);
    await advance(0);
    expect(screen.getByText("No contacts yet.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "High priority" }));
    await advance(0);
    expect(screen.getByText("No high-priority contacts.")).toBeInTheDocument();

    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [SELF], total: 240 } } as never);
    await sortBy("stage:0");
    expect(screen.getByText("Showing 1 of 240. Search to find the rest.")).toBeInTheDocument();
  });

  it("shows the recent list and a search box with the estate placeholder", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    render(<Harness />);
    await advance(0);
    expect(m.searchContacts).toHaveBeenCalledWith("traxo", "");
    expect(screen.getByPlaceholderText("Search Traxo")).toBeInTheDocument();
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  });

  it("searches after a 250 ms pause, with the trimmed text, and a single character stays on recent", async () => {
    m.searchContacts.mockResolvedValue(hits());
    render(<Harness />);
    await advance(0);
    m.searchContacts.mockClear();
    type("j");
    await advance(0);
    expect(m.searchContacts).not.toHaveBeenCalled(); // still the recent list, nothing new to fetch
    type("ja");
    await advance(200);
    type(" jan ");
    await advance(200);
    expect(m.searchContacts).not.toHaveBeenCalled();
    await advance(60);
    expect(m.searchContacts).toHaveBeenCalledTimes(1);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "jan");
  });

  it("clears the query with the clear button", async () => {
    m.searchContacts.mockResolvedValue(hits());
    render(<Harness />);
    await advance(0);
    type("jane");
    await advance(250);
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await advance(0);
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toHaveValue("");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "");
  });

  it("ignores a late response for an older query", async () => {
    let first!: (v: never) => void;
    m.searchContacts
      .mockResolvedValueOnce(hits())
      .mockImplementationOnce(() => new Promise((r) => (first = r as never)))
      .mockResolvedValueOnce(hits(LOOSE));
    render(<Harness />);
    await advance(0);
    type("jane");
    await advance(250);
    type("sam");
    await advance(250);
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();
    await act(async () => first(hits(SELF)));
    expect(screen.queryByText("Jane Tan")).toBeNull();
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();
  });

  it("says when nothing matches", async () => {
    m.searchContacts.mockResolvedValue(hits());
    render(<Harness />);
    await advance(0);
    type("zzz");
    await advance(250);
    expect(screen.getByText('No contacts match "zzz".')).toBeInTheDocument();
  });

  it("renders each row variant", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF, FILED, LOOSE, COMPANY));
    render(<Harness />);
    await advance(0);
    expect(screen.getByText("Partner · Acme Capital")).toBeInTheDocument();
    expect(screen.getByText("LP prospect · In talks")).toBeInTheDocument();
    expect(screen.getByText("filed under Acme Capital")).toBeInTheDocument();
    expect(screen.getByText("on file, not on the pipeline")).toBeInTheDocument();
    expect(screen.getByText("Analyst")).toBeInTheDocument();
    expect(screen.getByText("Company")).toBeInTheDocument();
    expect(screen.getByText("LP prospect · Lead")).toBeInTheDocument();
  });

  it("shows a failure with Retry, and Retry loads again", async () => {
    m.searchContacts.mockRejectedValueOnce(new Error("net")).mockResolvedValueOnce(hits(SELF));
    render(<Harness />);
    await advance(0);
    expect(screen.getByText("Could not load contacts. Check signal.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(0);
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(screen.queryByText("Could not load contacts. Check signal.")).toBeNull();
  });

  it("treats a non-200 answer as a failure", async () => {
    m.searchContacts.mockResolvedValue({ status: 500, body: { error: "x" } } as never);
    render(<Harness />);
    await advance(0);
    expect(screen.getByText("Could not load contacts. Check signal.")).toBeInTheDocument();
  });

  it("calls onUnauthorized on a 401", async () => {
    const onUnauthorized = vi.fn();
    m.searchContacts.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    render(<Harness onUnauthorized={onUnauthorized} />);
    await advance(0);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("opens a person's profile, and Back returns with the query kept", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    render(<Harness />);
    await advance(0);
    type("jane");
    await advance(250);
    fireEvent.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledWith("traxo", { personId: "p1" }, expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(screen.getByText("That contact is no longer on file.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Search contacts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Contacts/ }));
    await advance(250);
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toHaveValue("jane");
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
  });

  it("opens a company row by its orgId", async () => {
    m.searchContacts.mockResolvedValue(hits(COMPANY));
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /Acme Capital/ }));
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledWith("traxo", { orgId: "o1" }, expect.any(String));
  });

  it("drops the old estate's rows and an open profile when the estate changes, before the new response", async () => {
    m.searchContacts.mockResolvedValueOnce(hits(SELF));
    const { rerender } = render(<Harness />);
    await advance(0);
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    m.searchContacts.mockImplementationOnce(() => new Promise(() => {}));
    rerender(<Harness estate={OTHER} />);
    await advance(0);
    expect(screen.queryByText("Jane Tan")).toBeNull();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(m.searchContacts).toHaveBeenLastCalledWith("zeroone", "");
  });

  it("never requests a profile of the new estate with the old ids", async () => {
    m.searchContacts.mockResolvedValue(hits());
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    const { rerender } = render(<Harness initial={{ query: "", open: { personId: "p1" } }} />);
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledTimes(1);
    rerender(<Harness initial={{ query: "", open: { personId: "p1" } }} estate={OTHER} />);
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toBeInTheDocument();
  });

  it("ignores a profile response that arrives after Back", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    let resolveProfile!: (v: never) => void;
    m.loadProfile.mockImplementationOnce(() => new Promise((r) => (resolveProfile = r as never)));
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await advance(0);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Contacts/ }));
    await advance(0);
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toBeInTheDocument();
    await act(async () => resolveProfile({ status: 200, body: { profile: { ...SELF, phone: null, linkedin: null, country: null, website: null, notes: null, timelineOf: null, timeline: [], timelineTotal: 0, people: [], stages: [] } } } as never));
    await advance(0);
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Jane Tan" })).toBeNull();
  });

  it("closes a loaded profile when the estate changes, and does not show it again", async () => {
    m.searchContacts.mockResolvedValue(hits());
    m.loadProfile.mockResolvedValue({ status: 200, body: { profile: { ...SELF, phone: null, linkedin: null, country: null, website: null, notes: null, timelineOf: null, timeline: [], timelineTotal: 0, people: [], stages: [] } } } as never);
    const open = { query: "", open: { personId: "p1" } };
    const { rerender } = render(<Harness initial={open} />);
    await advance(0);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    rerender(<Harness initial={open} estate={OTHER} />);
    await advance(0);
    expect(screen.queryByRole("heading", { name: "Jane Tan" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toBeInTheDocument();
    expect(m.loadProfile).toHaveBeenCalledTimes(1);
  });

  it("opens a company hit without an orgId by its memberId, and leaves a row with no id untappable", async () => {
    const byMember = { ...COMPANY, orgId: null };
    const noId = { ...COMPANY, orgId: null, name: "Ghost Co", member: null, memberOf: null };
    m.searchContacts.mockResolvedValue(hits(byMember, noId));
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    render(<Harness />);
    await advance(0);
    expect(screen.queryByRole("button", { name: /Ghost Co/ })).toBeNull();
    expect(screen.getByText("Ghost Co")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Acme Capital/ }));
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledWith("traxo", { memberId: "m2" }, expect.any(String));
  });
});

describe("ContactsPanel tells Ask what is open", () => {
  const LOADED = { status: 200, body: { profile: { ...SELF, phone: null, linkedin: null, country: null, website: null, notes: null, timelineOf: null, timeline: [], timelineTotal: 0, people: [], stages: [] } } } as never;
  const open = { query: "", open: { personId: "p1" } };

  it("reports the loaded profile with its target, name and company, and null after Back", async () => {
    m.searchContacts.mockResolvedValue(hits());
    m.loadProfile.mockResolvedValue(LOADED);
    const onViewing = vi.fn();
    render(<Harness initial={open} onViewing={onViewing} />);
    expect(onViewing.mock.calls.every(([v]) => v === null)).toBe(true);
    await advance(0);
    expect(onViewing).toHaveBeenLastCalledWith({ target: { personId: "p1" }, name: SELF.name, company: SELF.company });
    fireEvent.click(screen.getByRole("button", { name: /Contacts/ }));
    await advance(0);
    expect(onViewing).toHaveBeenLastCalledWith(null);
  });

  it("never reports a profile that failed to load or is missing", async () => {
    m.searchContacts.mockResolvedValue(hits());
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    const onViewing = vi.fn();
    render(<Harness initial={open} onViewing={onViewing} />);
    await advance(0);
    expect(onViewing.mock.calls.every(([v]) => v === null)).toBe(true);
  });

  it("reports null when the estate changes under an open profile", async () => {
    m.searchContacts.mockResolvedValue(hits());
    m.loadProfile.mockResolvedValue(LOADED);
    const onViewing = vi.fn();
    const { rerender } = render(<Harness initial={open} onViewing={onViewing} />);
    await advance(0);
    rerender(<Harness initial={open} estate={OTHER} onViewing={onViewing} />);
    await advance(0);
    expect(onViewing).toHaveBeenLastCalledWith(null);
  });

  it("a new reload signal reads the list again when no profile is open", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    const { rerender } = render(<Harness reloadSignal={0} />);
    await advance(0);
    expect(m.searchContacts).toHaveBeenCalledTimes(1);
    rerender(<Harness reloadSignal={1} />);
    await advance(0);
    expect(m.searchContacts).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
  });

  it("keeps reporting the profile when a refresh fails and the old one stays on screen", async () => {
    m.searchContacts.mockResolvedValue(hits());
    m.loadProfile.mockResolvedValueOnce(LOADED);
    const onViewing = vi.fn();
    const { rerender } = render(<Harness initial={open} onViewing={onViewing} reloadSignal={0} />);
    await advance(0);
    m.loadProfile.mockResolvedValueOnce({ status: 500, body: { error: "x" } } as never);
    rerender(<Harness initial={open} onViewing={onViewing} reloadSignal={1} />);
    await advance(0);
    expect(screen.getByText("Could not refresh. Check signal.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(onViewing).toHaveBeenLastCalledWith({ target: { personId: "p1" }, name: SELF.name, company: SELF.company });
  });

  it("a new reload signal reads the open profile again", async () => {
    m.searchContacts.mockResolvedValue(hits());
    m.loadProfile.mockResolvedValue(LOADED);
    const { rerender } = render(<Harness initial={open} reloadSignal={0} />);
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledTimes(1);
    rerender(<Harness initial={open} reloadSignal={1} />);
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
  });
});

describe("ContactsPanel: stepping between the listed contacts", () => {
  const full = (c: typeof SELF) => ({ status: 200, body: { profile: { ...c, phone: null, linkedin: null, country: null, website: null, notes: null, timelineOf: null, timeline: [], timelineTotal: 0, people: [], stages: [] } } }) as never;
  const prevBtn = () => screen.queryByRole("button", { name: "Previous contact" });
  const nextBtn = () => screen.queryByRole("button", { name: "Next contact" });
  const ROWS = [SELF, { ...SELF, personId: "p4", name: "Ann Lee", member: { ...SELF.member, memberId: "m4" } }, LOOSE];

  beforeEach(() => {
    m.searchContacts.mockResolvedValue(hits(...ROWS));
    m.loadProfile.mockImplementation((async (_e: string, t: { personId?: string }) => {
      const c = ROWS.find((r) => r.personId === t.personId) ?? SELF;
      return full(c as typeof SELF);
    }) as never);
  });

  it("going back to the list returns to where it was scrolled, even after stepping to another contact", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    Object.defineProperty(window, "scrollY", { value: 640, configurable: true });
    try {
      render(<Harness />);
      await advance(0);
      fireEvent.click(screen.getByRole("button", { name: /Jane Tan/ }));
      await advance(0);
      // The contact page is shorter, so the browser has moved; stepping must not record that.
      Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
      fireEvent.click(nextBtn()!);
      await advance(0);
      expect(scrollTo).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: /Contacts/ }));
      await advance(0);
      expect(scrollTo).toHaveBeenCalledWith(0, 640);
    } finally {
      Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
      scrollTo.mockRestore();
    }
  });

  it("a list that was at the top is not scrolled on the way back", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    try {
      render(<Harness />);
      await advance(0);
      fireEvent.click(screen.getByRole("button", { name: /Jane Tan/ }));
      await advance(0);
      fireEvent.click(screen.getByRole("button", { name: /Contacts/ }));
      await advance(0);
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      scrollTo.mockRestore();
    }
  });

  it("opening a contact from the list shows Previous and Next", async () => {
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await advance(0);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(prevBtn()).not.toBeNull();
    expect(nextBtn()).not.toBeNull();
  });

  it("Previous is disabled on the first row, Next opens the following row, and Next is disabled on the last", async () => {
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await advance(0);
    expect(prevBtn()).toBeDisabled();
    expect(nextBtn()).toBeEnabled();

    fireEvent.click(nextBtn()!);
    await advance(0);
    expect(m.loadProfile).toHaveBeenLastCalledWith("traxo", { personId: "p4" }, expect.any(String));
    expect(screen.getByRole("heading", { name: "Ann Lee" })).toBeInTheDocument();
    expect(prevBtn()).toBeEnabled();
    expect(nextBtn()).toBeEnabled();

    fireEvent.click(nextBtn()!);
    await advance(0);
    expect(m.loadProfile).toHaveBeenLastCalledWith("traxo", { personId: "p3" }, expect.any(String));
    expect(screen.getByRole("heading", { name: "Sam Lee" })).toBeInTheDocument();
    expect(nextBtn()).toBeDisabled();
    expect(prevBtn()).toBeEnabled();

    fireEvent.click(prevBtn()!);
    await advance(0);
    expect(screen.getByRole("heading", { name: "Ann Lee" })).toBeInTheDocument();
    fireEvent.click(prevBtn()!);
    await advance(0);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(prevBtn()).toBeDisabled();
  });

  it("a contact opened that is not in the list has no arrows", async () => {
    render(<Harness initial={{ ...EMPTY_CONTACTS, open: { personId: "p99" } }} />);
    await advance(0);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(prevBtn()).toBeNull();
    expect(nextBtn()).toBeNull();
  });

  it("a contact opened from an Ask list has no arrows", async () => {
    const list = { title: "Quiet", contacts: [{ ref: { memberId: "m1", name: "Jane Tan", company: "Acme Capital", kind: "person" as const, personId: "p1" }, stage: "lead", lastActionAt: null, reason: null }] };
    m.loadImports.mockResolvedValue({ status: 200, body: { imports: [] } } as never);
    render(<Harness initial={{ ...EMPTY_CONTACTS, askList: list }} />);
    await advance(10);
    fireEvent.click(screen.getByRole("button", { name: "Open Jane Tan" }));
    await advance(0);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(prevBtn()).toBeNull();
    expect(nextBtn()).toBeNull();
  });
});

describe("ContactsPanel: imports", () => {
  const LINKEDIN = "LinkedIn import, Nov 2026";
  const IMPORTS = [
    { label: LINKEDIN, count: 120, at: "2026-11-25T10:00:00Z" },
    { label: "old crm import, Oct 2026", count: 2, at: "2026-10-02T10:00:00Z" },
  ];
  const imports = (list: unknown[] = IMPORTS) => ({ status: 200, body: { imports: list } }) as never;
  const imported = (contacts: unknown[], total?: number) => ({ status: 200, body: { contacts, total: total ?? contacts.length } }) as never;
  const picker = () => screen.queryByRole("combobox", { name: "Imports" });

  it("asks for the imports when the tab opens and offers nothing when there are none", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(imports([]));
    render(<Harness />);
    await advance(0);
    expect(m.loadImports).toHaveBeenCalledTimes(1);
    expect(m.loadImports).toHaveBeenCalledWith("traxo");
    expect(picker()).toBeNull();
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(m.loadImportContacts).not.toHaveBeenCalled();
  });

  it("an imports list that will not load leaves the tab exactly as it was", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockRejectedValue(new Error("net"));
    const onUnauthorized = vi.fn();
    const first = render(<Harness onUnauthorized={onUnauthorized} />);
    await advance(0);
    expect(picker()).toBeNull();
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(m.searchContacts).toHaveBeenCalledWith("traxo", "");
    first.unmount();

    m.loadImports.mockResolvedValue({ status: 502, body: { error: "Could not reach the Traxo CRM" } } as never);
    render(<Harness onUnauthorized={onUnauthorized} />);
    await advance(0);
    expect(picker()).toBeNull();
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it("lists each import with its count; choosing one shows its contacts and says which, and Show all goes back", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(imports());
    m.loadImportContacts.mockResolvedValue(imported([FILED, LOOSE]));
    render(<Harness />);
    await advance(0);
    const select = picker() as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["All contacts", `${LINKEDIN} (120)`, "old crm import, Oct 2026 (2)"]);
    expect(select).toHaveValue("");
    expect(screen.queryByText(/^Showing:/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();

    fireEvent.change(select, { target: { value: LINKEDIN } });
    await advance(0);
    expect(m.loadImportContacts).toHaveBeenCalledTimes(1);
    expect(m.loadImportContacts).toHaveBeenCalledWith("traxo", LINKEDIN, { high: false, sort: "recent" });
    expect(screen.getByRole("status")).toHaveTextContent(`Showing: ${LINKEDIN}`);
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Raj Rao");
    expect(rows[1]).toHaveTextContent("Sam Lee");
    expect(screen.queryByText("Jane Tan")).toBeNull();
    // The search box searches every contact, so it is away while one import is shown.
    expect(screen.queryByRole("textbox", { name: "Search contacts" })).toBeNull();
    expect(screen.queryByText(/Showing the first/)).toBeNull();

    const before = m.searchContacts.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    await advance(0);
    expect(m.searchContacts.mock.calls.length).toBe(before + 1);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "");
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(screen.queryByText(/^Showing:/)).toBeNull();
    expect(picker()).toHaveValue("");
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toBeInTheDocument();
  });

  it("says so when an import has more contacts than are shown", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(imports());
    m.loadImportContacts.mockResolvedValue(imported([FILED, LOOSE], 120));
    render(<Harness initial={{ ...EMPTY_CONTACTS, importLabel: LINKEDIN }} />);
    await advance(0);
    expect(screen.getByText("Showing the first 2 of 120.")).toBeInTheDocument();
    expect(screen.queryByText(/Search to find the rest/)).toBeNull();
    // The list of everyone was never asked for.
    expect(m.searchContacts).not.toHaveBeenCalled();
    expect(picker()).toHaveValue(LINKEDIN);
  });

  it("High priority and the sorts work on the import that is shown", async () => {
    m.loadImports.mockResolvedValue(imports());
    m.loadImportContacts.mockResolvedValue(imported([FILED]));
    render(<Harness initial={{ ...EMPTY_CONTACTS, importLabel: LINKEDIN }} />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "High priority" }));
    await advance(0);
    expect(m.loadImportContacts).toHaveBeenLastCalledWith("traxo", LINKEDIN, { high: true, sort: "recent" });
    await sortBy("stage:0");
    expect(m.loadImportContacts).toHaveBeenLastCalledWith("traxo", LINKEDIN, { high: true, sort: "stage" });
    m.loadImportContacts.mockResolvedValue(imported([]));
    await sortBy("recent");
    expect(m.loadImportContacts).toHaveBeenLastCalledWith("traxo", LINKEDIN, { high: true, sort: "recent" });
    expect(screen.getByText("No high-priority contacts in this import.")).toBeInTheDocument();
    expect(m.searchContacts).not.toHaveBeenCalled();
  });

  it("a contact of an import opens like any other, and the import is still chosen on the way back", async () => {
    m.loadImports.mockResolvedValue(imports());
    m.loadImportContacts.mockResolvedValue(imported([LOOSE]));
    m.loadProfile.mockResolvedValue({ status: 502, body: { error: "x" } } as never);
    render(<Harness initial={{ ...EMPTY_CONTACTS, importLabel: LINKEDIN }} />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /Sam Lee/ }));
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledWith("traxo", { personId: "p3" }, expect.any(String));
    fireEvent.click(screen.getByRole("button", { name: /Contacts/ }));
    await advance(0);
    expect(screen.getByRole("status")).toHaveTextContent(`Showing: ${LINKEDIN}`);
    expect(m.loadImportContacts).toHaveBeenCalledTimes(2);
  });

  it("a 401 or a failure on an import's contacts is handled as on the list", async () => {
    m.loadImports.mockResolvedValue(imports());
    m.loadImportContacts.mockResolvedValueOnce({ status: 502, body: { error: "x" } } as never);
    const onUnauthorized = vi.fn();
    render(<Harness onUnauthorized={onUnauthorized} initial={{ ...EMPTY_CONTACTS, importLabel: LINKEDIN }} />);
    await advance(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load contacts. Check signal.");
    m.loadImportContacts.mockResolvedValueOnce({ status: 401, body: { error: "unauthorized" } } as never);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await advance(0);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("another estate has its own imports, and the import chosen in the last one is dropped", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(imports());
    m.loadImportContacts.mockResolvedValue(imported([LOOSE]));
    const { rerender } = render(<Harness initial={{ ...EMPTY_CONTACTS, importLabel: LINKEDIN }} />);
    await advance(0);
    m.loadImports.mockResolvedValue(imports([]));
    rerender(<Harness estate={OTHER} initial={{ ...EMPTY_CONTACTS, importLabel: LINKEDIN }} />);
    await advance(0);
    expect(m.loadImports).toHaveBeenLastCalledWith("zeroone");
    expect(picker()).toBeNull();
    expect(screen.queryByText(/^Showing:/)).toBeNull();
    expect(m.searchContacts).toHaveBeenLastCalledWith("zeroone", "");
    expect(m.loadImportContacts).toHaveBeenCalledTimes(1);
  });
});

describe("the Ask list", () => {
  const LIST = {
    title: "Quiet investors",
    contacts: [
      { ref: { memberId: "m1", name: "Jane Tan", company: "Acme Capital", kind: "person" as const, personId: "p1" }, stage: "lead", lastActionAt: null, reason: "Gone quiet" },
      { ref: { memberId: "m2", name: "Ravi Patel", company: "Lumen AM", kind: "person" as const }, stage: "lead", lastActionAt: null, reason: null },
    ],
  };
  beforeEach(() => {
    m.loadImports.mockResolvedValue({ status: 200, body: { imports: [] } } as never);
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [], total: 0 } } as never);
  });

  it("with an Ask list the list replaces search and nothing is searched", async () => {
    render(<Harness initial={{ ...EMPTY_CONTACTS, askList: LIST }} />);
    await advance(1000);
    expect(screen.getByRole("status")).toHaveTextContent("From Ask: Quiet investors · 2");
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(screen.queryByLabelText("Search contacts")).not.toBeInTheDocument();
    expect(m.searchContacts).not.toHaveBeenCalled();
  });

  it("closing the Ask list returns to search", async () => {
    render(<Harness initial={{ ...EMPTY_CONTACTS, askList: LIST }} />);
    await advance(10);
    fireEvent.click(screen.getByRole("button", { name: "Back to all contacts" }));
    await advance(1000);
    expect(screen.getByLabelText("Search contacts")).toBeInTheDocument();
    expect(screen.queryByText(/From Ask/)).not.toBeInTheDocument();
    expect(m.searchContacts).toHaveBeenCalled();
  });

  it("opening a row asks for that profile, and with it open the list is not shown", async () => {
    m.loadProfile.mockReturnValue(new Promise(() => {}) as never);
    render(<Harness initial={{ ...EMPTY_CONTACTS, askList: LIST }} />);
    await advance(10);
    fireEvent.click(screen.getByRole("button", { name: "Open Jane Tan" }));
    await advance(100);
    expect(m.loadProfile).toHaveBeenCalled();
    expect(m.loadProfile.mock.calls[0][1]).toEqual({ personId: "p1" });
    expect(screen.queryByRole("button", { name: "Back to all contacts" })).not.toBeInTheDocument();
  });
});

describe("ContactsPanel: reversing a sort and the stage filter", () => {
  const STAGES = [
    { key: "lead", label: "Lead" },
    { key: "in_talks", label: "In talks" },
  ];
  const withStages = (stages: unknown = STAGES) => ({ status: 200, body: { imports: [], stages } }) as never;
  const stagePicker = () => screen.queryByRole("combobox", { name: "Stage" });

  it("choosing a sort and its reversed way in the Sort by select asks the server for each, and the chip shows the way", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    render(<Harness />);
    await advance(0);
    const select = screen.getByRole("combobox", { name: "Sort by" }) as HTMLSelectElement;
    expect(select).toHaveValue("recent");
    expect(Array.from(select.options).map((o) => [o.value, o.textContent])).toEqual([
      ["recent", "Recent"],
      ["next:0", "Next action: soonest first"],
      ["next:1", "Next action: furthest out first"],
      ["last:0", "Last action: most recent first"],
      ["last:1", "Last action: longest ago first"],
      ["stage:0", "Stage: first stage first"],
      ["stage:1", "Stage: last stage first"],
    ]);

    await sortBy("next:0");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "next" });
    await sortBy("next:1");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "next", flip: true });
    expect(select).toHaveValue("next:1");
    await sortBy("next:0");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "next" });

    // Another sort starts in its own usual direction.
    await sortBy("last:0");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "last" });
    await sortBy("last:1");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "last", flip: true });
    await sortBy("stage:0");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "stage" });
    await sortBy("stage:1");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "stage", flip: true });

    // Recent runs one way only.
    await sortBy("recent");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "");
    expect(select).toHaveValue("recent");
  });

  it("the Sort chip says Sort when recent, else the chosen sort with an arrow for its way", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    render(<Harness />);
    await advance(0);
    const chip = () => (screen.getByRole("combobox", { name: "Sort by" }).parentElement as HTMLElement).firstElementChild as HTMLElement;
    expect(chip()).toHaveTextContent(/^Sort$/);
    // Next and stage point up as first chosen and down when reversed; last is the other way round.
    const cases: [string, string][] = [
      ["next:0", "Next action ↑"],
      ["next:1", "Next action ↓"],
      ["last:0", "Last action ↓"],
      ["last:1", "Last action ↑"],
      ["stage:0", "Stage ↑"],
      ["stage:1", "Stage ↓"],
    ];
    for (const [value, text] of cases) {
      await sortBy(value);
      expect(chip()).toHaveTextContent(text);
    }
    await sortBy("recent");
    expect(chip()).toHaveTextContent(/^Sort$/);
  });

  it("offers the pipeline's stages; choosing one lists only it, with the sort and the search", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(withStages());
    render(<Harness />);
    await advance(0);
    const select = stagePicker() as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["All stages", "Lead", "In talks"]);
    expect(select).toHaveValue("");

    fireEvent.change(select, { target: { value: "in_talks" } });
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "recent", stage: "in_talks" });
    expect(stagePicker()).toHaveValue("in_talks");

    await sortBy("last:1");
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "last", flip: true, stage: "in_talks" });

    m.searchContacts.mockResolvedValue(hits());
    type("ja");
    await advance(250);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "ja", { high: false, sort: "last", flip: true, stage: "in_talks" });
    expect(screen.getByText('No contacts in In talks match "ja".')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    fireEvent.click(screen.getByRole("button", { name: "High priority" }));
    await advance(0);
    expect(screen.getByText("No high-priority contacts in In talks.")).toBeInTheDocument();

    fireEvent.change(stagePicker() as HTMLSelectElement, { target: { value: "" } });
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: true, sort: "last", flip: true });
  });

  it("the stage filter works on the import that is shown", async () => {
    m.loadImports.mockResolvedValue({ status: 200, body: { imports: [{ label: "A", count: 3, at: null }], stages: STAGES } } as never);
    m.loadImportContacts.mockResolvedValue({ status: 200, body: { contacts: [], total: 0 } } as never);
    render(<Harness initial={{ ...EMPTY_CONTACTS, importLabel: "A" }} />);
    await advance(0);
    fireEvent.change(stagePicker() as HTMLSelectElement, { target: { value: "lead" } });
    await advance(0);
    expect(m.loadImportContacts).toHaveBeenLastCalledWith("traxo", "A", { high: false, sort: "recent", stage: "lead" });
    expect(screen.getByText("No contacts in Lead in this import.")).toBeInTheDocument();
  });

  it("the Stage chip shows the chosen stage's label, and Stage when nothing is chosen", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(withStages());
    render(<Harness />);
    await advance(0);
    const chip = () => (stagePicker() as HTMLElement).parentElement as HTMLElement;
    expect(chip()).toHaveTextContent(/^Stage▾/);
    fireEvent.change(stagePicker() as HTMLSelectElement, { target: { value: "in_talks" } });
    await advance(0);
    expect(chip()).toHaveTextContent(/^In talks▾/);
  });

  it("Clear is absent with no filter, and appears for High, a sort, a stage or an import", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue({ status: 200, body: { imports: [{ label: "A", count: 3, at: null }], stages: STAGES } } as never);
    m.loadImportContacts.mockResolvedValue({ status: 200, body: { contacts: [], total: 0 } } as never);
    const clear = () => screen.queryByRole("button", { name: "Clear" });
    render(<Harness />);
    await advance(0);
    expect(clear()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "High priority" }));
    await advance(0);
    expect(clear()).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "High priority" }));
    await advance(0);
    expect(clear()).toBeNull();

    await sortBy("next:1");
    expect(clear()).not.toBeNull();
    await sortBy("recent");
    expect(clear()).toBeNull();

    fireEvent.change(stagePicker() as HTMLSelectElement, { target: { value: "lead" } });
    await advance(0);
    expect(clear()).not.toBeNull();
    fireEvent.change(stagePicker() as HTMLSelectElement, { target: { value: "" } });
    await advance(0);
    expect(clear()).toBeNull();

    fireEvent.change(screen.getByRole("combobox", { name: "Imports" }), { target: { value: "A" } });
    await advance(0);
    expect(clear()).not.toBeNull();
  });

  it("Clear resets High, sort, way, stage and import, and keeps the search text", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(withStages());
    render(<Harness />);
    await advance(0);
    type("ja");
    await advance(250);
    fireEvent.click(screen.getByRole("button", { name: "High priority" }));
    await sortBy("last:1");
    fireEvent.change(stagePicker() as HTMLSelectElement, { target: { value: "lead" } });
    await advance(250);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "ja", { high: true, sort: "last", flip: true, stage: "lead" });

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await advance(250);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "ja");
    expect(screen.getByRole("textbox", { name: "Search contacts" })).toHaveValue("ja");
    expect(screen.getByRole("button", { name: "High priority" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("combobox", { name: "Sort by" })).toHaveValue("recent");
    expect(stagePicker()).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("Clear leaves an import: the import's list goes back to everyone", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue({ status: 200, body: { imports: [{ label: "A", count: 3, at: null }], stages: STAGES } } as never);
    m.loadImportContacts.mockResolvedValue({ status: 200, body: { contacts: [], total: 0 } } as never);
    render(<Harness initial={{ ...EMPTY_CONTACTS, importLabel: "A" }} />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "");
    expect(screen.getByRole("combobox", { name: "Imports" })).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  });

  it("offers no stage control when the stages are not known", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    for (const body of [{ imports: [] }, { imports: [], stages: [] }, { imports: [], stages: "x" }]) {
      m.loadImports.mockResolvedValue({ status: 200, body } as never);
      const view = render(<Harness />);
      await advance(0);
      expect(stagePicker()).toBeNull();
      view.unmount();
    }
  });

  it("another estate has its own stages, and the stage chosen in the last one is dropped", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadImports.mockResolvedValue(withStages());
    const { rerender } = render(<Harness initial={{ ...EMPTY_CONTACTS, stage: "lead", sort: "next", flip: true }} />);
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "next", flip: true, stage: "lead" });
    m.loadImports.mockResolvedValue(withStages([{ key: "won", label: "Won" }]));
    rerender(<Harness estate={OTHER} initial={EMPTY_CONTACTS} />);
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("zeroone", "", { high: false, sort: "next", flip: true });
    expect(Array.from((stagePicker() as HTMLSelectElement).options).map((o) => o.textContent)).toEqual(["All stages", "Won"]);
    expect(stagePicker()).toHaveValue("");
  });
});

describe("ContactsPanel groups", () => {
  const grouped = (contacts: unknown[], extra: object = {}) => ({ status: 200, body: { contacts, groupFilter: ["relationship"], ...extra } }) as never;
  const INTEL = { ...SELF, personId: "p9", name: "Ivy Intel", member: { ...SELF.member, memberId: "m9", group: "intel" } };
  const AUD = { ...SELF, personId: "p8", name: "Abe Aud", member: { ...SELF.member, memberId: "m8", group: "audience" } };
  const REL = { ...SELF, member: { ...SELF.member, group: "relationship" } };
  const picker = () => screen.queryByRole("combobox", { name: "Group" });

  it("Group select sends group param", async () => {
    m.searchContacts.mockResolvedValue(grouped([REL]));
    render(<Harness />);
    await advance(0);
    const select = picker() as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual(["Default", "Relationships", "Intel", "Audience", "All"]);
    expect(select).toHaveValue("default");
    fireEvent.change(select, { target: { value: "intel" } });
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "recent", group: "intel" });
    fireEvent.change(picker() as HTMLSelectElement, { target: { value: "all" } });
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: false, sort: "recent", group: "all" });
    expect(picker()).toHaveValue("all");
    fireEvent.change(picker() as HTMLSelectElement, { target: { value: "default" } });
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "");
  });

  it("chip only for intel and audience", async () => {
    m.searchContacts.mockResolvedValue(grouped([REL, INTEL, AUD]));
    render(<Harness />);
    await advance(0);
    const list = screen.getByRole("list");
    expect(Array.from(list.querySelectorAll("[data-group-chip]")).map((e) => e.textContent)).toEqual(["Intel", "Audience"]);
  });

  it("allShown note", async () => {
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [INTEL], groupFilter: null, allShown: true } } as never);
    render(<Harness />);
    await advance(0);
    expect(screen.getByText("Every group is switched off for Contacts, so all are shown.")).toBeInTheDocument();
    expect(picker()).not.toBeNull();
  });

  it("no group controls on a v2 CRM", async () => {
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [SELF], groupFilter: null } } as never);
    render(<Harness />);
    await advance(0);
    expect(picker()).toBeNull();
    expect(screen.queryByText(/Every group is switched off/)).toBeNull();
    expect(document.querySelector("[data-group-chip]")).toBeNull();
  });
});

describe("Opening on the list kept from last time", () => {
  const KEPT_KEY = "monsoon.kept.v1";
  const keep = (estate: string, contacts: unknown[]) => localStorage.setItem(KEPT_KEY, JSON.stringify({ [estate]: { contacts: { contacts } } }));
  const kept = () => JSON.parse(localStorage.getItem(KEPT_KEY) ?? "null");

  beforeEach(() => {
    // Node's own experimental localStorage can shadow jsdom's; use a fixed fake.
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, String(v)),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear(),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the kept contacts before the server has answered", async () => {
    keep("traxo", [SELF]);
    m.searchContacts.mockReturnValue(new Promise(() => {}) as never);
    render(<Harness />);
    await advance(0);
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
  });

  it("keeps the plain list that the server answers with, under its CRM", async () => {
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [SELF, COMPANY], total: 2 } } as never);
    render(<Harness />);
    await advance(0);
    const stored = kept();
    expect(stored.traxo.contacts.contacts.map((c: { name: string }) => c.name)).toEqual(["Jane Tan", "Acme Capital"]);
    expect(stored.traxo.contacts.total).toBe(2);
    expect(stored.zeroone).toBeUndefined();
  });

  it("does not keep a searched list", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    render(<Harness />);
    await advance(0);
    localStorage.removeItem(KEPT_KEY);
    m.searchContacts.mockResolvedValue(hits(LOOSE));
    type("sam");
    await advance(300);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "sam");
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();
    expect(localStorage.getItem(KEPT_KEY)).toBeNull();
  });

  it("does not keep a High priority list", async () => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    render(<Harness />);
    await advance(0);
    localStorage.removeItem(KEPT_KEY);
    m.searchContacts.mockResolvedValue(hits(LOOSE));
    fireEvent.click(screen.getByRole("button", { name: "High priority" }));
    await advance(0);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", { high: true, sort: "recent" });
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();
    expect(localStorage.getItem(KEPT_KEY)).toBeNull();
  });

  it("with nothing kept, shows the loading state as before", async () => {
    m.searchContacts.mockReturnValue(new Promise(() => {}) as never);
    render(<Harness />);
    await advance(0);
    expect(screen.queryByText("Jane Tan")).toBeNull();
    expect(screen.queryByText("No contacts yet.")).toBeNull();
    expect(localStorage.getItem(KEPT_KEY)).toBeNull();
  });

  it("switching CRM shows the other CRM's kept list, not the first one's", async () => {
    keep("traxo", [SELF]);
    localStorage.setItem(KEPT_KEY, JSON.stringify({ traxo: { contacts: { contacts: [SELF] } }, zeroone: { contacts: { contacts: [LOOSE] } } }));
    m.searchContacts.mockReturnValue(new Promise(() => {}) as never);
    const { rerender } = render(<Harness estate={ESTATE} />);
    await advance(0);
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    rerender(<Harness estate={OTHER} />);
    await advance(0);
    expect(screen.getByText("Sam Lee")).toBeInTheDocument();
    expect(screen.queryByText("Jane Tan")).toBeNull();
  });
});

describe("ContactsPanel: the Monsoon view", () => {
  const BOARD = [
    { key: "lead", label: "Lead", count: 160, added: 0, movedIn: 0, dots: Array.from({ length: 150 }, (_, i) => ({ memberId: `m${i}`, personId: `p${i}`, name: `L ${i}`, company: null, high: false })) },
    { key: "met", label: "Met", count: 1, added: 0, movedIn: 0, dots: [{ memberId: "mm", personId: "pm", name: "Mei Met", company: "Harbour", high: true }] },
  ];
  beforeEach(() => {
    m.searchContacts.mockResolvedValue(hits(SELF));
    m.loadBoard.mockResolvedValue({ status: 200, body: { board: BOARD, groupFilter: null } } as never);
    m.loadProfile.mockReturnValue(new Promise(() => {}));
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("the switch swaps the list for the pipeline drawn as dots, and back; the list's own chips step aside", async () => {
    render(<Harness />);
    await advance(0);
    expect(screen.getAllByRole("listitem").length).toBeGreaterThan(0);
    const toggle = screen.getByRole("button", { name: "Monsoon view" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    await advance(0);
    expect(m.loadBoard).toHaveBeenCalledWith("traxo", "default", undefined, undefined);
    expect(screen.getByRole("button", { name: "Met, 1 contact" })).toBeInTheDocument();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "High priority" })).toBeNull();
    expect(screen.getByRole("button", { name: "Monsoon view" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Monsoon view" }));
    await advance(0);
    expect(screen.queryByRole("button", { name: "Met, 1 contact" })).toBeNull();
    expect(screen.getByRole("button", { name: "High priority" })).toBeInTheDocument();
  });

  it("a dot opens its contact, and Back returns to the Monsoon view", async () => {
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Monsoon view" }));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Mei Met" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Mei Met" }));
    await advance(0);
    expect(m.loadProfile).toHaveBeenCalledWith("traxo", { personId: "pm" }, expect.any(String));
    expect(screen.queryByRole("button", { name: "Met, 1 contact" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "‹ Contacts" }));
    await advance(0);
    expect(screen.getByRole("button", { name: "Met, 1 contact" })).toBeInTheDocument();
    expect(m.loadBoard).toHaveBeenCalledTimes(2);
  });

  it("a swipe to the right on the contact goes back to the Monsoon view, which slides in", async () => {
    const { container } = render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Monsoon view" }));
    await advance(0);
    expect(screen.getByRole("region", { name: "Monsoon view" }).className).not.toContain("animate-ms-in-left");
    fireEvent.click(screen.getByRole("button", { name: "Mei Met" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Mei Met" }));
    await advance(0);
    expect(container.querySelector(".motion-safe\\:animate-ms-in-right")).not.toBeNull();
    const back = screen.getByRole("button", { name: "‹ Contacts" });
    fireEvent.touchStart(back, { touches: [{ clientX: 30, clientY: 300 }] });
    fireEvent.touchEnd(back, { changedTouches: [{ clientX: 230, clientY: 310 }] });
    await advance(0);
    expect(screen.getByRole("region", { name: "Monsoon view" }).className).toContain("animate-ms-in-left");
  });

  it("opened from the Monsoon view, swipes to the left go on through that stage's contacts in the order of the dots", async () => {
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Monsoon view" }));
    await advance(0);
    const swipe = (el: Element, from: number, to: number) => {
      fireEvent.touchStart(el, { touches: [{ clientX: from, clientY: 300 }] });
      fireEvent.touchEnd(el, { changedTouches: [{ clientX: to, clientY: 305 }] });
    };
    swipe(screen.getByRole("button", { name: "Lead, 160 contacts" }), 300, 100);
    await advance(0);
    expect(m.loadProfile).toHaveBeenLastCalledWith("traxo", { personId: "p0" }, expect.any(String));
    swipe(screen.getByRole("button", { name: "‹ Contacts" }), 300, 100);
    await advance(0);
    expect(m.loadProfile).toHaveBeenLastCalledWith("traxo", { personId: "p1" }, expect.any(String));
    swipe(screen.getByRole("button", { name: "‹ Contacts" }), 300, 100);
    await advance(0);
    expect(m.loadProfile).toHaveBeenLastCalledWith("traxo", { personId: "p2" }, expect.any(String));
    // A quick swipe to the right goes to the dot before, sliding in from the left.
    swipe(screen.getByRole("button", { name: "‹ Contacts" }), 100, 300);
    await advance(0);
    expect(m.loadProfile).toHaveBeenLastCalledWith("traxo", { personId: "p1" }, expect.any(String));
    expect(document.querySelector(".motion-safe\\:animate-ms-in-left")).not.toBeNull();
    // A swipe down from the top of the contact goes back to the view.
    const back = screen.getByRole("button", { name: "‹ Contacts" });
    fireEvent.touchStart(back, { touches: [{ clientX: 200, clientY: 200 }] });
    fireEvent.touchEnd(back, { changedTouches: [{ clientX: 205, clientY: 330 }] });
    await advance(0);
    expect(screen.getByRole("region", { name: "Monsoon view" })).toBeInTheDocument();
  });

  it("a swipe to the left on a contact opened from the list does nothing", async () => {
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getAllByRole("listitem")[0].querySelector("button") as HTMLElement);
    await advance(0);
    const calls = m.loadProfile.mock.calls.length;
    const back = screen.getByRole("button", { name: "‹ Contacts" });
    fireEvent.touchStart(back, { touches: [{ clientX: 300, clientY: 300 }] });
    fireEvent.touchEnd(back, { changedTouches: [{ clientX: 100, clientY: 305 }] });
    await advance(0);
    expect(m.loadProfile.mock.calls.length).toBe(calls);
  });

  it("a swipe to the right goes back to the list too, with no slide", async () => {
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getAllByRole("listitem")[0].querySelector("button") as HTMLElement);
    await advance(0);
    const back = screen.getByRole("button", { name: "‹ Contacts" });
    fireEvent.touchStart(back, { touches: [{ clientX: 30, clientY: 300 }] });
    fireEvent.touchEnd(back, { changedTouches: [{ clientX: 230, clientY: 310 }] });
    await advance(0);
    expect(screen.getAllByRole("listitem").length).toBeGreaterThan(0);
  });

  it("the Type chip keeps one prospect type's contacts; the Group chip is not shown on the Monsoon view", async () => {
    const TWO = { ...ESTATE, roles: [...ESTATE.roles, { key: "introducer", label: "Introducer" }] };
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [SELF], total: 1, groupFilter: ["relationship"] } } as never);
    render(<Harness estate={TWO} />);
    await advance(0);
    expect(screen.getByRole("combobox", { name: "Group" })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Type" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Monsoon view" }));
    await advance(0);
    expect(screen.queryByRole("combobox", { name: "Group" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), { target: { value: "introducer" } });
    await advance(0);
    expect(m.loadBoard).toHaveBeenLastCalledWith("traxo", "default", "introducer", undefined);
    expect(screen.getAllByText("Introducer")).toHaveLength(2); // the chip and its option
  });

  it("typing a search shows the list of matches, and the stage's '+ more' shows that stage as a list", async () => {
    render(<Harness />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Monsoon view" }));
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "Lead, 160 contacts" }));
    fireEvent.click(screen.getByRole("button", { name: "+ 10 more" }));
    await advance(250);
    expect(m.searchContacts).toHaveBeenLastCalledWith("traxo", "", expect.objectContaining({ stage: "lead" }));
    expect(screen.queryByRole("button", { name: "Met, 1 contact" })).toBeNull();
    expect(screen.getByRole("button", { name: "Monsoon view" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("ContactsPanel: the full-screen contact", () => {
  const profileOf = (c: typeof SELF, timeline: unknown[] = []) =>
    ({ status: 200, body: { profile: { ...c, phone: null, linkedin: null, country: null, website: "acme.com", notes: null, timelineOf: null, timeline, timelineTotal: timeline.length, people: [], stages: [] } } }) as never;
  const ANN = { ...SELF, personId: "p4", name: "Ann Lee", member: { ...SELF.member, memberId: "m4" } };
  const ROWS = [SELF, ANN, LOOSE];
  const CALL = { at: "2026-12-01", kind: "call", by: null, summary: "Spoke about the fund" };
  const onOpenAsk = vi.fn();
  const onClosed = vi.fn();

  function Full() {
    const [state, setState] = useState<ContactsState>(EMPTY_CONTACTS);
    return (
      <main>
        <ContactsPanel estate={ESTATE} state={state} onChange={setState} onUnauthorized={() => {}} fullBleed onOpenAsk={onOpenAsk} onClosed={onClosed} />
      </main>
    );
  }
  const swipe = (el: Element, from: number, to: number) => {
    fireEvent.touchStart(el, { touches: [{ clientX: from, clientY: 300 }] });
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: to, clientY: 305 }] });
  };
  // Only the page in view shows: the others carry Tailwind's `hidden` (jsdom loads no stylesheet).
  const shown = (el: Element) => el.closest(".hidden") === null;
  async function openJane() {
    render(<Full />);
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /Jane Tan/ }));
    await advance(0);
  }

  beforeEach(() => {
    onOpenAsk.mockClear();
    onClosed.mockClear();
    m.searchContacts.mockResolvedValue(hits(...ROWS));
    m.loadProfile.mockImplementation((async (_e: string, t: { personId?: string }) =>
      profileOf((ROWS.find((r) => r.personId === t.personId) ?? SELF) as typeof SELF, t.personId === "p1" ? [CALL] : [])) as never);
  });

  it("opens on the cover: who it is, no next step, the last thing that happened, and where it stands in the list", async () => {
    await openJane();
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Now" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("No next step")).toBeVisible();
    expect(screen.getByText("Last · 1 Dec 2026")).toBeVisible();
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-run] > span")).toHaveLength(3);
    // The old back button and step arrows are gone; the cross and Ask stand in the top row.
    expect(screen.queryByRole("button", { name: "‹ Contacts" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next contact" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ask Monsoon" }));
    expect(onOpenAsk).toHaveBeenCalledTimes(1);
  });

  it("History and Details are one tap away, and the cover's last line opens History", async () => {
    await openJane();
    const timeline = screen.getByText("Timeline");
    const name = screen.getByText("Jane Tan", { selector: "h2" });
    const website = screen.getByText("acme.com");
    expect([shown(name), shown(timeline), shown(website)]).toEqual([true, false, false]);
    fireEvent.click(screen.getByText("Last · 1 Dec 2026"));
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");
    expect([shown(name), shown(timeline), shown(website)]).toEqual([false, true, false]);
    fireEvent.click(screen.getByRole("tab", { name: "Details" }));
    expect([shown(name), shown(timeline), shown(website)]).toEqual([false, false, true]);
  });

  it("To do and Move stand beside Add note: one opens a new to-do, the other the stage chooser", async () => {
    await openJane();
    const stage = screen.getByRole("button", { name: /^Stage: / });
    expect(stage).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(stage).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "To do" }));
    await advance(0);
    expect(screen.getByLabelText("What")).toBeInTheDocument();
  });

  it("a swipe anywhere on the page steps through the list; before the first contact it goes back", async () => {
    await openJane();
    const page = document.querySelector("main")!;
    swipe(page, 300, 100);
    await advance(0);
    expect(screen.getByRole("heading", { name: "Ann Lee" })).toBeInTheDocument();
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    swipe(page, 100, 300);
    await advance(0);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(onClosed).not.toHaveBeenCalled();
    swipe(page, 100, 300);
    await advance(0);
    expect(screen.queryByRole("heading", { name: "Jane Tan" })).toBeNull();
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it("the cross closes the contact", async () => {
    await openJane();
    fireEvent.click(screen.getByRole("button", { name: "Close contact" }));
    await advance(0);
    expect(screen.queryByRole("heading", { name: "Jane Tan" })).toBeNull();
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});
