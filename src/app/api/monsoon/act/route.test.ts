import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signProposal, type Proposal } from "@/lib/monsoon/ask/proposal";

const addNote = vi.fn();
const moveStage = vi.fn();
const setPriority = vi.fn();
const setGroup = vi.fn();
const groupsReady = vi.fn();
const vocabulary = vi.fn();
const applyDetails = vi.fn();
vi.mock("@/lib/monsoon/details", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/monsoon/details")>()),
  applyDetails: (...args: unknown[]) => applyDetails(...args),
}));
const applyResearch = vi.fn();
vi.mock("@/lib/monsoon/research-apply", () => ({
  applyResearch: (...args: unknown[]) => applyResearch(...args),
}));
const ensureOwner = vi.fn();
vi.mock("@/lib/monsoon/owners", () => ({
  ensureOwner: (...args: unknown[]) => ensureOwner(...args),
}));
vi.mock("@/lib/monsoon/accounts/account", async () =>
  (await import("@/lib/monsoon/testing/account")).mockRequireAccount(),
);
vi.mock("@/lib/monsoon/ask/actions", () => ({
  addNote: (...args: unknown[]) => addNote(...args),
  moveStage: (...args: unknown[]) => moveStage(...args),
  setPriority: (...args: unknown[]) => setPriority(...args),
}));
vi.mock("@/lib/monsoon/groups", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/monsoon/groups")>()),
  groupsReady: (...args: unknown[]) => groupsReady(...args),
  setGroup: (...args: unknown[]) => setGroup(...args),
}));
vi.mock("@/lib/monsoon/ask/queries", () => ({
  vocabulary: (...args: unknown[]) => vocabulary(...args),
}));

import type { Account } from "@/lib/monsoon/accounts/account";
import { fakeAccount, signInAs, signOut } from "@/lib/monsoon/testing/account";
import { POST } from "./route";

const MEMBER = "11111111-1111-4111-8111-111111111111";
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const OTHER_CUSTOMER = "c0000000-0000-4000-8000-00000000000b";
const PIPELINES = [
  { key: "traxo", label: "Traxo", defaultRole: "lp_prospect", connected: true },
  { key: "zeroone", label: "Zero One", defaultRole: "investor", connected: true },
];
const fakeClient = { fake: true };
let account: Account;
let withDb: MockInstance<Account["withDb"]>;

function noteProposal(over: Partial<Proposal> = {}): Proposal {
  return {
    kind: "add_note",
    customer: CUSTOMER,
    estate: "traxo",
    memberId: MEMBER,
    memberKind: "company",
    memberName: "Northwind Capital",
    company: null,
    about: null,
    expires: Date.now() + 10 * 60 * 1000,
    ...over,
  } as Proposal;
}
function stageProposal(over: Record<string, unknown> = {}): Proposal {
  return {
    kind: "move_stage",
    customer: CUSTOMER,
    estate: "traxo",
    memberId: MEMBER,
    memberKind: "person",
    memberName: "Li Wei",
    company: "Acme Capital",
    about: null,
    fromStage: "contacted",
    toStage: "engaged",
    expires: Date.now() + 10 * 60 * 1000,
    ...over,
  } as Proposal;
}

function detailsProposal(over: Record<string, unknown> = {}): Proposal {
  return {
    kind: "update_details",
    customer: CUSTOMER,
    estate: "traxo",
    target: { type: "person", id: MEMBER },
    targetName: "Li Wei",
    company: "Acme Capital",
    changes: [
      { field: "title", from: null, to: "Director" },
      { field: "phone", from: "1", to: "2" },
    ],
    logMemberId: MEMBER,
    addsToPipeline: null,
    expires: Date.now() + 10 * 60 * 1000,
    ...over,
  } as Proposal;
}

function post(body: unknown, authenticated = true): Request {
  if (!authenticated) signOut();
  return new Request("http://localhost/api/monsoon/act", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}
function signed(proposal: Proposal, extra: Record<string, unknown> = {}) {
  return { estate: proposal.estate, proposal, signature: signProposal(proposal), ...extra };
}

beforeEach(() => {
  account = fakeAccount({ customer: { id: CUSTOMER }, person: { ownerKey: "AB" }, pipelines: PIPELINES, db: fakeClient });
  withDb = vi.spyOn(account, "withDb");
  signInAs(account);
  addNote.mockReset();
  moveStage.mockReset();
  vocabulary.mockReset();
  applyDetails.mockReset();
  applyResearch.mockReset();
  vocabulary.mockResolvedValue({
    stages: [
      { key: "contacted", label: "Contacted", ord: 1, terminal: false },
      { key: "engaged", label: "Engaged", ord: 2, terminal: false },
      { key: "client", label: "Client", ord: 3, terminal: true },
    ],
    roles: [],
    owners: [],
  });
  vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function nothingCalled() {
  expect(withDb).not.toHaveBeenCalled();
  expect(account.record).not.toHaveBeenCalled();
  expect(addNote).not.toHaveBeenCalled();
  expect(moveStage).not.toHaveBeenCalled();
  expect(applyDetails).not.toHaveBeenCalled();
  expect(applyResearch).not.toHaveBeenCalled();
}

describe("POST /api/monsoon/act", () => {
  it("answers 401 without a session and calls nothing", async () => {
    const res = await POST(post(signed(noteProposal(), { text: "hi" }), false));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    nothingCalled();
  });

  it("answers 401 before looking at an oversized or malformed body", async () => {
    expect((await POST(post("{", false))).status).toBe(401);
    expect((await POST(post("x".repeat(20000), false))).status).toBe(401);
  });

  it("answers 413 to an over-cap body after a valid session", async () => {
    const res = await POST(post("x".repeat(65537)));
    expect(res.status).toBe(413);
    nothingCalled();
  });

  it("answers 400 for malformed JSON and for an unknown estate", async () => {
    expect((await POST(post("{"))).status).toBe(400);
    const res = await POST(post({ ...signed(noteProposal(), { text: "hi" }), estate: "qforce" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unknown estate" });
    nothingCalled();
  });

  it("act refuses an unsigned proposal", async () => {
    const res = await POST(post({ estate: "traxo", proposal: noteProposal(), text: "hi" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "This change has expired. Ask again." });
    nothingCalled();
  });

  it("refuses a tampered member id", async () => {
    const body = signed(noteProposal(), { text: "hi" });
    body.proposal = { ...body.proposal, memberId: "22222222-2222-4222-8222-222222222222" } as Proposal;
    expect((await POST(post(body))).status).toBe(403);
    nothingCalled();
  });

  it("refuses an expired proposal", async () => {
    const res = await POST(post(signed(noteProposal({ expires: Date.now() - 1 }), { text: "hi" })));
    expect(res.status).toBe(403);
    nothingCalled();
  });

  it("refuses a proposal signed for another estate", async () => {
    const res = await POST(post({ ...signed(noteProposal(), { text: "hi" }), estate: "zeroone" }));
    expect(res.status).toBe(403);
    nothingCalled();
  });

  it("refuses a proposal signed for another customer, even for the same pipeline key", async () => {
    const res = await POST(post(signed(noteProposal({ customer: OTHER_CUSTOMER } as Partial<Proposal>), { text: "hi" })));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "This change has expired. Ask again." });
    nothingCalled();
  });

  it("refuses a proposal for a pipeline the account does not have", async () => {
    signInAs(account);
    const elsewhere = noteProposal({ estate: "qforce" } as Partial<Proposal>);
    const res = await POST(post({ ...signed(elsewhere, { text: "hi" }), estate: "traxo" }));
    expect(res.status).toBe(403);
    // The body's own estate must be one of the account's pipelines.
    expect((await POST(post(signed(elsewhere, { text: "hi" })))).status).toBe(400);
    nothingCalled();
  });

  it("refuses a bad body shape", async () => {
    const cases: [unknown, number][] = [
      [null, 400],
      [[], 400],
      ["x", 400],
      [{ estate: "traxo" }, 403],
      [{ estate: "traxo", proposal: 5, signature: 5 }, 403],
    ];
    for (const [body, status] of cases) {
      const res = await POST(post(body));
      expect(res.status, JSON.stringify(body)).toBe(status);
    }
    nothingCalled();
  });

  it.each([
    ["missing", undefined],
    ["not a string", 5],
    ["blank", "   \n"],
  ])("answers 400 Note text is required when the text is %s", async (_l, text) => {
    const res = await POST(post(signed(noteProposal(), { text })));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Note text is required" });
    nothingCalled();
  });

  it("answers 400 Note is too long over 2,000 characters after trimming", async () => {
    const res = await POST(post(signed(noteProposal(), { text: "x".repeat(2001) })));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Note is too long" });
    nothingCalled();
    addNote.mockResolvedValue({ status: "added" });
    const ok = await POST(post(signed(noteProposal(), { text: `  ${"x".repeat(2000)}  ` })));
    expect(ok.status).toBe(200);
  });

  it("adds the edited, trimmed note and says so", async () => {
    addNote.mockResolvedValue({ status: "added" });
    const res = await POST(post(signed(noteProposal(), { text: "  my edited note \n" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "added", message: "Done. Note added to Northwind Capital." });
    expect(addNote).toHaveBeenCalledTimes(1);
    expect(addNote).toHaveBeenCalledWith(fakeClient, MEMBER, "my edited note", "AB");
    expect(withDb.mock.calls[0][0]).toBe("traxo");
    expect(account.record).toHaveBeenCalledTimes(1);
    expect(account.record).toHaveBeenCalledWith("act_note", "traxo");
  });

  it("reports a duplicate note as done", async () => {
    addNote.mockResolvedValue({ status: "duplicate" });
    const res = await POST(post(signed(noteProposal(), { text: "hi" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "duplicate", message: "Done. Note added to Northwind Capital." });
  });

  it.each([
    ["moved", "engaged", "Done. Li Wei moved to Engaged."],
    ["already", "engaged", "Li Wei is already in Engaged; nothing changed."],
    ["changed", "client", "Li Wei is now in Client; nothing changed."],
    ["missing", null, "Li Wei is no longer on the pipeline; nothing changed."],
  ])("maps moveStage %s to its message", async (status, stage, message) => {
    moveStage.mockResolvedValue({ status, stage });
    const res = await POST(post(signed(stageProposal())));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status, message });
    expect(moveStage).toHaveBeenCalledWith(fakeClient, MEMBER, "contacted", "engaged", "AB");
    expect(account.record).toHaveBeenCalledWith("act_stage", "traxo");
  });

  it("falls back to the stage key when a label is unknown", async () => {
    moveStage.mockResolvedValue({ status: "changed", stage: "mystery" });
    const res = await POST(post(signed(stageProposal())));
    expect((await res.json()).message).toBe("Li Wei is now in mystery; nothing changed.");
  });

  it("answers 200 missing when the contact is gone (foreign-key violation) instead of 502", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    addNote.mockRejectedValue(Object.assign(new Error('insert or update on table "touches" violates foreign key constraint'), { code: "23503", constraint: "touches_member_id_fkey" }));
    const res = await POST(post(signed(noteProposal(), { text: "hello" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "missing", message: "Northwind Capital is no longer on the pipeline; nothing changed." });
    expect(log).not.toHaveBeenCalled();
  });

  it("answers 502 for a foreign-key violation on any other constraint (a missing owner row)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    addNote.mockRejectedValue(Object.assign(new Error("boom"), { code: "23503", constraint: "touches_by_whom_fkey" }));
    const res = await POST(post(signed(noteProposal(), { text: "hello" })));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not reach the Traxo CRM" });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("answers 502 for a 23503 that names no constraint", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    addNote.mockRejectedValue(Object.assign(new Error("boom"), { code: "23503" }));
    const res = await POST(post(signed(noteProposal(), { text: "hello" })));
    expect(res.status).toBe(502);
  });

  it("still answers 502 for any other database error code while adding a note", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    addNote.mockRejectedValue(Object.assign(new Error("boom"), { code: "57014" }));
    const res = await POST(post(signed(noteProposal(), { text: "hello" })));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "Could not reach the Traxo CRM" });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("answers 502 without leaking details when the database call throws", async () => {
    const secretUrl = "postgresql://user:hunter2@db.internal.example:5432/x";
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    withDb.mockRejectedValue(new Error(`boom ${secretUrl} secret note`));
    const res = await POST(post(signed(noteProposal(), { text: "secret note" })));
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "Could not reach the Traxo CRM" });
    expect(text).not.toContain("hunter2");
    expect(account.record).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.mock.calls);
    for (const leak of ["hunter2", "boom", "secret note", "Northwind"]) expect(logged).not.toContain(leak);
  });

  describe("update_details", () => {
    it.each([
      ["updated", ["title", "phone"], [], "Done. Li Wei Chen updated."],
      ["partly", ["phone"], ["title"], "Updated Phone. Title changed in the meantime and was left alone."],
      ["unchanged", [], ["title", "phone"], "Nothing changed. Li Wei Chen was already up to date."],
      ["missing", [], [], "Li Wei is no longer on file; nothing changed."],
      ["unlogged", [], [], "Li Wei is no longer on the pipeline, so the change could not be logged; nothing changed."],
      ["collision", [], [], "Another Li Wei Chen is already on file there; nothing changed."],
    ])("maps %s to its message", async (status, written, skipped, message) => {
      applyDetails.mockResolvedValue({ status, written, skipped, name: "Li Wei Chen" });
      const proposal = detailsProposal();
      const res = await POST(post(signed(proposal)));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status, message });
      expect(applyDetails).toHaveBeenCalledWith(fakeClient, proposal, "AB");
      expect(account.record).toHaveBeenCalledWith("act_details", "traxo");
      expect(addNote).not.toHaveBeenCalled();
      expect(moveStage).not.toHaveBeenCalled();
    });

    it("lists several labels with commas", async () => {
      applyDetails.mockResolvedValue({ status: "partly", written: ["title", "linkedin"], skipped: ["company", "country"], name: "X" });
      const res = await POST(post(signed(detailsProposal())));
      expect((await res.json()).message).toBe(
        "Updated Title, LinkedIn. Company, Country changed in the meantime and were left alone.",
      );
    });

    it("refuses a tampered changes list", async () => {
      const body = signed(detailsProposal());
      (body.proposal as unknown as { changes: { to: string }[] }).changes[0].to = "CEO";
      expect((await POST(post(body))).status).toBe(403);
      body.proposal = detailsProposal({ changes: [...(body.proposal as never as { changes: unknown[] }).changes, { field: "country", from: null, to: "SG" }] });
      expect((await POST(post(body))).status).toBe(403);
      nothingCalled();
    });

    it("accepts a body between 16,385 and 65,536 bytes", async () => {
      applyDetails.mockResolvedValue({ status: "updated", written: ["title"], skipped: [], name: "Li Wei" });
      const req = post(signed(detailsProposal(), { padding: "x".repeat(20000) }));
      const res = await POST(req);
      expect(res.status).toBe(200);
      expect(applyDetails).toHaveBeenCalledTimes(1);
    });

    it("needs no note text", async () => {
      applyDetails.mockResolvedValue({ status: "updated", written: ["title"], skipped: [], name: "Li Wei" });
      expect((await POST(post(signed(detailsProposal())))).status).toBe(200);
    });

    it("answers 502 without leaking details when applyDetails throws", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      applyDetails.mockRejectedValue(Object.assign(new Error("boom secret"), { code: "57014" }));
      const res = await POST(post(signed(detailsProposal())));
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "Could not reach the Traxo CRM" });
      expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    });
  });
});

function researchProposal(over: Record<string, unknown> = {}): Proposal {
  return {
    kind: "apply_research",
    customer: CUSTOMER,
    estate: "traxo",
    person: { id: MEMBER, name: "Li Wei" },
    company: { id: "33333333-3333-4333-8333-333333333333", name: "Acme Capital" },
    identity: "Same person.",
    findings: [
      { id: "f1", target: "person", field: "title", from: null, to: "Director", source: "https://example.com/a" },
      { id: "f2", target: "person", field: "linkedin", from: null, to: "https://linkedin.com/in/x", source: "https://example.com/b" },
    ],
    summarySources: ["https://example.com/s"],
    logMemberId: MEMBER,
    addsToPipeline: null,
    expires: Date.now() + 10 * 60 * 1000,
    ...over,
  } as Proposal;
}

describe("apply_research", () => {
  it("passes the ticked ids and the trimmed summary to applyResearch", async () => {
    applyResearch.mockResolvedValue({ status: "saved", written: ["Title"], skipped: [], name: "Li Wei" });
    const proposal = researchProposal();
    const res = await POST(post(signed(proposal, { ticked: ["f1"], text: "  Summary.  " })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "saved", message: "Done. Research saved for Li Wei." });
    expect(applyResearch).toHaveBeenCalledWith(fakeClient, proposal, ["f1"], "Summary.", "AB");
    expect(account.record).toHaveBeenCalledWith("act_research", "traxo");
  });

  it.each([
    ["partly", ["Title"], ["LinkedIn"], "Saved Title. LinkedIn changed in the meantime and was left alone."],
    ["partly", ["Title"], ["LinkedIn", "Country"], "Saved Title. LinkedIn, Country changed in the meantime and were left alone."],
    ["partly", [], ["Title"], "Saved the summary. Title changed in the meantime and was left alone."],
    ["partly", [], ["Title", "LinkedIn"], "Saved the summary. Title, LinkedIn changed in the meantime and were left alone."],
    ["unchanged", [], ["Title"], "Nothing saved. Title changed in the meantime."],
    ["unchanged", [], ["Title", "LinkedIn"], "Nothing saved. Title, LinkedIn changed in the meantime."],
    ["unchanged", [], [], "Nothing changed. Li Wei was already up to date."],
    ["missing", [], [], "Li Wei is no longer on file; nothing changed."],
    ["unlogged", [], [], "Li Wei is no longer on the pipeline, so the research could not be logged; nothing changed."],
  ])("maps %s to its message", async (status, written, skipped, message) => {
    applyResearch.mockResolvedValue({ status, written, skipped, name: "Li Wei" });
    const res = await POST(post(signed(researchProposal(), { ticked: ["f1"] })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status, message });
  });

  it.each([
    ["no ticked", {}, 400, "Invalid selection"],
    ["ticked not an array", { ticked: "f1" }, 400, "Invalid selection"],
    ["ticked with a non-string", { ticked: ["f1", 2] }, 400, "Invalid selection"],
    ["ticked duplicate", { ticked: ["f1", "f1"] }, 400, "Invalid selection"],
    ["ticked id not in the proposal", { ticked: ["f9"] }, 400, "Invalid selection"],
    ["text not a string", { ticked: ["f1"], text: 5 }, 400, "Summary is too long"],
    ["text too long", { ticked: ["f1"], text: "x".repeat(2001) }, 400, "Summary is too long"],
    ["empty ticked and empty text", { ticked: [], text: "  " }, 400, "Nothing selected"],
    ["empty ticked and no text", { ticked: [] }, 400, "Nothing selected"],
  ])("refuses %s", async (_name, extra, status, error) => {
    const res = await POST(post(signed(researchProposal(), extra)));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    nothingCalled();
  });

  it("refuses a summary when the proposal has no summary sources", async () => {
    const res = await POST(post(signed(researchProposal({ summarySources: [] }), { ticked: ["f1"], text: "Summary." })));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Nothing selected" });
    nothingCalled();
  });

  it("accepts a summary of exactly 2000 characters", async () => {
    applyResearch.mockResolvedValue({ status: "saved", written: [], skipped: [], name: "Li Wei" });
    const res = await POST(post(signed(researchProposal(), { ticked: [], text: "x".repeat(2000) })));
    expect(res.status).toBe(200);
  });

  it("refuses a tampered finding", async () => {
    const body = signed(researchProposal(), { ticked: ["f1"] });
    (body.proposal as unknown as { findings: { to: string }[] }).findings[0].to = "CEO";
    expect((await POST(post(body))).status).toBe(403);
    nothingCalled();
  });
});

describe("POST /api/monsoon/act set_group", () => {
  const groupProposal = (over: Record<string, unknown> = {}): Proposal =>
    ({
      kind: "set_group", customer: CUSTOMER, estate: "traxo", memberId: MEMBER, memberKind: "person", memberName: "Li Wei",
      company: "Acme Capital", about: null, fromGroup: "relationship", toGroup: "intel", expires: Date.now() + 10 * 60 * 1000, ...over,
    }) as Proposal;

  beforeEach(() => {
    groupsReady.mockReset().mockResolvedValue(true);
    setGroup.mockReset();
  });

  it("applies the move and records act_details", async () => {
    setGroup.mockResolvedValue({ status: "set", group: "intel" });
    const res = await POST(post(signed(groupProposal())));
    expect(await res.json()).toEqual({ status: "set", message: "Li Wei is now in intel." });
    expect(setGroup).toHaveBeenCalledWith(fakeClient, MEMBER, "relationship", "intel", "AB");
    expect(account.record).toHaveBeenCalledWith("act_details", "traxo");
  });

  it("says already and changed", async () => {
    setGroup.mockResolvedValueOnce({ status: "already", group: "intel" }).mockResolvedValueOnce({ status: "changed", group: "audience" });
    const first = await POST(post(signed(groupProposal())));
    expect((await first.json()).message).toBe("Li Wei is already in intel; nothing changed.");
    const second = await POST(post(signed(groupProposal({ toGroup: "relationship", fromGroup: "intel" }))));
    expect((await second.json()).message).toBe("Li Wei is now in audience; nothing changed.");
  });

  it("does not throw on a v2 CRM", async () => {
    groupsReady.mockResolvedValue(false);
    const res = await POST(post(signed(groupProposal())));
    expect(res.status).toBe(200);
    expect((await res.json()).message).toBe("This CRM needs an upgrade before groups can be changed");
    expect(setGroup).not.toHaveBeenCalled();
  });
});

describe("POST /api/monsoon/act with a batch", () => {
  const M2 = "22222222-2222-4222-8222-222222222222";
  const item = (proposal: Proposal) => ({ proposal, signature: signProposal(proposal) });
  const batch = (...items: unknown[]) => post({ estate: "traxo", batch: items });
  const priorityProposal = (over: Record<string, unknown> = {}): Proposal =>
    ({
      kind: "set_priority", customer: CUSTOMER, estate: "traxo", memberId: MEMBER, memberKind: "person", memberName: "Li Wei",
      company: "Acme Capital", about: null, fromPriority: null, toPriority: "high", expires: Date.now() + 10 * 60 * 1000, ...over,
    }) as Proposal;
  const REFUSED = { status: "refused", message: "This change has expired. Ask again." };

  beforeEach(() => {
    moveStage.mockResolvedValue({ status: "moved", stage: "engaged" });
    setPriority.mockReset().mockResolvedValue({ status: "set", priority: "high" });
  });

  it("applies each proposal on one connection and answers one result each, in order", async () => {
    const res = await POST(batch(item(stageProposal()), item(stageProposal({ memberId: M2, memberName: "Jo Park" }))));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      results: [
        { status: "moved", message: "Done. Li Wei moved to Engaged." },
        { status: "moved", message: "Done. Jo Park moved to Engaged." },
      ],
    });
    expect(withDb).toHaveBeenCalledTimes(1);
    expect(ensureOwner).toHaveBeenCalledTimes(1);
    expect(moveStage).toHaveBeenCalledTimes(2);
    expect(moveStage.mock.calls[1]).toEqual([fakeClient, M2, "contacted", "engaged", "AB"]);
  });

  it("refuses an expired, a tampered and a foreign proposal one by one, and still applies the good one", async () => {
    const expired = item(stageProposal({ expires: Date.now() - 1 }));
    const tampered = { ...item(stageProposal({ memberId: M2 })), signature: "0".repeat(64) };
    const foreign = item(stageProposal({ customer: OTHER_CUSTOMER }));
    const otherPipeline = item(stageProposal({ estate: "zeroone" }));
    const res = await POST(batch(expired, tampered, item(stageProposal()), foreign, otherPipeline, "junk", {}));
    expect((await res.json()).results).toEqual([REFUSED, REFUSED, { status: "moved", message: "Done. Li Wei moved to Engaged." }, REFUSED, REFUSED, REFUSED, REFUSED]);
    expect(moveStage).toHaveBeenCalledTimes(1);
  });

  it("refuses a kind that is not a bulk change", async () => {
    const res = await POST(batch(item(noteProposal()), item(detailsProposal())));
    expect((await res.json()).results).toEqual([REFUSED, REFUSED]);
    expect(addNote).not.toHaveBeenCalled();
    expect(applyDetails).not.toHaveBeenCalled();
    expect(withDb).not.toHaveBeenCalled();
    expect(account.record).not.toHaveBeenCalled();
  });

  it("one that fails to save does not stop the others", async () => {
    moveStage.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ status: "moved", stage: "engaged" });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST(batch(item(stageProposal()), item(stageProposal({ memberId: M2, memberName: "Jo Park" }))));
    expect((await res.json()).results).toEqual([
      { status: "failed", message: "Could not save this one." },
      { status: "moved", message: "Done. Jo Park moved to Engaged." },
    ]);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("boom");
  });

  it("answers 400 for a batch that is not a list of 1 to 25", async () => {
    for (const bad of [[], "x", {}, Array.from({ length: 26 }, () => item(stageProposal()))]) {
      const res = await POST(post({ estate: "traxo", batch: bad }));
      expect(res.status).toBe(400);
    }
    expect(withDb).not.toHaveBeenCalled();
  });

  it("records activity once per kind of change, not once per contact", async () => {
    await POST(batch(item(stageProposal()), item(stageProposal({ memberId: M2 }))));
    expect(account.record).toHaveBeenCalledTimes(1);
    expect(account.record).toHaveBeenCalledWith("act_stage", "traxo");
    vi.mocked(account.record).mockClear();
    await POST(batch(item(stageProposal()), item(priorityProposal())));
    expect(vi.mocked(account.record).mock.calls.map((c) => c[0]).sort()).toEqual(["act_details", "act_stage"]);
  });

  it("answers 401 without a session", async () => {
    const res = await POST(post({ estate: "traxo", batch: [item(stageProposal())] }, false));
    expect(res.status).toBe(401);
    expect(moveStage).not.toHaveBeenCalled();
  });
});

describe("POST /api/monsoon/act with a batch: limits", () => {
  const M2 = "22222222-2222-4222-8222-222222222222";
  const M3 = "33333333-3333-4333-8333-333333333333";
  const item = (proposal: Proposal) => ({ proposal, signature: signProposal(proposal) });
  const batch = (...items: unknown[]) => post({ estate: "traxo", batch: items });

  beforeEach(() => {
    moveStage.mockResolvedValue({ status: "moved", stage: "engaged" });
  });

  it("reads the stage names once for the whole batch, not once per contact", async () => {
    await POST(batch(item(stageProposal()), item(stageProposal({ memberId: M2 })), item(stageProposal({ memberId: M3 }))));
    expect(moveStage).toHaveBeenCalledTimes(3);
    expect(vocabulary).toHaveBeenCalledTimes(1);
  });

  it("refuses the same signed change given twice in one batch", async () => {
    const same = item(stageProposal());
    const res = await POST(batch(same, same, item(stageProposal({ memberId: M2, memberName: "Jo Park" })), same));
    expect((await res.json()).results.map((r: { status: string }) => r.status)).toEqual(["moved", "refused", "moved", "refused"]);
    expect(moveStage).toHaveBeenCalledTimes(2);
  });

  it("stops starting changes after 45 seconds and says which were not attempted", async () => {
    const start = Date.now();
    let clock = start;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    moveStage.mockImplementation(async () => {
      clock += 46_000; // each save is very slow
      return { status: "moved", stage: "engaged" };
    });
    const res = await POST(batch(item(stageProposal()), item(stageProposal({ memberId: M2 })), item(stageProposal({ memberId: M3 }))));
    expect(res.status).toBe(200);
    expect((await res.json()).results).toEqual([
      { status: "moved", message: "Done. Li Wei moved to Engaged." },
      { status: "skipped", message: "Not saved: out of time. Ask again for the rest." },
      { status: "skipped", message: "Not saved: out of time. Ask again for the rest." },
    ]);
    expect(moveStage).toHaveBeenCalledTimes(1);
  });

  it("still answers with the results when the activity log cannot be written", async () => {
    vi.mocked(account.record).mockRejectedValueOnce(new Error("accounts down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST(batch(item(stageProposal())));
    expect(res.status).toBe(200);
    expect((await res.json()).results).toEqual([{ status: "moved", message: "Done. Li Wei moved to Engaged." }]);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("accounts down");
  });
});
