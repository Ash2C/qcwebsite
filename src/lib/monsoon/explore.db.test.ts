import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/monsoon/accounts/account", async () => (await import("@/lib/monsoon/testing/account")).mockRequireAccount());
import { GET } from "@/app/api/monsoon/contacts/route";
import { fakeAccount, signInAs } from "./testing/account";
import { makeV2TestDb, testDb } from "./testing/db";
import { listExplore } from "./explore";
import { entryText } from "./explore-rules";

let db: Client;
async function person(name: string, x: { group?: string; country?: string; org?: string; stage?: string } = {}): Promise<string> {
  const p = await db.query("INSERT INTO people (name, name_key, source, country, org_id, email) VALUES ($1, lower($1), 'test', $2, $3, 'secret@x.example') RETURNING id", [name, x.country ?? null, x.org ?? null]);
  const m = await db.query(`INSERT INTO members (person_id, role, stage, source${x.group ? ", contact_group" : ""}) VALUES ($1, 'investor', $2, 'test'${x.group ? ", $3" : ""}) RETURNING id`, x.group ? [p.rows[0].id, x.stage ?? "engaged", x.group] : [p.rows[0].id, x.stage ?? "engaged"]);
  return m.rows[0].id;
}
const org = async (name: string, country: string) => (await db.query("INSERT INTO orgs (name, name_key, source, country) VALUES ($1, lower($1), 'test', $2) RETURNING id", [name, country])).rows[0].id as string;
const touch = (m: string, at: string, kind: string, summary: string) => db.query("INSERT INTO touches (member_id, at, kind, summary) VALUES ($1, $2, $3, $4)", [m, at, kind, summary]);

it("entry text loses the mail log's link and id", () => {
  expect(entryText("Email out: Deck (gmail:https://mail.google.com/x) [gm:19a]")).toBe("Email out: Deck");
  expect(entryText("Email out: Deck (gmail:https://mail.goo")).toBe("Email out: Deck");
  expect(entryText("Called (left a message)")).toBe("Called (left a message)");
  expect(entryText("x".repeat(300))).toHaveLength(160);
});

describe.skipIf(!testDb.available)("listExplore (real Postgres)", () => {
  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    signInAs(fakeAccount({ db }));
  });
  afterEach(async () => {
    await db.end();
  });

  it("a row: country falls back to the firm's; being added is not contact; no email", async () => {
    const o = await org("Firm", "Japan");
    const m = await person("Ann", { org: o });
    await touch(m, "2026-12-01T10:00:00Z", "call", "Spoke");
    await touch(m, "2026-12-05T10:00:00Z", "meeting", "Added by hand: from a list");
    await touch(m, "2026-12-05T11:00:00Z", "meeting", "Added from a screenshot");
    await touch(m, "2026-12-06T10:00:00Z", "system", "priority high");
    const { rows, total, stages } = await listExplore(db, {});
    expect(total).toBe(1);
    expect(stages[0].key).toBe("uncontacted");
    expect(rows[0]).toMatchObject({ memberId: m, name: "Ann", company: "Firm", country: "Japan", stage: "engaged", next: null, last: { kind: "call", text: "Spoke", at: "2026-12-01T10:00:00.000Z" } });
    expect(JSON.stringify(rows)).not.toContain("secret@");
    await touch(m, "2026-12-07T10:00:00Z", "meeting", "Card captured in person");
    expect((await listExplore(db, {})).rows[0].last?.at).toBe("2026-12-07T10:00:00.000Z");
  });

  it("the route: the groups the list would show, one member by id, and a bad id refused", async () => {
    await person("Rel", { group: "relationship" });
    const intel = await person("Intel", { group: "intel" });
    const get = async (q: string) => GET(new Request(`http://localhost/api/monsoon/contacts?estate=main&explore=1${q}`));
    const names = async (q: string) => ((await (await get(q)).json()) as { explore: { rows: { name: string }[] } }).explore.rows.map((r) => r.name).sort();
    expect(await names("")).toEqual(["Rel"]);
    expect(await names("&group=all")).toEqual(["Intel", "Rel"]);
    expect(await names("&q=zz")).toEqual(["Rel"]);
    expect(await names(`&member=${intel}`)).toEqual(["Intel"]);
    expect((await get("&member=1")).status).toBe(400);
    await db.query("UPDATE people SET source = 'import:May list' WHERE name = 'Intel'");
    expect(await names("&import=May%20list")).toEqual(["Intel"]);
    expect(await names("&import=May%20list&group=relationship")).toEqual([]);
    expect(await names("&import=Other")).toEqual([]);
  });
});

const v2 = makeV2TestDb("explore_v2");
describe.skipIf(!v2.available)("listExplore on a CRM without groups", () => {
  it("lists everyone, with no group", async () => {
    await v2.reset();
    db = await v2.connect();
    try {
      await person("Old");
      expect((await listExplore(db, { groups: ["intel"] })).rows).toMatchObject([{ name: "Old", group: null }]);
    } finally {
      await db.end();
    }
  });
});
