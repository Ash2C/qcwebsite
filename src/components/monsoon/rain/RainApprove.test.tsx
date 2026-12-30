// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Proposal } from "@/lib/monsoon/ask/proposal";
import type { PlannedChange, RainResult, Reach, Sealed } from "@/lib/monsoon/rain/types";
import * as api from "../api";
import { AskPageContext } from "../askPage";
import RainApprove from "./RainApprove";
import type { RainRow } from "./rainState";
import RainWaiting from "./RainWaiting";

vi.mock("../api", () => ({ rainDraft: vi.fn(), rainReach: vi.fn(), driveWhose: vi.fn(), rainPrepare: vi.fn(), rainWork: vi.fn(), actOnCrm: vi.fn(), todoAction: vi.fn() }));
const m = vi.mocked(api);

type Message = Extract<RainResult, { kind: "message" }>;
const JOE = { personId: "p1", name: "Joe Marlowe" };
const EMAIL: Message = { kind: "message", method: "Short chase", channel: "email", subject: "New year", body: "Hi Joe,\nA call?", to: JOE, found: false, threadId: null, note: null };
const REACH: Reach = { gmail: true, email: true, whatsapp: "https://wa.me/6591234567", linkedin: "https://www.linkedin.com/in/joe", mailto: "mailto:joe@acme.com" };
const DRAFTS = "https://mail.google.com/mail/u/me/#drafts";
const CHECK = "Check your Gmail drafts before trying again.";

const sealedOf = (result: RainResult): Sealed => ({
  customer: "c", estate: "traxo", todoId: "t1", title: "Chase Joe", memberId: "m1", personId: "p1", personPlace: null, result, expires: 1, seal: "s",
});
const rowOf = (result: RainResult, over: Partial<RainRow> = {}): RainRow => ({
  todoId: "t1", title: "Chase Joe", plan: null, direction: "Go", material: null, phase: "ready", sealed: sealedOf(result), reach: REACH,
  research: null, change: null, problem: null, handed: null, turn: null, own: true,
  contact: null, planned: null, madeAt: null, trying: null, ...over,
});
const message = (over: Partial<Message> = {}, row: Partial<RainRow> = {}) => rowOf({ ...EMAIL, ...over }, row);
const upload = (name = "deck.pdf", size?: number) => {
  const file = new File(["abc"], name, { type: "application/pdf" });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  return { kind: "upload" as const, file };
};

type Props = React.ComponentProps<typeof RainApprove>;
let log: string[];
let opened: { href: string; target: string }[];
let writeText: ReturnType<typeof vi.fn>;
let onFile: Omit<Reach, "gmail">;

function show(row: RainRow, over: Partial<Omit<Props, "row">> = {}) {
  const say = (name: string) => vi.fn(() => void log.push(name));
  const p = {
    row, who: null, position: 4, total: 13, working: 9, estate: { key: "traxo" },
    onApproved: say("approved"), onApplied: say("applied"), onChange: say("change"), onSkip: say("skip"), onChanged: say("changed"),
    onUnauthorized: say("unauthorized"), approving: say("approving"), approvalEnded: say("ended"), attempting: vi.fn(async () => {}), ...over,
  };
  // The CRM still says what it said when the result was made, unless the test says otherwise.
  const { gmail: _, ...reach } = row.reach ?? REACH;
  onFile = reach;
  return { p, ...render(<RainApprove {...(p as Props)} />) };
}
/** A request the test answers when it wants to. */
function held(fn: { mockImplementation(f: never): unknown }) {
  const calls: { reply(status: number, body: unknown): Promise<void>; lose(): Promise<void> }[] = [];
  fn.mockImplementation((() =>
    new Promise((resolve, reject) => {
      calls.push({
        reply: (status, body) => act(async () => resolve({ status, body })),
        lose: () => act(async () => reject(new Error("timeout"))),
      });
    })) as never);
  return calls;
}
const button = (name: string) => screen.getByRole("button", { name });
const none = (name: string) => expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
let clock = 0;
const later = (ms: number) => void (clock += ms);
/** A second tap, right after the first. */
const quick = (name: string) => act(async () => void fireEvent.click(button(name)));
/** A tap by someone who read the card first. */
const tap = async (name: string) => {
  later(1000);
  await act(async () => {}); // what the card reads is in
  await quick(name);
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  later(1000); // the cards of the test before are long gone
  log = [];
  opened = [];
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    opened.push({ href: this.href, target: this.target });
  });
  m.rainDraft.mockResolvedValue({ status: 200, body: { link: DRAFTS, subject: "New year" } });
  m.rainReach.mockImplementation(async () => ({ status: 200, body: { ok: true, reach: onFile } }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a message", () => {
  it.each<[string, RainRow]>([
    ["Save Gmail draft", message()],
    ["Open in Mail", message({}, { reach: { ...REACH, gmail: false } })],
    ["Open in WhatsApp", message({ channel: "whatsapp", subject: null })],
    ["Copy and open LinkedIn", message({ channel: "linkedin", subject: null })],
    ["Copy the text", message({ channel: null, subject: null })],
    ["Copy the text", message({ to: null })],
    ["Copy the text", message({}, { reach: { ...REACH, email: false, mailto: null } })],
    ["Copy the text", message({ channel: "whatsapp", subject: null }, { reach: { ...REACH, whatsapp: null } })],
  ])("is approved with %s", async (label, row) => {
    show(row);
    await settle();
    expect(button(label)).toBeEnabled();
    expect(m.rainDraft).not.toHaveBeenCalled();
  });

  it("shows where it is in the run, who it is to, how, the method and the note", () => {
    show(message({ note: "No date given." }));
    expect(screen.getByText("4 of 13 ready · 9 working")).toBeInTheDocument();
    expect(screen.getByText("Joe Marlowe · email")).toBeInTheDocument();
    expect(screen.getByText("Short chase")).toBeInTheDocument();
    expect(screen.getByText("No date given.")).toBeInTheDocument();
    expect(screen.queryByText("Check it is the right person.")).not.toBeInTheDocument();
  });

  it("asks to check a person Monsoon found", () => {
    show(message({ found: true }));
    expect(screen.getByText("Check it is the right person.")).toBeInTheDocument();
  });

  it.each<[string, RainRow]>([
    ["No email on file for Joe Marlowe.", message({}, { reach: { ...REACH, email: false, mailto: null } })],
    ["No mobile number with a country code for Joe Marlowe.", message({ channel: "whatsapp", subject: null }, { reach: { ...REACH, whatsapp: null } })],
    ["No way to reach Joe Marlowe on file.", message({ channel: null, subject: null })],
    ["No contact on this To Do.", message({ to: null, channel: null, subject: null })],
  ])("says what is missing: %s", async (words, row) => {
    show(row);
    await settle();
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it("drafts the edited words, and hands over the subject Gmail gave with the link", async () => {
    m.rainDraft.mockResolvedValue({ status: 200, body: { link: DRAFTS, subject: "Final" } });
    const { p } = show(message());
    type("Subject", "Mine");
    type("Message", "My words");
    await tap("Save Gmail draft");
    expect(m.rainDraft.mock.calls).toEqual([["traxo", { sealed: p.row.sealed, subject: "Mine", body: "My words" }]]);
    expect(p.onApproved).toHaveBeenCalledWith({ via: "gmail", subject: "Final", body: "My words", link: DRAFTS });
    expect(log).toEqual(["approving", "approved", "ended"]);
    expect(p.approving).toHaveBeenCalledWith("t1");
    expect(p.approvalEnded).toHaveBeenCalledWith("t1");
  });

  it("opens Mail with the edited words, inside the tap", async () => {
    const { p } = show(message({}, { reach: { ...REACH, gmail: false } }));
    type("Subject", "Mine & yours");
    type("Message", "My words");
    await settle();
    fireEvent.click(button("Open in Mail"));
    expect(opened).toEqual([{ href: "mailto:joe@acme.com?subject=Mine%20%26%20yours&body=My%20words", target: "" }]);
    expect(p.onApproved).toHaveBeenCalledWith({ via: "email", subject: "Mine & yours", body: "My words", link: null });
    await settle();
  });

  it("opens the Gmail app from the CRM's mailbox on an iPhone", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone", maxTouchPoints: 5 });
    show(message({}, { reach: { ...REACH, gmail: false } }), { estate: { key: "traxo", mailbox: "vf@fund.com" } });
    await settle();
    fireEvent.click(button("Open in Mail"));
    expect(opened[0].href).toMatch(/^googlegmail:\/\/co\?to=joe@acme\.com&from=vf%40fund\.com&/);
    await settle();
  });

  it("opens WhatsApp with the edited words, inside the tap", async () => {
    const { p } = show(message({ channel: "whatsapp", subject: null }));
    type("Message", "My words");
    await settle();
    fireEvent.click(button("Open in WhatsApp"));
    expect(opened).toEqual([{ href: "https://wa.me/6591234567?text=My%20words", target: "_blank" }]);
    expect(p.onApproved).toHaveBeenCalledWith({ via: "whatsapp", subject: null, body: "My words", link: null });
    await settle();
  });

  it("copies the edited words and opens the profile, both inside the tap", async () => {
    writeText.mockReturnValue(new Promise(() => {}));
    show(message({ channel: "linkedin", subject: null }));
    type("Message", "My words");
    await settle();
    fireEvent.click(button("Copy and open LinkedIn"));
    expect(writeText).toHaveBeenCalledWith("My words");
    expect(opened).toEqual([{ href: "https://www.linkedin.com/in/joe", target: "_blank" }]);
    expect(log).toEqual(["approving"]);
    await settle();
  });

  it.each([null, "https://evil.com/in/joe", "http://www.linkedin.com/in/joe"])("searches LinkedIn for the name when the profile is %s", async (linkedin) => {
    const { p } = show(message({ channel: "linkedin", subject: null }, { reach: { ...REACH, linkedin } }));
    await tap("Copy and open LinkedIn");
    expect(opened).toEqual([{ href: "https://www.linkedin.com/search/results/people/?keywords=Joe%20Marlowe", target: "_blank" }]);
    expect(p.onApproved).toHaveBeenCalledWith({ via: "linkedin", subject: null, body: EMAIL.body, link: null });
  });

  it("a copy that failed is not a hand over, and copying again opens nothing twice", async () => {
    writeText.mockRejectedValueOnce(new Error("no"));
    const { p } = show(message({ channel: "linkedin", subject: null }));
    await tap("Copy and open LinkedIn");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not copy the text. Try again.");
    expect(log).toEqual(["approving", "ended"]);
    await tap("Copy the text");
    expect(opened).toHaveLength(1);
    expect(p.onApproved).toHaveBeenCalledWith(expect.objectContaining({ via: "linkedin" }));
  });

  it("copies the subject too when an email cannot be opened, and hands it over as shared", async () => {
    const { p } = show(message({}, { reach: { ...REACH, email: false, mailto: null } }));
    type("Subject", "Mine");
    await tap("Copy the text");
    expect(writeText).toHaveBeenCalledWith(`Mine\n\n${EMAIL.body}`);
    expect(opened).toEqual([]);
    expect(p.onApproved).toHaveBeenCalledWith({ via: "share", subject: "Mine", body: EMAIL.body, link: null });
  });

  it("cannot be approved blank", () => {
    show(message());
    type("Message", "  ");
    expect(button("Save Gmail draft")).toBeDisabled();
    type("Message", "Hi");
    type("Subject", " ");
    expect(button("Save Gmail draft")).toBeDisabled();
  });

  it("a reply shows its subject as fixed text", async () => {
    show(message({ threadId: "abc1", subject: "Re: Deck" }));
    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
    expect(screen.getByText("Re: Deck")).toBeInTheDocument();
    await tap("Save Gmail draft");
    expect(m.rainDraft.mock.calls[0][1]).toMatchObject({ subject: "Re: Deck" });
  });

  it("WhatsApp and LinkedIn show no subject", () => {
    show(message({ channel: "whatsapp", subject: "Left over" }));
    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
    expect(screen.queryByText("Left over")).not.toBeInTheDocument();
  });

  it("two quick taps make one request, and every control is off meanwhile", async () => {
    const drafts = held(m.rainDraft);
    const { p } = show(message(), { onMaterial: <button type="button">File or link</button> });
    await act(async () => {
      button("Save Gmail draft").click();
      button("Save Gmail draft").click();
    });
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
    for (const control of [...screen.getAllByRole("button"), ...screen.getAllByRole("textbox")]) expect(control).toBeDisabled();
    await drafts[0].reply(200, { link: DRAFTS, subject: "New year" });
    fireEvent.click(button("Save Gmail draft"));
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
    expect(p.onApproved).toHaveBeenCalledTimes(1);
    await settle();
  });

  it("two quick taps open Mail once", async () => {
    const { p } = show(message({}, { reach: { ...REACH, gmail: false } }));
    await settle();
    act(() => {
      button("Open in Mail").click();
      button("Open in Mail").click();
    });
    expect(opened).toHaveLength(1);
    expect(p.onApproved).toHaveBeenCalledTimes(1);
    await settle();
  });
});

describe("how a message's contact can be reached now", () => {
  const whatsapp = () => message({ channel: "whatsapp", subject: null });
  const { gmail: _, ...NOW } = REACH;
  const seen = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));

  it("is read before the tap, which opens the number the CRM has now, not the one kept with the result", async () => {
    const reads = held(m.rainReach);
    const { p } = show(whatsapp());
    expect(m.rainReach.mock.calls).toEqual([["traxo", p.row.sealed]]);
    expect(button("Open in WhatsApp")).toBeDisabled();
    const line = screen.getByText("Checking the contact…");
    await reads[0].reply(200, { ok: true, reach: { ...NOW, whatsapp: "https://wa.me/6599990000" } });
    expect(line).toBeInTheDocument(); // its place stays, so nothing moves
    expect(line).toBeEmptyDOMElement();
    fireEvent.click(button("Open in WhatsApp")); // at once: only the switch went on
    expect(opened.map((o) => o.href)).toEqual([expect.stringMatching(/^https:\/\/wa\.me\/6599990000\?/)]);
    await settle();
    expect(m.rainReach).toHaveBeenCalledTimes(1);
  });

  it.each<[string, RainRow, object, RegExp]>([
    ["Open in Mail", message({}, { reach: { ...REACH, gmail: false } }), { mailto: "mailto:new@acme.com" }, /^mailto:new@acme\.com/],
    ["Copy and open LinkedIn", message({ channel: "linkedin", subject: null }), { linkedin: "https://www.linkedin.com/in/new" }, /in\/new$/],
  ])("%s goes by it too", async (name, row, over, href) => {
    m.rainReach.mockResolvedValue({ status: 200, body: { ok: true, reach: { ...NOW, ...over } } });
    show(row);
    await tap(name);
    expect(opened[0].href).toMatch(href);
  });

  it("a contact that changed says so as for Gmail, and nothing can be opened", async () => {
    m.rainReach.mockResolvedValue({ status: 200, body: { ok: false, stale: "Joe has changed since. Nothing was applied." } });
    show(whatsapp());
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Joe has changed since. Nothing was applied.");
    expect(button("Open in WhatsApp")).toBeDisabled();
    none("Try again");
    expect(button("Skip")).toBeEnabled();
  });

  it("without an answer it says so and can be tried again, never the old number", async () => {
    m.rainReach.mockRejectedValueOnce(new Error("offline"));
    show(whatsapp());
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not check the contact.");
    expect(button("Open in WhatsApp")).toBeDisabled();
    m.rainReach.mockResolvedValue({ status: 200, body: { ok: true, reach: { ...NOW, whatsapp: "https://wa.me/6599990000" } } });
    await tap("Try again");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await quick("Skip"); // the button went from under the finger
    expect(log).not.toContain("skip");
    await tap("Open in WhatsApp");
    expect(opened[0].href).toContain("6599990000");
  });

  it("a number that is gone leaves copying, and the button that changed does not take a quick tap", async () => {
    const reads = held(m.rainReach);
    show(whatsapp());
    later(1000);
    await reads[0].reply(200, { ok: true, reach: { ...NOW, whatsapp: null } });
    await quick("Copy the text");
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByText("No mobile number with a country code for Joe Marlowe.")).toBeInTheDocument();
    await tap("Copy the text");
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it("is read again when the card is shown after a minute, and whenever the page comes back", async () => {
    const row = whatsapp();
    const first = show(row);
    await settle();
    first.unmount();
    later(59_000);
    const second = show(row);
    await settle();
    expect(m.rainReach).toHaveBeenCalledTimes(1);
    second.unmount();
    later(1000);
    show(row);
    await settle();
    expect(m.rainReach).toHaveBeenCalledTimes(2);
    const reads = held(m.rainReach);
    await seen();
    expect(button("Open in WhatsApp")).toBeDisabled();
    await seen(); // the newest answer counts
    await reads[1].reply(200, { ok: true, reach: { ...NOW, whatsapp: "https://wa.me/6522222222" } });
    await reads[0].reply(200, { ok: true, reach: { ...NOW, whatsapp: "https://wa.me/6511111111" } });
    await tap("Open in WhatsApp");
    expect(opened[0].href).toContain("6522222222");
  });

  it("is not read for a Gmail draft, which the server addresses, nor without a recipient; it is once Gmail turns out off", async () => {
    show(message({ to: null }));
    cleanup();
    show(message());
    await seen();
    expect(m.rainReach).not.toHaveBeenCalled();
    m.rainDraft.mockResolvedValue({ status: 409, body: { error: "Gmail is not connected for Traxo." } } as never);
    await tap("Save Gmail draft");
    expect(m.rainReach).toHaveBeenCalledTimes(1);
  });

  it("a 401 signs in again", async () => {
    m.rainReach.mockResolvedValue({ status: 401, body: null } as never);
    const { p } = show(whatsapp());
    await settle();
    expect(p.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(button("Open in WhatsApp")).toBeDisabled();
  });
});

describe("a page that is gone before the answer", () => {
  const WORDS = { kind: "draft", subject: "Mine", body: "My words" } as const;

  it("notes the words before a draft is asked for, and clears that on an answer", async () => {
    let written!: () => void;
    const attempting = vi.fn<Props["attempting"]>(() => new Promise((r) => (written = () => r())));
    m.rainDraft.mockResolvedValueOnce({ status: 409, body: { error: "No" } } as never);
    show(message(), { attempting });
    type("Subject", "Mine");
    type("Message", "My words");
    await tap("Save Gmail draft");
    expect(attempting.mock.calls).toEqual([["t1", WORDS]]);
    expect(m.rainDraft).not.toHaveBeenCalled();
    await act(async () => written());
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
    expect(attempting.mock.calls.at(-1)).toEqual(["t1", null]);
  });

  it("keeps the note while the answer is open", async () => {
    m.rainDraft.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ status: 409, body: { error: "No" } } as never);
    const { p } = show(message());
    await tap("Save Gmail draft");
    const mark = { kind: "draft", subject: EMAIL.subject, body: EMAIL.body };
    expect(vi.mocked(p.attempting).mock.calls.at(-1)).toEqual(["t1", mark]);
    type("Message", "Edited after");
    await tap("Try again"); // refused: the first may still be there, in its own words
    expect(vi.mocked(p.attempting).mock.calls.at(-1)).toEqual(["t1", mark]);
  });

  it("loaded again, a draft under way shows as unsure with its words", async () => {
    const { p } = show(message({}, { trying: WORDS }));
    expect(screen.getByRole("alert")).toHaveTextContent(CHECK);
    expect(screen.getByLabelText("Subject")).toHaveValue("Mine");
    expect(screen.getByLabelText("Message")).toHaveValue("My words");
    none("Save Gmail draft");
    expect(button("Try again")).toBeEnabled();
    await tap("The draft is there");
    expect(p.onApproved).toHaveBeenCalledWith({ via: "gmail", subject: "Mine", body: "My words", link: null });
  });

  it("a note says nothing over what the card itself knows", async () => {
    m.rainDraft.mockResolvedValueOnce({ status: 409, body: { error: "No" } } as never);
    const row = message();
    const first = show(row);
    await tap("Save Gmail draft");
    first.unmount();
    show({ ...row, trying: WORDS });
    expect(screen.queryByText(CHECK)).not.toBeInTheDocument();
  });

  it("each change is noted before it is sent, and those made are not offered again", async () => {
    prepared(NOTE, STAGE);
    const notes: (string | null)[] = [];
    const attempting: Props["attempting"] = async (_id, t) => void notes.push(t?.kind === "changes" ? t.items.map((i) => (i.done ? "done" : String(i.doubt))).join() : null);
    m.actOnCrm.mockResolvedValueOnce(acted("added") as never).mockResolvedValueOnce(acted("changed", "No") as never);
    await showChanges(changes(), { attempting });
    await tap("Make these changes");
    expect(notes).toEqual(["open,null", "done,null", "done,open", "done,null"]);
  });

  it("a first change that is refused leaves no note", async () => {
    prepared(NOTE);
    m.actOnCrm.mockResolvedValue(acted("changed", "No") as never);
    const { p } = await showChanges();
    await tap("Make this change");
    expect(vi.mocked(p.attempting).mock.calls.at(-1)).toEqual(["t1", null]);
  });

  it("loaded again, a change under way shows as unsure and nothing is prepared", async () => {
    const item = (c: typeof NOTE | typeof STAGE, over: object) => ({ ...c, ticked: true, done: false, message: null, doubt: null, ...over });
    m.actOnCrm.mockResolvedValue(acted("moved"));
    const { p } = await showChanges(changes(PLANNED, {}), {});
    cleanup();
    m.rainPrepare.mockClear();
    const row = { ...changes(), trying: { kind: "changes" as const, items: [item(NOTE, { done: true }), item(STAGE, { doubt: "open" })] } };
    await showChanges(row, { onApplied: p.onApplied });
    expect(screen.getByRole("alert")).toHaveTextContent("Check the contact before trying again.");
    expect(m.rainPrepare).not.toHaveBeenCalled();
    none("Change");
    await tap("Try again");
    expect(kinds()).toEqual(["move_stage"]);
    expect(p.onApplied).toHaveBeenCalledTimes(1);
  });
});

describe("a draft that did not succeed", () => {
  const UNSURE = "Gmail did not confirm the draft. Look in your Gmail drafts before you try again.";
  it.each<[string, () => Promise<unknown>]>([
    ["lost", () => Promise.reject(new Error("timeout"))],
    ["a 502 that says to look", () => Promise.resolve({ status: 502, body: { error: UNSURE } })],
    ["a 504", () => Promise.resolve({ status: 504, body: null })],
    ["a 500", () => Promise.resolve({ status: 500, body: null })],
    ["a 200 that cannot be read", () => Promise.resolve({ status: 200, body: null })],
  ])("%s: check the drafts first", async (_n, reply) => {
    m.rainDraft.mockImplementation(reply as never);
    const { p } = show(message());
    await tap("Save Gmail draft");
    expect(screen.getByRole("alert")).toHaveTextContent(CHECK);
    none("Save Gmail draft");
    expect(log).toEqual(["approving", "ended"]);
    type("Message", "Edited after");
    await tap("The draft is there");
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
    // The words that went to Gmail, not those typed since.
    expect(p.onApproved).toHaveBeenCalledWith({ via: "gmail", subject: "New year", body: EMAIL.body, link: null });
  });

  it("a draft that may be there stays a question after any refusal, until the user says so", async () => {
    m.rainDraft
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ status: 409, body: { error: "Joe has changed since. Nothing was applied." } } as never)
      .mockResolvedValueOnce({ status: 502, body: { error: "Could not reach the Traxo CRM" } } as never);
    const { p } = show(message());
    await tap("Save Gmail draft");
    for (const words of ["Joe has changed since.", "Could not reach the Traxo CRM"]) {
      await tap("Try again");
      expect(screen.getByText(new RegExp(words))).toBeInTheDocument();
      expect(screen.getByText(CHECK)).toBeInTheDocument();
    }
    await tap("The draft is there");
    expect(p.onApproved).toHaveBeenCalledTimes(1);
  });

  it("Try again asks once more", async () => {
    m.rainDraft.mockRejectedValueOnce(new Error("timeout"));
    const { p } = show(message());
    await tap("Save Gmail draft");
    await tap("Try again");
    expect(m.rainDraft).toHaveBeenCalledTimes(2);
    expect(p.onApproved).toHaveBeenCalledTimes(1);
  });

  it("a refusal shows the server's words and the button works again", async () => {
    m.rainDraft.mockResolvedValueOnce({ status: 409, body: { error: "Joe has changed since. Nothing was applied." } });
    show(message());
    type("Message", "My words");
    await tap("Save Gmail draft");
    expect(screen.getByRole("alert")).toHaveTextContent("Joe has changed since. Nothing was applied.");
    expect(screen.getByLabelText("Message")).toHaveValue("My words");
    none("The draft is there");
    await tap("Save Gmail draft");
    expect(m.rainDraft).toHaveBeenCalledTimes(2);
  });

  it("any other 502 shows the server's words and Try again", async () => {
    m.rainDraft.mockResolvedValueOnce({ status: 502, body: { error: "Could not reach the Traxo CRM" } });
    show(message());
    await tap("Save Gmail draft");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the Traxo CRM");
    none("The draft is there");
    await tap("Try again");
    expect(m.rainDraft).toHaveBeenCalledTimes(2);
  });

  it("offers Mail when Gmail is not connected", async () => {
    const words = "Gmail is not connected for this CRM. Open it in Mail instead, or connect Gmail.";
    m.rainDraft.mockResolvedValueOnce({ status: 409, body: { error: words } });
    const { p } = show(message({}, { material: upload() }));
    await tap("Save Gmail draft");
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.getByText("Attach deck.pdf yourself")).toBeInTheDocument();
    later(1000);
    fireEvent.click(button("Open in Mail"));
    expect(opened).toHaveLength(1);
    expect(p.onApproved).toHaveBeenCalledWith(expect.objectContaining({ via: "email" }));
    await settle();
  });

  it("a 401 signs in again and keeps the words, also of a draft that is unsure", async () => {
    m.rainDraft.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ status: 401, body: null } as never);
    const row = message();
    const first = show(row);
    type("Message", "My words");
    await tap("Save Gmail draft");
    await tap("Try again");
    expect(first.p.onUnauthorized).toHaveBeenCalledTimes(1);
    first.unmount();
    show({ ...row });
    expect(screen.getByLabelText("Message")).toHaveValue("My words");
    expect(button("The draft is there")).toBeInTheDocument();
  });
});

describe("a file", () => {
  it("goes along with a Gmail draft", async () => {
    show(message({}, { material: upload() }));
    expect(screen.getByText("deck.pdf")).toBeInTheDocument();
    await tap("Save Gmail draft");
    await settle();
    expect(m.rainDraft.mock.calls[0][1]).toMatchObject({ file: { name: "deck.pdf", base64: btoa("abc") } });
  });

  it.each<[string, Partial<Message>, Reach]>([
    ["Mail", {}, { ...REACH, gmail: false }],
    ["WhatsApp", { channel: "whatsapp", subject: null }, REACH],
    ["LinkedIn", { channel: "linkedin", subject: null }, REACH],
  ])("is the user's to attach in %s", async (_n, over, reach) => {
    show(message(over, { reach, material: upload() }));
    await settle();
    expect(screen.getByText("Attach deck.pdf yourself")).toBeInTheDocument();
  });

  it("over 3 MB is refused before it is read", async () => {
    const read = vi.spyOn(FileReader.prototype, "readAsDataURL");
    show(message({}, { material: upload("deck.pdf", 3 * 1024 * 1024 + 1) }));
    await tap("Save Gmail draft");
    expect(screen.getByRole("alert")).toHaveTextContent("Files can be up to 3 MB.");
    expect(read).not.toHaveBeenCalled();
    expect(m.rainDraft).not.toHaveBeenCalled();
  });

  it("that can no longer be read says so and requests nothing", async () => {
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (this: FileReader) {
      queueMicrotask(() => this.onerror?.(new ProgressEvent("error") as never));
    });
    show(message({}, { material: upload() }));
    await tap("Save Gmail draft");
    expect(screen.getByRole("alert")).toHaveTextContent("Could not read deck.pdf. Add it again.");
    expect(m.rainDraft).not.toHaveBeenCalled();
    expect(log).toEqual(["approving", "ended"]);
  });

  it("a link needs no line, and the slot is shown", () => {
    show(message({}, { material: { kind: "link", url: "https://docsend.com/x" } }), { onMaterial: <button type="button">File or link</button> });
    expect(screen.queryByText(/docsend/)).not.toBeInTheDocument();
    expect(button("File or link")).toBeInTheDocument();
  });
});

describe("a file from Google Drive", () => {
  const DECK = { kind: "drive" as const, id: "f1", name: "Traxo deck.pdf", modifiedTime: "2025-12-23T12:00:00.000Z", url: "https://drive.google.com/file/d/f1/view" };
  const FOREIGN = "This name belongs to another contact.";
  const whose = (foreign: boolean) => m.driveWhose.mockResolvedValue({ status: 200, body: { foreign } });
  const withDeck = (over: Partial<Message> = {}, row: Partial<RainRow> = {}) => message(over, { material: DECK, ...row });
  beforeEach(() => void whose(false));

  it("shows its name, date and an Open link before approval, and goes by its id and time", async () => {
    show(withDeck());
    await settle();
    expect(screen.getByText("Traxo deck.pdf")).toBeInTheDocument();
    expect(screen.getByText("23 Dec 2025")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Traxo deck.pdf" })).toHaveAttribute("href", DECK.url);
    expect(m.driveWhose.mock.calls).toEqual([["traxo", "p1", "Traxo deck.pdf"]]);
    expect(m.rainDraft).not.toHaveBeenCalled();
    expect(screen.queryByText(FOREIGN)).not.toBeInTheDocument();
    await tap("Save Gmail draft");
    expect(m.rainDraft.mock.calls[0][1]).toMatchObject({ driveFile: { id: "f1", name: "Traxo deck.pdf", modifiedTime: DECK.modifiedTime } });
    expect(m.rainDraft.mock.calls[0][1]).not.toHaveProperty("file");
  });

  it.each(["javascript:alert(1)", "https://evil.com/f1", ""])("does not link to %j", async (url) => {
    show(withDeck({}, { material: { ...DECK, url } }));
    await settle();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("waits to be approved until it is known whose name it has, and says so without blocking", async () => {
    const answers = held(m.driveWhose);
    show(withDeck());
    expect(button("Save Gmail draft")).toBeDisabled();
    await answers[0].reply(200, { foreign: true });
    expect(screen.getByText(FOREIGN)).toBeInTheDocument();
    expect(screen.getByText(FOREIGN).compareDocumentPosition(button("Save Gmail draft")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await quick("Save Gmail draft"); // meant for the card without the warning
    expect(m.rainDraft).not.toHaveBeenCalled();
    await tap("Save Gmail draft");
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
  });

  it("says that it is checking where the warning would be; the place stays when there is none", async () => {
    const answers = held(m.driveWhose);
    show(withDeck());
    const line = screen.getByText("Checking the file…");
    expect(line.compareDocumentPosition(button("Save Gmail draft")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const height = /min-h-\S+/.exec(line.className)?.[0];
    expect(height).toBeTruthy();
    await answers[0].reply(200, { foreign: false });
    expect(line).toBeInTheDocument();
    expect(line).toBeEmptyDOMElement();
    expect(line.className).toContain(height);
    expect(button("Save Gmail draft")).toBeEnabled();
  });

  it("the warning takes the place of that line", async () => {
    const answers = held(m.driveWhose);
    show(withDeck());
    const line = screen.getByText("Checking the file…");
    await answers[0].reply(200, { foreign: true });
    expect(line).toHaveTextContent(FOREIGN);
  });

  it.each<[string, number, object | null]>([
    ["This file is no longer in Ready to send. Choose another.", 403, null],
    ["This file changed since. Check it and approve again.", 409, { ...DECK, modifiedTime: "2025-12-24T12:00:00.000Z" }],
    ["Google Drive took too long. Try again.", 502, null],
  ])("a draft that may be there stays a question after: %s", async (error, status, file) => {
    m.rainDraft.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ status, body: { error, file } } as never);
    show(withDeck());
    await settle();
    await tap("Save Gmail draft");
    expect(screen.getByText(CHECK)).toBeInTheDocument();
    await tap("Try again");
    expect(m.rainDraft).toHaveBeenCalledTimes(2);
    expect(screen.getByText(CHECK)).toBeInTheDocument();
    expect(button("The draft is there")).toBeEnabled();
  });

  it.each<[string, number, boolean]>([
    ["This file is no longer in Ready to send. Choose another.", 403, true],
    ["Google Drive is no longer connected. Connect it again or add a file.", 409, true],
    ["Google Drive took too long. Try again.", 502, false],
  ])("has the folder read again or not after: %s", async (error, status, again) => {
    m.rainDraft.mockResolvedValueOnce({ status, body: { error, file: null } } as never);
    const onFolder = vi.fn();
    show(withDeck(), { onFolder });
    await settle();
    await tap("Save Gmail draft");
    expect(onFolder).toHaveBeenCalledTimes(again ? 1 : 0);
  });

  it("says when that could not be checked", async () => {
    m.driveWhose.mockRejectedValue(new Error("offline"));
    show(withDeck());
    await settle();
    expect(screen.getByText("Could not check whose file this is.")).toBeInTheDocument();
    expect(button("Save Gmail draft")).toBeEnabled();
  });

  it.each<[string, Partial<Message>, Reach]>([
    ["Mail", {}, { ...REACH, gmail: false }],
    ["WhatsApp", { channel: "whatsapp", subject: null }, REACH],
    ["LinkedIn", { channel: "linkedin", subject: null }, REACH],
  ])("is the user's to open and attach in %s", async (_n, over, reach) => {
    show(withDeck(over, { reach }));
    await settle();
    expect(screen.getByText("Attach Traxo deck.pdf yourself")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open file Traxo deck.pdf" })).toHaveTextContent("Open file");
  });

  it("that changed since shows as it is now and needs a new approval", async () => {
    const now = { id: "f1", name: "Traxo deck.pdf", mimeType: "application/pdf", size: 5, modifiedTime: "2025-12-24T12:00:00.000Z", url: "https://drive.google.com/file/d/f1/view?new" };
    const error = "This file changed since. Check it and approve again.";
    m.rainDraft.mockResolvedValueOnce({ status: 409, body: { error, file: now } } as never);
    const row = withDeck();
    const onFile = vi.fn();
    const { p, rerender } = show(row, { onFile });
    type("Message", "My words");
    await settle();
    await tap("Save Gmail draft");
    const material = { kind: "drive" as const, id: "f1", name: now.name, modifiedTime: now.modifiedTime, url: now.url };
    expect(onFile).toHaveBeenCalledWith(material);
    expect(p.onApproved).not.toHaveBeenCalled();
    rerender(<RainApprove {...(p as Props)} row={{ ...row, material }} />);
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent(error);
    expect(screen.getByText("24 Dec 2025")).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", now.url);
    expect(screen.getByLabelText("Message")).toHaveValue("My words");
    await quick("Save Gmail draft");
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
    await tap("Save Gmail draft");
    expect(m.rainDraft.mock.calls[1][1]).toMatchObject({ driveFile: { modifiedTime: now.modifiedTime }, body: "My words" });
  });

  it("a refusal about the file goes once another is chosen; the words stay", async () => {
    const error = "This file is no longer in Ready to send. Choose another.";
    m.rainDraft.mockResolvedValueOnce({ status: 403, body: { error, file: null } } as never);
    const row = withDeck();
    const { p, rerender } = show(row);
    type("Message", "My words");
    await settle();
    await tap("Save Gmail draft");
    expect(screen.getByRole("alert")).toHaveTextContent(error);
    rerender(<RainApprove {...(p as Props)} row={{ ...row, material: upload() }} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Message")).toHaveValue("My words");
  });
});

describe("a card that goes away", () => {
  it("keeps the edits for the same result, and starts a new result from its own words", () => {
    const row = message();
    const first = show(row);
    type("Subject", "Mine");
    type("Message", "My words");
    first.unmount();
    const again = show({ ...row });
    expect(screen.getByLabelText("Subject")).toHaveValue("Mine");
    expect(screen.getByLabelText("Message")).toHaveValue("My words");
    again.rerender(<RainApprove {...(again.p as Props)} row={message({ body: "Shorter" })} />);
    expect(screen.getByLabelText("Message")).toHaveValue("Shorter");
  });

  it("still records a draft saved meanwhile, and shown again it cannot save a second", async () => {
    const drafts = held(m.rainDraft);
    const row = message();
    const first = show(row);
    await tap("Save Gmail draft");
    first.unmount();
    show({ ...row });
    expect(button("Save Gmail draft")).toBeDisabled();
    await drafts[0].reply(200, { link: DRAFTS, subject: "New year" });
    expect(first.p.onApproved).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["approving", "approved", "ended"]);
  });

  it("shown again after a lost reply still says to check the drafts", async () => {
    const drafts = held(m.rainDraft);
    const row = message();
    const first = show(row);
    await tap("Save Gmail draft");
    first.unmount();
    await drafts[0].lose();
    show({ ...row });
    expect(screen.getByRole("alert")).toHaveTextContent(CHECK);
  });
});

// ---- changes ------------------------------------------------------------------------------------

const base = { customer: "c", estate: "traxo", memberId: "m1", memberKind: "person", memberName: "Joe Marlowe", company: "Acme", about: null, expires: 1 };
const signed = (p: object, text?: string) => ({ proposal: p as Proposal, signature: `sig-${(p as { kind: string }).kind}`, ...(text === undefined ? {} : { text }) });
const NOTE = { signed: signed({ kind: "add_note", ...base }, "Met in Taipei."), label: "add a note to Joe Marlowe" };
const STAGE = { signed: signed({ kind: "move_stage", ...base, fromStage: "new", toStage: "met" }), label: "move Joe Marlowe from new to met" };
const TICK = { signed: signed({ kind: "complete_todo", customer: "c", estate: "traxo", todoId: "t1", title: "Chase Joe", memberName: "Joe Marlowe", outcome: "Met", expires: 1 }), label: 'tick off the to-do "Chase Joe"' };
const PLANNED: PlannedChange[] = [{ kind: "add_note", text: "Met in Taipei." }, { kind: "move_stage", from: "new", to: "met" }, { kind: "complete_todo", outcome: "Met" }];
const changes = (list = PLANNED, over: object = {}) => rowOf({ kind: "changes", method: "Logged it", changes: list, finding: null, sources: [], ...over });
const prepared = (...list: object[]) => m.rainPrepare.mockResolvedValue({ status: 200, body: { ok: true, changes: list } } as never);
const acted = (status: string, message = "Done.") => ({ status: 200, body: { status, message } });
const kinds = () => m.actOnCrm.mock.calls.map((c) => c[0].proposal.kind);
async function showChanges(row = changes(), over: Partial<Props> = {}) {
  const shown = show(row, over);
  await settle();
  later(1000); // the user reads them
  return shown;
}

describe("whom a card is for", () => {
  it.each([
    ["changes", () => changes()],
    ["points", () => rowOf({ kind: "points", method: "For the call", points: ["Ask"] })],
  ])("is in the heading and the name of a card of %s", async (_, make) => {
    const row = make();
    await showChanges(row, { who: "Omar Haddad" });
    expect(screen.getByRole("heading", { name: `Omar Haddad · ${row.title}` })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: `Omar Haddad · ${row.title}` })).toBeInTheDocument();
  });
  it("is the title alone without a contact", async () => {
    const row = changes();
    await showChanges(row);
    expect(screen.getByRole("heading", { name: row.title })).toBeInTheDocument();
  });
  it("is still said on a message without a recipient", () => {
    const row = message({ to: null, channel: null });
    show(row, { who: "Omar Haddad" });
    expect(screen.getByRole("heading", { name: `Omar Haddad · ${row.title}` })).toBeInTheDocument();
  });
});

it("the message field is as tall as its text, also while it is typed", () => {
  show(message());
  const field = screen.getByLabelText("Message");
  expect(field).toHaveClass("resize-none");
  fireEvent.change(field, { target: { value: "One\n\nTwo\n" } });
  // An unseen copy of the text gives the height; jsdom has no layout to measure.
  expect(field.parentElement).toHaveAttribute("data-text", "One\n\nTwo\n");
});

describe("changes", () => {
  beforeEach(() => {
    prepared(NOTE, STAGE, TICK);
    m.actOnCrm.mockResolvedValue(acted("added"));
  });

  it("are prepared once when shown, all ticked, with what each does in full", async () => {
    const { p } = await showChanges();
    expect(m.rainPrepare.mock.calls).toEqual([["traxo", p.row.sealed]]);
    for (const box of screen.getAllByRole("checkbox")) expect(box).toBeChecked();
    expect(screen.getByLabelText(/^Add a note to Joe Marlowe/)).toBeInTheDocument();
    expect(screen.getByText("Met in Taipei.")).toBeInTheDocument();
    expect(screen.getByText("Met")).toBeInTheDocument();
    expect(button("Make these changes")).toBeEnabled();
    expect(m.actOnCrm).not.toHaveBeenCalled();
  });

  it("name the button by how many are ticked", async () => {
    await showChanges();
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    expect(button("Make this change")).toBeInTheDocument();
    fireEvent.click(boxes[2]);
    await tap("Got it");
    expect(m.actOnCrm).not.toHaveBeenCalled();
    expect(log.filter((l) => l === "applied")).toHaveLength(1);
  });

  it("go one after another in order, once however fast the taps, then the row is applied", async () => {
    const acts = held(m.actOnCrm);
    const { p } = await showChanges();
    await act(async () => {
      button("Make these changes").click();
      button("Make these changes").click();
    });
    expect(kinds()).toEqual(["add_note"]);
    for (const control of [...screen.getAllByRole("button"), ...screen.getAllByRole("checkbox")]) expect(control).toBeDisabled();
    expect(m.actOnCrm.mock.calls[0][0]).toEqual({ estate: "traxo", ...NOTE.signed });
    await acts[0].reply(200, { status: "added", message: "Done. Note added." });
    expect(screen.getByText("Done. Note added.")).toBeInTheDocument();
    await acts[1].reply(200, { status: "moved", message: "Done. Moved." });
    expect(p.onApplied).not.toHaveBeenCalled();
    await acts[2].reply(200, { status: "set", message: "Done. Ticked off." });
    expect(kinds()).toEqual(["add_note", "move_stage", "complete_todo"]);
    expect(log).toEqual(["approving", "applied", "changed", "ended"]);
    await settle();
  });

  it("only the ticked ones are sent", async () => {
    await showChanges();
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    await tap("Make these changes");
    expect(kinds()).toEqual(["add_note", "complete_todo"]);
  });

  it("research goes with every finding and its summary, and shows its sources as links", async () => {
    const proposal = {
      kind: "apply_research", customer: "c", estate: "traxo", person: { id: "p1", name: "Joe Marlowe" }, company: null, identity: "Same firm",
      findings: [
        { id: "f1", target: "person", field: "title", from: "CIO", to: "CEO", source: "https://acme.com/team" },
        { id: "f2", target: "person", field: "phone", from: null, to: "+65 1", source: "https://acme.com/joe" },
      ],
      summarySources: ["https://news.example/a"], logMemberId: null, addsToPipeline: "family_office", expires: 1,
    };
    prepared({ signed: signed(proposal, "Runs Acme."), label: "save research about Joe Marlowe and add them to the pipeline" });
    await showChanges(changes([{ kind: "save_research", proposal: proposal as never, summary: "Runs Acme." }], { finding: "Now CEO.", sources: ["https://acme.com/about", "javascript:alert(1)"] }));
    expect(screen.getByText("Title: CIO → CEO")).toBeInTheDocument();
    expect(screen.getByText("Phone: +65 1")).toBeInTheDocument();
    expect(screen.getByText("Runs Acme.")).toBeInTheDocument();
    expect(screen.getByText("Now CEO.")).toBeInTheDocument();
    expect(screen.getByText("Adds Joe Marlowe to the pipeline as family office.")).toBeInTheDocument();
    const links = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(links).toEqual(["https://acme.com/about", "https://acme.com/team", "https://acme.com/joe", "https://news.example/a"]);
    await tap("Make this change");
    expect(m.actOnCrm.mock.calls[0][0]).toEqual({ estate: "traxo", proposal, signature: "sig-apply_research", text: "Runs Acme.", ticked: ["f1", "f2"] });
  });

  it("shows old and new details, and the dates of a To Do", async () => {
    prepared(
      { signed: signed({ kind: "update_details", customer: "c", estate: "traxo", target: { type: "person", id: "p1" }, targetName: "Joe", company: null, changes: [{ field: "email", from: null, to: "joe@acme.com" }], logMemberId: "m1", addsToPipeline: null, expires: 1 }), label: "change email of Joe" },
      { signed: signed({ kind: "add_todo", ...base, title: "Call Joe", dueDate: "2027-01-05", aboutPersonId: null }), label: 'add the to-do "Call Joe"' },
      { signed: signed({ kind: "move_todo", customer: "c", estate: "traxo", todoId: "t1", title: "Chase Joe", memberName: "Joe", fromDate: null, toDate: "2027-01-09", expires: 1 }), label: 'move the to-do "Chase Joe" to 9 Jan 2027' },
    );
    await showChanges();
    expect(screen.getByText("Email: (empty) → joe@acme.com")).toBeInTheDocument();
    expect(screen.getByText("Joe Marlowe · 5 Jan 2027")).toBeInTheDocument();
    expect(screen.getByText("No date → 9 Jan 2027")).toBeInTheDocument();
  });

  it.each([
    ["refused", { status: 200, body: { status: "changed", message: "Joe is now in Passed; nothing changed." } }, "Joe is now in Passed; nothing changed."],
    ["already as somebody else left it", { status: 200, body: { status: "unchanged", message: "Nothing saved. Title changed in the meantime." } }, "Nothing saved. Title changed in the meantime."],
    ["not taken", { status: 400, body: { error: "Note is too long" } }, "Note is too long"],
  ])("stop at the second one %s; approving again goes on from there without preparing again", async (_n, reply, words) => {
    m.actOnCrm.mockResolvedValueOnce(acted("added") as never);
    m.actOnCrm.mockResolvedValueOnce(reply as never);
    const { p } = await showChanges();
    await tap("Make these changes");
    expect(kinds()).toEqual(["add_note", "move_stage"]);
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.getAllByRole("checkbox")[0]).toBeDisabled();
    expect(log).toEqual(["approving", "changed", "ended"]);
    none("Change");
    await tap("Make these changes");
    expect(kinds()).toEqual(["add_note", "move_stage", "move_stage", "complete_todo"]);
    expect(m.rainPrepare).toHaveBeenCalledTimes(1);
    expect(p.onApplied).toHaveBeenCalledTimes(1);
  });

  const CONTACT = "Check the contact before trying again.";
  const unsure: [string, () => Promise<unknown>][] = [
    ["lost", () => Promise.reject(new Error("timeout"))],
    ["a 502 with words", () => Promise.resolve({ status: 502, body: { error: "Could not reach the Traxo CRM" } })],
    ["a 504", () => Promise.resolve({ status: 504, body: null })],
    ["a 200 that cannot be read", () => Promise.resolve({ status: 200, body: null })],
  ];
  it.each(unsure)("%s on the first: the warning stays when shown again, nothing is prepared again, and Try again sends the same", async (_n, reply) => {
    m.actOnCrm.mockImplementationOnce(reply as never);
    const row = changes();
    const first = await showChanges(row);
    await tap("Make these changes");
    expect(screen.getByRole("alert")).toHaveTextContent(CONTACT);
    // Read again now, the list could close the row as changed elsewhere.
    expect(log).toEqual(["approving", "ended"]);
    first.unmount();
    const { p } = await showChanges({ ...row });
    expect(screen.getByRole("alert")).toHaveTextContent(CONTACT);
    expect(m.rainPrepare).toHaveBeenCalledTimes(1);
    for (const name of ["Make these changes", "Change"]) none(name);
    for (const box of screen.getAllByRole("checkbox")) expect(box).toBeDisabled();
    await tap("Try again");
    expect(m.actOnCrm.mock.calls[1][0]).toEqual(m.actOnCrm.mock.calls[0][0]);
    expect(kinds()).toEqual(["add_note", "add_note", "move_stage", "complete_todo"]);
    expect(p.onApplied).toHaveBeenCalledTimes(1);
    expect(p.onChanged).toHaveBeenCalledTimes(1);
  });

  it("It was made marks it done, sends the rest once, and never the unsure one again", async () => {
    m.actOnCrm.mockRejectedValueOnce(new Error("timeout"));
    const { p } = await showChanges();
    await tap("Make these changes");
    later(1000);
    await act(async () => {
      button("It was made").click();
      button("It was made").click();
    });
    expect(kinds()).toEqual(["add_note", "move_stage", "complete_todo"]);
    expect(p.onApplied).toHaveBeenCalledTimes(1);
  });

  it("Skip with an unsure change closes the row as applied and has the list read again", async () => {
    m.actOnCrm.mockRejectedValueOnce(new Error("timeout"));
    const { p } = await showChanges();
    await tap("Make these changes");
    await tap("Skip");
    expect(p.onSkip).not.toHaveBeenCalled();
    expect(log).toEqual(["approving", "ended", "approving", "applied", "changed", "ended"]);
  });

  it("unchanged is done for a change that was unsure", async () => {
    prepared(NOTE);
    m.actOnCrm.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(acted("unchanged", "Nothing changed.") as never);
    const { p } = await showChanges();
    await tap("Make this change");
    await tap("Try again");
    expect(p.onApplied).toHaveBeenCalledTimes(1);
  });

  it("an unsure change refused on Try again can be left out, and is still never prepared again", async () => {
    m.actOnCrm.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(acted("missing", "Joe is no longer there.") as never);
    const row = changes();
    const first = await showChanges(row);
    await tap("Make these changes");
    await tap("Try again");
    expect(screen.getByRole("alert")).toHaveTextContent("Joe is no longer there.");
    none("It was made");
    first.unmount();
    await showChanges({ ...row });
    expect(m.rainPrepare).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    await tap("Make these changes");
    expect(kinds()).toEqual(["add_note", "add_note", "move_stage", "complete_todo"]);
  });

  it("a 401 on Try again keeps it unsure", async () => {
    m.actOnCrm.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ status: 401, body: null } as never);
    const { p } = await showChanges();
    await tap("Make these changes");
    await tap("Try again");
    expect(p.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(button("It was made")).toBeInTheDocument();
  });

  it("research with nothing to save is left out; with nothing left there is Got it", async () => {
    const empty = {
      signed: signed({ kind: "apply_research", customer: "c", estate: "traxo", person: { id: "p1", name: "Joe" }, company: null, identity: "Same firm", findings: [], summarySources: [], logMemberId: null, addsToPipeline: null, expires: 1 }, "Nothing much."),
      label: "save research about Joe",
    };
    prepared(empty, TICK);
    const first = await showChanges();
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.queryByText(/Save research/)).not.toBeInTheDocument();
    first.unmount();
    prepared(empty);
    const { p } = await showChanges();
    await tap("Got it");
    expect(m.actOnCrm).not.toHaveBeenCalled();
    expect(p.onApplied).toHaveBeenCalledTimes(1);
  });

  it("partly done: Skip closes the row as applied, and showing it again prepares nothing", async () => {
    m.actOnCrm.mockResolvedValueOnce(acted("added") as never).mockResolvedValueOnce(acted("changed", "No") as never);
    const row = changes();
    const first = await showChanges(row);
    await tap("Make these changes");
    first.unmount();
    const { p } = await showChanges({ ...row });
    expect(m.rainPrepare).toHaveBeenCalledTimes(1);
    expect(button("Make these changes")).toBeInTheDocument();
    await tap("Skip");
    expect(p.onApplied).toHaveBeenCalledTimes(1);
    expect(p.onSkip).not.toHaveBeenCalled();
  });

  it("one that was partly left alone is read before anything goes on", async () => {
    prepared(NOTE);
    m.actOnCrm.mockResolvedValue(acted("partly", "Updated Title. Email changed in the meantime and was left alone.") as never);
    const { p } = await showChanges();
    await tap("Make this change");
    expect(screen.getByText(/Email changed in the meantime/)).toBeInTheDocument();
    expect(p.onApplied).not.toHaveBeenCalled();
    await tap("Got it");
    expect(m.actOnCrm).toHaveBeenCalledTimes(1);
    expect(p.onApplied).toHaveBeenCalledTimes(1);
  });

  it("that went stale show why, and cannot be approved", async () => {
    m.rainPrepare.mockResolvedValue({ status: 200, body: { ok: false, stale: "Joe has changed since. Nothing was applied." } });
    await showChanges();
    expect(screen.getByText("Joe has changed since. Nothing was applied.")).toBeInTheDocument();
    for (const name of ["Make these changes", "Make this change", "Got it", "Try again"]) none(name);
    expect(button("Skip")).toBeEnabled();
  });

  it("that could not be prepared can be tried again", async () => {
    m.rainPrepare.mockRejectedValueOnce(new Error("timeout"));
    await showChanges();
    none("Make these changes");
    await tap("Try again");
    expect(button("Make these changes")).toBeInTheDocument();
    expect(m.rainPrepare).toHaveBeenCalledTimes(2);
  });

  it("that expired unsent are prepared again", async () => {
    m.actOnCrm.mockResolvedValueOnce({ status: 403, body: { error: "This change has expired. Ask again." } });
    await showChanges();
    await tap("Make these changes");
    expect(screen.getByRole("alert")).toHaveTextContent("These changes have expired. Try again.");
    await tap("Try again");
    expect(button("Make these changes")).toBeEnabled();
    expect(m.rainPrepare).toHaveBeenCalledTimes(2);
  });

  it("that expired half-way are not prepared again: the done ones would be offered twice", async () => {
    m.actOnCrm.mockResolvedValueOnce(acted("added") as never).mockResolvedValueOnce({ status: 403, body: { error: "This change has expired. Ask again." } });
    await showChanges();
    await tap("Make these changes");
    expect(screen.getByRole("alert")).toHaveTextContent("The rest has expired. Skip it, then direct this To Do again.");
    none("Try again");
    expect(m.rainPrepare).toHaveBeenCalledTimes(1);
  });

  it("wait while Ask has a write under way, and tell Ask of their own", async () => {
    const acts = held(m.actOnCrm);
    const reportBusy = vi.fn();
    const { p, rerender } = await showChanges();
    const page = (askBusy: boolean) => (
      <AskPageContext.Provider value={{ askBusy, above: "pill", reportBusy }}><RainApprove {...(p as Props)} /></AskPageContext.Provider>
    );
    rerender(page(true));
    await settle();
    expect(button("Make these changes")).toBeDisabled();
    rerender(page(false));
    await tap("Make these changes");
    expect(acts).toHaveLength(1);
    expect(reportBusy).toHaveBeenLastCalledWith(expect.any(String), true);
  });

  it("are prepared again when shown later, once under StrictMode, keeping what was unticked", async () => {
    const row = changes();
    const first = await showChanges(row);
    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    first.unmount();
    m.rainPrepare.mockClear();
    render(<React.StrictMode><RainApprove {...(first.p as Props)} row={row} /></React.StrictMode>);
    await settle();
    expect(m.rainPrepare).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("checkbox").map((b) => (b as HTMLInputElement).checked)).toEqual([true, false, true]);
  });

  it("finish and are recorded when the card goes away meanwhile", async () => {
    const acts = held(m.actOnCrm);
    const row = changes();
    const first = await showChanges(row);
    await tap("Make these changes");
    first.unmount();
    await showChanges({ ...row });
    expect(button("Make these changes")).toBeDisabled();
    for (let i = 0; i < 3; i++) await acts[i].reply(200, { status: "set", message: "Done." });
    expect(first.p.onApplied).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["approving", "applied", "changed", "ended"]);
    expect(m.rainPrepare).toHaveBeenCalledTimes(1);
  });

  it("a 401 signs in again, from preparing and from a change", async () => {
    m.rainPrepare.mockResolvedValueOnce({ status: 401, body: null } as never);
    const { p } = await showChanges();
    expect(p.onUnauthorized).toHaveBeenCalledTimes(1);
    await tap("Try again");
    m.actOnCrm.mockResolvedValueOnce({ status: 401, body: null } as never);
    await tap("Make these changes");
    expect(p.onUnauthorized).toHaveBeenCalledTimes(2);
    expect(kinds()).toEqual(["add_note"]);
    expect(p.onApplied).not.toHaveBeenCalled();
    expect(button("Make these changes")).toBeEnabled();
  });
});

describe("points and cannot", () => {
  it("points have Got it, once", async () => {
    const { p } = show(rowOf({ kind: "points", method: "For the call", points: ["Ask about Q1"] }));
    expect(screen.getByText("Ask about Q1")).toBeInTheDocument();
    act(() => {
      button("Got it").click();
      button("Got it").click();
    });
    expect(p.onApplied).toHaveBeenCalledTimes(1);
    expect(m.rainPrepare).not.toHaveBeenCalled();
    await settle();
  });

  it("cannot with nothing to change has Got it; with a new date it is a change that can be unticked", async () => {
    const plain = show(rowOf({ kind: "cannot", method: "Waiting for the video.", changes: [] }));
    expect(screen.getByText("Waiting for the video.")).toBeInTheDocument();
    expect(button("Got it")).toBeInTheDocument();
    expect(m.rainPrepare).not.toHaveBeenCalled();
    plain.unmount();
    prepared(TICK);
    await showChanges(rowOf({ kind: "cannot", method: "Too early.", changes: [{ kind: "move_todo", from: null, to: "2027-01-09" }] }));
    expect(button("Make this change")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(button("Got it")).toBeInTheDocument();
  });
});

describe("Change and Skip", () => {
  it("Skip and Change ask the server nothing", async () => {
    const { p } = show(message());
    await tap("Change");
    expect(button("Do it again")).toBeDisabled();
    type("What should change?", "  ");
    expect(button("Do it again")).toBeDisabled();
    type("What should change?", " Shorter ");
    await tap("Do it again");
    expect(p.onChange).toHaveBeenCalledWith("Shorter");
    await tap("Skip");
    expect(p.onSkip).toHaveBeenCalledTimes(1);
    for (const call of [m.rainDraft, m.rainPrepare, m.actOnCrm, m.rainWork]) expect(call).not.toHaveBeenCalled();
    expect(within(document.body).queryByText(/\bsent\b/i)).not.toBeInTheDocument();
  });

  it("keeps the words of a Change while the card is away, for this result only", async () => {
    const row = message();
    const first = show(row);
    await tap("Change");
    type("What should change?", "Shorter");
    first.unmount();
    const again = show({ ...row });
    expect(screen.getByLabelText("What should change?")).toHaveValue("Shorter");
    again.rerender(<RainApprove {...(again.p as Props)} row={message({ body: "New" })} />);
    expect(screen.queryByLabelText("What should change?")).not.toBeInTheDocument();
  });

  it("says that edits will be replaced, only when there are any", async () => {
    show(message());
    await tap("Change");
    expect(screen.queryByText("Your edits will be replaced.")).not.toBeInTheDocument();
    type("Message", "Mine");
    expect(screen.getByText("Your edits will be replaced.")).toBeInTheDocument();
    type("Message", EMAIL.body);
    expect(screen.queryByText("Your edits will be replaced.")).not.toBeInTheDocument();
    type("Subject", "Mine");
    expect(screen.getByText("Your edits will be replaced.")).toBeInTheDocument();
    await tap("Change");
    expect(screen.queryByText("Your edits will be replaced.")).not.toBeInTheDocument();
  });

  it("shows nothing for a row without a result", () => {
    expect(show(message({}, { sealed: null })).container).toBeEmptyDOMElement();
  });
});

describe("a card that takes the place of another", () => {
  const second = (result: RainResult = EMAIL): RainRow => {
    const row = rowOf(result, { todoId: "t2" });
    return { ...row, sealed: { ...row.sealed!, todoId: "t2", seal: "s2" } };
  };
  const mail = { ...REACH, gmail: false };
  /** The page: whatever ends a row brings the next one on screen, still inside the tap. */
  function Run({ rows, p, keyed }: { rows: RainRow[]; p: Props; keyed?: boolean }) {
    const [at, setAt] = useState(0);
    const next = () => setAt((n) => n + 1);
    if (!rows[at]) return null;
    return (
      <RainApprove
        key={keyed ? rows[at].todoId : "one"} {...p} row={rows[at]}
        onApproved={(h) => (p.onApproved(h), next())} onApplied={() => (p.onApplied(), next())}
        onSkip={() => (p.onSkip(), next())} onChange={(w) => (p.onChange(w), next())}
      />
    );
  }
  function run(rows: RainRow[], keyed = false) {
    const { p, unmount } = show(rows[0]);
    unmount();
    render(<Run rows={rows} p={p as Props} keyed={keyed} />);
    return p;
  }

  it.each<[string, RainRow]>([
    ["Got it", rowOf({ kind: "points", method: "P", points: ["One"] })],
    ["Open in Mail", message({}, { reach: mail })],
    ["Open in WhatsApp", message({ channel: "whatsapp", subject: null })],
    ["Skip", message()],
  ])("ignores the second tap on %s, looks normal, and works after the pause", async (name, row) => {
    for (const keyed of [false, true]) {
      m.rainDraft.mockClear();
      const p = run([{ ...row, sealed: { ...row.sealed! } }, second()], keyed);
      const before = opened.length;
      await tap(name);
      const approveNext = button("Save Gmail draft");
      expect(approveNext).toBeEnabled();
      expect(approveNext).not.toHaveAttribute("aria-disabled");
      const skips = vi.mocked(p.onSkip).mock.calls.length;
      later(499);
      await quick("Save Gmail draft");
      await quick("Skip");
      expect(m.rainDraft).not.toHaveBeenCalled();
      expect(p.onSkip).toHaveBeenCalledTimes(skips);
      expect(opened.length - before).toBeLessThanOrEqual(1);
      later(1);
      await quick("Save Gmail draft");
      expect(m.rainDraft).toHaveBeenCalledTimes(1);
      cleanup();
      later(1000);
    }
  });

  it("unticks nothing and does nothing again either", async () => {
    prepared(NOTE);
    const p = run([message(), second({ kind: "changes", method: "M", changes: PLANNED, finding: null, sources: [] })]);
    await tap("Skip");
    await settle();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).toBeChecked();
    later(500);
    await tap("Change");
    type("What should change?", "Shorter");
    await tap("Do it again");
    expect(p.onChange).toHaveBeenCalledWith("Shorter");
  });

  it("also when a new result of the same row replaces the old", async () => {
    const row = message();
    const { p, rerender } = show(row);
    rerender(<RainApprove {...(p as Props)} row={{ ...row, sealed: { ...row.sealed!, seal: "new" } }} />);
    await quick("Save Gmail draft");
    expect(m.rainDraft).not.toHaveBeenCalled();
    later(500);
    await quick("Save Gmail draft");
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
  });

  it("holds under StrictMode, and the first card needs no pause", async () => {
    const row = message();
    const { p, unmount } = show(row);
    unmount();
    render(<React.StrictMode><Run rows={[row, second()]} p={p as Props} /></React.StrictMode>);
    await quick("Skip");
    expect(p.onSkip).toHaveBeenCalledTimes(1);
    await quick("Skip");
    expect(p.onSkip).toHaveBeenCalledTimes(1);
  });

  // Without signal a request fails at once, so the question is there before the second tap lands.
  it("a second tap does not answer a question that has just appeared", async () => {
    m.rainDraft.mockRejectedValue(new Error("offline"));
    const { p, unmount } = show(message());
    await tap("Save Gmail draft");
    await quick("The draft is there");
    expect(p.onApproved).not.toHaveBeenCalled();
    later(500);
    await quick("The draft is there");
    expect(p.onApproved).toHaveBeenCalledTimes(1);
    unmount();

    prepared(NOTE, STAGE, TICK);
    m.actOnCrm.mockRejectedValue(new Error("offline"));
    await showChanges();
    await tap("Make these changes");
    await quick("It was made");
    expect(kinds()).toEqual(["add_note"]);
    // Going on, the next change is lost too: its question is another one.
    await tap("It was made");
    await quick("It was made");
    expect(kinds()).toEqual(["add_note", "move_stage"]);
  });
});

describe("a button that appears or changes meaning under the finger", () => {
  const LOST = () => Promise.reject(new Error("offline"));

  it("changes that appear do not take a tap meant for what was there", async () => {
    prepared(NOTE);
    m.actOnCrm.mockResolvedValue(acted("added"));
    const { unmount } = show(changes());
    await settle();
    await quick("Make this change");
    expect(m.actOnCrm).not.toHaveBeenCalled();
    unmount();
    later(1000);

    m.rainPrepare.mockResolvedValueOnce({ status: 502, body: null } as never);
    await showChanges();
    await tap("Try again");
    await settle();
    await quick("Make this change");
    expect(m.actOnCrm).not.toHaveBeenCalled();
    later(500);
    await quick("Make this change");
    expect(m.actOnCrm).toHaveBeenCalledTimes(1);
  });

  it("Skip does not take the second tap on Try again, whose button went", async () => {
    m.rainPrepare.mockResolvedValueOnce({ status: 502, body: null } as never);
    held(m.rainPrepare);
    const { p } = await showChanges();
    await tap("Try again");
    await quick("Skip");
    expect(p.onSkip).not.toHaveBeenCalled();
  });

  it("Mail is not opened by a second tap when Gmail turns out not to be connected", async () => {
    m.rainDraft.mockResolvedValue({ status: 409, body: { error: "Gmail is not connected for Traxo." } } as never);
    const { p } = show(message());
    await tap("Save Gmail draft");
    await quick("Open in Mail");
    expect(opened).toEqual([]);
    expect(p.onApproved).not.toHaveBeenCalled();
    await tap("Open in Mail");
    expect(p.onApproved).toHaveBeenCalledTimes(1);
  });

  it("a failed LinkedIn copy is not tried again by a second tap", async () => {
    writeText.mockRejectedValueOnce(new Error("no"));
    const { p } = show(message({ channel: "linkedin", subject: null }));
    await tap("Copy and open LinkedIn");
    await quick("Copy the text");
    expect(p.onApproved).not.toHaveBeenCalled();
    await tap("Copy the text");
    expect(p.onApproved).toHaveBeenCalledTimes(1);
  });

  it("Got it does not take the second tap on a change that was partly made", async () => {
    prepared(NOTE);
    m.actOnCrm.mockResolvedValue(acted("partly", "Saved, but not logged."));
    const { p } = await showChanges();
    await tap("Make this change");
    await quick("Got it");
    expect(p.onApplied).not.toHaveBeenCalled();
    await tap("Got it");
    expect(p.onApplied).toHaveBeenCalledTimes(1);
  });

  it("the question that comes back after Try again is not answered by a second tap", async () => {
    m.rainDraft.mockImplementation(LOST);
    const { p } = show(message());
    await tap("Save Gmail draft");
    await tap("Try again");
    await quick("The draft is there");
    expect(p.onApproved).not.toHaveBeenCalled();
  });

  it("Do it again, with kept words, does not take the second tap on Change", async () => {
    const { p } = show(message());
    await tap("Change");
    type("What should change?", "Shorter");
    await tap("Change");
    await tap("Change");
    await quick("Do it again");
    expect(p.onChange).not.toHaveBeenCalled();
    await tap("Do it again");
    expect(p.onChange).toHaveBeenCalledWith("Shorter");
  });

  it("a first result that arrives while the place is on screen gets the pause", async () => {
    const row = message();
    const { p, rerender } = show({ ...row, sealed: null });
    later(1000);
    rerender(<RainApprove {...(p as Props)} row={row} />);
    await quick("Save Gmail draft");
    expect(m.rainDraft).not.toHaveBeenCalled();
    await tap("Save Gmail draft");
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
  });

  it("the rest of a pause outlives a remount, for a new card and for a new question", async () => {
    const row = message();
    const first = show(message());
    first.rerender(<RainApprove {...(first.p as Props)} row={{ ...row, sealed: { ...row.sealed!, seal: "new" } }} />);
    later(200);
    first.unmount();
    const again = show({ ...row, sealed: { ...row.sealed!, seal: "new" } });
    later(299);
    await quick("Save Gmail draft");
    expect(m.rainDraft).not.toHaveBeenCalled();
    later(1);
    m.rainDraft.mockImplementation(LOST);
    await quick("Save Gmail draft");
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
    again.unmount();
    const { p } = show(again.p.row);
    await quick("The draft is there");
    expect(p.onApproved).not.toHaveBeenCalled();
    later(500);
    await quick("The draft is there");
    expect(p.onApproved).toHaveBeenCalledTimes(1);
  });

  it("a card that goes does not bring Sent, in the list below it, under a second tap", async () => {
    m.todoAction.mockResolvedValue({ status: 401, body: null } as never);
    const waiting = message({}, { todoId: "t9", phase: "to_send", handed: { via: "email", subject: "S", body: "B", link: null } });
    const next = message();
    const { p, unmount } = show(message());
    unmount();
    later(1000);
    const page = (row: RainRow) => (
      <>
        <RainApprove {...(p as Props)} row={row} />
        <RainWaiting {...(p as Props)} rows={[waiting]} onSent={vi.fn()} />
      </>
    );
    const { rerender } = render(page(message()));
    rerender(page({ ...next, sealed: { ...next.sealed!, seal: "next" } }));
    await quick("Sent");
    expect(m.todoAction).not.toHaveBeenCalled();
    await tap("Sent");
    expect(m.todoAction).toHaveBeenCalledTimes(1);
  });
});
