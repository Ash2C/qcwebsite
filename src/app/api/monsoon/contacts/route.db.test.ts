import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
import { fakeAccount, signInAs } from "@/lib/monsoon/testing/account";
import { makeV2TestDb, testDb } from "@/lib/monsoon/testing/db";
import { GET } from "./route";

const get = (query: string) => GET(new Request(`http://localhost/api/monsoon/contacts?estate=main${query}`));
type Body = { contacts: { name: string; member: { group?: string } | null }[]; total: number; groupFilter: string[] | null; allShown?: boolean };
const names = (b: Body) => b.contacts.map((c) => c.name).sort();

async function seed(db: Client, withGroups: boolean) {
  for (const [name, group] of [["Zed Rel", "relationship"], ["Zed Intel", "intel"], ["Zed Aud", "audience"]] as const) {
    const pid = randomUUID();
    await db.query("INSERT INTO people (id, name, name_key, source) VALUES ($1, $2, $3, 'test')", [pid, name, name.toLowerCase()]);
    if (withGroups) {
      await db.query("INSERT INTO members (person_id, role, stage, source, contact_group) VALUES ($1, 'investor', 'engaged', 'test', $2)", [pid, group]);
    } else {
      await db.query("INSERT INTO members (person_id, role, stage, source) VALUES ($1, 'investor', 'engaged', 'test')", [pid]);
    }
  }
}

describe.skipIf(!testDb.available)("GET /api/monsoon/contacts with contact groups (real Postgres)", () => {
  let db: Client;
  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    signInAs(fakeAccount({ db }));
    await seed(db, true);
  });
  afterEach(async () => {
    await db.end();
  });

  it("default list hides intel and audience", async () => {
    for (const q of ["", "&sort=next", "&high=0&stage=engaged"]) {
      const body = (await (await get(q)).json()) as Body;
      expect(names(body)).toEqual(["Zed Rel"]);
      expect(body.groupFilter).toEqual(["relationship"]);
      expect(body.allShown).toBeUndefined();
      expect(body.contacts[0].member?.group).toBe("relationship");
    }
    const explicit = (await (await get("&group=default")).json()) as Body;
    expect(names(explicit)).toEqual(["Zed Rel"]);
  });

  it("board=1 answers the Monsoon view: every stage with its count and dots, in the groups the list would show", async () => {
    type Board = { board: { key: string; count: number; dots: { name: string }[] }[]; groupFilter: string[] | null; contacts?: unknown };
    const body = (await (await get("&board=1")).json()) as Board;
    expect(body.contacts).toBeUndefined();
    expect(body.board.map((s) => s.key)).toEqual(["uncontacted", "contacted", "engaged", "client", "passed"]);
    expect(body.board.find((s) => s.key === "engaged")).toMatchObject({ count: 1, dots: [{ name: "Zed Rel" }] });
    expect(body.groupFilter).toEqual(["relationship"]);
    // A search typed in the list does not change the board, and a group can be asked for.
    const searched = (await (await get("&board=1&q=zed")).json()) as Board;
    expect(searched.board.find((s) => s.key === "engaged")?.count).toBe(1);
    const all = (await (await get("&board=1&group=all")).json()) as Board;
    expect(all.board.find((s) => s.key === "engaged")?.count).toBe(3);
    expect(all.groupFilter).toBeNull();
    // `asOf` is handed back as `since`: nothing has happened after it, and everything after a long-ago one is fresh.
    type Fresh = { asOf: string; board: { dots: { fresh: boolean }[] }[] };
    const first = (await (await get("&board=1&group=all")).json()) as Fresh;
    expect(Date.parse(first.asOf)).not.toBeNaN();
    const again = (await (await get(`&board=1&group=all&since=${encodeURIComponent(first.asOf)}`)).json()) as Fresh;
    expect(again.board.flatMap((s) => s.dots).some((d) => d.fresh)).toBe(false);
    const longAgo = (await (await get("&board=1&group=all&since=2020-01-01T00:00:00Z")).json()) as Fresh;
    expect(longAgo.board.flatMap((s) => s.dots).every((d) => d.fresh)).toBe(true);
    const nonsense = (await (await get("&board=1&group=all&since=yesterday-ish")).json()) as Fresh;
    expect(nonsense.board.flatMap((s) => s.dots).some((d) => d.fresh)).toBe(false);
    const investors = (await (await get("&board=1&group=all&role=investor")).json()) as Board;
    expect(investors.board.find((s) => s.key === "engaged")?.count).toBe(3);
    const none = (await (await get("&board=1&group=all&role=introducer")).json()) as Board;
    expect(none.board.find((s) => s.key === "engaged")?.count).toBe(0);
  });

  it("group=intel lists only intel", async () => {
    const body = (await (await get("&group=intel")).json()) as Body;
    expect(names(body)).toEqual(["Zed Intel"]);
    expect(body.total).toBe(1);
    expect(body.groupFilter).toEqual(["intel"]);
    const sorted = (await (await get("&group=audience&sort=stage")).json()) as Body;
    expect(names(sorted)).toEqual(["Zed Aud"]);
  });

  it("group=all lists everyone", async () => {
    for (const q of ["&group=all", "&group=all&sort=next"]) {
      const body = (await (await get(q)).json()) as Body;
      expect(names(body)).toEqual(["Zed Aud", "Zed Intel", "Zed Rel"]);
      expect(body.groupFilter).toBeNull();
      expect(body.allShown).toBeUndefined();
    }
  });

  it("all groups switched off shows everyone with allShown", async () => {
    await db.query("UPDATE group_settings SET enabled = false WHERE process = 'contacts'");
    const body = (await (await get("")).json()) as Body;
    expect(names(body)).toEqual(["Zed Aud", "Zed Intel", "Zed Rel"]);
    expect(body.groupFilter).toBeNull();
    expect(body.allShown).toBe(true);
  });

  it("a switch turned on for intel brings intel into the default list", async () => {
    await db.query("UPDATE group_settings SET enabled = true WHERE process = 'contacts' AND contact_group = 'intel'");
    const body = (await (await get("")).json()) as Body;
    expect(names(body)).toEqual(["Zed Intel", "Zed Rel"]);
    expect(body.groupFilter).toEqual(["relationship", "intel"]);
  });

  it("a search ignores the group filter unless a group or all is named", async () => {
    const plain = (await (await get("&q=zed")).json()) as Body;
    expect(names(plain)).toEqual(["Zed Aud", "Zed Intel", "Zed Rel"]);
    expect(plain.groupFilter).toBeNull();
    const intel = (await (await get("&q=zed&group=intel")).json()) as Body;
    expect(names(intel)).toEqual(["Zed Intel"]);
    expect(intel.groupFilter).toEqual(["intel"]);
    const all = (await (await get("&q=zed&group=all")).json()) as Body;
    expect(names(all)).toHaveLength(3);
    expect(all.groupFilter).toBeNull();
  });

  it("an import list shows every group under Default, and honours a named group", async () => {
    await db.query("UPDATE people SET source = 'import:Batch'");
    const body = (await (await get("&import=Batch")).json()) as Body;
    expect(names(body)).toEqual(["Zed Aud", "Zed Intel", "Zed Rel"]);
    expect(body.groupFilter).toBeNull();
    const intel = (await (await get("&import=Batch&group=intel")).json()) as Body;
    expect(names(intel)).toEqual(["Zed Intel"]);
    expect(intel.groupFilter).toEqual(["intel"]);
  });

  it("an unknown group value is treated as the default", async () => {
    const body = (await (await get("&group=bogus")).json()) as Body;
    expect(names(body)).toEqual(["Zed Rel"]);
  });
});

describe.skipIf(!testDb.available)("GET /api/monsoon/contacts on a CRM below schema version 3 (real Postgres)", () => {
  const v2 = makeV2TestDb("contacts_route_v2");
  let db: Client;
  beforeEach(async () => {
    await v2.reset();
    db = await v2.connect();
    signInAs(fakeAccount({ db }));
    await seed(db, false);
  });
  afterEach(async () => {
    await db.end();
  });

  it("v2 CRM: list, search and group parameters unchanged, groupFilter null", async () => {
    for (const q of ["", "&sort=next", "&group=intel", "&group=all", "&q=zed", "&q=zed&group=intel"]) {
      const res = await get(q);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Body;
      expect(names(body)).toEqual(["Zed Aud", "Zed Intel", "Zed Rel"]);
      expect(body.groupFilter).toBeNull();
      expect(body.allShown).toBeUndefined();
      expect(body.contacts[0].member).not.toHaveProperty("group");
    }
  });
});
