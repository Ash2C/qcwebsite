import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BOARD_DOTS_MAX, listBoard } from "./sift";
import { makeTestDb } from "./testing/db";

const testDb = makeTestDb("sift_board");

// The Monsoon view: every stage in pipeline order, with how many contacts it holds and a dot each.
describe.skipIf(!testDb.available)("the Monsoon view's board (real Postgres)", () => {
  let db: Client;
  const person = async (name: string, stage: string, more: { priority?: string; group?: string; org?: string; role?: string } = {}) => {
    const orgId = more.org
      ? (await db.query("INSERT INTO orgs (name, name_key, source) VALUES ($1, lower($1), 'seed') RETURNING id", [more.org])).rows[0].id
      : null;
    const id = (await db.query("INSERT INTO people (name, name_key, org_id, source) VALUES ($1, lower($1), $2, 'seed') RETURNING id", [name, orgId])).rows[0].id;
    await db.query(
      "INSERT INTO members (person_id, role, stage, priority, contact_group, source) VALUES ($1, $5, $2, $3, $4, 'seed')",
      [id, stage, more.priority ?? null, more.group ?? "relationship", more.role ?? "investor"],
    );
    return id as string;
  };

  beforeAll(async () => {
    await testDb.reset();
    db = await testDb.connect();
    await person("Cara Low", "engaged", { role: "introducer" });
    await person("Abe High", "engaged", { priority: "high", org: "Harbour Capital" });
    await person("Bea Intel", "engaged", { group: "intel" });
    await person("Dan Met", "client");
    const org = (await db.query("INSERT INTO orgs (name, name_key, source) VALUES ('Zulu Holdings', 'zulu holdings', 'seed') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO members (org_id, role, stage, contact_group, source) VALUES ($1, 'investor', 'client', 'relationship', 'seed')", [org]);
    await db.query(
      `INSERT INTO people (name, name_key, source)
       SELECT 'U ' || lpad(i::text, 3, '0'), 'u ' || lpad(i::text, 3, '0'), 'seed' FROM generate_series(1, ${BOARD_DOTS_MAX + 20}) AS i`,
    );
    await db.query(
      "INSERT INTO members (person_id, role, stage, contact_group, source) SELECT id, 'investor', 'uncontacted', 'relationship', 'seed' FROM people WHERE name LIKE 'U %'",
    );
    await db.query("UPDATE members SET priority = 'high' WHERE person_id = (SELECT id FROM people WHERE name = 'U 170')");
  });
  afterAll(async () => {
    await db?.end();
  });

  it("lists every stage in pipeline order, empty ones too", async () => {
    const board = await listBoard(db, {});
    const stages = (await db.query("SELECT key FROM stages ORDER BY ord, key")).rows;
    expect(board.map((s) => s.key)).toEqual(stages.map((s) => s.key));
    expect(board.find((s) => s.key === "contacted")).toMatchObject({ count: 0, dots: [] });
  });

  it("gives each contact a dot with its name, company and priority: high first, then by name", async () => {
    const engaged = (await listBoard(db, {})).find((s) => s.key === "engaged");
    expect(engaged?.count).toBe(3);
    expect(engaged?.dots.map((d) => [d.name, d.company, d.high])).toEqual([
      ["Abe High", "Harbour Capital", true],
      ["Bea Intel", null, false],
      ["Cara Low", null, false],
    ]);
    expect(engaged?.dots[0].personId).toMatch(/^[0-9a-f-]{36}$/);
    expect(engaged?.dots[0].memberId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a company on the pipeline is a dot too, with no person id", async () => {
    const met = (await listBoard(db, {})).find((s) => s.key === "client");
    expect(met?.dots.map((d) => [d.name, d.personId === null])).toEqual([["Dan Met", false], ["Zulu Holdings", true]]);
  });

  it("caps a stage's dots but counts everyone, and keeps the high-priority ones inside the cap", async () => {
    const un = (await listBoard(db, {})).find((s) => s.key === "uncontacted");
    expect(un?.count).toBe(BOARD_DOTS_MAX + 20);
    expect(un?.dots).toHaveLength(BOARD_DOTS_MAX);
    expect(un?.dots[0]).toMatchObject({ name: "U 170", high: true });
  });

  it("keeps only the contacts of the role asked for, and counts only those", async () => {
    const board = await listBoard(db, { role: "introducer" });
    expect(board.find((s) => s.key === "engaged")).toMatchObject({ count: 1, dots: [{ name: "Cara Low" }] });
    expect(board.find((s) => s.key === "uncontacted")).toMatchObject({ count: 0, dots: [] });
    expect((await listBoard(db, { role: "investor", groups: ["relationship"] })).find((s) => s.key === "engaged")?.dots.map((d) => d.name)).toEqual(["Abe High"]);
  });

  it("keeps only the groups asked for", async () => {
    const engaged = (await listBoard(db, { groups: ["relationship"] })).find((s) => s.key === "engaged");
    expect(engaged?.count).toBe(2);
    expect(engaged?.dots.map((d) => d.name)).toEqual(["Abe High", "Cara Low"]);
  });
});
