// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayLabel } from "@/lib/monsoon/ask/describe";
import type { RainResult } from "@/lib/monsoon/rain/types";
import * as api from "../api";
import { addDays, localToday } from "../todoDates";
import type { Handed, RainRow } from "./rainState";
import RainWaiting from "./RainWaiting";

vi.mock("../api", () => ({ todoAction: vi.fn() }));
const m = vi.mocked(api);

const HANDED: Handed = { via: "gmail", subject: "Final subject", body: "Final words", link: "https://mail.google.com/mail/u/me/#drafts" };
const NOT_ON = "That contact is not on this pipeline yet.";
const rowOf = (over: Partial<RainRow> = {}, message: object = {}): RainRow => ({
  todoId: "t1", title: "Chase Joe", plan: null, direction: "Go", material: null, phase: "to_send", reach: null, research: null, change: null,
  problem: null, own: true, turn: null, handed: HANDED,
  contact: null, planned: null, madeAt: null, trying: null,
  sealed: {
    customer: "c", estate: "traxo", todoId: "t1", title: "Chase Joe", memberId: "m1", personId: "p1", personPlace: null, expires: 1, seal: "s",
    result: { kind: "message", method: "M", channel: "email", subject: "First subject", body: "First words", to: { personId: "p1", name: "Joe Marlowe" }, found: false, threadId: null, note: null, ...message } as RainResult,
  },
  ...over,
});
const contact = { memberId: "m1", personId: "p1", aboutPersonId: null };
const saved = (status = "ok", todo: object = {}) => ({ status: 200, body: { status, todo: { id: "t1", contact, outcome: "Emailed Joe Marlowe: Final subject", ...todo } } }) as never;

let log: string[];
let onUnauthorized: ReturnType<typeof vi.fn<() => void>>;
const say = (name: string) => () => void log.push(name);

/** The page: "sent" closes the row, as the reducer does. */
function Page({ first }: { first: RainRow[] }) {
  const [rows, setRows] = useState(first);
  const onSent = (id: string) => {
    log.push(`sent ${id}`);
    setRows((all) => all.map((r) => (r.todoId === id ? { ...r, phase: "closed" } : r)));
  };
  return (
    <RainWaiting rows={rows} estate={{ key: "traxo" }} onSent={onSent} onChanged={say("changed")} onUnauthorized={onUnauthorized}
      approving={say("approving")} approvalEnded={say("ended")} />
  );
}
const show = (...rows: RainRow[]) => render(<Page first={rows} />);
const button = (name: string) => screen.getByRole("button", { name });
let clock = 0;
const later = (ms: number) => void (clock += ms);
/** A second tap, right after the first. */
const quick = (name: string) => act(async () => void fireEvent.click(button(name)));
/** A tap by someone who read the list first. */
const tap = (name: string) => (later(1000), quick(name));
const bodies = () => m.todoAction.mock.calls.map((c) => c[1]);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  later(1000); // the cards of the test before are long gone
  log = [];
  onUnauthorized = vi.fn<() => void>();
  m.todoAction.mockResolvedValue(saved());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RainWaiting", () => {
  it("lists only what was handed over, with the draft to open, and touches no To Do", () => {
    show(rowOf(), rowOf({ todoId: "t2", phase: "ready", handed: null }), rowOf({ todoId: "t3", phase: "closed" }));
    expect(screen.getByText("Waiting for you to send")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Joe Marlowe · Gmail draft")).toBeInTheDocument();
    expect(screen.getByText("Final subject")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open draft" })).toHaveAttribute("href", HANDED.link);
    expect(m.todoAction).not.toHaveBeenCalled();
  });

  it("shows nothing when nothing waits", () => {
    expect(show(rowOf({ phase: "ready" })).container).toBeEmptyDOMElement();
  });

  it.each([null, "https://evil.com/", "javascript:alert(1)"])("opens no draft at %s", (link) => {
    show(rowOf({ handed: { ...HANDED, link } }));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it.each<[Handed["via"], string]>([
    ["gmail", "Emailed Joe Marlowe: Final subject"],
    ["email", "Emailed Joe Marlowe: Final subject"],
    ["whatsapp", "WhatsApp to Joe Marlowe: Final words"],
    ["linkedin", "LinkedIn to Joe Marlowe: Final words"],
    ["share", "Sent: Final words"],
  ])("Sent ticks off a %s message with its final words", async (via, outcome) => {
    show(rowOf({ handed: { ...HANDED, via } }));
    expect(screen.queryByRole("button", { name: "3 days" })).not.toBeInTheDocument();
    await tap("Sent");
    expect(m.todoAction.mock.calls).toEqual([["traxo", { action: "complete", id: "t1", outcome }]]);
    expect(log).toEqual(["approving", "sent t1", "changed", "ended"]);
    for (const name of ["None", "3 days", "1 week", "2 weeks"]) expect(button(name)).toBeInTheDocument();
  });

  it.each<[string, number]>([["3 days", 3], ["1 week", 7], ["2 weeks", 14]])("%s adds a follow-up for the same contact", async (name, days) => {
    show(rowOf());
    await tap("Sent");
    await tap(name);
    expect(bodies()[1]).toEqual({
      action: "add", title: "Follow up with Joe Marlowe", dueDate: addDays(localToday(), days), target: { personId: "p1" }, source: "next",
    });
    expect(screen.queryByText("Waiting for you to send")).not.toBeInTheDocument();
    expect(log).toEqual(["approving", "sent t1", "changed", "ended", "approving", "changed", "ended"]);
  });

  it("offers the later To Do the direction asked for, with its own day", async () => {
    show(rowOf({}, { later: { title: "Call Joe", dueDate: addDays(localToday(), 30) } }));
    await tap("Sent");
    expect(screen.getByText("Call Joe")).toBeInTheDocument();
    await tap(dayLabel(addDays(localToday(), 30)));
    expect(bodies()[1]).toEqual({ action: "add", title: "Call Joe", dueDate: addDays(localToday(), 30), target: { personId: "p1" }, source: "next" });
  });

  it("offers the usual follow-up once the later day has passed", async () => {
    show(rowOf({}, { later: { title: "Call Joe", dueDate: addDays(localToday(), -1) } }));
    await tap("Sent");
    expect(screen.getByText("Follow up?")).toBeInTheDocument();
    expect(screen.queryByText("Call Joe")).not.toBeInTheDocument();
  });

  it("None adds nothing", async () => {
    show(rowOf());
    await tap("Sent");
    await tap("None");
    expect(m.todoAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Waiting for you to send")).not.toBeInTheDocument();
  });

  it("is about the person of the To Do, else its company, else nobody", async () => {
    const targets = [];
    for (const c of [{ ...contact, personId: null, aboutPersonId: "p9" }, { ...contact, personId: null }, null]) {
      m.todoAction.mockClear().mockResolvedValue(saved("ok", { contact: c }));
      const { unmount } = show(rowOf());
      await tap("Sent");
      await tap("3 days");
      targets.push((bodies()[1] as { target?: unknown }).target);
      unmount();
    }
    expect(targets).toEqual([{ personId: "p9" }, { memberId: "m1" }, undefined]);
  });

  it("goes to a found person in the pipeline, else to nobody", async () => {
    const found = { found: true, to: { personId: "p7", name: "Bob Tan" } };
    const first = show(rowOf({}, found));
    m.todoAction.mockResolvedValue(saved("ok", { contact: null }));
    await tap("Sent");
    await tap("3 days");
    expect(bodies()[1]).toMatchObject({ title: "Follow up with Bob Tan", target: { personId: "p7" } });
    expect(m.todoAction).toHaveBeenCalledTimes(2);
    first.unmount();

    m.todoAction.mockClear();
    show(rowOf({}, found));
    await tap("Sent");
    m.todoAction.mockResolvedValueOnce({ status: 400, body: { error: NOT_ON } });
    await tap("3 days");
    expect(bodies().slice(1).map((b) => "target" in b)).toEqual([true, false]);
    expect(screen.queryByText("Waiting for you to send")).not.toBeInTheDocument();
  });

  it("two quick taps on Sent write once", async () => {
    show(rowOf());
    await act(async () => {
      button("Sent").click();
      button("Sent").click();
    });
    expect(m.todoAction).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => void, string]>([
    ["lost", () => m.todoAction.mockRejectedValueOnce(new Error("timeout")), "Check your To Dos before trying again."],
    ["failed on the server", () => m.todoAction.mockResolvedValueOnce({ status: 502, body: { error: "Could not reach the Traxo CRM" } }), "Check your To Dos before trying again."],
    ["refused", () => m.todoAction.mockResolvedValueOnce({ status: 409, body: { error: "To do is being set up for this CRM." } }), "To do is being set up for this CRM."],
  ])("a Sent that is %s leaves the row, with the words", async (_n, fail, words) => {
    fail();
    show(rowOf());
    await tap("Sent");
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByRole("button", { name: "None" })).not.toBeInTheDocument();
    expect(log).toEqual(["approving", "ended"]);
    await tap("Sent");
    expect(button("None")).toBeInTheDocument();
  });

  it("a To Do that is gone has the list read again", async () => {
    m.todoAction.mockResolvedValueOnce({ status: 404, body: { error: "gone" } });
    show(rowOf());
    await tap("Sent");
    expect(log).toEqual(["approving", "changed", "ended"]);
  });

  it("says when the To Do was already done with another outcome, and only then", async () => {
    m.todoAction.mockResolvedValue(saved("already", { outcome: "Called him" }));
    const first = show(rowOf());
    await tap("Sent");
    expect(screen.getByRole("alert")).toHaveTextContent("This to-do was already done, so what you sent was not recorded.");
    expect(button("None")).toBeInTheDocument();
    first.unmount();
    m.todoAction.mockResolvedValue(saved("already"));
    show(rowOf());
    await tap("Sent");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a follow-up that fails can be tried again, and the To Do is not completed twice", async () => {
    show(rowOf());
    await tap("Sent");
    m.todoAction.mockResolvedValueOnce({ status: 409, body: { error: "To do is being set up for this CRM." } })
      .mockResolvedValueOnce({ status: 502, body: { error: "Could not reach the Traxo CRM" } }).mockRejectedValueOnce(new Error("timeout"));
    await tap("1 week");
    expect(screen.getByRole("alert")).toHaveTextContent("To do is being set up for this CRM.");
    await tap("1 week");
    expect(screen.getByRole("alert")).toHaveTextContent("Check your To Dos before trying again.");
    await tap("1 week");
    expect(screen.getByRole("alert")).toHaveTextContent("Check your To Dos before trying again.");
    await tap("1 week");
    expect(bodies().map((b) => b.action)).toEqual(["complete", "add", "add", "add", "add"]);
    expect(screen.queryByText("Waiting for you to send")).not.toBeInTheDocument();
  });

  it("opens to the whole final text, and copies it inside the tap", async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("no"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const body = "Final words\n\non several lines";
    show(rowOf({ handed: { ...HANDED, body } }));
    const line = button("Final subject");
    expect(line).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/on several lines/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy the text" })).not.toBeInTheDocument();
    await tap("Final subject");
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/on several lines/)).toBeInTheDocument();
    later(1000);
    fireEvent.click(button("Copy the text"));
    expect(writeText).toHaveBeenCalledWith(`Final subject\n\n${body}`);
    expect(await screen.findByText("Copied.")).toBeInTheDocument();
    await tap("Copy the text");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not copy the text. Try again.");
    expect(m.todoAction).not.toHaveBeenCalled();
    await tap("Final subject");
    expect(screen.queryByText(/on several lines/)).not.toBeInTheDocument();
  });

  it("a second tap on None does not mark the next message as sent", async () => {
    const next = rowOf();
    show(rowOf(), { ...next, todoId: "t2", sealed: { ...next.sealed!, todoId: "t2" } });
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Sent" })[0]));
    await tap("None");
    await quick("Sent");
    expect(m.todoAction).toHaveBeenCalledTimes(1);
    later(500);
    await quick("Sent");
    expect(m.todoAction).toHaveBeenCalledTimes(2);
  });

  const page = (rows: RainRow[]) => (
    <RainWaiting rows={rows} estate={{ key: "traxo" }} onSent={say("sent")} onChanged={say("changed")} onUnauthorized={onUnauthorized}
      approving={say("approving")} approvalEnded={say("ended")} />
  );

  it("the first message to enter an empty list gets the pause, also when the list is mounted again", async () => {
    const row = rowOf();
    const { rerender, unmount } = render(page([{ ...row, phase: "ready", handed: null }]));
    later(1000);
    rerender(page([row]));
    await quick("Sent");
    later(499);
    unmount();
    render(page([row]));
    await quick("Sent");
    expect(m.todoAction).not.toHaveBeenCalled();
    later(1);
    await quick("Sent");
    expect(m.todoAction).toHaveBeenCalledTimes(1);
  });

  it("a list that holds messages when the view opens needs no pause", async () => {
    later(1000);
    show(rowOf());
    await quick("Sent");
    expect(m.todoAction).toHaveBeenCalledTimes(1);
  });

  it("a second tap on Sent adds no follow-up", async () => {
    show(rowOf());
    await tap("Sent");
    for (const name of ["3 days", "None"]) await quick(name);
    expect(m.todoAction).toHaveBeenCalledTimes(1);
    later(500);
    await quick("3 days");
    expect(m.todoAction).toHaveBeenCalledTimes(2);
  });

  it("closing a long message does not bring Sent under a second tap", async () => {
    show(rowOf());
    await tap("Final subject");
    await tap("Final subject");
    await quick("Sent");
    expect(m.todoAction).not.toHaveBeenCalled();
  });

  it("a failure's words do not bring another choice under a second tap", async () => {
    show(rowOf());
    await tap("Sent");
    m.todoAction.mockRejectedValueOnce(new Error("offline"));
    await tap("3 days");
    await quick("1 week");
    expect(m.todoAction).toHaveBeenCalledTimes(2);
  });

  it("shows the subject in full when open, on one line when closed", async () => {
    show(rowOf());
    expect(button("Final subject")).toHaveClass("truncate");
    await tap("Final subject");
    expect(button("Final subject")).not.toHaveClass("truncate");
    expect(button("Final subject")).toHaveClass("break-words");
  });

  it("records Sent when the list goes away meanwhile, and offers the follow-up on return", async () => {
    let reply!: (v: unknown) => void;
    m.todoAction.mockReturnValueOnce(new Promise((r) => (reply = r)) as never);
    const row = rowOf();
    const first = show(row);
    await tap("Sent");
    first.unmount();
    await act(async () => reply(saved()));
    expect(log).toEqual(["approving", "sent t1", "changed", "ended"]);
    show({ ...row, phase: "closed" });
    expect(button("3 days")).toBeInTheDocument();
  });

  it("a 401 signs in again and leaves everything as it was", async () => {
    m.todoAction.mockResolvedValueOnce({ status: 401, body: null });
    show(rowOf());
    await tap("Sent");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    await tap("Sent");
    m.todoAction.mockResolvedValueOnce({ status: 401, body: null });
    await tap("3 days");
    expect(onUnauthorized).toHaveBeenCalledTimes(2);
    expect(button("3 days")).toBeEnabled();
  });
});
