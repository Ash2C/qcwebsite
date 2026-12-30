import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelClient } from "./ask/loop";
import { testDb } from "./testing/db";
import { cleanHelp, loadHelpSubject } from "./todo-help";
import { gatherContext, MAX_LOOKUP_ROUNDS, withoutReach } from "./todo-help-context";
import { addTodo, type Viewer } from "./todos";

const TODAY = "2026-12-26";
const VF: Viewer = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };
type Reply = { stop_reason: string | null; content: Array<{ type: string; [k: string]: unknown }> };
const say = (text: string): Reply => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const use = (name: string, input: unknown, id = randomUUID()): Reply => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });

describe.skipIf(!testDb.available)("Looking a to-do up in the CRM (real Postgres)", () => {
  let db: Client;
  const id = { star: randomUUID(), forge: randomUUID(), praveen: randomUUID(), mStar: randomUUID(), mForge: randomUUID() };

  function deps(client: ModelClient, remaining = () => 60_000) {
    return { db, client, model: "m", customerId: randomUUID(), estate: "main", defaultRole: "investor", today: TODAY, now: () => Date.now(), remaining };
  }
  async function subjectOf(title: string, target?: { memberId?: string; personId?: string }) {
    const r = await addTodo(db, { title, dueDate: TODAY, target, source: "app" }, VF, TODAY);
    if (r.status !== "ok") throw new Error(r.status);
    const s = await loadHelpSubject(db, VF, r.todo.id, TODAY, "Vincent");
    if (!s) throw new Error("no subject");
    return s;
  }

  beforeEach(async () => {
    await testDb.reset();
    db = await testDb.connect();
    await db.query(
      `INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Starshot Ventures', 'starshot ventures', 'test'), ($2, 'Forge Energy', 'forge energy', 'test')`,
      [id.star, id.forge],
    );
    await db.query(
      `INSERT INTO people (id, org_id, name, name_key, email, phone, source) VALUES ($1, $2, 'Praveen Rao', 'praveen rao', 'praveen@starshot.vc', '+65 9123 4567', 'test')`,
      [id.praveen, id.star],
    );
    await db.query(
      `INSERT INTO members (id, org_id, person_id, role, stage, notes, source) VALUES
         ($1, $3, NULL, 'investor', 'engaged', NULL, 'test'), ($2, $4, NULL, 'investor', 'engaged', 'Forge Energy: battery storage deal.', 'test')`,
      [id.mStar, id.mForge, id.star, id.forge],
    );
    await db.query(
      "INSERT INTO touches (member_id, kind, by_whom, summary) VALUES ($1, 'email', 'VF', 'Email in: Praveen asks for a call about Forge Energy next week')",
      [id.mStar],
    );
  });
  afterEach(async () => {
    await db.end();
  });

  it("searches for the names in the to-do in code, lets the model look further, and returns the people found as the CRM holds them", async () => {
    const subject = await subjectOf("Set up a forge call with Starshot Ventures");
    expect(subject.recipient).toBeNull();
    const seen: unknown[] = [];
    const client: ModelClient = {
      create: vi.fn(async (params) => {
        seen.push(JSON.parse(JSON.stringify(params)));
        const round = seen.length;
        if (round === 1) return use("get_contact", { member_id: id.mStar });
        if (round === 2) return use("find_contacts", { query: "forge" });
        return say(`Write to Praveen Rao at Starshot Ventures. He emailed asking for a call about Forge Energy.\nRECIPIENT: ${id.praveen}`);
      }),
    };
    const found = await gatherContext(deps(client), subject);

    // The code searched for "Starshot Ventures" before the model was asked anything.
    const first = seen[0] as { messages: { content: string }[]; tools: { name: string }[] };
    const sent = JSON.parse(first.messages[0].content);
    expect(sent.todo.title).toBe("Set up a forge call with Starshot Ventures");
    expect(sent.searched[0].name).toBe("Starshot Ventures");
    expect(sent.searched[0].result).toContain(id.mStar);
    // Only read-only lookups are offered.
    expect(first.tools.map((t) => t.name).sort()).toEqual(["find_contacts", "get_contact", "get_person", "search_notes"]);

    expect(found.summary).toBe("Write to Praveen Rao at Starshot Ventures. He emailed asking for a call about Forge Energy.");
    expect(found.suggested).toBe(id.praveen);
    const all = JSON.stringify(found.lookups);
    expect(all).toContain("Praveen asks for a call about Forge Energy");
    expect(all).toContain("Forge Energy");
    expect(found.candidates).toEqual([
      { personId: id.praveen, name: "Praveen Rao", title: null, company: "Starshot Ventures", email: "praveen@starshot.vc", phone: "+65 9123 4567", linkedin: null },
    ]);

    // The draft can then be addressed to him: the model names the id, the CRM gives the address.
    const help = cleanHelp(
      { kind: "message", channel: "email", subject: "Call about Forge Energy", body: "Hi Praveen, happy to set up the call.", points: [], note: "", reason: "", recipient_id: id.praveen },
      { ...subject, found },
      null,
    );
    expect(help).toMatchObject({
      kind: "message",
      channel: "email",
      to: { name: "Praveen Rao", email: "praveen@starshot.vc", phone: "+65 9123 4567" },
      other: "whatsapp",
      note: "Found Praveen Rao in your contacts. Check it is the right person.",
    });
    // Neither model was shown how anyone is reached: not in what the search model was sent back, not in what the draft gets.
    expect(JSON.stringify(seen)).not.toContain("praveen@starshot.vc");
    expect(JSON.stringify(seen)).not.toContain("9123");
    expect(all).not.toContain("praveen@starshot.vc");
    expect(all).not.toContain("9123");
  });

  it("a tool that is not a lookup is refused, and nothing is written", async () => {
    const subject = await subjectOf("Set up a forge call with Starshot Ventures");
    const before = (await db.query("SELECT count(*)::int AS n FROM touches")).rows[0].n;
    let round = 0;
    const results: string[] = [];
    const client: ModelClient = {
      create: vi.fn(async (params) => {
        round += 1;
        const messages = (params as { messages: { content: unknown }[] }).messages;
        if (round === 2) results.push(JSON.stringify(messages[messages.length - 1].content));
        return round === 1 ? use("propose_note", { member_id: id.mStar, note: "x" }) : say("Nothing more.");
      }),
    };
    await gatherContext(deps(client), subject);
    expect(results[0]).toContain("Unknown tool.");
    expect((await db.query("SELECT count(*)::int AS n FROM touches")).rows[0].n).toBe(before);
  });

  it("stops after three rounds of lookups and asks for the summary with lookups switched off", async () => {
    const subject = await subjectOf("Set up a forge call with Starshot Ventures");
    const calls: Record<string, unknown>[] = [];
    const client: ModelClient = {
      create: vi.fn(async (params) => {
        calls.push(params);
        return calls.length <= MAX_LOOKUP_ROUNDS ? use("search_notes", { text: `forge ${calls.length}` }) : say("Done.");
      }),
    };
    const found = await gatherContext(deps(client), subject);
    expect(calls).toHaveLength(MAX_LOOKUP_ROUNDS + 1);
    expect(calls[MAX_LOOKUP_ROUNDS].tool_choice).toEqual({ type: "none" });
    expect(found.summary).toBe("Done.");
  });

  it("with no time left it asks the model nothing and returns what the code search found", async () => {
    const subject = await subjectOf("Set up a forge call with Starshot Ventures");
    const client: ModelClient = { create: vi.fn() };
    // Time for the code's own search, then none.
    let asked = 0;
    const found = await gatherContext(deps(client, () => (asked++ === 0 ? 5_000 : 0)), subject);
    expect(client.create).not.toHaveBeenCalled();
    expect(found.summary).toBe("");
    expect(JSON.stringify(found.lookups)).toContain("Starshot Ventures");
    expect(found.suggested).toBeNull();
  });

  it("a suggested recipient that is not a person the lookups showed is ignored", async () => {
    const subject = await subjectOf("Set up a forge call with Starshot Ventures");
    const client: ModelClient = { create: vi.fn().mockResolvedValue(say(`Unclear.\nRECIPIENT: ${randomUUID()}`)) };
    const found = await gatherContext(deps(client), subject);
    expect(found.suggested).toBeNull();
    expect(found.summary).toBe("Unclear.");
  });

  it("a Claude failure is thrown to the caller", async () => {
    const subject = await subjectOf("Set up a forge call with Starshot Ventures");
    const client: ModelClient = { create: vi.fn().mockRejectedValue(Object.assign(new Error("no credit"), { status: 400 })) };
    await expect(gatherContext(deps(client), subject)).rejects.toThrow("no credit");
  });
});

describe("withoutReach", () => {
  it("drops every email, phone and LinkedIn, at any depth, and keeps the rest", () => {
    const result = {
      contacts: [{ personId: "p1", name: "Praveen Rao", email: "p@s.vc", member: { memberId: "m1" } }],
      people: [{ personId: "p1", phone: "+65 9123 4567", linkedin: "https://linkedin.com/in/p", title: "Partner" }],
      person: { email: null, notes: "Call him on Tuesdays." },
    };
    expect(withoutReach(result)).toEqual({
      contacts: [{ personId: "p1", name: "Praveen Rao", member: { memberId: "m1" } }],
      people: [{ personId: "p1", title: "Partner" }],
      person: { notes: "Call him on Tuesdays." },
    });
  });
});
