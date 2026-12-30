// The contacts explorer's rules, run in the browser: regions, filters, counts and order. Pure.
import type { ExploreRow, ExploreStage } from "./explore";

export type ExploreOrder = "work" | "next" | "last" | "recent";
export type ExploreFilters = {
  stage: string;
  role: string;
  /** "" any, "-" no country, "r:<region>", "c:<country>" */
  place: string;
  high: boolean;
  quiet: boolean;
  noNext: boolean;
  q: string;
  order: ExploreOrder;
  flip: boolean;
};
export const NO_FILTERS: ExploreFilters = { stage: "", role: "", place: "", high: false, quiet: false, noNext: false, q: "", order: "work", flip: false };
export const QUIET_DAYS = 30;

/** The list is a country's name as written in the CRM; anything not on it is "Other". Same as the Traxo CRM View. */
export const REGIONS: [string, Set<string>][] = (
  [
    ["Asia Pacific", "Singapore|Hong Kong|Taiwan|China|Japan|South Korea|Korea|India|Indonesia|Malaysia|Philippines|Thailand|Vietnam|Cambodia|Macau|Bangladesh|Sri Lanka|Pakistan|Kazakhstan|Australia|New Zealand"],
    ["North America", "United States|USA|US|Canada"],
    ["Europe", "Netherlands|Switzerland|United Kingdom|UK|Luxembourg|Liechtenstein|Germany|France|Belgium|Austria|Italy|Spain|Portugal|Ireland|Monaco|Denmark|Sweden|Norway|Finland|Iceland|Poland|Czech Republic|Czechia|Hungary|Romania|Bulgaria|Greece|Cyprus|Malta|Jersey|Guernsey|Isle of Man|Estonia|Latvia|Lithuania|Croatia|Slovenia|Slovakia|Serbia|Ukraine"],
    ["Middle East", "United Arab Emirates|UAE|Bahrain|Saudi Arabia|Qatar|Kuwait|Oman|Israel|Jordan|Lebanon|Turkey|Türkiye"],
    ["Latin America", "Mexico|Brazil|Argentina|Chile|Colombia|Peru|Uruguay|Paraguay|Ecuador|Panama|Costa Rica|Bahamas|Cayman Islands|British Virgin Islands|Bermuda"],
    ["Africa", "South Africa|Nigeria|Kenya|Egypt|Morocco|Ghana|Mauritius|Tanzania|Uganda|Ethiopia|Rwanda|Botswana|Namibia"],
  ] as [string, string][]
).map(([name, list]) => [name, new Set(list.toLowerCase().split("|"))]);

export function regionOf(country: string | null): string {
  const c = (country ?? "").trim().toLowerCase();
  if (!c) return "";
  return REGIONS.find(([, set]) => set.has(c))?.[0] ?? "Other";
}

const LATER = "uncontacted";
const OUT = new Set(["passed", "parked", "lost", "declined"]);
export type Tiles = { active: ExploreStage[]; later: ExploreStage | null; out: ExploreStage[] };
/** The CRM's stages as the top of the screen shows them: the active ones, most advanced first; those still to approach; those set aside. */
export function tilesOf(stages: ExploreStage[]): Tiles {
  return {
    active: stages.filter((s) => s.key !== LATER && !OUT.has(s.key)).reverse(),
    later: stages.find((s) => s.key === LATER) ?? null,
    out: stages.filter((s) => OUT.has(s.key)),
  };
}

/** The local day of a time. Midnight UTC exactly is an entry logged with a date only: its date stands. */
export function dayOf(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  if (d.getTime() % 86_400_000 === 0) return d.toISOString().slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Spoken with before, and nothing for more than QUIET_DAYS days. Never contacted is not quiet. */
export function isQuiet(row: ExploreRow, today: string): boolean {
  return row.last !== null && Date.parse(today) - Date.parse(dayOf(row.last.at)) > QUIET_DAYS * 86_400_000;
}

/** An entry's words without the mail log's link and id at the end, also when they were cut part-way. */
export function entryText(summary: string | null, max = 160): string {
  const s = (summary ?? "").replace(/\s*\[gm:[^\]\s]*\]?/g, "").replace(/\s+\(gmail:[^)]*\)?$/, "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** "Call: Spoke to them"; the kind is not said twice when the words already start with it ("Email out: Deck"). */
export function entryLine(kind: string, text: string): string {
  const label = kind.charAt(0).toUpperCase() + kind.slice(1);
  return !text ? label : text.toLowerCase().startsWith(kind.toLowerCase()) ? text : `${label}: ${text}`;
}

type Skip = "stage" | "role" | "place";
type Context = { filters: ExploreFilters; active: Set<string>; words: string[]; today: string };
const contextOf = (filters: ExploreFilters, stages: ExploreStage[], today: string): Context => ({
  filters,
  active: new Set(tilesOf(stages).active.map((s) => s.key)),
  words: filters.q.trim().toLowerCase().split(/\s+/).filter(Boolean),
  today,
});

function fits(r: ExploreRow, c: Context, skip?: Skip): boolean {
  const f = c.filters;
  // With no stage chosen the list is the active stages; a search looks in every stage.
  if (skip !== "stage" && !(f.stage ? r.stage === f.stage : c.words.length > 0 || c.active.has(r.stage))) return false;
  if (skip !== "role" && f.role && r.role !== f.role) return false;
  if (skip !== "place" && f.place) {
    const there = f.place === "-" ? !r.country : f.place.startsWith("r:") ? regionOf(r.country) === f.place.slice(2) : r.country === f.place.slice(2);
    if (!there) return false;
  }
  if (f.high && r.priority !== "high") return false;
  if (f.quiet && !isQuiet(r, c.today)) return false;
  if (f.noNext && r.next) return false;
  const name = `${r.name} ${r.company ?? ""}`.toLowerCase();
  return c.words.every((w) => name.includes(w));
}

export type Counts = Record<string, number>;
/** Every count follows all the filters except its own. */
export function facets(rows: ExploreRow[], filters: ExploreFilters, stages: ExploreStage[], today: string) {
  const c = contextOf(filters, stages, today);
  const count = (skip: Skip, key: (r: ExploreRow) => string): Counts => {
    const out: Counts = {};
    for (const r of rows) if (fits(r, c, skip)) out[key(r)] = (out[key(r)] ?? 0) + 1;
    return out;
  };
  const roles = count("role", (r) => r.role);
  return { stages: count("stage", (r) => r.stage), roles, all: Object.values(roles).reduce((a, b) => a + b, 0), countries: count("place", (r) => r.country ?? "") };
}

const FAR = "9999";
function compare(order: ExploreOrder, flip: boolean): (a: ExploreRow, b: ExploreRow) => number {
  const byName = (a: ExploreRow, b: ExploreRow) => a.name.localeCompare(b.name) || a.memberId.localeCompare(b.memberId);
  const nextKey = (r: ExploreRow) => (r.next ? (r.next.day ?? FAR) : `${FAR}9`);
  if (order === "work") return (a, b) => Number(b.priority === "high") - Number(a.priority === "high") || nextKey(a).localeCompare(nextKey(b)) || byName(a, b);
  const key = (r: ExploreRow) => (order === "next" ? (r.next?.day ?? null) : order === "last" ? (r.last?.at ?? null) : r.recentAt);
  const dir = (order === "next") === flip ? -1 : 1;
  // Blanks come last whichever way the real ones run.
  return (a, b) => {
    const x = key(a), y = key(b);
    if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1;
    return dir * x.localeCompare(y) || byName(a, b);
  };
}

/** The list as laid out: each stage, most advanced first, with its members in order. */
export type Layout = { key: string; ids: string[] }[];
export function arrange(rows: ExploreRow[], filters: ExploreFilters, stages: ExploreStage[], today: string): Layout {
  const c = contextOf(filters, stages, today);
  const t = tilesOf(stages);
  const shown = rows.filter((r) => fits(r, c)).sort(compare(filters.order, filters.flip));
  return [...t.active, ...(t.later ? [t.later] : []), ...t.out]
    .map((s) => ({ key: s.key, ids: shown.filter((r) => r.stage === s.key).map((r) => r.memberId) }))
    .filter((g) => g.ids.length > 0);
}

/**
 * The layout after the rows were read again: everyone listed stays exactly where they are, whatever
 * changed about them; those gone from the CRM go, and anyone who fits the filters now and was not
 * listed (new, or changed elsewhere) takes their place in the order.
 */
export function keepPlaces(old: Layout, rows: ExploreRow[], filters: ExploreFilters, stages: ExploreStage[], today: string): Layout {
  const now = new Set(rows.map((r) => r.memberId));
  const listed = new Set(old.flatMap((g) => g.ids));
  const out = old.map((g) => ({ key: g.key, ids: g.ids.filter((id) => now.has(id)) }));
  const fresh = arrange(rows.filter((r) => !listed.has(r.memberId)), filters, stages, today);
  const byId = new Map(rows.map((r) => [r.memberId, r]));
  const ahead = compare(filters.order, filters.flip);
  for (const g of fresh) {
    let group = out.find((x) => x.key === g.key);
    if (!group) out.push((group = { key: g.key, ids: [] }));
    for (const id of g.ids) {
      // After the last one listed here who comes before them.
      const at = group.ids.findLastIndex((x) => ahead(byId.get(x)!, byId.get(id)!) < 0);
      group.ids.splice(at + 1, 0, id);
    }
  }
  const t = tilesOf(stages);
  const rank = [...t.active, ...(t.later ? [t.later] : []), ...t.out].map((s) => s.key);
  return out.filter((g) => g.ids.length > 0).sort((a, b) => rank.indexOf(a.key) - rank.indexOf(b.key));
}
