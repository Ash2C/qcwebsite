import { describe, expect, it } from "vitest";
import type { ExploreRow } from "./explore";
import { arrange, dayOf, entryLine, facets, isQuiet, keepPlaces, NO_FILTERS, regionOf, tilesOf, type ExploreFilters } from "./explore-rules";

const TODAY = "2026-12-30";
const STAGES = ["uncontacted", "contacted", "engaged", "client", "parked", "passed"].map((key) => ({ key, label: key }));
const row = (id: string, x: Partial<ExploreRow> = {}): ExploreRow => ({
  memberId: id, personId: id, orgId: null, name: `N${id}`, company: "Firm", country: "Singapore", role: "lead", stage: "engaged", group: null,
  priority: null, next: null, last: null, recentAt: null, ...x });
const f = (x: Partial<ExploreFilters> = {}): ExploreFilters => ({ ...NO_FILTERS, ...x });
const last = (day: string) => ({ kind: "call", at: `${day}T00:00:00.000Z`, text: "x" });
const ALL = [
  row("1", { stage: "contacted", priority: "high" }), row("2", { role: "partner", country: "Switzerland", last: last("2026-11-01") }),
  row("3", { stage: "uncontacted", country: null }), row("4", { country: "Atlantis", next: { text: "Call", day: "2027-01-02" } }), row("5", { stage: "passed", name: "Zed Gone" })];
const ids = (x: Partial<ExploreFilters>) => arrange(ALL, f(x), STAGES, TODAY).flatMap((g) => g.ids).sort();

describe("the explorer's rules", () => {
  it("splits any CRM's stages: active ones most advanced first, still to approach, set aside", () => {
    const t = tilesOf(STAGES);
    expect(t.active.map((s) => s.key)).toEqual(["client", "engaged", "contacted"]);
    expect(t.later?.key).toBe("uncontacted");
    expect(t.out.map((s) => s.key)).toEqual(["parked", "passed"]);
    expect(tilesOf([{ key: "new", label: "New" }])).toEqual({ active: [{ key: "new", label: "New" }], later: null, out: [] });
  });
  it("regions", () => {
    expect([regionOf(" hong kong "), regionOf("Atlantis"), regionOf(null)]).toEqual(["Asia Pacific", "Other", ""]);
  });
  it("opens on the active stages; a stage or a search reaches the rest", () => {
    expect(ids({})).toEqual(["1", "2", "4"]);
    expect(ids({ stage: "uncontacted" })).toEqual(["3"]);
    expect(ids({ q: "gone zed" })).toEqual(["5"]);
  });
  it("each filter, and together", () => {
    expect(ids({ role: "partner" })).toEqual(["2"]);
    expect(ids({ high: true })).toEqual(["1"]);
    expect(ids({ noNext: true })).toEqual(["1", "2"]);
    expect(ids({ quiet: true })).toEqual(["2"]);
    expect(ids({ place: "r:Europe" })).toEqual(["2"]);
    expect(ids({ place: "c:Singapore" })).toEqual(["1"]);
    expect(ids({ place: "-", stage: "uncontacted" })).toEqual(["3"]);
    expect(ids({ quiet: true, high: true })).toEqual([]);
  });
  it("quiet is more than 30 days, and never for someone not contacted", () => {
    expect(isQuiet(row("a", { last: last("2026-11-30") }), TODAY)).toBe(false);
    expect(isQuiet(row("a", { last: last("2026-11-29") }), TODAY)).toBe(true);
    expect(isQuiet(row("a"), TODAY)).toBe(false);
  });
  it("after a re-read someone moved into the list elsewhere is listed", () => {
    const old = arrange(ALL, f(), STAGES, TODAY);
    const moved = ALL.map((r) => (r.memberId === "3" ? { ...r, stage: "contacted" } : r));
    expect(keepPlaces(old, moved, f(), STAGES, TODAY).find((g) => g.key === "contacted")?.ids).toEqual(["1", "3"]);
  });
  it("an entry's line never says its kind twice", () => {
    expect([entryLine("call", "Spoke"), entryLine("email", "Email out: Deck"), entryLine("note", "")]).toEqual(["Call: Spoke", "Email out: Deck", "Note"]);
  });
  it("a date-only entry keeps its date", () => expect(dayOf("2026-12-10T00:00:00.000Z")).toBe("2026-12-10"));
  it("a count follows every filter but its own", () => {
    const c = facets(ALL, f({ high: true, stage: "contacted", role: "lead" }), STAGES, TODAY);
    expect(c.stages).toEqual({ contacted: 1 });
    expect(c.roles).toEqual({ lead: 1 });
    expect(facets(ALL, f({ place: "c:Singapore" }), STAGES, TODAY).countries).toEqual({ Singapore: 1, Switzerland: 1, Atlantis: 1 });
    expect(facets(ALL, f({ stage: "contacted" }), STAGES, TODAY).stages).toEqual({ contacted: 1, engaged: 2, uncontacted: 1, passed: 1 });
  });
  it("orders by high priority, then soonest next action, then name; and by the other orders with blanks last", () => {
    const rows = [row("a", { name: "B" }), row("b", { name: "A" }), row("c", { next: { text: "x", day: "2027-02-01" } }), row("d", { next: { text: "x", day: "2027-01-01" } }), row("g", { next: { text: "x", day: null } }), row("e", { priority: "high" })];
    const order = (x: Partial<ExploreFilters>) => arrange(rows, f(x), STAGES, TODAY)[0].ids.join("");
    expect(order({})).toBe("edcgba");
    expect(order({ order: "next" }).slice(0, 2)).toBe("dc");
    expect(order({ order: "next", flip: true }).slice(0, 2)).toBe("cd");
    const l = [row("a", { last: last("2026-12-01") }), row("b", { last: last("2026-12-05") }), row("c")];
    expect(arrange(l, f({ order: "last" }), STAGES, TODAY)[0].ids).toEqual(["b", "a", "c"]);
    expect(arrange(l, f({ order: "last", flip: true }), STAGES, TODAY)[0].ids).toEqual(["a", "b", "c"]);
  });
  it("after a re-read everyone keeps their place, the gone go and the new come in", () => {
    const old = arrange(ALL, f(), STAGES, TODAY);
    const changed = [...ALL.filter((r) => r.memberId !== "4").map((r) => (r.memberId === "2" ? { ...r, stage: "passed", priority: "high" as const } : r)), row("9"), row("8", { stage: "client" }), row("7", { stage: "uncontacted" })];
    expect(keepPlaces(old, changed, f(), STAGES, TODAY)).toEqual([{ key: "client", ids: ["8"] }, { key: "engaged", ids: ["2", "9"] }, { key: "contacted", ids: ["1"] }]);
  });
});
