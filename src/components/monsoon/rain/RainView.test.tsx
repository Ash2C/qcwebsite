// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_UPLOAD, type RainPlan } from "@/lib/monsoon/rain/types";
import * as api from "../api";
import type { Todo } from "../api";
import { AskPageContext } from "../askPage";
import type { TodosState } from "../TodoPanel";
import { addDays, localToday } from "../todoDates";
import FileOrLink, { readLink, refuseFile } from "./FileOrLink";
import * as sight from "./inSight";
import RainView from "./RainView";
import * as store from "./rainStore";
import { resetRain } from "./useRain";

vi.mock("../api", () => ({
  rainPlan: vi.fn(), rainDirect: vi.fn(), rainWork: vi.fn(), researchContact: vi.fn(), rainPrepare: vi.fn(), rainDraft: vi.fn(), rainReach: vi.fn(),
  actOnCrm: vi.fn(), todoAction: vi.fn(), loadClaudeKey: vi.fn(), loadTodos: vi.fn(),
  loadSendFolder: vi.fn(), drivePicker: vi.fn(), addDriveFiles: vi.fn(), disconnectDrive: vi.fn(), driveWhose: vi.fn(),
}));
vi.mock("./inSight", () => ({ isInSight: vi.fn(), useOffScreen: vi.fn() })); // no layout here; see inSight.test.tsx
vi.mock("./rainStore", () => ({ loadRain: vi.fn(), keepRain: vi.fn(), sweepRain: vi.fn() }));
const m = vi.mocked(api);

const TODAY = localToday();
const TRIAGE = "triage: LP fit, introducer, or remove";
const todo = (id: string, over: Partial<Todo> = {}): Todo => ({
  id, title: `Title ${id}`, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null,
  owner: null, mine: true, due: "undated", contact: null, ...over,
});
const contact = (name: string) => ({
  memberId: "m", memberKind: "person" as const, name, company: null, personId: `p-${name}`, orgId: null, aboutPersonId: null, aboutName: null,
  stage: "s", stageLabel: "S", priority: null, lastAction: null,
});
const plan = (todoId: string, kind: RainPlan["kind"] = "message", words = `Plan ${todoId}`, needsFile = false): RainPlan => ({ todoId, kind, plan: words, needsFile });
const listOf = (open: Todo[], over: Partial<TodosState> = {}): TodosState => ({ estate: "traxo", ready: true, open, done: [], form: null, loadedAt: 1, ...over });
const estateOf = (key: string) => ({ key, label: key, defaultRole: "r", available: true, todos: true, roles: [] });

let clock = 0;
let works: { id: string; body: api.RainWorkBody; reply(status: number, body: unknown): Promise<void> }[];
const on = { onClose: vi.fn(), onUnauthorized: vi.fn(), onChanged: vi.fn() };
const page = (state: TodosState, key = "traxo", readFailed = false) => (
  <RainView key={key} estate={estateOf(key)} personId="me" todos={state} readFailed={readFailed} {...on} />
);
async function show(open: Todo[], plans: RainPlan[] = []) {
  m.rainPlan.mockResolvedValue({ status: 200, body: { plans } } as never);
  const view = render(page(listOf(open)));
  await act(async () => {});
  return view;
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const none = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
/** A second tap, right after the first. */
const quick = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const tap = (name: string | RegExp) => ((clock += 1000), quick(name));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const start = () => tap(/^Make it Rain ·/);

const REACH = { gmail: false, email: true, whatsapp: "https://wa.me/6591234567", linkedin: null, mailto: "mailto:joe@acme.com" };
const sealed = (id: string, result: unknown) => ({ sealed: { todoId: id, title: `Title ${id}`, result, seal: id, personId: null, expires: 1 }, reach: REACH });
const points = (id: string) => sealed(id, { kind: "points", method: `Method ${id}`, points: ["One"] });
const mail = (id: string, channel = "email") =>
  sealed(id, { kind: "message", method: `Method ${id}`, channel, subject: "Hello", body: `Body ${id}`, to: { personId: "p", name: `Joe ${id}` }, found: false, threadId: null, note: null });

beforeEach(() => {
  resetRain();
  vi.resetAllMocks();
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  clock += 10_000;
  works = [];
  m.rainWork.mockImplementation(((_: string, body: api.RainWorkBody) =>
    new Promise((resolve) => works.push({ id: body.id, body, reply: (status, reply) => act(async () => resolve({ status, body: reply })) }))) as never);
  m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "Nothing" } } as never);
  m.loadClaudeKey.mockResolvedValue({ status: 200, body: { key: { status: "ok" } } } as never);
  m.loadSendFolder.mockResolvedValue({ status: 200, body: { state: "off" } });
  m.rainReach.mockResolvedValue({ status: 200, body: { ok: true, reach: REACH } });
  vi.mocked(sight).isInSight.mockReturnValue(true);
  vi.mocked(sight).useOffScreen.mockReturnValue(false);
  vi.mocked(store).loadRain.mockResolvedValue(null);
  vi.mocked(store).keepRain.mockResolvedValue(undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const triage = ["a", "b", "c"].map((id) => todo(id, { title: TRIAGE, contact: contact(`Person ${id}`) }));
const triagePlans = ["a", "b", "c"].map((id) => plan(id, "triage", "Research; suggest a type"));

describe("the list it works on", () => {
  it("shows loading until the list was really read, never an empty page", async () => {
    const view = render(page(listOf([todo("a")], { loadedAt: undefined })));
    await act(async () => {});
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(m.rainPlan).not.toHaveBeenCalled();
    view.rerender(page(listOf([todo("a")])));
    await act(async () => {});
    expect(screen.getByText("Title a")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });

  it("shows loading until the kept state is in", async () => {
    let arrive!: (v: null) => void;
    vi.mocked(store).loadRain.mockReturnValue(new Promise((r) => (arrive = r)));
    await show([todo("a")]);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await act(async () => arrive(null));
    expect(screen.getByText("Title a")).toBeInTheDocument();
  });

  it("takes only the viewer's own To Dos", async () => {
    await show([todo("a"), todo("b", { mine: false, owner: "XY" })]);
    expect(screen.getByText("Title a")).toBeInTheDocument();
    expect(screen.queryByText("Title b")).not.toBeInTheDocument();
  });

  it("one render with the new CRM's key and the old CRM's list closes nothing", async () => {
    const view = await show([todo("a")], [plan("a")]);
    await tap("Use plan: Title a");
    await start();
    await works[0].reply(200, points("a"));
    const old = listOf([todo("a")]);
    view.rerender(page(old, "zeroone")); // the commit between the switch and the reset
    await act(async () => {});
    expect(screen.queryByText("Title a")).not.toBeInTheDocument();
    view.rerender(page(listOf([todo("z")], { estate: "zeroone" }), "zeroone"));
    await act(async () => {});
    expect(screen.getByText("Title z")).toBeInTheDocument();
    view.rerender(page(listOf([todo("z")], { estate: "zeroone" }), "traxo"));
    await act(async () => {});
    expect(screen.queryByText("Title z")).not.toBeInTheDocument();
    view.rerender(page(old));
    await act(async () => {});
    expect(screen.getByText("Method a")).toBeInTheDocument(); // the result is still there
  });

  it("reads the list on opening; a failed read keeps the old list and says so", async () => {
    const view = await show([todo("a")]);
    expect(on.onChanged).toHaveBeenCalledTimes(1);
    view.rerender(page(listOf([todo("a")]), "traxo", true));
    expect(screen.getByText("Title a")).toBeInTheDocument();
    expect(screen.getByText("Could not refresh the list.")).toBeInTheDocument();
    await tap("Retry");
    expect(on.onChanged).toHaveBeenCalledTimes(2);
  });

  it("a first read that fails offers Retry and does not load for ever", async () => {
    render(page(listOf([], { estate: null, ready: null, loadedAt: undefined }), "traxo", true));
    await act(async () => {});
    expect(button("Retry")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });
});

describe("the Drive folder", () => {
  const files = [{ id: "f", name: "Deck.pdf", mimeType: "application/pdf", size: 1, modifiedTime: "2026-12-28T10:00:00.000Z", url: "" }];
  const inFolder = (reply: object) => m.loadSendFolder.mockResolvedValue({ status: 200, body: reply } as never);

  it("comes in below the To Dos and above the main button, and changes nothing else on the page", async () => {
    const html = (page: { container: HTMLElement }) => page.container.innerHTML.replace(/_r_\w+_/g, ""); // React's ids go up
    const without = html(await show([todo("a"), todo("b")], [plan("a")]));
    cleanup();
    resetRain();
    let arrive!: (v: unknown) => void;
    m.loadSendFolder.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    const view = await show([todo("a"), todo("b")], [plan("a")]);
    expect(html(view)).toBe(without);
    await act(async () => arrive({ status: 200, body: { state: "ready", files, more: false } }));
    const line = button("Ready to send · 1");
    expect(screen.getByText("Title b").compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(button("Make it Rain")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    line.parentElement!.remove();
    expect(html(view)).toBe(without);
  });

  it("its arrival does not swallow a tap on the page, but opening it pauses the button that moves", async () => {
    let arrive!: (v: unknown) => void;
    m.loadSendFolder.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    await show([todo("a")], [plan("a")]);
    clock += 1000;
    await act(async () => arrive({ status: 200, body: { state: "ready", files, more: false } }));
    await quick("Use plan: Title a");
    expect(button("Make it Rain · 1")).toBeEnabled();
    await tap("Ready to send · 1");
    await quick("Make it Rain · 1");
    expect(m.rainWork).not.toHaveBeenCalled();
    await start();
    expect(m.rainWork).toHaveBeenCalledTimes(1);
  });

  it("is not there without To Dos to direct", async () => {
    inFolder({ state: "connect" });
    await show([]);
    expect(screen.queryByText("Connect Google Drive")).not.toBeInTheDocument();
  });

  it("asks before leaving for Google once something is typed or selected", async () => {
    inFolder({ state: "connect" });
    await show([todo("a")], [plan("a")]);
    expect(screen.getByRole("link", { name: "Connect Google Drive" })).toHaveAttribute("href", "/api/monsoon/drive/start?estate=traxo");
    await tap("Use plan: Title a");
    expect(button("Connect Google Drive")).toBeInTheDocument();
    await tap("Use plan: Title a");
    expect(screen.getByRole("link", { name: "Connect Google Drive" })).toBeInTheDocument();
    await tap("Say it differently: Title a");
    type("What should happen?", "Half a dir");
    expect(button("Connect Google Drive")).toBeInTheDocument();
  });
});

describe("a file from Ready to send", () => {
  const file = (id: string, name: string, over: object = {}) => ({ id, name, mimeType: "application/pdf", size: 1, modifiedTime: "2025-12-23T12:00:00.000Z", url: `https://drive.google.com/file/d/${id}/view`, ...over });
  const DECK = file("f1", "Deck.pdf");
  const TERMS = file("f2", "Terms.pdf");
  const inFolder = (...files: object[]) => m.loadSendFolder.mockResolvedValue({ status: 200, body: { state: "ready", files, more: false } } as never);
  const deckPlan = (id: string, fileId?: string): RainPlan => ({ ...plan(id, "message", `Plan ${id}`, true), ...(fileId ? { fileId } : {}) });
  const uploads = (container: HTMLElement) => container.querySelector("input[type=file]")!;
  beforeEach(() => {
    inFolder(DECK, TERMS);
    m.driveWhose.mockResolvedValue({ status: 200, body: { foreign: false } });
  });

  it("is a suggestion with its date; Use plan takes it along, and taking the plan back leaves it", async () => {
    await show([todo("a")], [deckPlan("a", "f1")]);
    expect(screen.getByText("Suggested: Deck.pdf")).toBeInTheDocument();
    expect(screen.getByText("23 Dec 2025")).toBeInTheDocument();
    await tap("Use plan: Title a");
    expect(screen.getByText("Deck.pdf")).toBeInTheDocument();
    expect(screen.queryByText("Suggested: Deck.pdf")).not.toBeInTheDocument();
    await tap("Use plan: Title a");
    expect(screen.getByText("Suggested: Deck.pdf")).toBeInTheDocument();
    await tap("Use plan: Title a");
    await start();
    expect(works[0].body).toMatchObject({ fileName: "Deck.pdf", driveFile: true });
    expect(m.rainDraft).not.toHaveBeenCalled();
  });

  it("does not go along when the user says something else", async () => {
    await show([todo("a")], [deckPlan("a", "f1")]);
    await tap("Say it differently: Title a");
    type("What should happen?", "Just say hello");
    await tap("Use this");
    expect(screen.getByText("Suggested: Deck.pdf")).toBeInTheDocument();
    await start();
    expect(works[0].body).not.toHaveProperty("fileName");
  });

  it("asks which file when none is clear, or the suggested one is gone; Change lists the folder", async () => {
    await show([todo("a"), todo("b")], [deckPlan("a"), deckPlan("b", "gone")]);
    expect(button("Which file?: Title b")).toBeInTheDocument();
    await tap("Which file?: Title a");
    await tap("Terms.pdf, 23 Dec 2025");
    expect(screen.getByText("Terms.pdf")).toBeInTheDocument();
    await tap("Change Terms.pdf: Title a");
    await tap("Deck.pdf, 23 Dec 2025");
    expect(screen.getByText("Deck.pdf")).toBeInTheDocument();
    await tap("Change Deck.pdf: Title a");
    await tap("Remove Deck.pdf: Title a");
    expect(button("Which file?: Title a")).toBeInTheDocument();
  });

  it("an own link replaces the suggestion, and Use plan does not bring it back", async () => {
    await show([todo("a")], [deckPlan("a", "f1")]);
    await tap("Change Deck.pdf: Title a");
    type("Link", "https://docsend.com/view/x");
    await tap("Add link");
    await tap("Use plan: Title a");
    expect(screen.getByText("docsend.com/view/x")).toBeInTheDocument();
    expect(screen.queryByText(/Deck\.pdf/)).not.toBeInTheDocument();
  });

  it("refuses a file over 10 MB as it is chosen", async () => {
    inFolder(file("big", "Big.pdf", { size: 10 * 1024 * 1024 + 1 }));
    await show([todo("a")], [deckPlan("a")]);
    await tap("Which file?: Title a");
    await tap("Big.pdf, 23 Dec 2025");
    expect(screen.getByRole("alert")).toHaveTextContent("Use a link for a larger file");
    none("Change Big.pdf: Title a");
  });

  it("a group shows a suggestion they share; Use plan for all gives each member its own", async () => {
    await show(["a", "b", "c"].map((id) => todo(id)), ["a", "b", "c"].map((id) => ({ ...deckPlan(id, "f1"), plan: "Send the deck" })));
    expect(screen.getByText("Suggested: Deck.pdf")).toBeInTheDocument();
    await tap("Use plan for all: Messages");
    expect(screen.getByText("Deck.pdf")).toBeInTheDocument();
    await tap("Change Deck.pdf: Messages");
    await tap("Terms.pdf, 23 Dec 2025");
    await start();
    expect(works.map((w) => w.body.fileName)).toEqual(Array(3).fill("Terms.pdf"));
  });

  it("a group whose members have different suggestions says so and does not mix them up", async () => {
    await show(["a", "b", "c"].map((id) => todo(id)), [["a", "f1"], ["b", "f2"], ["c", "f1"]].map(([id, f]) => ({ ...deckPlan(id, f), plan: "Send the deck" })));
    expect(button("Different files: Messages")).toBeInTheDocument();
    await tap("Use plan for all: Messages");
    await start();
    expect(works.map((w) => [w.id, w.body.fileName])).toEqual([["a", "Deck.pdf"], ["b", "Terms.pdf"], ["c", "Deck.pdf"]]);
  });

  it("a group with one suggestion, and none for the others, asks which file", async () => {
    await show(["a", "b", "c"].map((id) => todo(id)), [["a", "f1"], ["b"], ["c"]].map(([id, f]) => ({ ...deckPlan(id, f), plan: "Send the deck" })));
    expect(button("Which file?: Messages")).toBeInTheDocument();
    none("Different files: Messages");
  });

  it.each<[string, number, object]>([
    ["This file is no longer in Ready to send. Choose another.", 403, { state: "ready", files: [TERMS], more: false }],
    ["Google Drive is no longer connected. Connect it again or add a file.", 409, { state: "connect" }],
  ])("the folder is read again after: %s", async (error, status, now) => {
    await show([todo("a")], [deckPlan("a", "f1")]);
    await tap("Use plan: Title a");
    await start();
    await works[0].reply(200, { ...mail("a"), reach: { ...REACH, gmail: true } });
    expect(m.loadSendFolder).toHaveBeenCalledTimes(1);
    m.loadSendFolder.mockResolvedValue({ status: 200, body: now } as never);
    m.rainDraft.mockResolvedValue({ status, body: { error, file: null } } as never);
    await tap("Save Gmail draft");
    expect(m.loadSendFolder).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent(error);
    await quick("Change file Deck.pdf: Title a"); // the page pauses
    expect(button("Change file Deck.pdf: Title a")).toHaveAttribute("aria-expanded", "false");
    await tap("Change file Deck.pdf: Title a");
    none("Deck.pdf, 23 Dec 2025");
    if ("files" in now) expect(button("Terms.pdf, 23 Dec 2025")).toBeInTheDocument();
    else expect(button("Connect Google Drive")).toBeInTheDocument();
  });

  it("a list that changes while it is open on the card pauses the page", async () => {
    await show([todo("a")], [deckPlan("a", "f1")]);
    await tap("Use plan: Title a");
    await start();
    await works[0].reply(200, { ...mail("a"), reach: { ...REACH, gmail: true } });
    await tap("Change file Deck.pdf: Title a");
    let arrive!: (v: unknown) => void;
    m.loadSendFolder.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    m.rainDraft.mockResolvedValue({ status: 403, body: { error: "Gone", file: null } } as never);
    await tap("Save Gmail draft");
    clock += 1000;
    await act(async () => arrive({ status: 200, body: { state: "ready", files: [TERMS], more: false } }));
    await quick("Save Gmail draft");
    expect(m.rainDraft).toHaveBeenCalledTimes(1);
  });

  it("the folder's arrival after the plan pauses the page, as Use plan then takes a file along", async () => {
    let arrive!: (v: unknown) => void;
    m.loadSendFolder.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    await show([todo("a")], [deckPlan("a", "f1")]);
    clock += 1000;
    await act(async () => arrive({ status: 200, body: { state: "ready", files: [DECK], more: false } }));
    await quick("Use plan: Title a");
    expect(button("Make it Rain")).toBeDisabled();
    expect(button("Use plan: Title a")).toHaveAttribute("aria-pressed", "false");
  });

  it("can be changed on the card, under a pause, also for one from this device", async () => {
    const { container } = await show([todo("a")], [deckPlan("a", "f1")]);
    await tap("Use plan: Title a");
    await start();
    const mine = mail("a");
    await works[0].reply(200, { ...mine, reach: { ...REACH, gmail: true } });
    await tap("Change file Deck.pdf: Title a");
    await quick("Save Gmail draft");
    expect(m.rainDraft).not.toHaveBeenCalled();
    await tap("Terms.pdf, 23 Dec 2025");
    expect(screen.getByText("Terms.pdf", { selector: "p, p *" })).toBeInTheDocument();
    expect(m.driveWhose).toHaveBeenLastCalledWith("traxo", "p", "Terms.pdf");
    await quick("Save Gmail draft");
    expect(m.rainDraft).not.toHaveBeenCalled();
    await tap("Change file Terms.pdf: Title a");
    clock += 1000;
    await act(async () => void fireEvent.change(uploads(container), { target: { files: [new File(["abc"], "own.pdf")] } }));
    expect(screen.getByText("own.pdf")).toBeInTheDocument();
    await tap("Remove own.pdf: Title a");
    expect(button("Which file?: Title a")).toBeInTheDocument();
  });

  it("every control has a name and is at least 44 px high", async () => {
    await show([todo("a")], [deckPlan("a", "f1")]);
    await tap("Change Deck.pdf: Title a");
    for (const el of screen.getAllByRole("button")) {
      expect(el).toHaveAccessibleName();
      expect(el.className, el.outerHTML).toMatch(/min-h-\[(4[4-9]|5\d)px\]|\bh-11\b/);
    }
  });
});

describe("directing", () => {
  it("orders groups, sections, then Nothing to do yet, last and closed", async () => {
    await show(
      [
        ...triage, todo("later", { dueDate: addDays(TODAY, 30) }), todo("none"), todo("week", { dueDate: addDays(TODAY, 3) }),
        todo("today", { dueDate: TODAY }), todo("late", { dueDate: addDays(TODAY, -35), contact: contact("Joe Marlowe") }), todo("wait"),
      ],
      [...triagePlans, plan("late"), plan("wait", "waiting", "Wait for the video")],
    );
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Triage · 3", "Overdue", "Today", "This week", "No date", "Later", "Nothing to do yet · 1",
    ]);
    expect(screen.getByText("35 days late")).toBeInTheDocument();
    expect(screen.queryByText("Wait for the video")).not.toBeInTheDocument();
    await tap(/^Nothing to do yet/);
    await tap("Use plan: Nothing to do yet");
    await start();
    expect(works[0].body).toMatchObject({ id: "wait", kind: "waiting", direction: "Wait for the video" });
  });

  it("nothing is selected at the start; the button counts, and a second press of Use plan takes it back", async () => {
    await show([todo("a"), todo("b")], [plan("a"), plan("b")]);
    expect(button("Make it Rain")).toBeDisabled();
    await tap("Use plan: Title a");
    await quick("Use plan: Title a"); // a double tap does not
    expect(button("Make it Rain · 1")).toBeEnabled();
    await tap("Use plan: Title b");
    expect(button("Make it Rain · 2")).toBeEnabled();
    await tap("Use plan: Title b");
    expect(button("Make it Rain · 1")).toBeEnabled();
    expect(m.rainWork).not.toHaveBeenCalled();
  });

  it("above 40 says so, and starts the first 40", async () => {
    const many = Array.from({ length: 41 }, (_, i) => todo(`t${i}`));
    await show(many, many.map((t) => plan(t.id, "call", "Call them")));
    await tap("Use plan for all: Calls");
    expect(button("Make it Rain · 41")).toBeEnabled();
    expect(screen.getByText("Up to 40 at a time")).toBeInTheDocument();
    await start();
    expect(button("Make it Rain · 1")).toBeEnabled();
    expect(screen.queryByText("Up to 40 at a time")).not.toBeInTheDocument();
    expect(works).toHaveLength(3);
  });

  it("Use plan for all leaves a member with its own words, which the open group shows", async () => {
    await show(triage, triagePlans);
    expect(screen.queryByText("Person a")).not.toBeInTheDocument();
    await tap(/^Triage/);
    expect(screen.getByText("Person a")).toBeInTheDocument();
    const own = within(screen.getByText("Person a").closest("li")!);
    clock += 1000;
    fireEvent.click(own.getByRole("button", { name: /^Say it differently/ }));
    type("What should happen?", "Drop Person a");
    await tap("Use this");
    await tap("Use plan for all: Triage");
    expect(button("Make it Rain · 3")).toBeEnabled();
    expect(screen.getByText("Drop Person a")).toBeInTheDocument();
    await start();
    expect(works.map((w) => w.body.direction)).toContain("Drop Person a");
  });

  it("Use plan for all gives each member its own plan", async () => {
    const titled = triage.map((t) => ({ ...t, contact: null }));
    await show(titled, ["a", "b", "c"].map((id) => plan(id, "message", `Write to ${id}`)));
    await tap("Use plan for all: Messages");
    await start();
    expect(works.map((w) => w.body.direction)).toEqual(["Write to a", "Write to b", "Write to c"]);
  });

  it("saying it differently for a group covers the members not directed by themselves, and shows on the group", async () => {
    await show(triage, triagePlans);
    await tap("Say it differently: Triage");
    type("What should happen?", "LPs above 5m only");
    await tap("Use this");
    expect(screen.getByText("LPs above 5m only")).toBeInTheDocument();
    expect(button("Make it Rain · 3")).toBeEnabled();
  });

  it("rows can be directed while plans are coming, and what is typed survives their arrival", async () => {
    let arrive!: (v: unknown) => void;
    m.rainPlan.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    render(page(listOf(triage)));
    await act(async () => {});
    expect(screen.getByText("Planning…")).toBeInTheDocument();
    clock += 1000;
    fireEvent.click(screen.getAllByRole("button", { name: /^Say what to do/ })[0]);
    type("What should happen?", "Ask her for");
    const box = screen.getByLabelText("What should happen?");
    await act(async () => arrive({ status: 200, body: { plans: triagePlans } }));
    expect(screen.getByLabelText("What should happen?")).toBe(box); // not mounted anew inside a group
    expect(box).toHaveValue("Ask her for");
    expect(screen.queryByText("Planning…")).not.toBeInTheDocument();
    await tap("Use this");
    expect(screen.getByRole("heading", { name: /Triage · 3/ })).toBeInTheDocument();
  });

  it("without plans rows only offer to say what to do", async () => {
    m.rainPlan.mockResolvedValue({ status: 502, body: { error: "x" } } as never);
    render(page(listOf([todo("a")])));
    await act(async () => {});
    none(/^Use plan/);
    await tap("Say what to do: Title a");
    type("What should happen?", "Call");
    await tap("Use this");
    expect(button("Make it Rain · 1")).toBeEnabled();
  });

  it("skipped rows fold into one line; directing one there brings it back", async () => {
    await show([todo("a"), todo("b")], [plan("a"), plan("b")]);
    await tap("Skip: Title a");
    await quick("Skip: Title b"); // the row that moved up under the finger
    expect(button("Skipped · 1")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Title b")).toBeInTheDocument();
    await tap("Skipped · 1");
    await tap("Use plan: Title a");
    none(/^Skipped/);
    expect(button("Make it Rain · 1")).toBeEnabled();
  });

  it("the top box changes the matched rows, shows Undo, and starts nothing", async () => {
    await show([todo("a"), todo("b")], [plan("a"), plan("b")]);
    m.rainDirect.mockResolvedValue({ status: 200, body: { matches: [{ todoId: "b", direction: "Chase by phone" }], say: "One To Do." } } as never);
    type("Say or type what to do with several", "chase b");
    await tap("Direct");
    expect(screen.getByText("Chase by phone")).toBeInTheDocument();
    expect(screen.getByText("One To Do.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    expect(screen.getByLabelText("Say or type what to do with several")).toHaveValue("");
    expect(m.rainWork).not.toHaveBeenCalled();
    await tap("Undo");
    expect(screen.queryByText("Chase by phone")).not.toBeInTheDocument();
    expect(screen.queryByText("One To Do.")).not.toBeInTheDocument();
    none("Undo");
    expect(button("Make it Rain")).toBeDisabled();
  });

  it("the top box keeps the words when nothing matched", async () => {
    await show([todo("a")]);
    m.rainDirect.mockResolvedValue({ status: 200, body: { matches: [], say: "Which ones?" } } as never);
    type("Say or type what to do with several", "chase");
    await tap("Direct");
    expect(screen.getByText("Which ones?")).toBeInTheDocument();
    expect(screen.getByLabelText("Say or type what to do with several")).toHaveValue("chase");
    none("Undo");
  });

  it("asks once what makes a good fit; the answer directs those rows and starts nothing", async () => {
    await show([...triage, todo("d")], [...triagePlans, plan("d")]);
    await tap("Use plan for all: Triage");
    await start();
    await works[0].reply(200, { needs: "objectives" });
    await works[1].reply(200, { needs: "objectives" });
    await works[2].reply(200, { needs: "objectives" });
    expect(screen.getAllByText("What makes a contact a good fit?")).toHaveLength(1);
    type("What makes a contact a good fit?", "Family offices");
    const before = works.length;
    await tap("Use this");
    expect(screen.queryByLabelText("What makes a contact a good fit?")).not.toBeInTheDocument();
    expect(works).toHaveLength(before);
    await start();
    expect(works.slice(before).map((w) => w.body.direction)).toEqual(["Family offices", "Family offices", "Family offices"]);
  });

  it("on a trial with fewer uses left than selected, says how many", async () => {
    m.loadClaudeKey.mockResolvedValue({ status: 200, body: { key: { status: "trial", daysLeft: 3, usesLeft: 1 } } } as never);
    await show([todo("a"), todo("b")], [plan("a"), plan("b")]);
    await tap("Use plan: Title a");
    expect(screen.queryByText(/left$/)).not.toBeInTheDocument();
    await tap("Use plan: Title b");
    expect(screen.getByText("1 AI use left")).toBeInTheDocument();
  });

  it("a triage or a research counts as two uses", async () => {
    m.loadClaudeKey.mockResolvedValue({ status: 200, body: { key: { status: "trial", daysLeft: 3, usesLeft: 3 } } } as never);
    await show([todo("a"), todo("b"), todo("c")], [plan("a", "call"), plan("b", "research"), plan("c", "triage")]);
    await tap("Use plan: Title a");
    await tap("Use plan: Title b");
    expect(screen.queryByText(/left$/)).not.toBeInTheDocument();
    await tap("Use plan: Title c");
    expect(screen.getByText("3 AI uses left")).toBeInTheDocument();
  });

  it("what is typed is still there when the page was off screen meanwhile", async () => {
    const view = await show([...triage, todo("d")], [...triagePlans, plan("d")]);
    await tap("Use plan for all: Triage");
    await start();
    for (const w of [...works]) await w.reply(200, { needs: "objectives" });
    type("What makes a contact a good fit?", "Family off");
    type("Say or type what to do with several", "chase the");
    await tap("Say it differently: Title d");
    type("What should happen?", "Call him on");
    view.unmount();
    render(page(listOf([...triage, todo("d")])));
    await act(async () => {});
    expect(screen.getByLabelText("What makes a contact a good fit?")).toHaveValue("Family off");
    expect(screen.getByLabelText("Say or type what to do with several")).toHaveValue("chase the");
    expect(screen.getByLabelText("What should happen?")).toHaveValue("Call him on");
  });
});

describe("the field of a row", () => {
  it("does not hold the groups back once its row is skipped, started or folded away", async () => {
    let arrive!: (v: unknown) => void;
    m.rainPlan.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    render(page(listOf([...triage, todo("d")])));
    await act(async () => {});
    await tap("Say what to do: Title d");
    type("What should happen?", "Call");
    await act(async () => arrive({ status: 200, body: { plans: triagePlans } }));
    expect(screen.queryByRole("heading", { name: /^Triage/ })).not.toBeInTheDocument();
    await tap("Skip: Title d");
    expect(screen.getByRole("heading", { name: /^Triage/ })).toBeInTheDocument();
    await tap("Skipped · 1");
    await tap("Say what to do: Title d");
    expect(screen.getByLabelText("What should happen?")).toHaveValue("Call"); // still there
  });
});

describe("while it runs", () => {
  async function run(ids: string[], kind: RainPlan["kind"] = "call") {
    const view = await show(ids.map((id) => todo(id)), ids.map((id) => plan(id, kind)));
    for (const id of ids) await tap(`Use plan: Title ${id}`);
    await start();
    return view;
  }

  it("shows the first result at the top, keeps it when another arrives, and the rest can be directed", async () => {
    await show(["a", "b", "c", "d"].map((id) => todo(id)), ["a", "b", "c", "d"].map((id) => plan(id, "call")));
    for (const id of ["a", "b", "c"]) await tap(`Use plan: Title ${id}`);
    await start();
    expect(screen.getAllByText("Working…")).toHaveLength(3);
    await works[1].reply(200, points("b"));
    expect(screen.getByText("Method b")).toBeInTheDocument();
    expect(screen.getByText("1 of 3 ready · 2 working")).toBeInTheDocument();
    await works[0].reply(200, points("a"));
    expect(screen.getByText("Method b")).toBeInTheDocument();
    expect(screen.queryByText("Method a")).not.toBeInTheDocument();
    expect(screen.getByText("2 of 3 ready · 1 working")).toBeInTheDocument();
    await tap("Use plan: Title d");
    expect(button("Make it Rain · 1")).toBeEnabled();
    await tap("Skip");
    expect(screen.getByText("Method a")).toBeInTheDocument();
  });

  it("Claude trouble is said once, with one Try again for all; results stay and what waits is not at work", async () => {
    await run(["a", "b", "c", "d"]);
    await works[0].reply(200, points("a"));
    await works[1].reply(409, { error: "claude_no_credit" });
    await works[2].reply(409, { error: "claude_no_credit" });
    await works[3].reply(409, { error: "claude_no_credit" });
    expect(works).toHaveLength(4);
    expect(screen.getAllByText(/out of credit/)).toHaveLength(1);
    expect(screen.getAllByText("Waiting")).toHaveLength(3);
    expect(screen.getByText("1 of 4 ready")).toBeInTheDocument();
    expect(button("Try again")).toHaveClass("min-h-[44px]");
    await quick("Try again"); // just appeared
    expect(works).toHaveLength(4);
    await tap("Try again");
    expect(works).toHaveLength(7);
    expect(screen.queryByText(/out of credit/)).not.toBeInTheDocument();
    none("Try again");
  });

  it("a pause while Claude is busy shows beside Back", async () => {
    await run(["a"]);
    await works[0].reply(503, { error: "claude_busy" });
    expect(screen.getByText("Claude is busy. Waiting…")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    resetRain(); // its timer
  });

  it("a run that another tab has says so and shows nothing else", async () => {
    const locks = { request: vi.fn(async (_name: string, o: { ifAvailable?: boolean }, use: (lock: null) => unknown) => (o.ifAvailable ? use(null) : new Promise(() => {}))) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    await show([todo("a")], [plan("a")]);
    delete (navigator as { locks?: unknown }).locks;
    expect(screen.getByText("Open in another tab")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
    expect(screen.queryByText("Title a")).not.toBeInTheDocument();
    expect(button("Back")).toBeEnabled();
    expect(m.rainPlan).not.toHaveBeenCalled();
  });

  it("notes a draft under way on the row before it asks for it", async () => {
    await run(["a"], "message");
    const { sealed: s, reach } = mail("a");
    await works[0].reply(200, { sealed: s, reach: { ...reach, gmail: true } });
    m.rainDraft.mockRejectedValue(new Error("timeout"));
    vi.mocked(store).keepRain.mockClear();
    await tap("Save Gmail draft");
    expect(vi.mocked(store).keepRain.mock.calls[0][0].rows.a.trying).toEqual({ kind: "draft", subject: "Hello", body: "Body a" });
    expect(vi.mocked(store).keepRain.mock.invocationCallOrder[0]).toBeLessThan(m.rainDraft.mock.invocationCallOrder[0]);
  });

  it("a failed row shows its words, Try again, Skip, and can be directed afresh", async () => {
    await run(["a"]);
    await works[0].reply(502, { error: "Could not reach the CRM" });
    expect(screen.getByText("Could not reach the CRM")).toBeInTheDocument();
    expect(button("Skip: Title a")).toBeInTheDocument();
    expect(button("Say it differently: Title a")).toBeInTheDocument();
    await tap("Try again: Title a");
    expect(works).toHaveLength(2);
    expect(screen.getByText("Working…")).toBeInTheDocument();
  });

  it("a failed member shows although its group is closed", async () => {
    await show(["a", "b", "c"].map((id) => todo(id)), ["a", "b", "c"].map((id) => plan(id, "call", "Call them")));
    await tap("Use plan for all: Calls");
    await start();
    await works[1].reply(502, { error: "No luck" });
    expect(screen.getByText("No luck")).toBeInTheDocument();
    expect(button("Try again: Title b")).toBeInTheDocument();
    expect(screen.queryByText("Title a")).not.toBeInTheDocument();
  });

  it("closing and reopening shows the same directions and results", async () => {
    const view = await run(["a"]);
    await works[0].reply(200, points("a"));
    view.unmount();
    const open = [todo("a"), todo("b")];
    m.rainPlan.mockResolvedValue({ status: 200, body: { plans: [plan("b")] } } as never);
    const second = render(page(listOf(open)));
    await act(async () => {});
    expect(screen.getByText("Method a")).toBeInTheDocument();
    await tap("Use plan: Title b");
    second.unmount();
    render(page(listOf(open)));
    await act(async () => {});
    expect(screen.getByText("Method a")).toBeInTheDocument();
    expect(button("Make it Rain · 1")).toBeEnabled();
  });

  it("says so when nothing is left", async () => {
    await run(["a"]);
    await works[0].reply(200, points("a"));
    await tap("Got it");
    expect(screen.getByText("Nothing left to do here.")).toBeInTheDocument();
    none(/^Make it Rain/);
  });

  it("a To Do completed elsewhere leaves the run with a line", async () => {
    const view = await run(["a", "b"]);
    await works[0].reply(200, points("a"));
    view.rerender(page(listOf([todo("b")])));
    await act(async () => {});
    expect(screen.queryByText("Method a")).not.toBeInTheDocument();
    expect(screen.getByText("Title a · Changed elsewhere.")).toBeInTheDocument();
  });

  it("a second tap after the last card is skipped does not mark the waiting message as sent", async () => {
    await run(["a", "b"], "message");
    await works[0].reply(200, mail("a"));
    await works[1].reply(200, mail("b"));
    await tap("Open in Mail");
    expect(screen.getByRole("region", { name: "Waiting for you to send" })).toBeInTheDocument();
    await tap("Skip");
    none("Skip");
    await quick("Sent");
    expect(m.todoAction).not.toHaveBeenCalled();
    m.todoAction.mockResolvedValue({ status: 404, body: { error: "gone" } } as never);
    await tap("Sent");
    expect(m.todoAction).toHaveBeenCalledTimes(1);
  });

  it("the page's own buttons wait too when the card appears or goes", async () => {
    await show(["a", "b"].map((id) => todo(id)), ["a", "b"].map((id) => plan(id, "call")));
    await tap("Use plan: Title a");
    await start();
    await tap("Use plan: Title b");
    await works[0].reply(200, points("a"));
    await quick("Make it Rain · 1");
    await quick("Skip: Title b");
    expect(works).toHaveLength(1);
    expect(button("Skip: Title b")).toBeInTheDocument();
    await tap("Skip");
    await quick("Make it Rain · 1");
    expect(works).toHaveLength(1);
    await start();
    expect(works).toHaveLength(2);
  });

  it("a 401 goes to sign-in once, and the row waits", async () => {
    await run(["a"]);
    await works[0].reply(401, { error: "unauthorized" });
    expect(on.onUnauthorized).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Waiting")).toBeInTheDocument();
  });
});

describe("files and links", () => {
  const file = (name: string, size = 3) => {
    const f = new File(["abc"], name);
    Object.defineProperty(f, "size", { value: size });
    return f;
  };
  it.each(["http://a.com", "javascript:alert(1)", "docsend.com/x", "https://me:pw@a.com", "", `https://a.com/${"x".repeat(500)}`])("refuses the link %s", (text) => {
    expect(readLink(text)).toHaveProperty("problem");
  });
  it("takes an https link", () => expect(readLink(" https://docsend.com/view/x ")).toEqual({ url: "https://docsend.com/view/x" }));
  it("refuses a large file, an empty one, another type and a long name", () => {
    expect(refuseFile(file("a.pdf", MAX_UPLOAD + 1), false)).toContain("Use a link for a larger file");
    expect(refuseFile(file("a.pdf", MAX_UPLOAD + 1), true)).toBe("Files can be up to 3 MB.");
    expect(refuseFile(file("a.pdf", 0), false)).toBe("This file is empty.");
    expect(refuseFile(file("a.exe"), false)).toMatch(/^Only PDF/);
    expect(refuseFile(file("pdf"), false)).toMatch(/^Only PDF/);
    expect(refuseFile(file(`${"a".repeat(200)}.pdf`), false)).toMatch(/too long/);
    for (const end of ["pdf", "PPT", "pptx", "doc", "docx", "xls", "xlsx", "png", "jpg", "jpeg"]) expect(refuseFile(file(`a.${end}`, MAX_UPLOAD), false)).toBeNull();
  });

  it("adds a link, shows its name, and removes it", async () => {
    const onAttach = vi.fn();
    function Held({ material }: { material: React.ComponentProps<typeof FileOrLink>["material"] }) {
      const [open, setOpen] = React.useState(false);
      return <FileOrLink name="Joe" material={material} open={open} onOpen={setOpen} onAttach={onAttach} />;
    }
    const view = render(<Held material={null} />);
    await tap("File or link: Joe");
    type("Link", "http://a.com");
    await tap("Add link");
    expect(screen.getByRole("alert")).toHaveTextContent("https://");
    expect(onAttach).not.toHaveBeenCalled();
    type("Link", "https://docsend.com/view/x");
    await tap("Add link");
    expect(onAttach).toHaveBeenCalledWith({ kind: "link", url: "https://docsend.com/view/x" });
    view.rerender(<Held material={{ kind: "link", url: "https://docsend.com/view/x" }} />);
    expect(screen.getByText("docsend.com/view/x")).toBeInTheDocument();
    await tap("Remove docsend.com/view/x: Joe");
    expect(onAttach).toHaveBeenLastCalledWith(null);
  });

  it("is on message rows only, for a whole group too, and goes with the work", async () => {
    await show([todo("x"), ...["a", "b", "c"].map((id) => todo(id))], [plan("x", "call"), ...["a", "b", "c"].map((id) => plan(id, "message", "Send the deck", true))]);
    none("File or link: Title x");
    await tap("File or link: Messages");
    type("Link", "https://docsend.com/view/x");
    await tap("Add link");
    await tap("Use plan for all: Messages");
    await start();
    expect(works.map((w) => w.body.link)).toEqual(Array(3).fill("https://docsend.com/view/x"));
  });

  it.each([["email", true], ["whatsapp", true], ["linkedin", true], [null, false]])("a card for %s takes a file: %s", async (channel, takes) => {
    const { container } = await show([todo("a")], [plan("a")]);
    await tap("Use plan: Title a");
    await start();
    await works[0].reply(200, mail("a", channel as string));
    if (!takes) {
      none(/^File:/);
      return;
    }
    expect(screen.queryByLabelText("Link")).not.toBeInTheDocument();
    clock += 1000;
    await act(async () => void fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [file("deck.pdf")] } }));
    expect(screen.getByText(/deck\.pdf/)).toBeInTheDocument();
    await tap("Remove deck.pdf: Title a");
    expect(screen.queryByText(/deck\.pdf/)).not.toBeInTheDocument();
  });
});

it("every control has a name and is at least 44 px high", async () => {
  await show([...triage, todo("d"), todo("e"), todo("w")], [...triagePlans, plan("d"), plan("e"), plan("w", "waiting")]);
  await tap(/^Triage/);
  await tap("File or link: Title d");
  await tap("Skip: Title e");
  await tap("Say it differently: Title d");
  for (const el of [...screen.getAllByRole("button"), ...screen.getAllByRole("textbox")]) {
    expect(el).toHaveAccessibleName();
    if (el.tagName !== "TEXTAREA") expect(el.className, el.outerHTML).toMatch(/min-h-\[(4[4-9]|5\d)px\]|\bh-11\b/);
  }
});

describe("what a group says", () => {
  const LINK = "https://docsend.com/view/x";
  const DECK = "Send the deck";
  const messages = ["a", "b", "c"].map((id) => todo(id));
  const showMessages = (words: (id: string) => string = () => DECK) =>
    show(messages.map((t) => ({ ...t, title: DECK })), ["a", "b", "c"].map((id) => plan(id, "message", words(id))));
  const member = (i: number) => within(screen.getAllByRole("listitem")[i]);
  const press = (el: HTMLElement) => ((clock += 1000), act(async () => void fireEvent.click(el)));
  async function addLink(open: HTMLElement, url: string) {
    await press(open);
    type("Link", url);
    await tap("Add link");
  }

  it("shows a link as the group's only when every member has it, and adding fills only those without", async () => {
    await showMessages();
    await tap(/^Messages/);
    await addLink(member(0).getByRole("button", { name: /^File or link/ }), LINK);
    expect(screen.getAllByRole("button", { name: /^Remove/ })).toHaveLength(1); // the member's own
    await addLink(button("File or link: Messages"), "https://docsend.com/view/y");
    none("File or link: Messages");
    expect(screen.getAllByRole("button", { name: /^Remove docsend.com\/view\/y: Send/ })).toHaveLength(2); // still not the group's
    await tap("Use plan for all: Messages");
    await start();
    expect(works.map((w) => w.body.link)).toEqual([LINK, "https://docsend.com/view/y", "https://docsend.com/view/y"]);
  });

  it("removes the one they all share", async () => {
    await showMessages();
    await addLink(button("File or link: Messages"), LINK);
    await tap("Remove docsend.com/view/x: Messages");
    await tap("Use plan for all: Messages");
    await start();
    expect(works.map((w) => w.body.link)).toEqual([undefined, undefined, undefined]);
  });

  it("says what the top box set, keeps its buttons, and they then act on all", async () => {
    await showMessages();
    m.rainDirect.mockResolvedValue({ status: 200, body: { matches: ["a", "b", "c"].map((todoId) => ({ todoId, direction: "By phone" })), say: "Three" } } as never);
    type("Say or type what to do with several", "call them");
    await tap("Direct");
    expect(screen.getByText("By phone")).toBeInTheDocument();
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    expect(button("Skip: Messages")).toBeInTheDocument();
    expect(button("File or link: Messages")).toBeInTheDocument();
    await tap("Say it differently: Messages");
    expect(screen.getByLabelText("What should happen?")).toHaveValue("By phone");
    type("What should happen?", "By WhatsApp");
    await tap("Use this");
    expect(screen.getByText("By WhatsApp")).toBeInTheDocument();
    await tap("Use plan for all: Messages");
    expect(button("Use plan for all: Messages")).toHaveAttribute("aria-pressed", "true");
    await tap("Skip: Messages");
    expect(button("Skipped · 3")).toBeInTheDocument();
  });

  describe("a member set by itself after the group took over from the top box", () => {
    beforeEach(async () => {
      await showMessages();
      m.rainDirect.mockResolvedValue({ status: 200, body: { matches: ["a", "b", "c"].map((todoId) => ({ todoId, direction: "By phone" })), say: "Three" } } as never);
      type("Say or type what to do with several", "call them");
      await tap("Direct");
      await tap("Say it differently: Messages");
      type("What should happen?", "By WhatsApp");
      await tap("Use this");
      await tap(/^Messages/);
      await press(member(0).getByRole("button", { name: /^Say it differently/ }));
      type("What should happen?", "Mine");
      await tap("Use this");
    });
    const sent = async () => {
      await start();
      return works.map((w) => w.body.direction);
    };

    it("keeps its words on Use plan for all", async () => {
      await tap("Use plan for all: Messages");
      expect(await sent()).toEqual(["Mine", DECK, DECK]);
    });
    it("keeps them when the group is said differently", async () => {
      await tap("Say it differently: Messages");
      type("What should happen?", "By letter");
      await tap("Use this");
      expect(await sent()).toEqual(["Mine", "By letter", "By letter"]);
    });
    it("is not skipped with the group", async () => {
      await tap("Skip: Messages");
      expect(button("Skipped · 2")).toBeInTheDocument();
      expect(await sent()).toEqual(["Mine"]);
    });
  });

  it("says what the objectives answer set", async () => {
    await show(triage, triagePlans);
    await tap("Use plan for all: Triage");
    await start();
    for (const w of [...works]) await w.reply(200, { needs: "objectives" });
    type("What makes a contact a good fit?", "Family offices");
    await tap("Use this");
    expect(screen.getByText("Family offices", { selector: "p" })).toBeInTheDocument();
    expect(button("Use plan for all: Triage")).toBeInTheDocument();
  });

  it("says so when the directions differ, or when only some have one", async () => {
    await showMessages();
    await tap(/^Messages/);
    await press(member(0).getByRole("button", { name: /^Say it differently/ }));
    type("What should happen?", "Mine");
    await tap("Use this");
    expect(screen.getByText("Different directions")).toBeInTheDocument();
    expect(screen.getAllByText("Mine")).toHaveLength(1);
    await tap("Use plan for all: Messages"); // the other two
    expect(screen.getByText("Different directions")).toBeInTheDocument();
    expect(screen.getByText("3 selected")).toBeInTheDocument();
    expect(screen.getByText("Mine")).toBeInTheDocument();
  });

  it("does not show one member's plan as the group's", async () => {
    await showMessages((id) => `Write to ${id}`);
    expect(screen.getByText("Each its own plan")).toBeInTheDocument();
    expect(screen.queryByText("Write to a")).not.toBeInTheDocument();
    await tap("Use plan for all: Messages");
    expect(screen.getByText("Each its own plan")).toBeInTheDocument();
  });
});

describe("an open control holds the groups", () => {
  async function planning(open: Todo[]) {
    let arrive!: (v: unknown) => void;
    m.rainPlan.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    const view = render(page(listOf(open)));
    await act(async () => {});
    return { view, arrive: (plans: RainPlan[]) => act(async () => arrive({ status: 200, body: { plans } })) };
  }
  const calls = ["a", "b", "c"].map((id) => todo(id));

  it.each(["message", "call"] as const)("a file chosen while plans arrive is not lost (%s)", async (kind) => {
    const { view, arrive } = await planning(calls);
    await tap("Say what to do: Title a");
    type("What should happen?", "Send it");
    await tap("Use this");
    await tap("File or link: Title a");
    const picker = view.container.querySelector("input[type=file]")!;
    await arrive(["a", "b", "c"].map((id) => plan(id, kind, "Same")));
    expect(view.container.querySelector("input[type=file]")).toBe(picker);
    await act(async () => void fireEvent.change(picker, { target: { files: [new File(["abc"], "deck.pdf")] } }));
    expect(screen.getByRole("heading", { name: / · 3/ })).toBeInTheDocument();
    await start();
    expect(works[0].body.fileName).toBe("deck.pdf");
  });

  it("the hold ends when the row of an open editor leaves the list", async () => {
    const { view, arrive } = await planning([...calls, todo("d")]);
    await tap("Say what to do: Title d");
    await arrive(["a", "b", "c"].map((id) => plan(id, "call", "Same")));
    expect(screen.queryByRole("heading", { name: /^Calls/ })).not.toBeInTheDocument();
    view.rerender(page(listOf(calls)));
    await act(async () => {});
    expect(screen.getByRole("heading", { name: /^Calls/ })).toBeInTheDocument();
  });
});

describe("a hold ends with its control", () => {
  /** Plans for a, b and c that are only made once the test says so. */
  async function latePlans() {
    let arrive!: (v: unknown) => void;
    m.rainPlan.mockReturnValue(new Promise((r) => (arrive = r)) as never);
    render(page(listOf(["a", "b", "c", "d"].map((id) => todo(id)))));
    await act(async () => {});
    return () => act(async () => arrive({ status: 200, body: { plans: ["a", "b", "c"].map((id) => plan(id, "call", "Same")) } }));
  }
  it("when Undo folds the row of an open File or link away again", async () => {
    const arrive = await latePlans();
    await tap("Skip: Title d");
    m.rainDirect.mockResolvedValue({ status: 200, body: { matches: [{ todoId: "d", direction: "Send it" }], say: "One" } } as never);
    type("Say or type what to do with several", "d too");
    await tap("Direct");
    await tap("File or link: Title d");
    await tap("Undo");
    expect(button("Skipped · 1")).toBeInTheDocument();
    await arrive();
    expect(screen.getByRole("heading", { name: /^Calls/ })).toBeInTheDocument();
  });

  it("when Use plan for all hides a failed member of a closed group", async () => {
    const same = ["a", "b", "c"].map((id) => plan(id, "call", "Same"));
    const view = await show(["a", "b", "c"].map((id) => todo(id)), same);
    await tap("Use plan for all: Calls");
    await start();
    for (const w of [...works]) await w.reply(502, { error: "No luck" });
    await tap("Say it differently: Title a");
    await tap("Use plan for all: Calls");
    expect(screen.queryByLabelText("What should happen?")).not.toBeInTheDocument();
    m.rainPlan.mockResolvedValue({ status: 200, body: { plans: [plan("e", "call", "Same")] } } as never);
    view.rerender(page(listOf(["a", "b", "c", "e"].map((id) => todo(id)))));
    await act(async () => {});
    expect(screen.getByRole("heading", { name: /^Calls · 4/ })).toBeInTheDocument();
    await tap(/^Calls/);
    expect(screen.queryByLabelText("What should happen?")).not.toBeInTheDocument(); // nor open again
  });
});

describe("the first card does not push the list", () => {
  const ids = ["a", "b", "c"];
  let scrolled: Element[];
  beforeEach(() => {
    scrolled = [];
    Element.prototype.scrollIntoView = function (this: Element, how) {
      expect(how).toEqual({ block: "start", behavior: "instant" }); // the page scrolls smoothly, past the pause
      scrolled.push(this);
    };
  });
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
  async function run() {
    await show([...ids, "d"].map((id) => todo(id)), [...ids, "d"].map((id) => plan(id, "call")));
    for (const id of ids) await tap(`Use plan: Title ${id}`);
    await start();
    expect(scrolled).toEqual([]); // starting leaves the page where it is
  }

  it("waits while its place is off screen; n ready shows it, under a pause", async () => {
    vi.mocked(sight).isInSight.mockReturnValue(false);
    await run();
    await works[0].reply(200, points("a"));
    expect(screen.queryByText("Method a")).not.toBeInTheDocument();
    await works[1].reply(200, points("b"));
    await tap("2 ready"); // with nothing selected
    expect(screen.getByText("Method a")).toBeInTheDocument();
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]).toContainElement(screen.getByText("Method a"));
    none("2 ready");
    await quick("Skip");
    expect(screen.getByText("Method a")).toBeInTheDocument();
    await tap("Skip");
    expect(screen.getByText("Method b")).toBeInTheDocument(); // the next takes its place
  });

  it("n ready is not pressed by a tap meant for what stood there", async () => {
    vi.mocked(sight).isInSight.mockReturnValue(false);
    await run();
    await works[0].reply(200, points("a"));
    await quick("1 ready");
    expect(screen.queryByText("Method a")).not.toBeInTheDocument();
  });

  it.each([
    ["an editor is open", () => tap("Say it differently: Title d")],
    ["the top box has words", async () => type("Say or type what to do with several", "x")],
    ["the top box has the cursor", async () => screen.getByLabelText("Say or type what to do with several").focus()],
  ])("waits while %s", async (_, use) => {
    await run();
    await use();
    await works[0].reply(200, points("a"));
    expect(screen.queryByText("Method a")).not.toBeInTheDocument();
    await tap("1 ready");
    expect(screen.getByText("Method a")).toBeInTheDocument();
  });

  it.each([
    ["a question is typed in Ask", "textarea", {}],
    ["Ask listens", "button", { "aria-label": "Stop listening" }],
  ])("waits while %s", async (_, tag, attributes) => {
    await run();
    const ask = document.body.appendChild(document.createElement(tag)); // outside this page
    for (const [name, value] of Object.entries(attributes)) ask.setAttribute(name, value);
    ask.focus();
    await works[0].reply(200, points("a"));
    ask.remove();
    expect(screen.queryByText("Method a")).not.toBeInTheDocument();
    expect(button("1 ready")).toBeInTheDocument();
  });

  it("on the desktop the pane goes to its top before it is decided what is in sight, and the heading has the focus", async () => {
    vi.mocked(sight).isInSight.mockReturnValue(false);
    await run();
    await works[0].reply(200, points("a"));
    cleanup();
    let top = 640;
    const open = (above: "pill" | "pane") => {
      const container = document.body.appendChild(document.createElement("div"));
      container.setAttribute("data-pane-scroller", "");
      Object.defineProperty(container, "scrollTop", { get: () => top, set: (v: number) => (top = v) });
      const list = listOf([...ids, "d"].map((id) => todo(id)));
      render(<AskPageContext.Provider value={{ askBusy: false, above, reportBusy: () => {} }}>{page(list)}</AskPageContext.Provider>, { container });
    };
    vi.mocked(sight).isInSight.mockImplementation(() => top === 0);
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    open("pill");
    await act(async () => {});
    expect([top, focus.mock.calls.length]).toEqual([640, 0]); // the phone's page is left alone
    cleanup();
    open("pane");
    expect(top).toBe(0);
    expect(screen.getByText("Method a")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Make it Rain" })).toHaveFocus();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("waits while a file or link is being added", async () => {
    await show([todo("a"), todo("d")], [plan("a", "call"), plan("d")]);
    await tap("Use plan: Title a");
    await start();
    await tap("File or link: Title d");
    await works[0].reply(200, points("a"));
    expect(button("1 ready")).toBeInTheDocument();
  });

  it("n ready is there whenever the card is scrolled away, and brings it back", async () => {
    await run();
    vi.mocked(sight).useOffScreen.mockReturnValue(true);
    await works[0].reply(200, points("a"));
    expect(screen.getByText("Method a")).toBeInTheDocument();
    await tap("1 ready");
    expect(scrolled).toHaveLength(1);
    await quick("Skip: Title d"); // came under the finger
    expect(button("Skip: Title d")).toBeInTheDocument();
  });

  it("the next card is brought into view when its top is off screen", async () => {
    await run();
    await works[0].reply(200, points("a"));
    await works[1].reply(200, points("b"));
    await works[2].reply(200, points("c"));
    await tap("Skip");
    expect(scrolled).toEqual([]); // its top is on screen
    vi.mocked(sight).isInSight.mockReturnValue(false);
    await tap("Got it");
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0]).toContainElement(screen.getByText("Method c"));
    await quick("Got it");
    expect(screen.getByText("Method c")).toBeInTheDocument(); // under the thumb, and not seen yet
    await tap("Got it");
    expect(scrolled).toHaveLength(1); // no next card
  });

  it("the next card does not pull the page from a field in use, or when the row was closed elsewhere", async () => {
    const view = await show([...ids, "d"].map((id) => todo(id)), [...ids, "d"].map((id) => plan(id, "call")));
    for (const id of ids) await tap(`Use plan: Title ${id}`);
    await start();
    for (const w of [...works]) await w.reply(200, points(w.id));
    vi.mocked(sight).isInSight.mockReturnValue(false);
    view.rerender(page(listOf(["b", "c", "d"].map((id) => todo(id)))));
    await act(async () => {});
    expect(screen.getByText("Method b")).toBeInTheDocument();
    expect(scrolled).toEqual([]);
    screen.getByLabelText("Say or type what to do with several").focus();
    await tap("Got it");
    expect(screen.getByText("Method c")).toBeInTheDocument();
    expect(scrolled).toEqual([]);
  });

  it.each([
    ["a question is typed in Ask", "textarea", {}, 0],
    ["Ask listens", "button", { "aria-label": "Stop listening" }, 0],
    ["the Ask button on the phone listens", "button", { "aria-label": "Stop listening and ask" }, 0],
    ["only a button has the focus", "button", { "aria-label": "Speak your question" }, 1],
  ])("while %s", async (_, tag, attributes, times) => {
    await run();
    await works[0].reply(200, points("a"));
    await works[1].reply(200, points("b"));
    vi.mocked(sight).isInSight.mockReturnValue(false);
    const ask = document.body.appendChild(document.createElement(tag)); // Ask is outside this page
    for (const [name, value] of Object.entries(attributes)) ask.setAttribute(name, value);
    ask.focus();
    await tap("Got it");
    ask.remove();
    expect(screen.getByText("Method b")).toBeInTheDocument();
    expect(scrolled).toHaveLength(times);
  });

  it("the card's place knows what the bottom of the screen covers", async () => {
    const at = (above: "pill" | "pane") => (
      <AskPageContext.Provider value={{ askBusy: false, above, reportBusy: () => {} }}>{page(listOf([todo("a")]))}</AskPageContext.Provider>
    );
    m.rainPlan.mockResolvedValue({ status: 200, body: { plans: [plan("a", "call")] } } as never);
    const view = render(at("pill"));
    await act(async () => {});
    await tap("Use plan: Title a");
    await start();
    await works[0].reply(200, points("a"));
    const place = () => screen.getByRole("region").parentElement!;
    expect(place().className).toContain("scroll-mb-[calc(6rem+env(safe-area-inset-bottom)");
    view.rerender(at("pane"));
    expect(place().className).not.toContain("scroll-mb");
  });

  it("scrolling to the card pauses the bar, not the card", async () => {
    const view = await show([...ids, "d"].map((id) => todo(id)), [...ids, "d"].map((id) => plan(id, "call")));
    await tap("Use plan: Title a");
    await start();
    await works[0].reply(200, points("a"));
    await tap("Use plan: Title d");
    const scroll = async (away: boolean) => {
      clock += 1000;
      vi.mocked(sight).useOffScreen.mockReturnValue(away);
      view.rerender(page(listOf([...ids, "d"].map((id) => todo(id)))));
      await act(async () => {});
    };
    await scroll(true);
    await quick("1 ready");
    expect(scrolled).toEqual([]); // it has just come under the finger
    await scroll(false);
    await quick(/^Make it Rain ·/);
    expect(works).toHaveLength(1);
    await quick("Got it");
    expect(screen.queryByText("Method a")).not.toBeInTheDocument();
  });

  it("a later first card is judged afresh", async () => {
    await run();
    await works[0].reply(200, points("a"));
    await tap("Skip");
    vi.mocked(sight).isInSight.mockReturnValue(false);
    await works[1].reply(200, points("b"));
    expect(screen.queryByText("Method b")).not.toBeInTheDocument();
    expect(button("1 ready")).toBeInTheDocument();
  });
});

it("starts in the order on screen", async () => {
  await show(
    [todo("none"), todo("late", { dueDate: addDays(TODAY, -2) }), todo("today", { dueDate: TODAY }), todo("older", { dueDate: addDays(TODAY, -9) })],
    ["none", "late", "today", "older"].map((id) => plan(id, "call")),
  );
  for (const id of ["none", "today", "late", "older"]) await tap(`Use plan: Title ${id}`);
  await start();
  expect(works.map((w) => w.id)).toEqual(["older", "late", "today"]);
});

it("starting does not move undated rows", async () => {
  await show(["a", "b", "c"].map((id) => todo(id)), ["a", "b", "c"].map((id) => plan(id, "call")));
  await tap("Use plan: Title a");
  await start();
  expect(screen.getAllByText(/^Title /).map((el) => el.textContent)).toEqual(["Title a", "Title b", "Title c"]);
});

it("a card says whom it is for", async () => {
  await show(triage, triagePlans);
  await tap("Use plan for all: Triage");
  await start();
  const made = points("b");
  await works[1].reply(200, { ...made, sealed: { ...made.sealed, title: TRIAGE, memberId: "m", personId: "p-Person b" } });
  expect(screen.getByRole("heading", { name: `Person b · ${TRIAGE}` })).toBeInTheDocument();
});

it("the bar has the page's ground down to the bottom of the screen once it stays in view", async () => {
  await show([todo("a")], [plan("a")]);
  const bar = () => button(/^Make it Rain/).parentElement!.parentElement!;
  expect(bar().className).not.toContain("before:");
  await tap("Use plan: Title a");
  expect(bar()).toHaveClass("sticky", "before:bg-ms-paper", "dark:before:bg-ms-night");
});

it("names the contact, and the top box's answer goes with the page", async () => {
  const open = [todo("a", { contact: contact("Joe Marlowe") })];
  const view = await show(open, [plan("a")]);
  for (const what of ["Use plan", "Say it differently", "Skip", "File or link"]) expect(button(`${what}: Joe Marlowe, Title a`)).toBeInTheDocument();
  m.rainDirect.mockResolvedValue({ status: 200, body: { matches: [], say: "Which ones?" } } as never);
  type("Say or type what to do with several", "x");
  await tap("Direct");
  expect(screen.getByText("Which ones?")).toBeInTheDocument();
  view.unmount();
  render(page(listOf(open)));
  await act(async () => {});
  expect(screen.queryByText("Which ones?")).not.toBeInTheDocument();
});
