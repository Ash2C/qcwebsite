import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { encryptSecret } from "../accounts/crypto";
import { makeAccountsTestDb } from "../testing/db";
import { clearDriveLink, loadDriveLink as load, saveDriveLink } from "./link";

const db = makeAccountsTestDb();
const TOKEN = "1//0gPLAINREFRESHTOKEN-drive";
const ME = "vincent@traxocapital.com";
const loadDriveLink = async (...a: Parameters<typeof load>) => (await load(...a)).link;

describe.skipIf(!db.available)("the Drive link store", () => {
  let client: Client;
  let customerId: string;
  beforeAll(async () => {
    await db.reset();
    client = await db.connect();
  });
  afterAll(async () => {
    await client?.end();
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    await client.query("TRUNCATE drive_link, gmail_link, activity, setup_links, pipelines, people, customers, sign_in_attempts CASCADE");
    customerId = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    await client.query(
      "INSERT INTO pipelines (customer_id, key, label, default_role) SELECT $1, k, k, 'investor' FROM unnest(ARRAY['traxo', 'zeroone']) k",
      [customerId],
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function person(ownerKey: string) {
    const r = await client.query(
      "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'P', $2, 'h') RETURNING id",
      [customerId, ownerKey],
    );
    return { customerId, personId: r.rows[0].id as string, sessionNo: 1 };
  }
  const setFolders = () => client.query("UPDATE drive_link SET monsoon_folder_id = 'fold-1', send_folder_id = 'fold-2'");

  it("round-trips a link and stores the token encrypted", async () => {
    const who = await person("VF");
    await saveDriveLink(client, who, "traxo", { refreshToken: TOKEN, accountEmail: ME });
    const link = await loadDriveLink(client, who, "traxo");
    expect(link).toEqual({ personId: who.personId, pipelineKey: "traxo", refreshToken: TOKEN, accountEmail: ME, monsoonFolderId: null, sendFolderId: null, setAt: link?.setAt });
    expect(link?.setAt).toBeInstanceOf(Date);
    expect((await client.query("SELECT refresh_token_enc FROM drive_link")).rows[0].refresh_token_enc).not.toContain("PLAINREFRESH");
  });

  it("never loads for another person or another CRM, not even when the row is copied", async () => {
    const who = await person("VF");
    const other = await person("AN");
    await saveDriveLink(client, who, "traxo", { refreshToken: TOKEN, accountEmail: ME });
    expect(await loadDriveLink(client, other, "traxo")).toBeNull();
    expect(await loadDriveLink(client, who, "zeroone")).toBeNull();
    await client.query(
      `INSERT INTO drive_link (person_id, pipeline_key, refresh_token_enc, account_email)
       SELECT $1, pipeline_key, refresh_token_enc, account_email FROM drive_link UNION ALL
       SELECT person_id, 'zeroone', refresh_token_enc, account_email FROM drive_link`,
      [other.personId],
    );
    await expect(loadDriveLink(client, other, "traxo")).rejects.toThrow();
    await expect(loadDriveLink(client, who, "zeroone")).rejects.toThrow();
  });

  it("connecting the same Google account again replaces the token and keeps the folders", async () => {
    const who = await person("VF");
    await saveDriveLink(client, who, "traxo", { refreshToken: TOKEN, accountEmail: ME });
    await setFolders();
    await saveDriveLink(client, who, "traxo", { refreshToken: "1//0gNEW", accountEmail: "Vincent@TraxoCapital.com" });
    expect(await loadDriveLink(client, who, "traxo")).toMatchObject({ refreshToken: "1//0gNEW", monsoonFolderId: "fold-1", sendFolderId: "fold-2" });
  });

  it("connecting another Google account clears the folders", async () => {
    const who = await person("VF");
    await saveDriveLink(client, who, "traxo", { refreshToken: TOKEN, accountEmail: ME });
    await setFolders();
    await saveDriveLink(client, who, "traxo", { refreshToken: "1//0gNEW", accountEmail: "other@example.com" });
    expect(await loadDriveLink(client, who, "traxo")).toMatchObject({
      refreshToken: "1//0gNEW",
      accountEmail: "other@example.com",
      monsoonFolderId: null,
      sendFolderId: null,
    });
  });

  it("clearing removes that person's row for that CRM only", async () => {
    const who = await person("VF");
    const other = await person("AN");
    for (const [w, key] of [[who, "traxo"], [who, "zeroone"], [other, "traxo"]] as const) {
      await saveDriveLink(client, w, key, { refreshToken: TOKEN, accountEmail: ME });
    }
    expect(await clearDriveLink(client, who, "traxo")).toEqual({ current: true, removed: true });
    expect(await clearDriveLink(client, who, "traxo")).toEqual({ current: true, removed: false });
    expect((await client.query("SELECT 1 FROM drive_link")).rowCount).toBe(2);
    expect(await loadDriveLink(client, who, "zeroone")).not.toBeNull();
    expect(await loadDriveLink(client, other, "traxo")).not.toBeNull();
  });

  const GRANT = { refreshToken: TOKEN, accountEmail: ME };
  const stored = async () => (await client.query("SELECT 1 FROM drive_link")).rowCount;

  it("saves nothing once the seat was reset, the person or customer suspended, or the CRM is not theirs", async () => {
    const who = await person("VF");
    expect(await saveDriveLink(client, { ...who, sessionNo: 2 }, "traxo", GRANT)).toBe(false);
    expect(await saveDriveLink(client, who, "other", GRANT)).toBe(false);
    const elsewhere = (await client.query("INSERT INTO customers (code, name) VALUES ('other-co', 'Other') RETURNING id")).rows[0].id;
    expect(await saveDriveLink(client, { ...who, customerId: elsewhere }, "traxo", GRANT)).toBe(false);
    for (const table of ["people", "customers"]) {
      await client.query(`UPDATE ${table} SET status = 'suspended'`);
      expect(await saveDriveLink(client, who, "traxo", GRANT), table).toBe(false);
      await client.query(`UPDATE ${table} SET status = 'active'`);
    }
    expect(await stored()).toBe(0);
    expect(await saveDriveLink(client, who, "traxo", GRANT)).toBe(true);
  });

  it.each([
    ["a reset", "UPDATE people SET session_no = session_no + 1"],
    ["a suspended person", "UPDATE people SET status = 'suspended'"],
    ["a suspended customer", "UPDATE customers SET status = 'suspended'"],
  ])("%s that commits between the check and the save leaves nothing stored", async (_name, change) => {
    const who = await person("VF");
    const saver = await db.connect();
    try {
      // The change is made but not committed: the save has to wait for it, then look at the new row.
      await client.query("BEGIN");
      await client.query(change);
      let done = false;
      const save = saveDriveLink(saver, who, "traxo", GRANT).finally(() => (done = true));
      await new Promise((r) => setTimeout(r, 300));
      expect(done).toBe(false);
      await client.query("COMMIT");
      expect(await save).toBe(false);
      expect(await stored()).toBe(0);
    } finally {
      await client.query("ROLLBACK"); // nothing to undo when it was committed above
      await saver.end();
    }
  });

  it("a failed save is rolled back and the connection stays usable", async () => {
    const who = await person("VF");
    await expect(saveDriveLink(client, who, "traxo", { ...GRANT, accountEmail: null as unknown as string })).rejects.toThrow();
    expect(await stored()).toBe(0);
  });

  it("never loads while the person or the customer is suspended, and loads again once they are back", async () => {
    const who = await person("VF");
    await saveDriveLink(client, who, "traxo", GRANT);
    for (const table of ["people", "customers"]) {
      await client.query(`UPDATE ${table} SET status = 'suspended'`);
      expect(await loadDriveLink(client, who, "traxo"), table).toBeNull();
      await client.query(`UPDATE ${table} SET status = 'active'`);
      expect(await loadDriveLink(client, who, "traxo"), table).not.toBeNull();
    }
  });

  it("loads only for the current session of that customer's person, and only for a CRM of theirs", async () => {
    const who = await person("VF");
    expect(await load(client, who, "traxo")).toEqual({ current: true, link: null });
    await saveDriveLink(client, who, "traxo", GRANT);
    expect(await load(client, who, "traxo")).toMatchObject({ current: true, link: { accountEmail: ME } });
    const no = { current: false, link: null };
    expect(await load(client, { ...who, sessionNo: 2 }, "traxo")).toEqual(no);
    expect(await load(client, who, "other")).toEqual(no);
    const elsewhere = (await client.query("INSERT INTO customers (code, name) VALUES ('third-co', 'Third') RETURNING id")).rows[0].id;
    expect(await load(client, { ...who, customerId: elsewhere }, "traxo")).toEqual(no);
    await client.query("UPDATE people SET session_no = 2");
    expect(await load(client, who, "traxo")).toEqual(no);
    await client.query("UPDATE people SET status = 'suspended', session_no = 1");
    expect(await load(client, who, "traxo")).toEqual(no);
  });

  it("clears only for the current session, in the statement that removes it, also a link that cannot be read", async () => {
    const who = await person("VF");
    await saveDriveLink(client, who, "traxo", GRANT);
    await client.query("UPDATE drive_link SET refresh_token_enc = 'broken'");
    const no = { current: false, removed: false };
    const elsewhere = (await client.query("INSERT INTO customers (code, name) VALUES ('fourth-co', 'Fourth') RETURNING id")).rows[0].id;
    expect(await clearDriveLink(client, { ...who, sessionNo: 2 }, "traxo")).toEqual(no);
    expect(await clearDriveLink(client, { ...who, customerId: elsewhere }, "traxo")).toEqual(no);
    expect(await clearDriveLink(client, who, "other")).toEqual(no);
    for (const table of ["people", "customers"]) {
      await client.query(`UPDATE ${table} SET status = 'suspended'`);
      expect(await clearDriveLink(client, who, "traxo"), table).toEqual(no);
      await client.query(`UPDATE ${table} SET status = 'active'`);
    }
    expect(await stored()).toBe(1);
    expect(await clearDriveLink(client, who, "traxo")).toEqual({ current: true, removed: true });
    // The admin tool has no session: null, and never another customer's person.
    await saveDriveLink(client, who, "traxo", GRANT);
    expect(await clearDriveLink(client, { ...who, customerId: elsewhere, sessionNo: null }, "traxo")).toEqual(no);
    await client.query("UPDATE people SET status = 'suspended', session_no = 9");
    expect(await clearDriveLink(client, { ...who, sessionNo: null }, "traxo")).toEqual({ current: true, removed: true });
  });

  it("leaves the Gmail link as it is, connecting and disconnecting", async () => {
    const who = await person("VF");
    await client.query(
      "INSERT INTO gmail_link (person_id, pipeline_key, refresh_token_enc, mailbox, history_id) VALUES ($1, 'traxo', $2, $3, '5')",
      [who.personId, encryptSecret("1//0gGMAIL", customerId, `gmail:${who.personId}:traxo`), ME],
    );
    const gmail = async () => (await client.query("SELECT * FROM gmail_link")).rows;
    const before = await gmail();
    await saveDriveLink(client, who, "traxo", { refreshToken: TOKEN, accountEmail: ME });
    expect(await gmail()).toEqual(before);
    await clearDriveLink(client, who, "traxo");
    expect(await gmail()).toEqual(before);
  });
});
