// The groups route against a real test CRM, through the test account helper.
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeV2TestDb, testDb } from "@/lib/monsoon/testing/db";

vi.mock("@/lib/monsoon/accounts/account", async () => (await import("@/lib/monsoon/testing/account")).mockRequireAccount());

import { fakeAccount, signInAs } from "@/lib/monsoon/testing/account";
import { GET, POST } from "./route";

function get() {
  return GET(new Request("http://localhost/api/monsoon/groups?estate=main"));
}
function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/monsoon/groups?estate=main", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe.skipIf(!testDb.available)("/api/monsoon/groups (real Postgres)", () => {
  let db: Client;
  const mem = randomUUID();
  const per = randomUUID();

  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    await db.query("INSERT INTO people (id, name, name_key, source) VALUES ($1, 'Ines Roca', 'ines roca', 'test')", [per]);
    await db.query("INSERT INTO members (id, person_id, role, stage, source, contact_group) VALUES ($1, $2, 'investor', 'engaged', 'test', 'intel')", [mem, per]);
    await db.query("INSERT INTO touches (member_id, kind, summary) VALUES ($1, 'meeting', 'Coffee')", [mem]);
    signInAs(fakeAccount({ db }));
  });
  afterEach(async () => {
    await db.end();
    vi.restoreAllMocks();
  });

  it("GET returns counts, switches and move-ups", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ready).toBe(true);
    expect(body.counts).toEqual({ relationship: 0, intel: 1, audience: 0 });
    expect(body.switches.relationship.contacts).toBe(true);
    expect(body.switches.intel.contacts).toBe(false);
    expect(body.moveUpTotal).toBe(1);
    expect(body.moveUps[0]).toMatchObject({ memberId: mem, group: "intel", reason: "meeting" });
  });

  it("POST switch persists", async () => {
    const res = await post({ action: "switch", group: "intel", process: "contacts", enabled: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect((await (await get()).json()).switches.intel.contacts).toBe(true);
  });

  it("POST dismiss clears the move-up flag", async () => {
    const res = await post({ action: "dismiss", memberId: mem });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect((await (await get()).json()).moveUpTotal).toBe(0);
  });

  it("POST dismiss rejects a malformed member id", async () => {
    for (const memberId of ["abc", "", 5, "not-a-uuid-at-all"]) {
      expect((await post({ action: "dismiss", memberId })).status).toBe(400);
    }
  });

  it("POST switch and dismiss are logged as account activity", async () => {
    const account = signInAs(fakeAccount({ db }));
    await post({ action: "switch", group: "intel", process: "contacts", enabled: true });
    await post({ action: "dismiss", memberId: mem });
    expect(account.record).toHaveBeenCalledTimes(2);
    expect(account.record).toHaveBeenCalledWith("act_details", "main");
    (account.record as ReturnType<typeof vi.fn>).mockClear();
    await post({ action: "switch", group: "intel", process: "bogus", enabled: true });
    expect(account.record).not.toHaveBeenCalled();
  });

  it("POST rejects an unknown process", async () => {
    expect((await post({ action: "switch", group: "intel", process: "bogus", enabled: true })).status).toBe(400);
    expect((await post({ action: "switch", group: "vip", process: "ask", enabled: true })).status).toBe(400);
    expect((await post({ action: "switch", group: "intel", process: "ask", enabled: "yes" })).status).toBe(400);
  });

  it("GET on a v2 CRM says ready false", async () => {
    const v2 = makeV2TestDb("groups_route_v2");
    await v2.reset();
    const old = await v2.connect();
    try {
      signInAs(fakeAccount({ db: old }));
      const body = await (await get()).json();
      expect(body.ready).toBe(false);
      expect(body.moveUps).toEqual([]);
      expect(body.switches.relationship.ask).toBe(true);
      expect(body.switches.intel.ask).toBe(false);
      const w = await post({ action: "switch", group: "intel", process: "ask", enabled: true });
      expect(w.status).toBe(409);
    } finally {
      await old.end();
    }
  });
});
