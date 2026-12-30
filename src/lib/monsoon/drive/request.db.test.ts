import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "pg";
import { testDb } from "../testing/db";
import { crmNames } from "./request";

describe.skipIf(!testDb.available)("crmNames", () => {
  let db: Client;
  beforeAll(async () => {
    await testDb.reset();
    db = await testDb.connect();
  });
  afterAll(async () => {
    await db?.end();
  });

  it("reads people and companies, each name once", async () => {
    await db.query("INSERT INTO orgs (name, name_key, source) VALUES ('Zz Falcon Group', 'zz falcon group', 'test')");
    await db.query("INSERT INTO people (name, name_key, source) VALUES ('Zz Joe Marlowe', 'zz joe marlowe', 'test'), ('Zz Joe Marlowe', 'zz joe marlowe 2', 'test')");
    expect((await crmNames(db)).filter((name) => name.startsWith("Zz")).sort()).toEqual(["Zz Joe Marlowe", "Zz Falcon Group"]);
  });
});
