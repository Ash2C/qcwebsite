import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addNote, moveStage, setPriority, setRole } from "../ask/actions";
import { PROPOSAL_TTL_MS, verifyProposal, type DetailChange, type Proposal } from "../ask/proposal";
import { carryOutTodo } from "../ask/todo-actions";
import { applyDetails } from "../details";
import { applyResearch } from "../research-apply";
import { testDb } from "../testing/db";
import { addTodo, completeTodo, dropTodo, editTodo, type Viewer } from "../todos";
import { prepareChanges } from "./prepare";
import type { PlannedChange, PreparedChanges, RainResult, ResearchProposal, Sealed } from "./types";

const NOW = Date.parse("2026-12-28T09:00:00Z");
const TODAY = "2026-12-28";
const BIND = { customer: "c0000000-0000-4000-8000-00000000000a", estate: "main" };
const VF: Viewer = { ownerKey: "VF", solo: true, appOwnerKeys: ["VF"] };
const TODO_CHANGED = { ok: false, stale: "This To Do changed since. Nothing was applied." };
const refused = (reason: string) => ({ ok: false, stale: `${reason} Nothing was applied.` });
const changed = (name: string) => ({ ok: false, stale: `${name} has changed since. Nothing was applied.` });

describe.skipIf(!testDb.available)("prepareChanges (real Postgres)", () => {
  let db: Client;
  // Sam is in the pipeline himself; Mia and Raffles through the company.
  const id = { raf: randomUUID(), mia: randomUUID(), sam: randomUUID(), mRaf: randomUUID(), mSam: randomUUID() };
  let todoId: string;

  async function todo(target?: { memberId?: string; personId?: string }, title = "Triage Sam") {
    const r = await addTodo(db, { title, dueDate: "2026-12-30", target, source: "app" }, VF, TODAY);
    if (r.status !== "ok") throw new Error("setup failed");
    return r.todo.id;
  }

  /** A sealed result as the work route makes it: on Sam's to-do unless told otherwise. */
  function sealed(changes: PlannedChange[], over: Partial<Sealed> = {}): Sealed {
    const result: RainResult = { kind: "changes", method: "Suggested changes.", changes, finding: null, sources: [] };
    return { ...BIND, todoId, title: "Triage Sam", memberId: id.mSam, personId: id.sam, personPlace: { orgId: null, memberId: id.mSam }, result, expires: NOW + 1, seal: "", ...over };
  }
  /** What the seal holds for a to-do about Mia, filed under Raffles; `personPlace` is where she stood then. */
  const onMia = (personPlace: Sealed["personPlace"] = { orgId: id.raf, memberId: id.mRaf }) => ({ title: "Ask Mia", memberId: id.mRaf, personId: id.mia, personPlace });
  const prepare = (s: Sealed, viewer = VF) => prepareChanges(db, s, viewer, BIND, { nowMs: NOW, today: TODAY, defaultRole: "investor" });
  const ready = (r: PreparedChanges) => {
    if (!r.ok) throw new Error(r.stale);
    for (const { signed } of r.changes) expect(verifyProposal(signed.proposal, signed.signature, NOW)).toBe(true);
    return r.changes;
  };
  const research = (over: Partial<ResearchProposal> = {}): ResearchProposal => ({
    kind: "apply_research", ...BIND, person: { id: id.sam, name: "Sam Ortiz" }, company: null, identity: "Same name and firm",
    findings: [{ id: "f1", target: "person", field: "country", from: null, to: "Spain", source: "https://ortiz.com/team" }],
    summarySources: ["https://ortiz.com"], logMemberId: id.mSam, addsToPipeline: null, expires: NOW - 1000, ...over,
  });

  /** Applies one change with the function /act uses for its kind, every finding ticked. */
  async function apply(p: Proposal, text = ""): Promise<string> {
    if (p.kind === "add_note") return (await addNote(db, p.memberId, text, "VF")).status;
    if (p.kind === "move_stage") return (await moveStage(db, p.memberId, p.fromStage, p.toStage, "VF")).status;
    if (p.kind === "set_role") return (await setRole(db, p.memberId, p.fromRole, p.toRole, "VF")).status;
    if (p.kind === "set_priority") return (await setPriority(db, p.memberId, p.fromPriority, p.toPriority, "VF")).status;
    if (p.kind === "update_details") return (await applyDetails(db, p, "VF")).status;
    if (p.kind === "apply_research") return (await applyResearch(db, p, p.findings.map((f) => f.id), text, "VF")).status;
    if (p.kind === "add_todo" || p.kind === "complete_todo" || p.kind === "move_todo" || p.kind === "drop_todo") {
      return (await carryOutTodo(db, p, VF, TODAY)).status;
    }
    throw new Error(`unexpected ${p.kind}`);
  }
  async function applyAll(r: PreparedChanges): Promise<string[]> {
    const out: string[] = [];
    for (const { signed } of ready(r)) out.push(await apply(signed.proposal, signed.text));
    return out;
  }

  beforeEach(async () => {
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
    await testDb.reset();
    db = await testDb.connect();
    await db.query("INSERT INTO orgs (id, name, name_key, website, source) VALUES ($1, 'Raffles Family Office', 'raffles family office', 'raffles.com', 'test')", [id.raf]);
    await db.query(
      `INSERT INTO people (id, org_id, name, name_key, title, source) VALUES
         ($1, $3, 'Mia Chen', 'mia chen', 'CIO', 'test'), ($2, NULL, 'Sam Ortiz', 'sam ortiz', 'Partner', 'test')`,
      [id.mia, id.sam, id.raf],
    );
    await db.query(
      `INSERT INTO members (id, org_id, person_id, role, stage, source) VALUES
         ($1, $3, NULL, 'investor', 'engaged', 'test'), ($2, NULL, $4, 'investor', 'contacted', 'test')`,
      [id.mRaf, id.mSam, id.raf, id.sam],
    );
    todoId = await todo({ memberId: id.mSam });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.end();
  });

  const EACH: [PlannedChange, Partial<Proposal>, string][] = [
    [{ kind: "add_note", text: "Met in Madrid" }, { kind: "add_note", memberId: id.mSam }, "add a note to Sam Ortiz"],
    [{ kind: "move_stage", from: "contacted", to: "passed" }, { kind: "move_stage", fromStage: "contacted", toStage: "passed" }, "move Sam Ortiz from contacted to passed"],
    [{ kind: "set_role", from: "investor", to: "introducer" }, { kind: "set_role", fromRole: "investor", toRole: "introducer" }, "change the type of Sam Ortiz from investor to introducer"],
    [{ kind: "set_priority", from: null, to: "high" }, { kind: "set_priority", fromPriority: null, toPriority: "high" }, "change the priority of Sam Ortiz from none to high"],
    [
      { kind: "update_details", changes: [{ field: "title", from: "Partner", to: "CEO" }] },
      { kind: "update_details", target: { type: "person", id: id.sam }, changes: [{ field: "title", from: "Partner", to: "CEO" }] },
      "change title of Sam Ortiz",
    ],
    [{ kind: "add_todo", title: "Call Sam", dueDate: "2027-01-05" }, { kind: "add_todo", title: "Call Sam", dueDate: "2027-01-05", memberId: id.mSam }, 'add the to-do "Call Sam"'],
    [{ kind: "move_todo", from: "2026-12-30", to: "2027-01-05" }, { kind: "move_todo", fromDate: "2026-12-30", toDate: "2027-01-05" }, 'move the to-do "Triage Sam" to 5 Jan 2027'],
    [{ kind: "move_todo", from: "2026-12-30", to: null }, { kind: "move_todo", fromDate: "2026-12-30", toDate: null }, 'remove the date of the to-do "Triage Sam"'],
    [{ kind: "complete_todo", outcome: "Fits" }, { kind: "complete_todo", outcome: "Fits" }, 'tick off the to-do "Triage Sam"'],
    [{ kind: "drop_todo" }, { kind: "drop_todo" }, 'drop the to-do "Triage Sam"'],
  ];
  it.each(EACH)("signs $kind afresh, for 30 minutes", async (change, proposal, label) => {
    const [one, ...rest] = ready(await prepare(sealed([change])));
    expect(rest).toEqual([]);
    expect(one.signed.proposal).toMatchObject({ ...BIND, ...proposal, expires: NOW + PROPOSAL_TTL_MS });
    expect(one.label).toBe(label);
    expect(await apply(one.signed.proposal, one.signed.text)).not.toMatch(/changed|missing|already|invalid/);
  });

  it("gives the note text for the browser to send back, within act's limit", async () => {
    expect(ready(await prepare(sealed([{ kind: "add_note", text: "Met in Madrid" }])))[0].signed.text).toBe("Met in Madrid");
    todoId = await todo({ personId: id.mia }, "Ask Mia");
    const about = onMia();
    expect(ready(await prepare(sealed([{ kind: "add_note", text: "Is on leave" }], about)))[0].signed.text).toBe("Mia Chen: Is on leave");
    const long = (n: number) => prepare(sealed([{ kind: "add_note", text: "x".repeat(n) }], about));
    expect(ready(await long(1990))[0].signed.text).toBe(`Mia Chen: ${"x".repeat(1990)}`);
    expect(await long(1991)).toEqual(refused("The note is too long with the name in front (limit 2000 characters)."));
  });

  it("signs the research again with a new expiry and nothing else changed", async () => {
    const proposal = research();
    const [one] = ready(await prepare(sealed([{ kind: "save_research", proposal, summary: "Runs a fund." }])));
    expect(one.signed.proposal).toEqual({ ...proposal, expires: NOW + PROPOSAL_TTL_MS });
    expect(one.signed.text).toBe("Runs a fund.");
    expect(one.label).toBe("save research about Sam Ortiz");
    expect(await apply(one.signed.proposal, one.signed.text)).toBe("saved");
  });

  it.each<[string, () => Partial<ResearchProposal>]>([
    ["another customer", () => ({ customer: randomUUID() })],
    ["another CRM", () => ({ estate: "other" })],
    ["another person", () => ({ person: { id: id.mia, name: "Mia Chen" } })],
  ])("refuses research for %s", async (_n, over) => {
    expect(await prepare(sealed([{ kind: "save_research", proposal: research(over()), summary: "" }]))).toEqual(refused("This research is not about this contact."));
  });

  it("leaves out research with nothing to save", async () => {
    const empty: PlannedChange = { kind: "save_research", proposal: research({ findings: [] }), summary: " " };
    expect(await prepare(sealed([empty]))).toEqual(refused("There is nothing to save."));
    expect(ready(await prepare(sealed([empty, { kind: "complete_todo", outcome: null }]))).map((c) => c.signed.proposal.kind)).toEqual(["complete_todo"]);
    expect(ready(await prepare(sealed([{ ...empty, summary: "Runs a fund." }])))).toHaveLength(1);
  });

  it("refuses research when a value it found has changed, or the company it names", async () => {
    await db.query("UPDATE people SET country = 'Portugal' WHERE id = $1", [id.sam]);
    expect(await prepare(sealed([{ kind: "save_research", proposal: research(), summary: "" }]))).toEqual(changed("Sam Ortiz"));

    todoId = await todo({ personId: id.mia }, "Ask Mia");
    const about = onMia();
    const proposal = research({
      person: { id: id.mia, name: "Mia Chen" }, company: { id: id.raf, name: "Raffles Family Office" }, logMemberId: id.mRaf,
      findings: [{ id: "f1", target: "company", field: "website", from: "raffles.com", to: "raffles.sg", source: "https://raffles.sg" }],
    });
    const plan: PlannedChange[] = [{ kind: "save_research", proposal, summary: "" }];
    expect((await prepare(sealed(plan, about))).ok).toBe(true);
    await db.query("UPDATE people SET org_id = NULL WHERE id = $1", [id.mia]);
    expect(await prepare(sealed(plan, onMia({ orgId: null, memberId: null })))).toEqual(changed("Mia Chen"));
  });

  describe("a person filed under their company", () => {
    const own = randomUUID();
    const nor = randomUUID();
    const MOVES: [string, () => Promise<unknown>, Sealed["personPlace"]][] = [
      ["moved to a company off the pipeline", async () => {
        await db.query("INSERT INTO orgs (id, name, name_key, source) VALUES ($1, 'Norvik AG', 'norvik ag', 'test')", [nor]);
        await db.query("UPDATE people SET org_id = $1 WHERE id = $2", [nor, id.mia]);
      }, { orgId: nor, memberId: null }],
      ["joined the pipeline", () => db.query("INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $2, 'investor', 'contacted', 'test')", [own, id.mia]), { orgId: id.raf, memberId: own }],
    ];
    const MIA: Record<string, PlannedChange> = {
      note: { kind: "add_note", text: "Is on leave" },
      "new to-do": { kind: "add_todo", title: "Call her", dueDate: null },
      details: { kind: "update_details", changes: [{ field: "title", from: "CIO", to: "CEO" }] },
      research: { kind: "save_research", proposal: research({ person: { id: id.mia, name: "Mia Chen" }, logMemberId: null, addsToPipeline: "investor" }), summary: "" },
      stage: { kind: "move_stage", from: "engaged", to: "client" },
    };
    beforeEach(async () => {
      todoId = await todo({ personId: id.mia }, "Ask Mia");
    });

    describe.each(MOVES)("who %s", (_n, move, place) => {
      it.each(Object.keys(MIA))("since: refuses the %s", async (kind) => {
        expect((await prepare(sealed([MIA[kind]], onMia()))).ok).toBe(true);
        await move();
        expect(await prepare(sealed([MIA[kind], { kind: "drop_todo" }], onMia()))).toEqual(changed("Mia Chen"));
      });

      it("since: still ticks off the to-do", async () => {
        await move();
        expect((await prepare(sealed([{ kind: "complete_todo", outcome: null }], onMia()))).ok).toBe(true);
      });

      it("before the result: the note and the new to-do go to the contact of the to-do and name the person", async () => {
        await move();
        const r = await prepare(sealed([MIA.note, MIA["new to-do"], { kind: "add_note", text: "Mia Chen is back" }], onMia(place)));
        const [note, added, named] = ready(r).map((c) => c.signed);
        expect(note).toMatchObject({ proposal: { memberId: id.mRaf }, text: "Mia Chen: Is on leave" });
        expect(added.proposal).toMatchObject({ memberId: id.mRaf, title: "Mia Chen: Call her" });
        expect(named.text).toBe("Mia Chen is back");
        expect(await applyAll(r)).toEqual(["added", "added", "added"]);
        const long = "x".repeat(1991);
        expect(await prepare(sealed([{ kind: "add_note", text: long }], onMia(place)))).toEqual(refused("The note is too long with the name in front (limit 2000 characters)."));
      });
    });

    it("off the pipeline before the result: only research that said so adds them to it", async () => {
      const [, move, place] = MOVES[0];
      await move();
      const off = refused("Mia Chen is not in the pipeline, so this cannot be logged.");
      expect(await prepare(sealed([MIA.details], onMia(place)))).toEqual(off);
      const quiet = research({ person: { id: id.mia, name: "Mia Chen" }, logMemberId: id.mRaf });
      expect(await prepare(sealed([{ kind: "save_research", proposal: quiet, summary: "" }], onMia(place)))).toEqual(off);
      const [one] = ready(await prepare(sealed([MIA.research], onMia(place))));
      expect(one.signed.proposal).toMatchObject({ addsToPipeline: "investor" });
      expect(one.label).toBe("save research about Mia Chen and add them to the pipeline");
      expect(await apply(one.signed.proposal, one.signed.text)).toBe("saved");
    });

    it("in the pipeline before the result: details and research add nobody", async () => {
      const [, move, place] = MOVES[1];
      await move();
      const changes = ready(await prepare(sealed([MIA.research, MIA.details], onMia(place))));
      for (const { signed } of changes) expect(signed.proposal).toMatchObject({ addsToPipeline: null });
      expect(changes.map((c) => c.label)).toEqual(["save research about Mia Chen", "change title of Mia Chen"]);
    });
  });

  it.each<[string, PlannedChange]>([
    ["new to-do", { kind: "add_todo", title: "Call Sam", dueDate: "2026-12-27" }],
    ["moved to-do", { kind: "move_todo", from: "2026-12-30", to: "2026-12-27" }],
  ])("refuses a %s on a day that has passed", async (_n, change) => {
    expect(await prepare(sealed([change]))).toEqual(refused("The date 27 Dec 2026 has passed."));
    expect((await prepare(sealed([{ ...change, ...(change.kind === "add_todo" ? { dueDate: TODAY } : { to: TODAY }) } as PlannedChange]))).ok).toBe(true);
  });

  const NOTE: PlannedChange = { kind: "add_note", text: "Met in Madrid" };
  it.each<[string, PlannedChange, string]>([
    ["stage", { kind: "move_stage", from: "contacted", to: "passed" }, "UPDATE members SET stage = 'engaged' WHERE id = $1"],
    ["stage, to the planned one", { kind: "move_stage", from: "contacted", to: "passed" }, "UPDATE members SET stage = 'passed' WHERE id = $1"],
    ["role", { kind: "set_role", from: "introducer", to: "lp" }, "WITH lp AS (INSERT INTO roles (key, label) VALUES ('lp', 'LP')) UPDATE members SET role = 'investor' WHERE id = $1"],
    ["priority", { kind: "set_priority", from: null, to: "high" }, "UPDATE members SET priority = 'low' WHERE id = $1"],
    ["title", { kind: "update_details", changes: [{ field: "country", from: null, to: "Spain" }, { field: "title", from: "Partner", to: "CEO" }] }, "UPDATE people SET title = 'Chair' WHERE id = (SELECT person_id FROM members WHERE id = $1)"],
    ["title, to the planned one", { kind: "update_details", changes: [{ field: "country", from: null, to: "Spain" }, { field: "title", from: "Partner", to: "CEO" }] }, "UPDATE people SET title = 'CEO' WHERE id = (SELECT person_id FROM members WHERE id = $1)"],
    ["to-do's date", { kind: "move_todo", from: "2026-12-30", to: "2027-01-05" }, "UPDATE todos SET due_date = '2027-01-02' WHERE member_id = $1"],
  ])("applies nothing at all when the %s changed since", async (_n, change, sql) => {
    await db.query(sql, [id.mSam]);
    expect(await prepare(sealed([NOTE, change]))).toEqual(changed("Sam Ortiz"));
  });

  const details = (...changes: DetailChange[]): PlannedChange => ({ kind: "update_details", changes });
  it.each<[string, PlannedChange, string]>([
    ["an unknown stage", { kind: "move_stage", from: "contacted", to: "gone" }, "Unknown stage. Stages are: uncontacted, contacted, engaged, client, passed."],
    ["an unknown type", { kind: "set_role", from: "investor", to: "gone" }, "Unknown contact type. Types are: introducer, investor."],
    ["a company that resembles one on file", details({ field: "company", from: null, to: "Raffles Family Office Pte" }), "Raffles Family Office Pte looks like Raffles Family Office, already on file. Use the name on file, or change it on the contact's page."],
    ["a namesake", details({ field: "name", from: "Sam Ortiz", to: "Al Ortiz" }), "Another Al Ortiz is already on file there."],
  ])("applies nothing for %s, and gives the reason", async (_n, change, reason) => {
    await db.query("INSERT INTO people (name, name_key, source) VALUES ('Al Ortiz', 'al ortiz', 'test')");
    expect(await prepare(sealed([NOTE, change]))).toEqual(refused(reason));
  });

  it("says it changed when a refused change also starts from an old value", async () => {
    await db.query("UPDATE members SET stage = 'engaged' WHERE id = $1", [id.mSam]);
    expect(await prepare(sealed([{ kind: "move_stage", from: "contacted", to: "gone" }]))).toEqual(changed("Sam Ortiz"));
    await db.query("UPDATE people SET title = 'Chair' WHERE id = $1", [id.sam]);
    const both = details({ field: "title", from: "Partner", to: "CEO" }, { field: "company", from: null, to: "Raffles Family Office Pte" });
    expect(await prepare(sealed([both]))).toEqual(changed("Sam Ortiz"));
  });

  it("sees a change made while it is preparing", async () => {
    const other = await testDb.connect();
    const query = db.query.bind(db) as (...a: unknown[]) => Promise<unknown>;
    let reads = 0;
    vi.spyOn(db, "query").mockImplementation((async (...a: unknown[]) => {
      // The second read of the contact is the proposal's own.
      if (String(a[0]).startsWith("SELECT m.id, m.stage") && ++reads === 2) await other.query("UPDATE members SET stage = 'engaged' WHERE id = $1", [id.mSam]);
      return query(...a);
    }) as never);
    try {
      expect(await prepare(sealed([{ kind: "move_stage", from: "contacted", to: "passed" }]))).toEqual(changed("Sam Ortiz"));
      expect(reads).toBe(2);
    } finally {
      vi.restoreAllMocks();
      await other.end();
    }
  });

  it("does not say a company changed when the new name is the same one in another form", async () => {
    todoId = await todo({ personId: id.mia }, "Ask Mia");
    const about = onMia();
    const form: DetailChange = { field: "company", from: "Raffles Family Office", to: "RAFFLES Family Office" };
    expect(await prepare(sealed([details(form)], about))).toEqual(refused("Nothing to change."));
    const [one] = ready(await prepare(sealed([details(form, { field: "title", from: "CIO", to: "CEO" })], about)));
    expect(one.signed.proposal).toMatchObject({ changes: [{ field: "title", from: "CIO", to: "CEO" }] });
    expect(one.label).toBe("change title of Mia Chen (company name unchanged)");
  });

  it.each<[string, () => Promise<unknown>]>([
    ["done", () => completeTodo(db, todoId, VF, TODAY)],
    ["dropped", () => dropTodo(db, todoId, VF, TODAY)],
    ["renamed", () => editTodo(db, todoId, { title: "Call Sam" }, VF, TODAY)],
    ["about another contact", () => editTodo(db, todoId, { target: { memberId: id.mRaf } }, VF, TODAY)],
    ["without a contact", () => editTodo(db, todoId, { target: null }, VF, TODAY)],
    ["gone", () => db.query("DELETE FROM todos WHERE id = $1", [todoId])],
  ])("says so when the to-do is %s", async (_n, change) => {
    await change();
    expect(await prepare(sealed([NOTE]))).toEqual(TODO_CHANGED);
  });

  it("refuses a to-do that is not the viewer's own", async () => {
    expect(await prepare(sealed([NOTE]), { ownerKey: "AB", solo: false, appOwnerKeys: ["AB", "VF"] })).toEqual(TODO_CHANGED);
  });

  it("edits a company's only person, and says so when there is another person since", async () => {
    todoId = await todo({ memberId: id.mRaf }, "Ask Raffles");
    const s = sealed([{ kind: "update_details", changes: [{ field: "title", from: "CIO", to: "CEO" }] }], { ...onMia(), title: "Ask Raffles" });
    expect(ready(await prepare(s))[0].signed.proposal).toMatchObject({ target: { type: "person", id: id.mia } });
    await db.query("INSERT INTO people (org_id, name, name_key, source) VALUES ($1, 'Bo Tan', 'bo tan', 'test')", [id.raf]);
    expect(await prepare(s)).toEqual(TODO_CHANGED);
    // With several people the change is the company's own.
    const own = sealed([{ kind: "update_details", changes: [{ field: "website", from: "raffles.com", to: "raffles.sg" }] }], { title: "Ask Raffles", memberId: id.mRaf, personId: null, personPlace: null });
    expect(ready(await prepare(own))[0].signed.proposal).toMatchObject({ target: { type: "company", id: id.raf } });
  });

  it("changes the contact the to-do is filed under, also when its person is in the pipeline too", async () => {
    todoId = await todo({ personId: id.mia }, "Ask Mia");
    const own = randomUUID();
    await db.query("INSERT INTO members (id, person_id, role, stage, source) VALUES ($1, $2, 'introducer', 'contacted', 'test')", [own, id.mia]);
    const s = sealed([{ kind: "move_stage", from: "engaged", to: "client" }], onMia({ orgId: id.raf, memberId: own }));
    expect(ready(await prepare(s))[0].signed.proposal).toMatchObject({ memberId: id.mRaf, fromStage: "engaged" });
  });

  it("works on a to-do without a contact", async () => {
    todoId = await todo(undefined, "Renew licence");
    const none = { title: "Renew licence", memberId: null, personId: null, personPlace: null };
    const s = sealed([{ kind: "add_todo", title: "Pay the fee", dueDate: null }, { kind: "move_todo", from: "2026-12-30", to: "2027-01-05" }], none);
    expect(await applyAll(await prepare(s))).toEqual(["added", "set"]);
    expect(await prepare(s)).toEqual(TODO_CHANGED);
  });

  it("takes the one move of a result that could not be done", async () => {
    const s = sealed([], { result: { kind: "cannot", method: "Too early.", changes: [{ kind: "move_todo", from: "2026-12-30", to: "2027-01-05" }] } });
    expect(ready(await prepare(s)).map((c) => c.signed.proposal.kind)).toEqual(["move_todo"]);
  });

  it("writes nothing", async () => {
    const counts = async () =>
      (await db.query("SELECT (SELECT count(*) FROM touches) AS touches, (SELECT count(*) FROM todos) AS todos, (SELECT count(*) FROM members) AS members")).rows[0];
    const before = await counts();
    ready(await prepare(sealed([...EACH.slice(0, 6).map(([c]) => c), { kind: "drop_todo" }])));
    expect(await counts()).toEqual(before);
  });

  it.each<[string, PlannedChange[], string[], string]>([
    ["set_role then complete_todo", [{ kind: "set_role", from: "investor", to: "introducer" }, { kind: "complete_todo", outcome: "Fits" }], ["set", "set"], "done"],
    ["move_stage then drop_todo", [{ kind: "move_stage", from: "contacted", to: "passed" }, { kind: "drop_todo" }], ["moved", "set"], "dropped"],
  ])("applies %s in a row", async (_n, changes, statuses, status) => {
    expect(await applyAll(await prepare(sealed(changes)))).toEqual(statuses);
    expect((await db.query("SELECT status FROM todos WHERE id = $1", [todoId])).rows[0].status).toBe(status);
  });

  it("orders a result so that no change stands in the way of a later one", async () => {
    // Moving Mia to another company takes her out of Raffles, where the note and the new to-do go.
    todoId = await todo({ personId: id.mia }, "Ask Mia");
    const s = sealed(
      [
        { kind: "complete_todo", outcome: null },
        { kind: "update_details", changes: [{ field: "company", from: "Raffles Family Office", to: "Norvik" }] },
        { kind: "add_note", text: "Is moving" },
        { kind: "add_todo", title: "Call Mia", dueDate: null },
      ],
      onMia(),
    );
    const r = await prepare(s);
    expect(ready(r).map((c) => c.signed.proposal.kind)).toEqual(["add_note", "add_todo", "update_details", "complete_todo"]);
    expect(await applyAll(r)).toEqual(["added", "added", "updated", "set"]);
  });
});
