// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import ProfileView, { phoneSegments } from "./ProfileView";
import * as api from "./api";
import { keepPages } from "./pageStore";

vi.mock("./api", () => ({ proposeChange: vi.fn(), actOnCrm: vi.fn(), dismissMoveUp: vi.fn(), searchContacts: vi.fn(), loadProfile: vi.fn(), loadTodos: vi.fn(), todoAction: vi.fn() }));
const m = vi.mocked(api);

const ESTATE = {
  key: "traxo",
  label: "Traxo",
  defaultRole: "lp_prospect",
  available: true,
  todos: true,
  roles: [{ key: "lp_prospect", label: "LP prospect" }],
};

const BASE = {
  kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
  email: "jane@acme.com", phone: "+65 9123 4567", linkedin: "linkedin.com/in/jane", country: "Singapore",
  website: "acme.com", notes: "Own notes here", member: null, memberOf: null, timelineOf: null,
  timeline: [], timelineTotal: 0, people: [],
};
const MEMBER = {
  memberId: "m1", memberKind: "person", role: "lp_prospect", stage: "in_talks", owner: "VF", priority: null,
  nextAction: "Send deck", nextActionDate: "2026-11-20", due: "later", notes: "Member notes here",
};

// Timestamps at local noon, and the expected text built from local-date getters, so the test does
// not depend on the machine's timezone.
const NOON_13 = new Date(2026, 10, 13, 12).toISOString();
const NOON_1 = new Date(2026, 10, 1, 12).toISOString();
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function localLabel(iso: string) {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTH[d.getMonth()]} ${d.getFullYear()}`;
}

function profile(over: Record<string, unknown> = {}) {
  return { status: 200, body: { profile: { ...BASE, ...over } } } as never;
}

type Props = Partial<React.ComponentProps<typeof ProfileView>>;
function view(props: Props = {}) {
  const handlers = { onBack: vi.fn(), onOpen: vi.fn(), onUnauthorized: vi.fn() };
  render(<ProfileView estate={ESTATE} target={{ personId: "p1" }} {...handlers} {...props} />);
  return handlers;
}
async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [] } } as never);
});
afterEach(cleanup);

describe("ProfileView", () => {
  it("the back link reads Contacts, or the label it is given", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view();
    await flush();
    expect(screen.getByRole("button", { name: "‹ Contacts" })).toBeInTheDocument();
    cleanup();
    const handlers = view({ backLabel: "‹ To do" });
    await flush();
    expect(screen.queryByRole("button", { name: "‹ Contacts" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "‹ To do" }));
    expect(handlers.onBack).toHaveBeenCalledTimes(1);
  });

  it("the type, stage and priority bubbles each open their chooser under the name, one at a time", async () => {
    m.loadProfile.mockResolvedValue(profile({ member: MEMBER, memberOf: "self" }));
    const roles = [{ key: "lp_prospect", label: "LP prospect" }, { key: "introducer", label: "Introducer" }];
    view({
      estate: { ...ESTATE, roles },
      actions: (_profile, _reload, _busy, pick) => <div data-testid="acts">{`${String(pick.open)}${pick.slot ? " with slot" : ""}`}</div>,
    });
    await flush();
    const acts = screen.getByTestId("acts");
    expect(acts).toHaveTextContent("null with slot");
    const stage = screen.getByRole("button", { name: "Stage: In talks. Change stage" });
    fireEvent.click(stage);
    expect(acts).toHaveTextContent("stage");
    expect(stage).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "No priority. Change priority" }));
    expect(acts).toHaveTextContent("priority");
    expect(stage).toHaveAttribute("aria-expanded", "false");
    const type = screen.getByRole("button", { name: "Type: LP prospect. Change type" });
    fireEvent.click(type);
    expect(acts).toHaveTextContent("role");
    fireEvent.click(type);
    expect(acts).toHaveTextContent("null");
  });

  it("with to-dos on, the Next action row is gone and the contact's to-dos are shown instead", async () => {
    m.loadProfile.mockResolvedValue(profile({ member: MEMBER, memberOf: "self" }));
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [], done: [] } } as never);
    view({ actions: () => null });
    await flush();
    expect(screen.queryByRole("button", { name: /Next action/ })).toBeNull();
    expect(screen.queryByText("Next action")).toBeNull();
    expect(screen.queryByText("Next")).toBeNull();
    expect(screen.getByRole("heading", { name: "To do" })).toBeInTheDocument();
    expect(m.loadTodos).toHaveBeenCalledWith("traxo", { member: "m1" });
  });

  it("a person with no pipeline entry has no to-do section", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view({ actions: () => null });
    await flush();
    expect(screen.queryByRole("heading", { name: "To do" })).toBeNull();
    expect(m.loadTodos).not.toHaveBeenCalled();
  });

  it("without to-dos the next action is a plain line with nothing to tap, and only when there is one", async () => {
    const old = { ...ESTATE, todos: false };
    m.loadProfile.mockResolvedValue(profile({ member: MEMBER, memberOf: "self" }));
    view({ estate: old, actions: () => null });
    await flush();
    expect(screen.getByText("Send deck · due 20 Nov 2026")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Next action/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "To do" })).toBeNull();
    expect(m.loadTodos).not.toHaveBeenCalled();
    cleanup();

    m.loadProfile.mockResolvedValue(profile({ member: { ...MEMBER, nextAction: null, nextActionDate: null }, memberOf: "self" }));
    view({ estate: old, actions: () => null });
    await flush();
    expect(screen.queryByText("Next")).toBeNull();
    expect(screen.queryByText(/None set/)).toBeNull();
  });

  it("passes Prepare me from a profile to-do up", async () => {
    m.loadProfile.mockResolvedValue(profile({ member: MEMBER, memberOf: "self" }));
    const t = { id: "t1", title: "Send deck", dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated",
      contact: { memberId: "m1", memberKind: "person", name: "Jane Tan", company: "Acme", personId: "p1", orgId: "o1", aboutPersonId: null, aboutName: null, stage: "in_talks", stageLabel: "In talks", priority: null, lastAction: null } };
    m.loadTodos.mockResolvedValue({ status: 200, body: { ready: true, open: [t], done: [] } } as never);
    const onPrepare = vi.fn();
    view({ actions: () => null, onPrepare });
    await flush();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Send deck" }));
    fireEvent.click(screen.getByRole("button", { name: "Prepare me" }));
    expect(onPrepare).toHaveBeenCalledWith(t);
  });

  it("an estate with one contact type shows the type as plain text; the priority bubble names the priority", async () => {
    m.loadProfile.mockResolvedValue(profile({ member: { ...MEMBER, priority: "high" }, memberOf: "self" }));
    view({ estate: { ...ESTATE, roles: [{ key: "lp_prospect", label: "LP prospect" }] }, actions: () => null });
    await flush();
    expect(screen.queryByRole("button", { name: /Change type/ })).toBeNull();
    expect(screen.getByText("LP prospect")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "High priority. Change priority" })).toBeInTheDocument();
  });

  it("shows Loading first, then a person on the pipeline", async () => {
    m.loadProfile.mockResolvedValue(profile({ member: MEMBER, memberOf: "self" }));
    view({ estate: { ...ESTATE, todos: false } });
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await flush();
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(screen.getByText("LP prospect")).toBeInTheDocument();
    expect(screen.getByText("In talks")).toBeInTheDocument();
    expect(screen.getByText("Next")).toBeInTheDocument();
    expect(screen.getByText("Send deck · due 20 Nov 2026")).toBeInTheDocument();
    expect(screen.getByText("Member notes here")).toBeInTheDocument();
    expect(screen.getByText("Own notes here")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Timeline" })).toBeInTheDocument();
    expect(screen.getByText("No timeline yet.")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "People" })).toBeNull();
  });

  it("shows the stage's label from the profile's stages, else the key as words", async () => {
    m.loadProfile.mockResolvedValue(
      profile({ member: MEMBER, memberOf: "self", stages: [{ key: "in_talks", label: "Talking now", terminal: false }] }),
    );
    view();
    await flush();
    expect(screen.getByText("Talking now")).toBeInTheDocument();
    expect(screen.queryByText("In talks")).toBeNull();
    cleanup();
    m.loadProfile.mockResolvedValue(profile({ member: MEMBER, memberOf: "self", stages: [] }));
    view();
    await flush();
    expect(screen.getByText("In talks")).toBeInTheDocument();
  });

  it("falls back to the role key with spaces when the estate has no label", async () => {
    m.loadProfile.mockResolvedValue(profile({ member: { ...MEMBER, role: "fund_manager" }, memberOf: "self" }));
    view();
    await flush();
    expect(screen.getByText("fund manager")).toBeInTheDocument();
  });

  it("the company is tappable and opens the company", async () => {
    m.loadProfile.mockResolvedValue(profile());
    const h = view();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Acme Capital" }));
    expect(h.onOpen).toHaveBeenCalledWith({ orgId: "o1" });
  });

  it("a person under a company: filed under, company timeline heading, clipped line, author", async () => {
    m.loadProfile.mockResolvedValue(
      profile({
        member: { ...MEMBER, role: "lp_prospect", stage: "lead" },
        memberOf: "company",
        timelineOf: "Acme Capital",
        timeline: [
          { at: NOON_13, kind: "note", by: "VF", summary: "Called <b>Jane</b>" },
          { at: NOON_1, kind: "meeting", by: null, summary: "Added from a photo of a badge" },
          { at: NOON_1, kind: "system", by: null, summary: "Moved" },
        ],
        timelineTotal: 75,
      }),
    );
    view();
    await flush();
    expect(screen.getByText("filed under Acme Capital")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Timeline of Acme Capital" })).toBeInTheDocument();
    expect(screen.getByText(`${localLabel(NOON_13)} · note · Called <b>Jane</b>`)).toBeInTheDocument();
    // Being added from an image is not a meeting.
    expect(screen.getByText(`${localLabel(NOON_1)} · photo capture · Added from a photo of a badge`)).toBeInTheDocument();
    expect(document.querySelector("b")).toBeNull();
    expect(screen.getByText("by VF")).toBeInTheDocument();
    expect(screen.getByText(`${localLabel(NOON_1)} · system · Moved`)).toBeInTheDocument();
    expect(screen.getAllByText(/^by /)).toHaveLength(1);
    expect(screen.getByText("Showing 3 of 75")).toBeInTheDocument();
  });

  it("a person not on the pipeline", async () => {
    m.loadProfile.mockResolvedValue(profile({ email: null, phone: null, linkedin: null, country: null, website: null, notes: null }));
    view();
    await flush();
    expect(screen.getByText("Not on the pipeline")).toBeInTheDocument();
    // Fields with no value are left out, not shown as "(none)".
    expect(screen.queryByText("(none)")).toBeNull();
    for (const label of ["Email", "Phone", "LinkedIn", "Country", "Website"]) expect(screen.queryByText(label)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull();
    expect(screen.queryByText(/^Next/)).toBeNull();
  });

  it("a company shows its people, and tapping one opens that person", async () => {
    m.loadProfile.mockResolvedValue(
      profile({
        kind: "company", personId: null, name: "Acme Capital", title: null, company: null,
        people: [{ personId: "p9", name: "Raj Rao", title: "CIO", email: null, phone: null }],
      }),
    );
    const h = view({ target: { orgId: "o1" } });
    await flush();
    expect(screen.getByRole("heading", { name: "People" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Raj Rao/ }));
    expect(h.onOpen).toHaveBeenCalledWith({ personId: "p9" });
  });

  it("builds mailto, tel and web links safely", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view();
    await flush();
    expect(screen.getByRole("link", { name: "jane@acme.com" })).toHaveAttribute("href", "mailto:jane@acme.com");
    const tel = screen.getByRole("link", { name: "+65 9123 4567" });
    expect(tel).toHaveAttribute("href", "tel:+6591234567");
    const li = screen.getByRole("link", { name: "linkedin.com/in/jane" });
    expect(li).toHaveAttribute("href", "https://linkedin.com/in/jane");
    expect(li).toHaveAttribute("target", "_blank");
    expect(li).toHaveAttribute("rel", "noreferrer noopener");
    expect(screen.getByRole("link", { name: "acme.com" })).toHaveAttribute("href", "https://acme.com/");
  });

  it("does not link an email that could carry extra recipients or a body", async () => {
    m.loadProfile.mockResolvedValue(profile({ email: "a@b.com?bcc=x@evil.com&body=hi" }));
    view();
    await flush();
    expect(screen.getByText("a@b.com?bcc=x@evil.com&body=hi")).toBeInTheDocument();
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
  });

  it.each(['a"b@c.com', "a<b>@c.com", "a b@c.com", "a@b@c.com", "a@b.com,c@d.com"])("does not link the email %s", async (email) => {
    m.loadProfile.mockResolvedValue(profile({ email }));
    view();
    await flush();
    expect(screen.getByText(email)).toBeInTheDocument();
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
  });

  it.each([
    ["+65 6123 4567", ["tel:+6561234567"]],
    ["212-675-1600", ["tel:2126751600"]],
    ["+1 212-970-5762 (office); +1 973-558-0598 (mobile)", ["tel:+12129705762", "tel:+19735580598"]],
    ["Office 212-675-1600, mobile 646-404-4166", ["tel:2126751600", "tel:6464044166"]],
    ["212-675-1600, 646-404-4166", ["tel:2126751600", "tel:6464044166"]],
    ["212-675-1600 or 646-404-4166", ["tel:2126751600", "tel:6464044166"]],
    ["212-675-1600 x123", ["tel:2126751600"]],
    ["212-675-1600 ext. 1234567", ["tel:2126751600"]],
    ["(212) 675-1600", ["tel:2126751600"]],
    ["+44 (0)20 7946 0958", ["tel:+442079460958"]],
    ["+44(0)20 7946 0958", ["tel:+442079460958"]],
    ["+65 (0) 6123 4567", ["tel:+6561234567"]],
    ["(0)20 7946 0958", ["tel:02079460958"]],
    ["212-675-1600 646-404-4166", ["tel:2126751600", "tel:6464044166"]],
    ["+1 212 970 5762 646 404 4166", ["tel:+12129705762", "tel:6464044166"]],
    ["(212) 675-1600 (646) 404-4166", ["tel:2126751600", "tel:6464044166"]],
    ["+65 6123 4567 +65 6123 4568", ["tel:+6561234567", "tel:+6561234568"]],
    ["212 675 1600", ["tel:2126751600"]],
    ["212-675-1600 - 123", ["tel:2126751600"]],
    ["+852 - 2345 - 6789", ["tel:+85223456789"]],
    ["+1 212 - 970 - 5762", ["tel:+12129705762"]],
    ["+44 20 7946 - 0958", ["tel:+442079460958"]],
    ["+91 22 5550 - 1212", ["tel:+912255501212"]],
    ["(+44) (0)20 7946 0958", ["tel:+442079460958"]],
    ["+65 6123 4567 - 12345", ["tel:+6561234567"]],
    ["212-675-1600 - 12 and 646-404-4166", ["tel:2126751600", "tel:6464044166"]],
    ["call 212-675-1600 - 123, 646-404-4166", ["tel:2126751600", "tel:6464044166"]],
    ["123?x&y", []],
    ["call the front desk", []],
    ["12345678901234567890", []],
  ])("phone %j links exactly %j and shows the stored text", async (phone, hrefs) => {
    m.loadProfile.mockResolvedValue(profile({ phone }));
    view();
    await flush();
    const dd = screen.getByText("Phone").parentElement!.querySelector("dd")!;
    const links = Array.from(dd.querySelectorAll('a[href^="tel:"]'));
    expect(links.map((a) => a.getAttribute("href"))).toEqual(hrefs);
    expect(dd.textContent).toBe(phone);
    // The Call quick action dials the first of them, and is absent when nothing can be dialled.
    const call = screen.queryByRole("link", { name: "Call" });
    if (hrefs.length > 0) expect(call).toHaveAttribute("href", hrefs[0]);
    else expect(call).toBeNull();
    // Nothing else on the page dials: the Call action plus the details row are all there is.
    expect(document.querySelectorAll('a[href^="tel:"]')).toHaveLength(hrefs.length > 0 ? hrefs.length + 1 : 0);
  });

  it("drops a (0) after the country code from the dialled number, keeping the visible text", async () => {
    m.loadProfile.mockResolvedValue(profile({ phone: "+44 (0)20 7946 0958" }));
    view();
    await flush();
    const dd = screen.getByText("Phone").parentElement!.querySelector("dd")!;
    const link = dd.querySelector('a[href^="tel:"]')!;
    expect(screen.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:+442079460958");
    expect(link.getAttribute("href")).toBe("tel:+442079460958");
    expect(link.textContent).toBe("+44 (0)20 7946 0958");
    expect(screen.getByText("Phone").parentElement!.querySelector("dd")!.textContent).toBe("+44 (0)20 7946 0958");
  });

  it("locks Back, the company link and the People rows while an action is in flight, and unlocks after", async () => {
    m.loadProfile.mockResolvedValue(
      profile({ kind: "company", personId: null, people: [{ personId: "p9", name: "Raj Rao", title: "CIO", email: null, phone: null }] }),
    );
    let setBusy: (b: boolean) => void = () => {};
    const h = view({
      actions: (_p, _r, s) => {
        setBusy = s;
        return null;
      },
    });
    await flush();
    const back = screen.getByRole("button", { name: "‹ Contacts" });
    const row = screen.getByRole("button", { name: /Raj Rao/ });
    expect(back).toBeEnabled();
    expect(row).toBeEnabled();
    await act(async () => setBusy(true));
    expect(back).toBeDisabled();
    expect(row).toBeDisabled();
    fireEvent.click(back);
    fireEvent.click(row);
    expect(h.onBack).not.toHaveBeenCalled();
    expect(h.onOpen).not.toHaveBeenCalled();
    await act(async () => setBusy(false));
    expect(back).toBeEnabled();
    expect(row).toBeEnabled();
  });

  it("locks the company link of a person while an action is in flight", async () => {
    m.loadProfile.mockResolvedValue(profile());
    let setBusy: (b: boolean) => void = () => {};
    const h = view({
      actions: (_p, _r, s) => {
        setBusy = s;
        return null;
      },
    });
    await flush();
    await act(async () => setBusy(true));
    expect(screen.getByRole("button", { name: "Acme Capital" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Acme Capital" }));
    expect(h.onOpen).not.toHaveBeenCalled();
  });

  it("ignores a response that arrives after the view closed", async () => {
    let resolveProfile!: (v: never) => void;
    m.loadProfile.mockImplementationOnce(() => new Promise((r) => (resolveProfile = r as never)));
    const h = view();
    cleanup();
    await act(async () => resolveProfile({ status: 401, body: { error: "unauthorized" } } as never));
    expect(h.onUnauthorized).not.toHaveBeenCalled();
  });

  it("keeps an extension as text after the link", async () => {
    m.loadProfile.mockResolvedValue(profile({ phone: "212-675-1600 x123" }));
    view();
    await flush();
    expect(screen.getByRole("link", { name: "212-675-1600" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "212-675-1600" }).nextSibling?.textContent).toBe(" x123");
  });

  it("keeps the profile and offers Retry when a reload fails", async () => {
    m.loadProfile.mockResolvedValueOnce(profile()).mockRejectedValueOnce(new Error("net")).mockResolvedValueOnce(profile());
    let reload: () => void = () => {};
    view({
      actions: (_p, r) => {
        reload = r;
        return null;
      },
    });
    await flush();
    await act(async () => reload());
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
    expect(screen.getByText("Could not refresh. Check signal.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(screen.queryByText("Could not refresh. Check signal.")).toBeNull();
    expect(m.loadProfile).toHaveBeenCalledTimes(3);
  });

  it("does not link a javascript: LinkedIn value or other non-http schemes", async () => {
    m.loadProfile.mockResolvedValue(profile({ linkedin: "javascript:alert(1)", website: "ftp://files.example.com" }));
    view();
    await flush();
    expect(screen.getByText("javascript:alert(1)")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "javascript:alert(1)" })).toBeNull();
    expect(screen.getByText("ftp://files.example.com")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "ftp://files.example.com" })).toBeNull();
  });

  it("renders the actions slot before the timeline, which comes before the details, which come before the notes", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view({ actions: (p) => <div data-testid="slot">{p.name}</div> });
    await flush();
    const slot = screen.getByTestId("slot");
    expect(slot).toHaveTextContent("Jane Tan");
    const timeline = screen.getByRole("heading", { name: "Timeline" });
    const details = screen.getByText("Country");
    const notes = screen.getByRole("heading", { name: "Notes" });
    expect(slot.compareDocumentPosition(timeline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(timeline.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(details.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("not found shows the message and a working back control", async () => {
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "Not found" } } as never);
    const h = view();
    await flush();
    expect(screen.getByText("That contact is no longer on file.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "‹ Contacts" }));
    expect(h.onBack).toHaveBeenCalled();
  });

  it("failure shows Retry, which loads again", async () => {
    m.loadProfile.mockRejectedValueOnce(new Error("net")).mockResolvedValueOnce(profile());
    view();
    await flush();
    expect(screen.getByText("Could not load this contact. Check signal.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
  });

  it("calls onUnauthorized on a 401", async () => {
    m.loadProfile.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    const h = view();
    await flush();
    expect(h.onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("passes a reload to the actions slot that fetches again", async () => {
    m.loadProfile.mockResolvedValue(profile());
    let reload: () => void = () => {};
    view({
      actions: (_p, r) => {
        reload = r;
        return null;
      },
    });
    await flush();
    await act(async () => reload());
    expect(m.loadProfile).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("heading", { name: "Jane Tan" })).toBeInTheDocument();
  });
});

describe("ProfileView: quick actions", () => {
  const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it("shows Call, Email and LinkedIn for a contact that has all three, LinkedIn in a new tab", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view();
    await flush();
    expect(screen.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:+6591234567");
    expect(screen.getByRole("link", { name: "Email" })).toHaveAttribute("href", "mailto:jane@acme.com");
    const li = screen.getByRole("link", { name: "LinkedIn" });
    expect(li).toHaveAttribute("href", "https://linkedin.com/in/jane");
    expect(li).toHaveAttribute("target", "_blank");
    expect(li).toHaveAttribute("rel", "noreferrer noopener");
    expect(screen.getByRole("link", { name: "Call" })).not.toHaveAttribute("target");
    expect(screen.getByRole("link", { name: "Email" })).not.toHaveAttribute("target");
  });

  it.each([
    ["phone", { phone: null }, "Call"],
    ["email", { email: null }, "Email"],
    ["LinkedIn", { linkedin: null }, "LinkedIn"],
  ])("without a %s there is no %s button but the others stay", async (_f, over, gone) => {
    m.loadProfile.mockResolvedValue(profile(over));
    view();
    await flush();
    for (const name of ["Call", "Email", "LinkedIn"]) {
      if (name === gone) expect(screen.queryByRole("link", { name })).toBeNull();
      else expect(screen.getByRole("link", { name })).toBeInTheDocument();
    }
  });

  it("a value that cannot be used gives no button: undialable phone, unsafe email, non-web LinkedIn", async () => {
    m.loadProfile.mockResolvedValue(profile({ phone: "call the front desk", email: "a@b.com?bcc=x@evil.com", linkedin: "javascript:alert(1)" }));
    view();
    await flush();
    expect(screen.queryByRole("link", { name: "Call" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Email" })).toBeNull();
    expect(screen.queryByRole("link", { name: "LinkedIn" })).toBeNull();
  });

  it("with none of the three there is no row of buttons at all", async () => {
    m.loadProfile.mockResolvedValue(profile({ phone: null, email: null, linkedin: null }));
    view();
    await flush();
    for (const name of ["Call", "Email", "LinkedIn"]) expect(screen.queryByRole("link", { name })).toBeNull();
  });

  it("the buttons sit under the name and chips and above the timeline", async () => {
    m.loadProfile.mockResolvedValue(profile({ member: MEMBER, memberOf: "self" }));
    view({ actions: () => <div data-testid="slot" /> });
    await flush();
    const name = screen.getByRole("heading", { name: "Jane Tan" });
    const call = screen.getByRole("link", { name: "Call" });
    expect(follows(name, call)).toBe(true);
    expect(follows(call, screen.getByTestId("slot"))).toBe(true);
    expect(follows(call, screen.getByRole("heading", { name: "Timeline" }))).toBe(true);
  });
});

describe("ProfileView: details card", () => {
  it("shows only the fields the contact has", async () => {
    m.loadProfile.mockResolvedValue(profile({ phone: null, linkedin: null, website: null }));
    view();
    await flush();
    expect(screen.getByText("Email", { selector: "dt" })).toBeInTheDocument();
    expect(screen.getByText("Country")).toBeInTheDocument();
    expect(screen.queryByText("Phone")).toBeNull();
    expect(screen.queryByText("LinkedIn", { selector: "dt" })).toBeNull();
    expect(screen.queryByText("Website")).toBeNull();
    expect(screen.queryByText("(none)")).toBeNull();
  });

  it("has no details card at all when email, phone, LinkedIn, country and website are all empty", async () => {
    m.loadProfile.mockResolvedValue(profile({ email: null, phone: null, linkedin: null, country: null, website: null }));
    view();
    await flush();
    expect(document.querySelector("dl")).toBeNull();
  });

  it("an empty-string field counts as empty", async () => {
    m.loadProfile.mockResolvedValue(profile({ email: "", phone: "", linkedin: "", country: "", website: "" }));
    view();
    await flush();
    expect(document.querySelector("dl")).toBeNull();
  });

  it("keeps the card for the legacy Next line alone, when to-dos are off", async () => {
    m.loadProfile.mockResolvedValue(profile({ email: null, phone: null, linkedin: null, country: null, website: null, member: MEMBER, memberOf: "self" }));
    view({ estate: { ...ESTATE, todos: false } });
    await flush();
    expect(document.querySelector("dl")).not.toBeNull();
    expect(screen.getByText("Next")).toBeInTheDocument();
    expect(screen.getByText("Send deck · due 20 Nov 2026")).toBeInTheDocument();
  });

  it("with to-dos on and no fields there is no card, even for a member with a next action", async () => {
    m.loadProfile.mockResolvedValue(profile({ email: null, phone: null, linkedin: null, country: null, website: null, member: MEMBER, memberOf: "self" }));
    view();
    await flush();
    expect(document.querySelector("dl")).toBeNull();
  });
});

describe("ProfileView: order of the page", () => {
  it("back, header, quick actions, move-up, to-dos, actions slot, timeline, details, notes, people", async () => {
    const MOVE = { memberId: "m1", name: "Jane Tan", company: null, group: "intel", reason: "two_way_email", emails: 3, lastAt: new Date(2026, 10, 13, 12).toISOString() };
    m.loadProfile.mockResolvedValue(
      profile({
        kind: "company", personId: null, member: MEMBER, memberOf: "self", group: "intel", moveUp: MOVE,
        timeline: [{ at: NOON_13, kind: "note", by: null, summary: "Spoke" }], timelineTotal: 1,
        people: [{ personId: "p9", name: "Raj Rao", title: "CIO", email: null, phone: null }],
      }),
    );
    view({ actions: () => <div data-testid="slot" /> });
    await flush();
    await flush();
    const el = (e: Element | null) => e!;
    const marks = [
      screen.getByRole("button", { name: "‹ Contacts" }),
      screen.getByRole("heading", { name: "Jane Tan" }),
      screen.getByRole("link", { name: "Call" }),
      screen.getByText(/Engaging with you/),
      screen.getByRole("heading", { name: "To do" }),
      screen.getByTestId("slot"),
      screen.getByRole("heading", { name: "Timeline" }),
      screen.getByText("Country"),
      screen.getByRole("heading", { name: "Notes" }),
      screen.getByRole("heading", { name: "People" }),
    ].map(el);
    for (let i = 0; i < marks.length - 1; i++) {
      expect(marks[i].compareDocumentPosition(marks[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING, `mark ${i} before mark ${i + 1}`).toBeTruthy();
    }
  });
});

describe("ProfileView: timeline", () => {
  const entries = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ at: new Date(2026, 10, 20 - i, 12).toISOString(), kind: "note", by: null, summary: `Entry ${i + 1}` }));
  const shown = () => screen.queryAllByText(/ · note · Entry \d+$/).length;

  it("shows the newest 3, and Show all N reveals every loaded entry", async () => {
    m.loadProfile.mockResolvedValue(profile({ timeline: entries(7), timelineTotal: 7 }));
    view();
    await flush();
    expect(shown()).toBe(3);
    expect(screen.getByText(/Entry 1$/)).toBeInTheDocument();
    expect(screen.getByText(/Entry 3$/)).toBeInTheDocument();
    expect(screen.queryByText(/Entry 4$/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 7" }));
    expect(shown()).toBe(7);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("with 3 or fewer entries there is no Show all", async () => {
    m.loadProfile.mockResolvedValue(profile({ timeline: entries(3), timelineTotal: 3 }));
    view();
    await flush();
    expect(shown()).toBe(3);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
    expect(screen.queryByText(/^Showing/)).toBeNull();
  });

  it("N in Show all is the number loaded, not the total; the Showing line waits until all loaded are shown", async () => {
    m.loadProfile.mockResolvedValue(profile({ timeline: entries(5), timelineTotal: 75 }));
    view();
    await flush();
    expect(screen.getByRole("button", { name: "Show all 5" })).toBeInTheDocument();
    expect(screen.queryByText(/^Showing/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    expect(shown()).toBe(5);
    expect(screen.getByText("Showing 5 of 75")).toBeInTheDocument();
  });

  it("with 3 loaded and more on the server the Showing line is there at once", async () => {
    m.loadProfile.mockResolvedValue(profile({ timeline: entries(3), timelineTotal: 20 }));
    view();
    await flush();
    expect(screen.getByText("Showing 3 of 20")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("no Showing line when everything is loaded", async () => {
    m.loadProfile.mockResolvedValue(profile({ timeline: entries(5), timelineTotal: 5 }));
    view();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    expect(screen.queryByText(/^Showing/)).toBeNull();
  });
});

describe("ProfileView: notes", () => {
  it("a short note has no More button and no clamp", async () => {
    m.loadProfile.mockResolvedValue(profile({ notes: "Short note" }));
    view();
    await flush();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.getByText("Short note")).not.toHaveClass("line-clamp-4");
  });

  it("a note of exactly 280 characters and 4 lines is not clamped", async () => {
    const edge = "a".repeat(280);
    const four = "a\nb\nc\nd";
    m.loadProfile.mockResolvedValue(profile({ notes: edge, member: { ...MEMBER, notes: four }, memberOf: "self" }));
    view();
    await flush();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });

  it.each([
    ["more than 280 characters", "x".repeat(281)],
    ["more than 4 lines", "1\n2\n3\n4\n5"],
  ])("a note with %s is clamped with More, which toggles to Less and back", async (_n, text) => {
    m.loadProfile.mockResolvedValue(profile({ notes: text }));
    view();
    await flush();
    const note = screen.getByText((_c, el) => el?.tagName === "P" && el.textContent === text);
    expect(note).toHaveClass("line-clamp-4");
    const more = screen.getByRole("button", { name: "More" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(more);
    expect(note).not.toHaveClass("line-clamp-4");
    const less = screen.getByRole("button", { name: "Less" });
    expect(less).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    fireEvent.click(less);
    expect(note).toHaveClass("line-clamp-4");
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-expanded", "false");
  });

  it("each note expands on its own", async () => {
    const long = "y".repeat(300);
    m.loadProfile.mockResolvedValue(profile({ notes: long, member: { ...MEMBER, notes: long + "!" }, memberOf: "self" }));
    view();
    await flush();
    const mores = screen.getAllByRole("button", { name: "More" });
    expect(mores).toHaveLength(2);
    fireEvent.click(mores[0]);
    expect(screen.getAllByRole("button", { name: "More" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Less" })).toHaveLength(1);
  });
});

describe("ProfileView: stepping between contacts", () => {
  it("shows no arrows without step", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view();
    await flush();
    expect(screen.queryByRole("button", { name: "Previous contact" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next contact" })).toBeNull();
  });

  it("calls the given functions", async () => {
    m.loadProfile.mockResolvedValue(profile());
    const prev = vi.fn();
    const next = vi.fn();
    view({ step: { prev, next } });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Next contact" }));
    expect(next).toHaveBeenCalledTimes(1);
    expect(prev).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Previous contact" }));
    expect(prev).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("disables an arrow whose function is missing", async () => {
    m.loadProfile.mockResolvedValue(profile());
    const next = vi.fn();
    view({ step: { next } });
    await flush();
    expect(screen.getByRole("button", { name: "Previous contact" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next contact" })).toBeEnabled();
    cleanup();
    const prev = vi.fn();
    view({ step: { prev } });
    await flush();
    expect(screen.getByRole("button", { name: "Previous contact" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next contact" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next contact" }));
    expect(prev).not.toHaveBeenCalled();
  });

  it("disables both arrows while an action is in flight", async () => {
    m.loadProfile.mockResolvedValue(profile());
    let setBusy: (b: boolean) => void = () => {};
    const prev = vi.fn();
    const next = vi.fn();
    view({ step: { prev, next }, actions: (_p, _r, s) => ((setBusy = s), null) });
    await flush();
    await act(async () => setBusy(true));
    expect(screen.getByRole("button", { name: "Previous contact" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next contact" })).toBeDisabled();
    await act(async () => setBusy(false));
    expect(screen.getByRole("button", { name: "Previous contact" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next contact" })).toBeEnabled();
  });
});

describe("phoneSegments", () => {
  it("only ever links an optional + and 7 to 15 digits, keeps the stored text whole, and stays fast", () => {
    // A small seeded generator: the same inputs every run.
    let seed = 12345;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const alphabet = ["0", "1", "2", "7", "9", "9", " ", " ", " ", "-", "(", ")", ".", "+", "x", "a", ",", "\t", " - "];
    for (let n = 0; n < 3000; n++) {
      let value = "";
      const len = 1 + Math.floor(next() * 40);
      for (let i = 0; i < len; i++) value += alphabet[Math.floor(next() * alphabet.length)];
      const segments = phoneSegments(value);
      expect(segments.map((s) => s.text).join("")).toBe(value);
      for (const s of segments) if (s.href !== null) expect(s.href).toMatch(/^tel:\+?\d{7,15}$/);
    }
    const hostile = ["1 ".repeat(50_000), "1-".repeat(50_000) + "x", " ".repeat(50_000) + "1", "(0)".repeat(20_000), "1 - ".repeat(20_000)];
    const started = Date.now();
    for (const value of hostile) expect(phoneSegments(value).map((s) => s.text).join("")).toBe(value);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("ProfileView group", () => {
  const owned = { member: MEMBER, memberOf: "self" };
  const MOVE = { memberId: "m1", name: "Jane Tan", company: null, group: "intel", reason: "two_way_email", emails: 3, lastAt: new Date(2026, 10, 13, 12).toISOString() };

  it("chip only for intel and audience", async () => {
    for (const [group, shown] of [["intel", "Intel"], ["audience", "Audience"]] as const) {
      m.loadProfile.mockResolvedValue(profile({ ...owned, group, moveUp: null }));
      view({ actions: () => null });
      await flush();
      expect(screen.getByRole("button", { name: `Group: ${shown}. Change group` })).toHaveTextContent(shown);
      cleanup();
    }
    for (const group of ["relationship", null]) {
      m.loadProfile.mockResolvedValue(profile({ ...owned, group, moveUp: null }));
      view({ actions: () => null });
      await flush();
      expect(screen.queryByText("Relationship")).toBeNull();
      expect(screen.queryByText("Intel")).toBeNull();
      expect(screen.queryByText("Audience")).toBeNull();
      cleanup();
    }
  });

  it("the group chip opens the group chooser", async () => {
    m.loadProfile.mockResolvedValue(profile({ ...owned, group: "intel", moveUp: null }));
    view({ actions: (_p, _r, _b, pick) => <div data-testid="acts">{String(pick.open)}</div> });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Group: Intel. Change group" }));
    expect(screen.getByTestId("acts")).toHaveTextContent("group");
  });

  it("no group controls on a v2 CRM", async () => {
    m.loadProfile.mockResolvedValue(profile({ ...owned, group: null, moveUp: null }));
    view({ actions: () => null });
    await flush();
    expect(screen.queryByRole("button", { name: /Change group/ })).toBeNull();
    expect(screen.queryByText(/Engaging with you/)).toBeNull();
  });

  it("move-up line with buttons", async () => {
    m.loadProfile.mockResolvedValue(profile({ ...owned, group: "intel", moveUp: MOVE }));
    m.proposeChange.mockResolvedValue({ status: 200, body: { ok: true, signed: { proposal: { kind: "set_group" }, signature: "sig" } } } as never);
    m.actOnCrm.mockResolvedValue({ status: 200, body: { message: "Done." } } as never);
    m.dismissMoveUp.mockResolvedValue({ status: 200, body: { status: "ok" } } as never);
    view({ actions: () => null });
    await flush();
    expect(screen.getByText(/^Engaging with you: 3 emails, last .*\. Move to relationships\?$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Make relationship" }));
    await flush();
    expect(m.proposeChange).toHaveBeenCalledWith({ estate: "traxo", kind: "set_group", target: { memberId: "m1" }, group: "relationship" });
    expect(m.actOnCrm).toHaveBeenCalledWith({ estate: "traxo", proposal: { kind: "set_group" }, signature: "sig" });
    expect(m.loadProfile).toHaveBeenCalledTimes(2);

    cleanup();
    m.loadProfile.mockResolvedValue(profile({ ...owned, group: "intel", moveUp: MOVE }));
    view({ actions: () => null });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await flush();
    expect(m.dismissMoveUp).toHaveBeenCalledWith("traxo", "m1");
    expect(screen.queryByText(/Engaging with you/)).toBeNull();
  });
});

describe("ProfileView: opening on the page kept from last time", () => {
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
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const KEY = "monsoon.kept.profiles.v1";

  it("shows the kept page before the server has answered, then the fresh one", async () => {
    localStorage.setItem(KEY, JSON.stringify([{ id: "traxo||p1|", profile: { ...BASE, title: "Associate" } }]));
    let answer: (v: never) => void = () => {};
    m.loadProfile.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    view();
    await flush();
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(screen.getByText(/Associate/)).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).toBeNull();
    await act(async () => answer(profile({ title: "Managing Partner" })));
    expect(screen.getByText(/Managing Partner/)).toBeInTheDocument();
    expect(screen.queryByText(/Associate/)).toBeNull();
  });

  it("keeps the page the server answers with, and drops one that is no longer on file", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view();
    await flush();
    expect(JSON.parse(localStorage.getItem(KEY)!)[0]).toMatchObject({ id: "traxo||p1|", profile: { name: "Jane Tan" } });
    cleanup();
    m.loadProfile.mockResolvedValue({ status: 404, body: { error: "not found" } } as never);
    view();
    await flush();
    expect(screen.getByText("That contact is no longer on file.")).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([]);
  });

  it("shows a page kept only in the background store while the server has not answered", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    await keepPages("traxo", [{ ...BASE, title: "Background Title" } as never]);
    expect(localStorage.getItem(KEY)).toBeNull();
    m.loadProfile.mockReturnValue(new Promise(() => {}) as never);
    view();
    // IndexedDB answers on a later tick than a promise, so wait for it.
    expect(await screen.findByText(/Background Title/)).toBeInTheDocument();
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(screen.getByText(/Background Title/)).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("with nothing kept, shows Loading as before", async () => {
    m.loadProfile.mockReturnValue(new Promise(() => {}) as never);
    view();
    await flush();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });
});

describe("ProfileView: the Email button and Gmail", () => {
  it("opens the phone's mail app when the CRM has no Gmail address", async () => {
    m.loadProfile.mockResolvedValue(profile());
    view();
    await flush();
    expect(screen.getByRole("link", { name: "Email" })).toHaveAttribute("href", "mailto:jane@acme.com");
  });

  it("opens Gmail, writing from the CRM's own address, when the CRM has one", async () => {
    m.loadProfile.mockResolvedValue(profile({ email: "jane+lp@acme.com" }));
    view({ estate: { ...ESTATE, mailbox: "vincent@01.co" } });
    await flush();
    expect(screen.getByRole("link", { name: "Email" })).toHaveAttribute(
      "href",
      "googlegmail://co?to=jane%2Blp@acme.com&from=vincent%4001.co",
    );
    // The address in the details card still opens the phone's own mail app.
    expect(screen.getByRole("link", { name: "jane+lp@acme.com" })).toHaveAttribute("href", "mailto:jane%2Blp@acme.com");
  });
});

describe("ProfileView: two columns on a wide window", () => {
  const LINES = Array.from({ length: 5 }, (_, i) => ({ at: NOON_13, kind: "note", summary: `Line ${i + 1}`, by: null }));
  const FULL = {
    kind: "company", personId: null, name: "Acme Capital", title: null, company: null,
    member: MEMBER, memberOf: "self", timeline: LINES, timelineTotal: 5,
    people: [{ personId: "p2", name: "Ravi Patel", title: "Analyst" }],
  };
  const acts = () => <button type="button">Add note</button>;
  const main = () => document.querySelector<HTMLElement>("[data-profile-main]")!;
  const side = () => document.querySelector<HTMLElement>("[data-profile-side]")!;
  const headings = ["Acme Capital", "To do", "Timeline", "Notes", "People"];

  it("the timeline is on the right, everything else on the left, each once", async () => {
    m.loadProfile.mockResolvedValue(profile(FULL));
    view({ columns: true, actions: acts });
    await flush();
    expect(document.querySelectorAll("[data-columns]")).toHaveLength(1);
    expect(document.querySelector("[data-columns]")).toContainElement(screen.getByRole("button", { name: "‹ Contacts" }));
    for (const name of headings) expect(screen.getAllByRole("heading", { name })).toHaveLength(1);
    expect(side()).toContainElement(screen.getByRole("heading", { name: "Timeline" }));
    // The left column is two boxes: the top of the contact, and the details under it.
    const rest = document.querySelector<HTMLElement>("[data-profile-rest]")!;
    const onLeft = (el: HTMLElement) => main().contains(el) || rest.contains(el);
    for (const name of headings.filter((h) => h !== "Timeline")) expect(onLeft(screen.getByRole("heading", { name }))).toBe(true);
    expect(main()).toContainElement(screen.getByRole("button", { name: "Add note" }));
    expect(main()).toContainElement(screen.getByRole("link", { name: "Call" }));
    expect(rest).toContainElement(screen.getByRole("link", { name: "jane@acme.com" }));
    expect(side()).not.toContainElement(main());
    expect(side()).not.toContainElement(rest);
    expect(side()).toHaveClass("xl:sticky", "xl:overflow-y-auto");
  });

  it("the timeline column can be reached from the keyboard", async () => {
    m.loadProfile.mockResolvedValue(profile(FULL));
    view({ columns: true });
    await flush();
    expect(screen.getByRole("region", { name: "Timeline" })).toBe(side());
    expect(side()).toHaveAttribute("tabindex", "0");
  });

  it("Show all still expands the timeline in the right column", async () => {
    m.loadProfile.mockResolvedValue(profile(FULL));
    view({ columns: true });
    await flush();
    expect(within(side()).getAllByRole("listitem")).toHaveLength(3);
    fireEvent.click(within(side()).getByRole("button", { name: "Show all 5" }));
    expect(within(side()).getAllByRole("listitem")).toHaveLength(5);
  });

  it("the timeline sits between the actions and the details in reading order at every width", async () => {
    m.loadProfile.mockResolvedValue(profile(FULL));
    view({ columns: true, actions: acts });
    await flush();
    // Three boxes in one order, for the eye below xl and for the keyboard and screen readers always.
    const box = document.querySelector<HTMLElement>("[data-profile-columns]")!;
    const rest = screen.getByRole("heading", { name: "Notes" }).closest("section")!.parentElement!;
    expect([...box.children]).toEqual([main(), side(), rest]);
    // Below xl the box dissolves and they stack; from xl the timeline is beside both of the others.
    expect(box).toHaveClass("contents", "xl:grid", "xl:grid-rows-[auto_1fr]");
    expect(main()).toHaveClass("xl:col-start-1", "xl:row-start-1");
    expect(side()).toHaveClass("xl:col-start-2", "xl:row-start-1", "xl:row-span-2");
    expect(rest).toHaveClass("xl:col-start-1", "xl:row-start-2", "empty:hidden");
    expect(main()).toContainElement(screen.getByRole("button", { name: "Add note" }));
    expect(rest).not.toContainElement(screen.getByRole("button", { name: "Add note" }));
  });

  it("the loading and failed states are one column", async () => {
    m.loadProfile.mockReturnValue(new Promise(() => {}) as never);
    view({ columns: true });
    await flush();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(document.querySelector("[data-profile-side], [data-columns]")).toBeNull();
    cleanup();
    m.loadProfile.mockResolvedValue({ status: 500, body: {} } as never);
    view({ columns: true });
    await flush();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(document.querySelector("[data-profile-side], [data-columns]")).toBeNull();
  });

  it("the phone's full-screen contact has no columns", async () => {
    m.loadProfile.mockResolvedValue(profile(FULL));
    view({ columns: true, fullBleed: true });
    await flush();
    expect(screen.getByRole("heading", { name: "Acme Capital" })).toBeInTheDocument();
    expect(document.querySelector("[data-columns], [data-profile-main], [data-profile-side]")).toBeNull();
    expect(screen.queryByRole("region", { name: "Timeline" })).toBeNull();
  });
});
