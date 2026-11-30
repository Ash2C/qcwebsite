// A batch of changes through the act route, against a real test CRM: each applied on its own.
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signProposal, type Proposal } from "@/lib/monsoon/ask/proposal";
import { testDb } from "@/lib/monsoon/testing/db";

vi.mock("@/lib/monsoon/accounts/account", async () => (await import("@/lib/monsoon/testing/account")).mockRequireAccount());

import { fakeAccount, signInAs } from "@/lib/monsoon/testing/account";
import { POST } from "./route";

const CUSTOMER = "00000000-0000-4000-8000-000000000001";

describe.skipIf(!testDb.available)("/api/monsoon/act batch (real Postgres)", () => {
  let db: Client;
  const m = { fine: randomUUID(), moved: randomUUID(), gone: randomUUID() };

  const stage = (memberId: string, name: string): Proposal =>
    ({
      kind: "move_stage", customer: CUSTOMER, estate: "main", memberId, memberKind: "person", memberName: name, company: null, about: null,
      fromStage: "uncontacted", toStage: "engaged", expires: Date.now() + 600_000,
    }) as Proposal;
  const send = (...proposals: Proposal[]) =>
    POST(
      new Request("http://localhost/api/monsoon/act", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ estate: "main", batch: proposals.map((proposal) => ({ proposal, signature: signProposal(proposal) })) }),
      }),
    );
  const stageOf = async (id: string) => (await db.query("SELECT stage FROM members WHERE id = $1", [id])).rows[0]?.stage ?? null;
  const touchesOf = async (id: string) => (await db.query("SELECT count(*)::int AS n FROM touches WHERE member_id = $1", [id])).rows[0].n;

  beforeEach(async () => {
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
    await testDb.reset();
    db = await testDb.connect();
    for (const [key, name] of [["fine", "Fine Fay"], ["moved", "Moved Mo"], ["gone", "Gone Gus"]] as const) {
      const person = randomUUID();
      await db.query("INSERT INTO people (id, org_id, name, name_key, source) VALUES ($1, NULL, $2, $3, 'test')", [person, name, name.toLowerCase()]);
      await db.query("INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $2, 'investor', 'uncontacted', 'test')", [m[key], person]);
    }
    signInAs(fakeAccount({ db, person: { name: "Dana Lee", ownerKey: "DL" } }));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.end();
  });

  it("applies the one that still fits and reports the others, each on its own", async () => {
    const proposals = [stage(m.moved, "Moved Mo"), stage(m.gone, "Gone Gus"), stage(m.fine, "Fine Fay")];
    // Between the card and Confirm: one was moved by someone else, one left the pipeline.
    await db.query("UPDATE members SET stage = 'contacted' WHERE id = $1", [m.moved]);
    await db.query("DELETE FROM members WHERE id = $1", [m.gone]);
    // The CRM itself logs a stage change, so the other person's move already left an entry.
    const movedBefore = await touchesOf(m.moved);

    const res = await send(...proposals);
    expect(res.status).toBe(200);
    const { results } = (await res.json()) as { results: { status: string; message: string }[] };
    expect(results.map((r) => r.status)).toEqual(["changed", "missing", "moved"]);
    expect(results[0].message).toBe("Moved Mo is now in Contacted; nothing changed.");
    expect(results[1].message).toBe("Gone Gus is no longer on the pipeline; nothing changed.");
    expect(results[2].message).toBe("Done. Fine Fay moved to Engaged.");

    expect(await stageOf(m.fine)).toBe("engaged");
    expect(await stageOf(m.moved)).toBe("contacted");
    expect(await touchesOf(m.fine)).toBe(1);
    expect(await touchesOf(m.moved)).toBe(movedBefore);
  });

  it("a contact listed twice is changed once", async () => {
    const res = await send(stage(m.fine, "Fine Fay"), stage(m.fine, "Fine Fay"));
    const { results } = (await res.json()) as { results: { status: string }[] };
    expect(results.map((r) => r.status)).toEqual(["moved", "already"]);
    expect(await touchesOf(m.fine)).toBe(1);
  });
});
