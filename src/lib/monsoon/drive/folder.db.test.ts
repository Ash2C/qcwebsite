import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "pg";
import { makeAccountsTestDb } from "../testing/db";
import { DRIVE_FOLDER as FOLDER, fakeDrive, type FakeItem } from "../testing/drive";
import { DriveFailure } from "./client";
import { ensureFolders, MONSOON_FOLDER, SEND_FOLDER } from "./folder";
import { clearDriveLink, loadDriveLink, saveDriveLink, type DriveLink } from "./link";

const db = makeAccountsTestDb();
const T = "ya29.FAKE";

describe.skipIf(!db.available)("ensureFolders", () => {
  let client: Client;
  let who: { customerId: string; personId: string; sessionNo: number };
  beforeAll(async () => {
    await db.reset();
    client = await db.connect();
  });
  afterAll(async () => {
    await client?.end();
  });
  beforeEach(async () => {
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", db.url());
    await client.query("TRUNCATE drive_link, activity, pipelines, people, customers CASCADE");
    const customerId = (await client.query("INSERT INTO customers (code, name) VALUES ('acme-co', 'Acme') RETURNING id")).rows[0].id;
    await client.query("INSERT INTO pipelines (customer_id, key, label, default_role) SELECT $1, k, k, 'investor' FROM unnest(ARRAY['traxo', 'other']) k", [customerId]);
    const p = await client.query("INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, 'P', 'VF', 'h') RETURNING id", [customerId]);
    who = { customerId, personId: p.rows[0].id, sessionNo: 1 };
    await saveDriveLink(client, who, "traxo", { refreshToken: "1//0g", accountEmail: "a@b.co" });
  });
  afterEach(() => vi.unstubAllEnvs());

  const link = async () => (await loadDriveLink(client, who, "traxo")).link as DriveLink;
  const ensure = async (f: typeof fetch, ms = 5000) => ensureFolders(T, await link(), ms, f);
  const store = (monsoon: string, send: string) => client.query("UPDATE drive_link SET monsoon_folder_id = $1, send_folder_id = $2", [monsoon, send]);
  const folder = (id: string, name: string, parent: string, over: Partial<FakeItem> = {}): FakeItem => ({ id, name, parent, mimeType: FOLDER, ...over });

  it("makes both folders once, keeps their ids and reuses them", async () => {
    const drive = fakeDrive();
    const made = await ensure(drive.fetchFn);
    expect(drive.items).toMatchObject([{ id: made.monsoonId, name: MONSOON_FOLDER, parent: "root" }, { id: made.sendId, name: SEND_FOLDER, parent: made.monsoonId }]);
    expect(await link()).toMatchObject({ monsoonFolderId: made.monsoonId, sendFolderId: made.sendId });
    expect(await ensure(drive.fetchFn)).toEqual(made);
    expect(drive.items).toHaveLength(2);
  });

  it("called twice at once makes one of each", async () => {
    const drive = fakeDrive();
    const slow = vi.fn(async (u: string | URL | Request, i?: RequestInit) => (await new Promise((r) => setTimeout(r, 30)), drive.fetchFn(u, i)));
    const l = await link();
    const [a, b] = await Promise.all([ensureFolders(T, l, 5000, slow), ensureFolders(T, l, 5000, slow)]);
    expect(a).toEqual(b);
    expect(drive.items).toHaveLength(2);
  });

  it("two CRMs with the same Google account share one Monsoon folder, also when both ask at once", async () => {
    await saveDriveLink(client, who, "other", { refreshToken: "1//0h", accountEmail: "A@B.co" });
    const second = (await loadDriveLink(client, who, "other")).link as DriveLink;
    const drive = fakeDrive();
    const slow = vi.fn(async (u: string | URL | Request, i?: RequestInit) => (await new Promise((r) => setTimeout(r, 30)), drive.fetchFn(u, i)));
    const [a, b] = await Promise.all([ensureFolders(T, await link(), 5000, slow), ensureFolders(T, second, 5000, slow)]);
    expect(a).toEqual(b);
    expect(drive.items).toHaveLength(2);
    // The wait for the other one is inside the same deadline.
    const [x, y] = await Promise.allSettled([ensureFolders(T, await link(), 5000, slow), ensureFolders(T, second, 60, slow)]);
    expect(x.status).toBe("fulfilled");
    expect(y.status).toBe("rejected");
  });

  it("finds the folders Monsoon made before when no ids are stored", async () => {
    const drive = fakeDrive([folder("m", "Monsoon", "root"), folder("s", "Ready to send", "m")]);
    expect(await ensure(drive.fetchFn)).toEqual({ monsoonId: "m", sendId: "s" });
    expect(drive.calls("POST")).toBe(0);
  });

  it("makes a missing or binned folder again, and one that was moved out of Monsoon", async () => {
    await store("m", "gone");
    const one = fakeDrive([folder("m", "Monsoon", "root")]);
    expect((await ensure(one.fetchFn)).monsoonId).toBe("m");
    expect(one.items).toHaveLength(2);

    await store("m", "s");
    const moved = fakeDrive([folder("m", "Monsoon", "elsewhere"), folder("s", "Ready to send", "root")]);
    const after = await ensure(moved.fetchFn);
    expect(after.monsoonId).toBe("m"); // where the user put it
    expect(moved.items.find((i) => i.id === after.sendId)).toMatchObject({ name: "Ready to send", parent: "m" });

    await store("m", "s");
    const binned = fakeDrive([folder("m", "Monsoon", "root", { trashed: true }), folder("s", "Ready to send", "m", { trashed: true })]);
    expect(await ensure(binned.fetchFn)).toEqual({ monsoonId: "made-1", sendId: "made-2" });
  });

  it("a failure stores nothing, and the next try finds the folder that was made", async () => {
    const drive = fakeDrive();
    const breaks = vi.fn(async (u: string | URL | Request, i?: RequestInit) => (String(i?.body).includes("Ready") ? new Response("{}", { status: 500 }) : drive.fetchFn(u, i)));
    await expect(ensure(breaks)).rejects.toBeInstanceOf(DriveFailure);
    expect(await link()).toMatchObject({ monsoonFolderId: null, sendFolderId: null });
    await ensure(drive.fetchFn);
    expect(drive.items).toHaveLength(2);
  });

  it("has one deadline for all its calls, waiting for the row included", async () => {
    const drive = fakeDrive();
    const slow = vi.fn(async (u: string | URL | Request, i?: RequestInit) => (await new Promise((r) => setTimeout(r, 60)), drive.fetchFn(u, i)));
    await expect(ensure(slow, 100)).rejects.toBeInstanceOf(DriveFailure);
    expect(slow.mock.calls.length).toBeLessThan(4);
    const l = await link();
    await client.query("BEGIN");
    await client.query("SELECT 1 FROM drive_link FOR UPDATE");
    await expect(ensureFolders(T, l, 100, drive.fetchFn)).rejects.toMatchObject({ code: "55P03" });
    await client.query("ROLLBACK");
  });

  it("does nothing once the link was removed or is for another Google account", async () => {
    const drive = fakeDrive();
    const l = await link();
    await saveDriveLink(client, who, "traxo", { refreshToken: "1//0h", accountEmail: "other@b.co" });
    await expect(ensureFolders(T, l, 5000, drive.fetchFn)).rejects.toBeInstanceOf(DriveFailure);
    await clearDriveLink(client, { ...who, sessionNo: null }, "traxo");
    await expect(ensureFolders(T, l, 5000, drive.fetchFn)).rejects.toBeInstanceOf(DriveFailure);
    expect(drive.fetchFn).not.toHaveBeenCalled();
  });
});
