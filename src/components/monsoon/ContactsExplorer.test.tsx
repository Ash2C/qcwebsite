// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExploreRow } from "@/lib/monsoon/explore";
import * as api from "./api";
import { AskPageContext } from "./askPage";
import ContactsPanel, { EMPTY_CONTACTS, type ContactsState } from "./ContactsPanel";
import { addDays, localToday } from "./todoDates";

vi.mock("./api", async (actual) => ({
  ...(await actual<typeof api>()),
  loadExplore: vi.fn(), loadImports: vi.fn(), loadProfile: vi.fn(), proposeChange: vi.fn(), actOnCrm: vi.fn(), todoAction: vi.fn(), searchContacts: vi.fn(), loadBoard: vi.fn(),
}));
const m = vi.mocked(api);
const user = userEvent.setup();
const TODAY = localToday();

const row = (id: string, name: string, x: Partial<ExploreRow> = {}): ExploreRow => ({
  memberId: id, personId: `p${id}`, orgId: null, name, company: "Acme", country: "Singapore", role: "lp", stage: "engaged", group: null, priority: null, next: null, last: null, recentAt: null, ...x });
const STAGES = [["uncontacted", "Uncontacted"], ["contacted", "Contacted"], ["engaged", "Engaged"], ["passed", "Passed"]].map(([key, label]) => ({ key, label }));
let rows: ExploreRow[];
const estate = (x = {}) => ({ key: "a", label: "Alpha", defaultRole: "lp", available: true, todos: true, roles: [{ key: "lp", label: "LP prospect" }, { key: "in", label: "introducer" }], ...x }) as api.EstateInfo;

let state: ContactsState;
let setCrm: (e: api.EstateInfo) => void;
let bump: () => void;
let setAsk: (b: boolean) => void;
const onAskAbout = vi.fn();
function App({ from }: { from?: Partial<ContactsState> }) {
  const [s, setS] = useState<ContactsState>({ ...EMPTY_CONTACTS, view: "list", ...from });
  const [crm, change] = useState(estate());
  const [signal, setSignal] = useState(0);
  const [askBusy, setBusy] = useState(false);
  state = s;
  setCrm = change;
  bump = () => setSignal((n) => n + 1);
  setAsk = setBusy;
  return (
    <AskPageContext.Provider value={{ askBusy, above: "pane", reportBusy: () => {} }}>
      <ContactsPanel estate={crm} state={s} onChange={setS} onUnauthorized={() => {}} reloadSignal={signal} viewSwitchOutside explorer onAskAbout={onAskAbout} />
    </AskPageContext.Provider>
  );
}
const start = async (from?: Partial<ContactsState>) => {
  render(<App from={from} />);
  await screen.findByRole("searchbox");
};
const names = () => screen.queryAllByRole("button", { expanded: false }).concat(screen.queryAllByRole("button", { expanded: true })).map((b) => b.querySelector(".font-semibold")?.textContent ?? "").filter((t) => /^[A-Z][a-z]+ /.test(t)).map((t) => t.replace("★", "").trim()).sort();
const tile = (name: RegExp) => within(screen.getByRole("group", { name: "Stage" })).getByRole("button", { name });
const press = (name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const moveTo = async (stage: string) => {
  await press(/^Stage: /);
  await user.click(within(screen.getByRole("group", { name: /^Move / })).getByRole("button", { name: stage }));
};
const signedAs = (proposal: object) => ({ status: 200, body: { ok: true, signed: { proposal, signature: "s" } } }) as never;
const acted = (status: string, message = "Done.") => ({ status: 200, body: { status, message } }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  rows = [row("1", "Ann Lee", { priority: "high" }), row("2", "Bo Chan", { role: "in", country: "Japan", last: { kind: "call", at: `${addDays(TODAY, -40)}T00:00:00.000Z`, text: "Spoke" } }), row("3", "Cy Park", { stage: "contacted", next: { text: "Ring", day: addDays(TODAY, -1) } }), row("4", "Di Ross", { stage: "uncontacted", country: null }), row("5", "Ed Moss", { stage: "passed" })];
  m.loadExplore.mockImplementation(async (_e, o) => ({ status: 200, body: { explore: { rows: o?.member ? rows.filter((r) => r.memberId === o.member) : rows, stages: STAGES, total: rows.length } } }) as never);
  m.loadImports.mockResolvedValue({ status: 200, body: { imports: [{ label: "May list", count: 3, at: "" }], stages: [] } } as never);
  m.loadProfile.mockResolvedValue({ status: 200, body: { profile: { kind: "person", personId: "p1", orgId: null, name: "Ann Lee", title: null, company: null, email: null, phone: null, linkedin: null, country: null, website: null, notes: null, member: null, memberOf: null, group: null, moveUp: null, timelineOf: null, timelineTotal: 1, people: [], stages: [], timeline: [{ at: "2026-12-01T00:00:00.000Z", kind: "system", by: null, summary: "stage" }, { at: "2026-12-01T00:00:00.000Z", kind: "note", by: null, summary: "Likes short tenors" }] } } } as never);
  m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [] } } as never);
});
afterEach(cleanup);

describe("the explorer: seeing and slicing", () => {
  it("opens on the active stages, with counts for every stage and type", async () => {
    await start();
    expect(names()).toEqual(["Ann Lee", "Bo Chan", "Cy Park"]);
    expect(within(screen.getByRole("group", { name: "Stage" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["2Engaged", "1Contacted", "1Still to approach"]);
    expect(within(screen.getByRole("group", { name: "Type" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["All3", "LP prospects2", "Introducers1"]);
    expect(screen.getByText(/overdue/)).toBeInTheDocument();
    expect(m.searchContacts).not.toHaveBeenCalled();
  });
  it("tiles, types and flags combine; pressing a tile again clears it", async () => {
    await start();
    await user.click(tile(/Still to approach/));
    expect(names()).toEqual(["Di Ross"]);
    await user.click(tile(/Still to approach/));
    await press(/^Introducers/);
    expect(tile(/Engaged/)).toHaveTextContent("1");
    await press("Gone quiet");
    expect(names()).toEqual(["Bo Chan"]);
    await press("High priority");
    expect(screen.getByText("No contacts match.")).toBeInTheDocument();
    await press("Clear filters");
    expect(names()).toHaveLength(3);
    await press("Passed (1)");
    expect(names()).toEqual(["Ed Moss"]);
  });
  it("a search looks in every stage and clears the tile; nobody found offers everyone on file", async () => {
    await start();
    await user.click(tile(/Contacted/));
    await user.type(screen.getByRole("searchbox"), "moss");
    expect(names()).toEqual(["Ed Moss"]);
    await user.type(screen.getByRole("searchbox"), "x");
    m.searchContacts.mockResolvedValue({ status: 200, body: { contacts: [{ kind: "person", personId: "p9", name: "Off Line", company: "Z", member: null, memberOf: null }] } } as never);
    await press("Search everyone on file");
    await user.click(await screen.findByRole("button", { name: /Off Line/ }));
    expect(state.open).toEqual({ personId: "p9" });
  });
  it("region, and the More menu's choices show as removable chips", async () => {
    await start();
    await user.selectOptions(screen.getByLabelText("Region"), "c:Japan");
    expect(names()).toEqual(["Bo Chan"]);
    await press(/^More/);
    await user.selectOptions(screen.getByLabelText("Import"), "May list");
    await waitFor(() => expect(m.loadExplore).toHaveBeenLastCalledWith("a", { group: "default", importLabel: "May list" }));
    await press("Remove Import: May list");
    await waitFor(() => expect(m.loadExplore).toHaveBeenLastCalledWith("a", { group: "default", importLabel: null }));
    expect(screen.queryByText(/^Import:/)).toBeNull();
  });
  it("starts on the stage picked in the dots view", async () => {
    await start({ stage: "contacted" });
    await waitFor(() => expect(names()).toEqual(["Cy Park"]));
    expect(tile(/Contacted/)).toHaveAttribute("aria-pressed", "true");
  });
  it("says when it could not load, and Retry loads", async () => {
    m.loadExplore.mockResolvedValueOnce({ status: 502, body: { error: "x" } } as never);
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Ann Lee")).toBeInTheDocument();
  });
});

describe("the explorer: acting from the list", () => {
  it("a row opens with its history, without system entries, and Ask can be pointed at it", async () => {
    await start();
    await press(/^Ann Lee/);
    expect(await screen.findByText("Note: Likes short tenors")).toBeInTheDocument();
    expect(screen.queryByText(/System/)).toBeNull();
    await press("Ask about them");
    expect(onAskAbout).toHaveBeenLastCalledWith({ target: { personId: "p1" }, name: "Ann Lee", company: "Acme" }, true);
    await press(/^Ann Lee/);
    expect(onAskAbout).toHaveBeenLastCalledWith(null, false);
  });
  it("a stage change saves at once, keeps the row where it is, updates the counts, and can be undone", async () => {
    await start();
    await press(/^Ann Lee/);
    m.proposeChange.mockResolvedValueOnce(signedAs({ kind: "move_stage", fromStage: "engaged" }));
    m.actOnCrm.mockImplementation(async (b) => {
      rows = rows.map((r) => (r.memberId === "1" ? { ...r, stage: (b.proposal as unknown as { to?: string }).to ?? "contacted" } : r));
      return acted("moved");
    });
    await moveTo("Contacted");
    await waitFor(() => expect(tile(/Contacted/)).toHaveTextContent("2"));
    expect(m.proposeChange).toHaveBeenCalledWith({ estate: "a", kind: "move_stage", target: { memberId: "1" }, stage: "contacted" });
    expect(within(screen.getByRole("region", { name: "Engaged" })).getByText(/Now Contacted/)).toBeInTheDocument();
    m.proposeChange.mockResolvedValueOnce(signedAs({ kind: "move_stage", fromStage: "contacted", to: "engaged" }));
    await press("Undo");
    await waitFor(() => expect(tile(/Engaged/)).toHaveTextContent("2"));
    expect(m.proposeChange).toHaveBeenLastCalledWith({ estate: "a", kind: "move_stage", target: { memberId: "1" }, stage: "engaged" });
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
  it("undo leaves a newer change made elsewhere alone", async () => {
    await start();
    await press(/^Bo Chan/);
    m.proposeChange.mockResolvedValueOnce(signedAs({ kind: "set_priority", fromPriority: null }));
    m.actOnCrm.mockResolvedValue(acted("set"));
    await user.click(screen.getAllByRole("button", { name: "High priority" })[1]);
    m.proposeChange.mockResolvedValueOnce(signedAs({ kind: "set_priority", fromPriority: "low" }));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText(/^Not undone/)).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledTimes(1);
  });
  it("a change is refused, and nothing written, when they were moved elsewhere since the list was read", async () => {
    await start();
    await press(/^Ann Lee/);
    m.proposeChange.mockResolvedValue(signedAs({ kind: "move_stage", fromStage: "passed" }));
    rows = rows.map((r) => (r.memberId === "1" ? { ...r, stage: "passed" } : r));
    await moveTo("Contacted");
    expect(await screen.findByRole("alert")).toHaveTextContent("Changed elsewhere");
    expect(await screen.findByText(/Now Passed/)).toBeInTheDocument();
    expect(m.actOnCrm).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
  it("a failed note keeps what was typed, also through a filter and a re-read; then it saves", async () => {
    await start();
    await press(/^Ann Lee/);
    await press("Add note");
    await user.type(screen.getByLabelText("Note"), "Call in May");
    m.proposeChange.mockRejectedValueOnce(new Error("offline"));
    await press("Save note");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
    act(() => bump());
    await user.click(tile(/Contacted/));
    await user.click(tile(/Contacted/));
    await press(/^Ann Lee/);
    expect(screen.getByLabelText("Note")).toHaveValue("Call in May");
    m.proposeChange.mockResolvedValue(signedAs({ kind: "add_note" }));
    m.actOnCrm.mockResolvedValue(acted("added"));
    await press("Save note");
    await waitFor(() => expect(screen.queryByLabelText("Note")).toBeNull());
    expect(m.actOnCrm).toHaveBeenLastCalledWith(expect.objectContaining({ estate: "a", text: "Call in May" }));
  });
  it("a refusal is said in the row", async () => {
    await start();
    await press(/^Ann Lee/);
    m.proposeChange.mockResolvedValue(signedAs({ kind: "move_stage", fromStage: "engaged" }));
    m.actOnCrm.mockResolvedValue(acted("changed", "Ann Lee is now in Passed; nothing changed."));
    await moveTo("Contacted");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ann Lee is now in Passed");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
  it("a to-do saves for that contact; a CRM without to-dos offers none", async () => {
    await start();
    await press(/^Ann Lee/);
    await press("Add to-do");
    await user.type(screen.getByLabelText("To-do"), "Send deck{Enter}");
    m.todoAction.mockResolvedValue({ status: 200, body: { status: "ok", todo: {} } } as never);
    await waitFor(() => expect(m.todoAction).toHaveBeenCalledWith("a", { action: "add", title: "Send deck", dueDate: TODAY, target: { memberId: "1" } }));
    cleanup();
    render(<App />);
    await screen.findByRole("searchbox");
    act(() => setCrm(estate({ key: "b", todos: false })));
    await user.click(await screen.findByRole("button", { name: /^Ann Lee/ }));
    expect(screen.queryByRole("button", { name: "Add to-do" })).toBeNull();
  });
  it("saves wait while Ask is busy", async () => {
    await start();
    await press(/^Ann Lee/);
    act(() => setAsk(true));
    await press("Stage: Engaged");
    expect(within(screen.getByRole("group", { name: "Move Ann Lee to" })).getByRole("button", { name: "Contacted" })).toBeDisabled();
    expect(screen.getByText("Saving waits until Ask is done.")).toBeInTheDocument();
  });
});

describe("the explorer: coming back", () => {
  it("a profile and back keeps the filters and the open row", async () => {
    await start();
    await press(/^Introducers/);
    await press(/^Bo Chan/);
    await press("Open profile");
    expect(state.open).toEqual({ personId: "p2" });
    await user.click(await screen.findByRole("button", { name: /contacts/i }));
    expect(await screen.findByRole("button", { name: /^Bo Chan/ })).toHaveAttribute("aria-expanded", "true");
    expect(names()).toEqual(["Bo Chan"]);
  });
  it("a re-read brings in a new contact and moves nobody", async () => {
    await start();
    rows = [...rows.map((r) => (r.memberId === "1" ? { ...r, stage: "passed" } : r)), row("6", "Flo New")];
    act(() => bump());
    expect(await screen.findByText("Flo New")).toBeInTheDocument();
    expect(names()).toEqual(["Ann Lee", "Bo Chan", "Cy Park", "Flo New"]);
  });
  it("a re-read never pushes the open row, or a note being typed, off the screen", async () => {
    rows = Array.from({ length: 8 }, (_, i) => row(`m${i}`, `Mo Lee${"abcdefgh"[i]}`));
    await start();
    await press(/^Mo Leeh/);
    await press("Add note");
    await user.type(screen.getByLabelText("Note"), "Half");
    rows = [...rows, row("z", "Aa First", { priority: "high" })];
    act(() => bump());
    await screen.findByText("Aa First");
    expect(screen.getByLabelText("Note")).toHaveValue("Half");
  });
  it("changing CRM during a save shows and changes nothing of the other", async () => {
    await start();
    await press(/^Ann Lee/);
    let answer: (v: never) => void = () => {};
    m.proposeChange.mockResolvedValue(signedAs({ kind: "move_stage", fromStage: "engaged" }));
    m.actOnCrm.mockReturnValue(new Promise((r) => (answer = r)) as never);
    await moveTo("Contacted");
    act(() => setCrm(estate({ key: "b", label: "Beta" })));
    await screen.findByRole("searchbox");
    await waitFor(() => expect(state.explore?.estate).toBe("b"));
    await act(async () => answer(acted("moved")));
    expect(tile(/Engaged/)).toHaveTextContent("2");
    expect(state.explore?.estate).toBe("b");
  });
});
