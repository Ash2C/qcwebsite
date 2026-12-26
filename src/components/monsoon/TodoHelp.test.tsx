// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import type { Help } from "./api";
import TodoHelp from "./TodoHelp";
import { emailLink, whatsappLink } from "./sendLinks";
import { useTodoHelp, type HelpState } from "./useTodoHelp";

vi.mock("./api", () => ({ todoHelp: vi.fn() }));
const m = vi.mocked(api);

const MESSAGE: Extract<Help, { kind: "message" }> = {
  kind: "message", channel: "email", subject: "Q1 deck", body: "Hi Anna,\nas promised here is the Q1 deck.",
  to: { name: "Anna Lee", email: "anna@acme.com", phone: "+65 9123 4567" }, other: "whatsapp", note: null,
};
const ready = (help: Help, sentVia: "email" | "whatsapp" | "share" | null = null): HelpState => ({ status: "ready", help, sentVia });
const ok = (help: Help) => ({ status: 200, body: help }) as never;

function show(state: HelpState, over: Partial<React.ComponentProps<typeof TodoHelp>> = {}) {
  const props = { state, onAsk: vi.fn(), onSent: vi.fn(), ...over };
  render(<TodoHelp {...props} />);
  return props;
}

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe("TodoHelp", () => {
  it("shows nothing before it is asked", () => {
    const { container } = render(<TodoHelp state={{ status: "idle" }} onAsk={() => {}} onSent={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says it is working while waiting", () => {
    show({ status: "waiting" });
    expect(screen.getByRole("status")).toHaveTextContent("Working on it…");
  });

  it("an email shows who it is to, the subject and the body, and opens in Mail", async () => {
    const user = userEvent.setup();
    const p = show(ready(MESSAGE));
    expect(screen.getByText("Email to Anna Lee")).toBeInTheDocument();
    expect(screen.getByText("Q1 deck")).toBeInTheDocument();
    expect(screen.getByText(/as promised here is the Q1 deck/)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Open in Mail" });
    expect(link).toHaveAttribute("href", emailLink("anna@acme.com", "Q1 deck", MESSAGE.body));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    link.addEventListener("click", (e) => e.preventDefault());
    await user.click(link);
    expect(p.onSent).toHaveBeenCalledWith("email");
  });

  it("with a Gmail address on the CRM the email opens in the Gmail app on an iPhone", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", maxTouchPoints: 5 });
    show(ready(MESSAGE), { mailbox: "vf@fund.com" });
    expect(screen.getByRole("link", { name: "Open in Mail" })).toHaveAttribute("href", emailLink("anna@acme.com", "Q1 deck", MESSAGE.body, "vf@fund.com"));
  });

  it("on a computer the email is a mailto even when the CRM has a Gmail address: the Gmail app link opens nothing there", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130", maxTouchPoints: 0 });
    show(ready(MESSAGE), { mailbox: "vf@fund.com" });
    const href = screen.getByRole("link", { name: "Open in Mail" }).getAttribute("href") as string;
    expect(href).toBe(emailLink("anna@acme.com", "Q1 deck", MESSAGE.body));
    expect(href.startsWith("mailto:")).toBe(true);
  });

  it("a WhatsApp message opens in WhatsApp, and the other channel can be asked for", async () => {
    const user = userEvent.setup();
    const p = show(ready({ ...MESSAGE, channel: "whatsapp", subject: null, other: "email" }));
    expect(screen.getByText("WhatsApp to Anna Lee")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open in WhatsApp" })).toHaveAttribute("href", whatsappLink("+65 9123 4567", MESSAGE.body));
    await user.click(screen.getByRole("button", { name: "Email instead" }));
    expect(p.onAsk).toHaveBeenCalledWith("email");
  });

  it("WhatsApp instead asks for WhatsApp, and Try again asks for the same channel", async () => {
    const user = userEvent.setup();
    const p = show(ready(MESSAGE));
    await user.click(screen.getByRole("button", { name: "WhatsApp instead" }));
    expect(p.onAsk).toHaveBeenCalledWith("whatsapp");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(p.onAsk).toHaveBeenLastCalledWith("email");
  });

  it("with no way to reach the contact it offers Share, shows the limit, and no other channel", async () => {
    const user = userEvent.setup();
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, share });
    const help: Help = { ...MESSAGE, channel: null, other: null, to: null, note: "This to-do is on Acme, not on a person." };
    const p = show(ready(help));
    expect(screen.getByText("Message")).toBeInTheDocument();
    expect(screen.getByText("This to-do is on Acme, not on a person.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /instead/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Share" }));
    expect(share).toHaveBeenCalledWith({ text: `Q1 deck\n\n${MESSAGE.body}` });
    expect(p.onSent).toHaveBeenCalledWith("share");
  });

  it("a share sheet that was closed is not a send", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("navigator", { ...navigator, share: vi.fn().mockRejectedValue(new Error("closed")) });
    const p = show(ready({ ...MESSAGE, channel: null, other: null }));
    await user.click(screen.getByRole("button", { name: "Share" }));
    expect(p.onSent).not.toHaveBeenCalled();
  });

  it("a long draft shows its opening, with Show all for the rest; a short one has no such button", async () => {
    const user = userEvent.setup();
    const body = "A sentence about the Q1 deck. ".repeat(20).trim();
    show(ready({ ...MESSAGE, body }));
    const text = screen.getByText(body);
    expect(text.className).toContain("line-clamp-6");
    await user.click(screen.getByRole("button", { name: "Show all" }));
    expect(text.className).not.toContain("line-clamp-6");
    await user.click(screen.getByRole("button", { name: "Show less" }));
    expect(text.className).toContain("line-clamp-6");
    cleanup();
    show(ready(MESSAGE));
    expect(screen.queryByRole("button", { name: "Show all" })).not.toBeInTheDocument();
    // To someone Monsoon found by itself, the whole draft is on screen before it can be opened.
    cleanup();
    show(ready({ ...MESSAGE, body, found: true }));
    expect(screen.getByText(body).className).not.toContain("line-clamp-6");
    expect(screen.queryByRole("button", { name: "Show all" })).not.toBeInTheDocument();
  });

  it("points show as a list with Call and Full briefing", async () => {
    const user = userEvent.setup();
    const onFullBriefing = vi.fn();
    show(ready({ kind: "points", points: ["Last spoke 20 Dec.", "Ask about the Q1 deck."], phone: "+65 9123 4567", note: null }), { onFullBriefing });
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Last spoke 20 Dec.", "Ask about the Q1 deck."]);
    expect(screen.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:+6591234567");
    await user.click(screen.getByRole("button", { name: "Full briefing" }));
    expect(onFullBriefing).toHaveBeenCalled();
  });

  it("points with no number and no contact show neither Call nor Full briefing", () => {
    show(ready({ kind: "points", points: ["Plan the agenda."], phone: null, note: null }));
    expect(screen.queryByRole("link", { name: "Call" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Full briefing" })).not.toBeInTheDocument();
  });

  it("nothing it can do shows the reason and no buttons", () => {
    show(ready({ kind: "none", reason: "Only you can sign this." }));
    expect(screen.getByText("Only you can sign this.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});

describe("useTodoHelp", () => {
  const args = () => ({ estateKey: "traxo", todoId: "t1", onProblem: vi.fn(), onUnauthorized: vi.fn() });

  it("asks once and holds the answer", async () => {
    m.todoHelp.mockResolvedValue(ok(MESSAGE));
    const { result } = renderHook(() => useTodoHelp(args()));
    expect(result.current.state).toEqual({ status: "idle" });
    await act(async () => result.current.ask());
    expect(m.todoHelp).toHaveBeenCalledWith("traxo", "t1", undefined);
    expect(result.current.state).toEqual(ready(MESSAGE));
    act(() => result.current.markSent("email"));
    expect(result.current.state).toEqual(ready(MESSAGE, "email"));
  });

  it("a second tap while waiting sends one request", async () => {
    let release: (v: never) => void = () => {};
    m.todoHelp.mockReturnValue(new Promise((r) => (release = r as never)));
    const { result } = renderHook(() => useTodoHelp(args()));
    act(() => result.current.ask());
    act(() => result.current.ask("whatsapp"));
    expect(result.current.state).toEqual({ status: "waiting" });
    expect(m.todoHelp).toHaveBeenCalledTimes(1);
    await act(async () => release(ok(MESSAGE)));
    expect(result.current.state).toEqual(ready(MESSAGE));
  });

  it("a reply after unmount is dropped", async () => {
    let release: (v: never) => void = () => {};
    m.todoHelp.mockReturnValue(new Promise((r) => (release = r as never)));
    const a = args();
    const { result, unmount } = renderHook(() => useTodoHelp(a));
    act(() => result.current.ask());
    unmount();
    await act(async () => release({ status: 502, body: { error: "x" } } as never));
    // Only the clearing of old words at the start: nothing from the late reply.
    expect(a.onProblem.mock.calls).toEqual([[null]]);
    expect(a.onUnauthorized).not.toHaveBeenCalled();
  });

  it("a failure says why and goes back to idle", async () => {
    m.todoHelp.mockResolvedValue({ status: 502, body: { error: "Could not help with this to-do. Try again." } } as never);
    const a = args();
    const { result } = renderHook(() => useTodoHelp(a));
    await act(async () => result.current.ask());
    expect(a.onProblem).toHaveBeenLastCalledWith("Could not help with this to-do. Try again.");
    expect(result.current.state).toEqual({ status: "idle" });
  });

  it("no signal, or a reply with no words, uses the standard words", async () => {
    m.todoHelp.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ status: 500, body: null } as never);
    const a = args();
    const { result } = renderHook(() => useTodoHelp(a));
    await act(async () => result.current.ask());
    await act(async () => result.current.ask());
    expect(a.onProblem.mock.calls.filter(([t]) => t !== null)).toEqual([
      ["Could not help with this to-do. Try again."],
      ["Could not help with this to-do. Try again."],
    ]);
  });

  it("a failed Try again keeps the answer that was there", async () => {
    m.todoHelp.mockResolvedValueOnce(ok(MESSAGE)).mockResolvedValueOnce({ status: 502, body: { error: "Nope." } } as never);
    const a = args();
    const { result } = renderHook(() => useTodoHelp(a));
    await act(async () => result.current.ask());
    await act(async () => result.current.ask("email"));
    expect(a.onProblem).toHaveBeenLastCalledWith("Nope.");
    expect(result.current.state).toEqual(ready(MESSAGE));
  });

  it("a 401 signs out and says nothing", async () => {
    m.todoHelp.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    const a = args();
    const { result } = renderHook(() => useTodoHelp(a));
    await act(async () => result.current.ask());
    expect(a.onUnauthorized).toHaveBeenCalled();
    expect(a.onProblem.mock.calls.filter(([t]) => t !== null)).toEqual([]);
  });

  it("asking again clears that it was sent", async () => {
    m.todoHelp.mockResolvedValue(ok(MESSAGE));
    const { result } = renderHook(() => useTodoHelp(args()));
    await act(async () => result.current.ask());
    act(() => result.current.markSent("email"));
    await act(async () => result.current.ask("whatsapp"));
    expect(m.todoHelp).toHaveBeenLastCalledWith("traxo", "t1", "whatsapp");
    expect(result.current.state).toEqual(ready(MESSAGE));
  });
});
