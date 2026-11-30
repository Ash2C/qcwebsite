import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { makeAccountsTestDb } from "../testing/db";
import {
  acquireLease,
  clearToken,
  findOwner,
  listLinks,
  loadLink,
  recordRun,
  releaseLease,
  saveToken,
  type GmailOwner,
} from "./link";

const db = makeAccountsTestDb();
const TOKEN = "1//0gPLAINREFRESHTOKEN-abcdef";

describe.skipIf(!db.available)("the gmail link store", () => {
  let client: Client;
  beforeAll(async () => {
    await db.reset();
    client = await db.connect();
  });
  afterAll(async () => {
    await client?.end();
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    await client.query("TRUNCATE gmail_link, activity, setup_links, pipelines, people, customers, sign_in_attempts CASCADE");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function seed(): Promise<GmailOwner> {
    const cid = (await client.query("INSERT INTO customers (code, name) VALUES ('quantcloud', 'Quantcloud') RETURNING id")).rows[0].id;
    const pid = (
      await client.query(
        "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'Vincent', 'VF', 'h') RETURNING id",
        [cid],
      )
    ).rows[0].id;
    return { customerId: cid, personId: pid };
  }

  it("finds the owner, and not when the person is suspended", async () => {
    const owner = await seed();
    expect(await findOwner(client)).toEqual(owner);
    await client.query("UPDATE people SET status = 'suspended' WHERE id = $1", [owner.personId]);
    expect(await findOwner(client)).toBeNull();
  });

  it("finds no owner when the customer is suspended", async () => {
    const owner = await seed();
    await client.query("UPDATE customers SET status = 'suspended' WHERE id = $1", [owner.customerId]);
    expect(await findOwner(client)).toBeNull();
  });

  it("round-trips a saved token and stores it encrypted", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    expect(await loadLink(client, owner, "zeroone")).toEqual({
      pipelineKey: "zeroone",
      refreshToken: TOKEN,
      mailbox: "vincent@01.co",
      historyId: null,
      syncAfter: null,
      lastRunAt: null,
      lastOkAt: null,
      lastError: null,
    });
    const row = (await client.query("SELECT refresh_token_enc, mailbox FROM gmail_link")).rows[0];
    expect(row.refresh_token_enc).not.toContain("PLAINREFRESH");
    expect(row.mailbox).toBe("vincent@01.co");
  });

  it("refuses a pipeline with no mailbox and writes nothing", async () => {
    const owner = await seed();
    await expect(saveToken(client, owner, "traxo", TOKEN)).rejects.toThrow();
    expect((await client.query("SELECT 1 FROM gmail_link")).rowCount).toBe(0);
  });

  it("does not return a token saved for another pipeline", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    expect(await loadLink(client, owner, "traxo")).toBeNull();
  });

  it("a ciphertext moved to another pipeline row cannot be read", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    await client.query("UPDATE gmail_link SET pipeline_key = 'traxo'");
    await expect(loadLink(client, owner, "traxo")).rejects.toThrow();
  });

  it("saving again resets history and the error", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    await recordRun(client, owner, "zeroone", { ok: true, historyId: "5" });
    await recordRun(client, owner, "zeroone", { ok: false, error: "busy" });
    await saveToken(client, owner, "zeroone", "1//0gNEW");
    const link = await loadLink(client, owner, "zeroone");
    expect(link).toMatchObject({ refreshToken: "1//0gNEW", historyId: null, lastError: null });
  });

  it("clearToken empties the token, returns true once then false", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    expect(await clearToken(client, owner, "zeroone")).toBe(true);
    expect(await loadLink(client, owner, "zeroone")).toBeNull();
    expect(await clearToken(client, owner, "zeroone")).toBe(false);
  });

  it("recordRun ok sets last_ok_at, keeps history on failure, and clears the error", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    await recordRun(client, owner, "zeroone", { ok: false, error: "failed" });
    let link = await loadLink(client, owner, "zeroone");
    expect(link).toMatchObject({ lastError: "failed", lastOkAt: null });
    expect(link?.lastRunAt).toBeInstanceOf(Date);

    await recordRun(client, owner, "zeroone", { ok: true, historyId: "9" });
    link = await loadLink(client, owner, "zeroone");
    expect(link).toMatchObject({ historyId: "9", lastError: null });
    expect(link?.lastOkAt).toBeInstanceOf(Date);

    await recordRun(client, owner, "zeroone", { ok: false, error: "busy" });
    link = await loadLink(client, owner, "zeroone");
    expect(link).toMatchObject({ historyId: "9", lastError: "busy" });
    expect(link?.lastOkAt).toBeInstanceOf(Date);
  });

  it("recordRun sets, keeps and clears the sync_after watermark; clearToken and saveToken null it", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    const mark = new Date("2026-11-30T08:00:00Z");
    await recordRun(client, owner, "zeroone", { ok: true, syncAfter: mark });
    expect(await loadLink(client, owner, "zeroone")).toMatchObject({ syncAfter: mark, historyId: null });
    await recordRun(client, owner, "zeroone", { ok: true });
    expect((await loadLink(client, owner, "zeroone"))?.syncAfter).toEqual(mark);
    await recordRun(client, owner, "zeroone", { ok: false, error: "busy", syncAfter: null });
    expect((await loadLink(client, owner, "zeroone"))?.syncAfter).toEqual(mark);
    await recordRun(client, owner, "zeroone", { ok: true, historyId: "12", syncAfter: null });
    expect(await loadLink(client, owner, "zeroone")).toMatchObject({ syncAfter: null, historyId: "12" });

    await recordRun(client, owner, "zeroone", { ok: true, syncAfter: mark });
    await saveToken(client, owner, "zeroone", "1//0gNEW");
    expect((await loadLink(client, owner, "zeroone"))?.syncAfter).toBeNull();
    await recordRun(client, owner, "zeroone", { ok: true, syncAfter: mark });
    await clearToken(client, owner, "zeroone");
    const row = (await client.query("SELECT sync_after FROM gmail_link")).rows[0];
    expect(row.sync_after).toBeNull();
  });

  it("recordRun with keepCursor leaves history, watermark and last_ok_at alone", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    const mark = new Date("2026-11-01T00:00:00Z");
    await recordRun(client, owner, "zeroone", { ok: true, historyId: "7", syncAfter: mark });
    await client.query("UPDATE gmail_link SET last_ok_at = '2026-11-02T00:00:00Z', last_error = 'busy'");
    await recordRun(client, owner, "zeroone", { ok: true, historyId: "99", syncAfter: null, keepCursor: true });
    const link = await loadLink(client, owner, "zeroone");
    expect(link).toMatchObject({ historyId: "7", syncAfter: mark, lastError: null, lastOkAt: new Date("2026-11-02T00:00:00Z") });
    expect(link?.lastRunAt).toBeInstanceOf(Date);
  });

  it("lease: a second acquire fails while held, succeeds after release and after expiry", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    expect(await acquireLease(client, owner, "zeroone", 120_000)).toBe(true);
    expect(await acquireLease(client, owner, "zeroone", 120_000)).toBe(false);
    await releaseLease(client, owner, "zeroone");
    expect(await acquireLease(client, owner, "zeroone", 120_000)).toBe(true);
    await client.query("UPDATE gmail_link SET lease_until = now() - interval '1 second'");
    expect(await acquireLease(client, owner, "zeroone", 120_000)).toBe(true);
    expect(await acquireLease(client, owner, "traxo", 120_000)).toBe(false); // no row, no lease
  });

  it("listLinks returns only rows with a token", async () => {
    const owner = await seed();
    await saveToken(client, owner, "zeroone", TOKEN);
    await client.query(
      "INSERT INTO gmail_link (person_id, pipeline_key, refresh_token_enc, mailbox) VALUES ($1, 'traxo', NULL, 'x@y.z')",
      [owner.personId],
    );
    const links = await listLinks(client, owner);
    expect(links.map((l) => l.pipelineKey)).toEqual(["zeroone"]);
    expect(links[0].refreshToken).toBe(TOKEN);
  });
});
