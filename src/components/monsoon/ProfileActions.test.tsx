// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProfileActions from "./ProfileActions";
import * as api from "./api";

vi.mock("./api", () => ({ proposeChange: vi.fn(), actOnCrm: vi.fn(), researchContact: vi.fn() }));
const m = vi.mocked(api);

const ESTATE = {
  key: "traxo", label: "Traxo", defaultRole: "lp_prospect", available: true, todos: true,
  roles: [{ key: "lp_prospect", label: "LP prospect" }, { key: "introducer", label: "Introducer" }],
};
const STAGES = [
  { key: "lead", label: "Lead", terminal: false },
  { key: "in_talks", label: "In talks", terminal: false },
  { key: "won", label: "Won", terminal: true },
];
const MEMBER = {
  memberId: "m1", memberKind: "person", role: "lp_prospect", stage: "in_talks", owner: "VF", priority: null,
  nextAction: null, nextActionDate: null, due: "later", notes: null,
};
const PERSON = {
  kind: "person", personId: "p1", orgId: "o1", name: "Jane Tan", title: "Partner", company: "Acme Capital",
  email: "jane@acme.com", phone: "+65 9123 4567", linkedin: null, country: "Singapore", website: "acme.com",
  notes: null, member: MEMBER, memberOf: "self", timelineOf: null, timeline: [], timelineTotal: 0, people: [], stages: STAGES,
};
const COMPANY = {
  ...PERSON, kind: "company", personId: null, orgId: "o1", name: "Acme Capital", title: null, company: null,
  email: null, phone: null, linkedin: null, member: { ...MEMBER, memberId: "m9", memberKind: "company" },
  people: [], website: "acme.com",
};

const NOTE_SIGNED = {
  proposal: {
    kind: "add_note", estate: "traxo", memberId: "m1", memberKind: "person", memberName: "Jane Tan",
    company: "Acme Capital", about: null, expires: 1,
  },
  signature: "sig-note",
  text: "Called her",
};
const STAGE_SIGNED = {
  proposal: {
    kind: "move_stage", estate: "traxo", memberId: "m1", memberKind: "person", memberName: "Jane Tan",
    company: "Acme Capital", about: null, fromStage: "in_talks", toStage: "won", expires: 1,
  },
  signature: "sig-stage",
};
const EDIT_SIGNED = {
  proposal: {
    kind: "update_details", estate: "traxo", target: { type: "person", id: "p1" }, targetName: "Jane Tan",
    company: "Acme Capital", changes: [{ field: "title", from: "Partner", to: "Founder" }, { field: "phone", from: "+65 9123 4567", to: null }],
    logMemberId: "m1", addsToPipeline: null, expires: 1,
  },
  signature: "sig-edit",
};

const proposed = (signed: unknown) => ({ status: 200, body: { ok: true, signed } }) as never;
const refused = (reason: string) => ({ status: 200, body: { ok: false, reason } }) as never;
const acted = (message: string) => ({ status: 200, body: { status: "updated", message } }) as never;

type User = ReturnType<typeof userEvent.setup>;
type Props = Partial<React.ComponentProps<typeof ProfileActions>>;
function view(profile: object = PERSON, props: Props = {}) {
  const handlers = { reload: vi.fn(), onUnauthorized: vi.fn(), onBusy: vi.fn(), onAsk: vi.fn() };
  const result = render(<ProfileActions estate={ESTATE} profile={profile as never} {...handlers} {...props} />);
  return { ...handlers, ...result };
}
const click = (user: User, name: string | RegExp) => user.click(screen.getByRole("button", { name }));
const failed = { status: 500, body: { error: "x" } } as never;
/** What the profile hands the actions when a bubble under the name is open: the chooser is drawn into the slot. */
function picking(open: "role" | "stage" | "priority" | "group") {
  const slot = document.createElement("div");
  document.body.appendChild(slot);
  return { stagePick: { open, slot, close: vi.fn() } };
}

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("ProfileActions buttons", () => {
  it("shows Add note, Edit, Research and Ask about this contact (type, stage and priority are the bubbles under the name)", () => {
    view();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Add note", "Edit", "Research", "Ask about this contact",
    ]);
  });

  it("hides Move stage when neither the contact nor its company is on the pipeline", () => {
    view({ ...PERSON, member: null, memberOf: null });
    expect(screen.queryByRole("button", { name: "Move stage" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add note" })).toBeInTheDocument();
  });

  it("a person filed under a company can still move the company's stage from the chooser", () => {
    view({ ...PERSON, memberOf: "company" }, picking("stage"));
    expect(screen.getByRole("button", { name: "Won" })).toBeEnabled();
  });

  it("offers a company that is not on the pipeline no changes, and says why in one line", () => {
    view({ ...COMPANY, member: null, memberOf: null });
    expect(screen.queryByRole("button", { name: "Add note" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move stage" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByText("Not on the pipeline. Capture or add a person here to start a timeline.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask about this contact" })).toBeInTheDocument();
  });

  it("Ask about this contact hands over the draft without sending anything", async () => {
    const user = userEvent.setup();
    const { onAsk } = view();
    await click(user, "Ask about this contact");
    expect(onAsk).toHaveBeenCalledWith("About Jane Tan: ");
    expect(m.proposeChange).not.toHaveBeenCalled();
  });
});

describe("Add note", () => {
  it("has a microphone on the note box: what is spoken is added after what is typed", async () => {
    const user = userEvent.setup();
    let rec: { onresult: ((e: unknown) => void) | null } = { onresult: null };
    class FakeRec {
      continuous = false;
      interimResults = false;
      lang = "";
      onresult: ((e: unknown) => void) | null = null;
      onerror = null;
      onend = null;
      constructor() {
        rec = this as never;
      }
      start() {}
      stop() {}
      abort() {}
    }
    const w = window as unknown as Record<string, unknown>;
    w.webkitSpeechRecognition = FakeRec;
    try {
      view();
      await click(user, "Add note");
      await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Met her");
      await click(user, "Speak the note");
      expect(screen.getByRole("button", { name: "Stop listening" })).toBeInTheDocument();
      expect(screen.getByRole("status")).toHaveTextContent("Listening");
      act(() => rec.onresult?.({ results: [[{ transcript: "at the conference" }]] }));
      expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("Met her at the conference");
      // Typing takes over from speaking.
      await user.type(screen.getByPlaceholderText("Type or dictate a note"), ".");
      expect(screen.getByRole("button", { name: "Speak the note" })).toBeInTheDocument();
    } finally {
      delete w.webkitSpeechRecognition;
    }
  });

  it("stops listening when the note box is closed, so nothing more is taken down", async () => {
    const user = userEvent.setup();
    const abort = vi.fn();
    let rec: { onresult: ((e: unknown) => void) | null } = { onresult: null };
    class FakeRec {
      continuous = false;
      interimResults = false;
      lang = "";
      onresult: ((e: unknown) => void) | null = null;
      onerror = null;
      onend = null;
      constructor() {
        rec = this as never;
      }
      start() {}
      stop() {}
      abort = abort;
    }
    const w = window as unknown as Record<string, unknown>;
    w.webkitSpeechRecognition = FakeRec;
    try {
      view();
      await click(user, "Add note");
      await click(user, "Speak the note");
      expect(abort).not.toHaveBeenCalled();
      // Another panel takes the note box's place.
      await click(user, "Edit");
      expect(abort).toHaveBeenCalledTimes(1);
      act(() => rec.onresult?.({ results: [[{ transcript: "said after closing" }]] }));
      await click(user, "Add note");
      expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("");
      expect(screen.getByRole("button", { name: "Speak the note" })).toBeInTheDocument();
    } finally {
      delete w.webkitSpeechRecognition;
    }
  });

  it("where the browser cannot listen, the microphone points to the keyboard's own", async () => {
    const user = userEvent.setup();
    const w = window as unknown as Record<string, unknown>;
    delete w.webkitSpeechRecognition;
    delete w.SpeechRecognition;
    view();
    await click(user, "Add note");
    await click(user, "Speak the note");
    expect(screen.getByText("This browser cannot listen. Use the microphone on the keyboard.")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveFocus();
  });

  it("Save note saves straight away, with no Confirm step: it sends the proposal, signature and text, then reloads", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(proposed(NOTE_SIGNED));
    m.actOnCrm.mockResolvedValue(acted("Done. Note added to Jane Tan."));
    const { reload } = view();
    await click(user, "Add note");
    expect(screen.getByRole("button", { name: "Save note" })).toBeDisabled();
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Called her");
    await click(user, "Save note");
    expect(m.proposeChange).toHaveBeenCalledWith({
      estate: "traxo", kind: "add_note", target: { memberId: "m1" }, text: "Called her",
    });
    expect(await screen.findByText("Done. Note added to Jane Tan.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledWith({
      estate: "traxo", proposal: NOTE_SIGNED.proposal, signature: "sig-note", text: "Called her",
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("a note that fails to save stays on a card to retry or cancel; the box empties only after it is saved", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(proposed({ ...NOTE_SIGNED, text: undefined }));
    m.actOnCrm.mockResolvedValueOnce(failed);
    view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Called her");
    await click(user, "Save note");
    // The save failed: the card says so and offers Confirm as the retry. Cancel brings the note back.
    expect(await screen.findByText("Could not save. Check signal and try again.")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
    expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("Called her");
    m.actOnCrm.mockResolvedValue(acted("Done. Note added to Jane Tan."));
    await click(user, "Save note");
    await screen.findByText("Done. Note added to Jane Tan.");
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    await click(user, "Add note");
    expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("");
  });

  it("puts the note back as it was edited on the card", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(proposed({ ...NOTE_SIGNED, text: undefined }));
    m.actOnCrm.mockResolvedValue(failed);
    view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Called");
    await click(user, "Save note");
    await user.type(await screen.findByRole("textbox", { name: "Note text" }), " her");
    await user.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
    expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("Called her");
  });

  it("keeps the note when the proposal is refused", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(refused("nope"));
    view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Keep me");
    await click(user, "Save note");
    await screen.findByText("nope");
    expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("Keep me");
  });

  it("addresses a person filed under a company by person id", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(refused("nope"));
    view({ ...PERSON, memberOf: "company" });
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Hi");
    await click(user, "Save note");
    expect(m.proposeChange.mock.calls[0][0].target).toEqual({ personId: "p1" });
  });

  it("addresses a company by its member", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(refused("nope"));
    view(COMPANY);
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Hi");
    await click(user, "Save note");
    expect(m.proposeChange.mock.calls[0][0].target).toEqual({ memberId: "m9" });
  });

  it("shows a refusal under the control", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(refused("Jane is on file but not on the pipeline."));
    view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Hi");
    await click(user, "Save note");
    expect(await screen.findByRole("alert")).toHaveTextContent("Jane is on file but not on the pipeline.");
    expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("Hi");
  });

  it("the priority chooser sets High, Medium, Low or none in one tap, and reloads", async () => {
    const user = userEvent.setup();
    const signed = {
      proposal: {
        kind: "set_priority", estate: "traxo", memberId: "m1", memberKind: "person", memberName: "Jane Tan",
        company: "Acme Capital", about: null, fromPriority: null, toPriority: "medium", customer: "c", expires: 1,
      },
      signature: "s".repeat(64),
    };
    m.proposeChange.mockResolvedValue({ status: 200, body: { ok: true, signed } } as never);
    m.actOnCrm.mockResolvedValue({ status: 200, body: { status: "set", message: "Done. Jane Tan is now medium priority." } } as never);
    const pick = picking("priority");
    const h = view(PERSON, pick);
    expect(["High priority", "Medium priority", "Low priority", "No priority Current"].map((n) => screen.getByRole("button", { name: n })).length).toBe(4);
    await click(user, "Medium priority");
    expect(pick.stagePick.close).toHaveBeenCalled();
    expect(m.proposeChange).toHaveBeenCalledWith({ estate: "traxo", kind: "set_priority", target: { memberId: "m1" }, priority: "medium" });
    expect(await screen.findByText("Done. Jane Tan is now medium priority.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(h.reload).toHaveBeenCalled();
  });

  it("choosing the priority or type it already has keeps it and sends nothing", async () => {
    const user = userEvent.setup();
    const pick = picking("priority");
    const h = view({ ...PERSON, member: { ...PERSON.member, priority: "high" } }, pick);
    await click(user, "High priority Current");
    expect(pick.stagePick.close).toHaveBeenCalled();
    expect(m.proposeChange).not.toHaveBeenCalled();
    h.unmount();

    const role = picking("role");
    view(PERSON, role);
    await click(user, "LP prospect Current");
    expect(role.stagePick.close).toHaveBeenCalled();
    expect(m.proposeChange).not.toHaveBeenCalled();
  });

  it("the type chooser lists the estate's contact types and changes it in one tap", async () => {
    const user = userEvent.setup();
    const signed = {
      proposal: {
        kind: "set_role", estate: "traxo", memberId: "m1", memberKind: "person", memberName: "Jane Tan",
        company: "Acme Capital", about: null, fromRole: "lp_prospect", toRole: "introducer", customer: "c", expires: 1,
      },
      signature: "s".repeat(64),
    };
    m.proposeChange.mockResolvedValue({ status: 200, body: { ok: true, signed } } as never);
    m.actOnCrm.mockResolvedValue({ status: 200, body: { status: "set", message: "Done. Jane Tan is now Introducer." } } as never);
    const h = view(PERSON, picking("role"));
    await click(user, "Introducer");
    expect(m.proposeChange).toHaveBeenCalledWith({ estate: "traxo", kind: "set_role", target: { memberId: "m1" }, role: "introducer" });
    expect(await screen.findByText("Done. Jane Tan is now Introducer.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(h.reload).toHaveBeenCalled();
  });

  it("shows a failure when the request fails", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockRejectedValue(new Error("offline"));
    view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Hi");
    await click(user, "Save note");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server");
  });

  it("asks for the passcode on a 401", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    const { onUnauthorized } = view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Hi");
    await click(user, "Save note");
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  });
});

describe("Move stage", () => {
  it("lists the profile's stages in order with the current one disabled, and picking one proposes", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(proposed(STAGE_SIGNED));
    m.actOnCrm.mockResolvedValue(acted("Done. Jane Tan moved to Won."));
    // There is no Move stage button: the stage bubble under the name opens this chooser.
    const pick = picking("stage");
    const h = view(PERSON, pick);
    expect(screen.queryByRole("button", { name: "Move stage" })).toBeNull();
    const labels = ["Lead", "In talks Current", "Won"];
    const list = labels.map((l) => screen.getByRole("button", { name: l }));
    expect(list[1]).toBeDisabled();
    await user.click(list[2]);
    expect(pick.stagePick.close).toHaveBeenCalled();
    expect(m.proposeChange).toHaveBeenCalledWith({
      estate: "traxo", kind: "move_stage", target: { memberId: "m1" }, stage: "won",
    });
    // One tap: the move is carried out with no Confirm step.
    expect(await screen.findByText("Done. Jane Tan moved to Won.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledWith({ estate: "traxo", proposal: STAGE_SIGNED.proposal, signature: "sig-stage" });
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(h.reload).toHaveBeenCalled();
  });
});

describe("Edit", () => {
  it("shows the person fields filled from the profile and sends only what changed", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(proposed(EDIT_SIGNED));
    view();
    await click(user, "Edit");
    for (const label of ["Name", "Title", "Company", "Email", "Phone", "LinkedIn", "Country"]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    expect(screen.queryByLabelText("Website")).toBeNull();
    expect(screen.getByLabelText("Title")).toHaveValue("Partner");
    expect(screen.getByLabelText("LinkedIn")).toHaveValue("");
    await user.clear(screen.getByLabelText("Title"));
    await user.type(screen.getByLabelText("Title"), "Founder");
    await user.clear(screen.getByLabelText("Phone"));
    await click(user, "Review changes");
    expect(m.proposeChange).toHaveBeenCalledWith({
      estate: "traxo", kind: "update_details", target: { personId: "p1" }, changes: { title: "Founder", phone: "" },
    });
    expect(await screen.findByText("Edit details")).toBeInTheDocument();
    expect(screen.queryByLabelText("Title")).toBeNull();
  });

  it("does not call the server when nothing differs, and Cancel closes the editor", async () => {
    const user = userEvent.setup();
    view();
    await click(user, "Edit");
    await click(user, "Review changes");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing to change.");
    expect(m.proposeChange).not.toHaveBeenCalled();
    await click(user, "Cancel");
    expect(screen.queryByLabelText("Title")).toBeNull();
  });

  it("edits a company's website and country by org id", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(refused("x"));
    view(COMPANY);
    await click(user, "Edit");
    expect(screen.getByLabelText("Website")).toHaveValue("acme.com");
    expect(screen.queryByLabelText("Name")).toBeNull();
    await user.clear(screen.getByLabelText("Country"));
    await user.type(screen.getByLabelText("Country"), "SG");
    await click(user, "Review changes");
    expect(m.proposeChange).toHaveBeenCalledWith({
      estate: "traxo", kind: "update_details", target: { orgId: "o1" }, changes: { country: "SG" },
    });
  });

  it("shows a refusal, and offers It's a different company for the lookalike reason, re-sending with newCompany", async () => {
    const user = userEvent.setup();
    const reason = "Acme Cap looks like Acme Capital, already on file. Use that name, or say it is a different company.";
    m.proposeChange.mockResolvedValueOnce(refused("Another Jane Tan is already on file there."));
    view();
    await click(user, "Edit");
    await user.clear(screen.getByLabelText("Company"));
    await user.type(screen.getByLabelText("Company"), "Acme Cap");
    await click(user, "Review changes");
    expect(await screen.findByRole("alert")).toHaveTextContent("Another Jane Tan is already on file there.");
    expect(screen.queryByRole("button", { name: "It's a different company" })).toBeNull();

    m.proposeChange.mockResolvedValueOnce(refused(reason));
    await click(user, "Review changes");
    expect(await screen.findByText(reason)).toBeInTheDocument();
    m.proposeChange.mockResolvedValueOnce(proposed(EDIT_SIGNED));
    await click(user, "It's a different company");
    expect(m.proposeChange).toHaveBeenLastCalledWith({
      estate: "traxo", kind: "update_details", target: { personId: "p1" }, changes: { company: "Acme Cap" }, newCompany: true,
    });
    expect(await screen.findByText("Edit details")).toBeInTheDocument();
  });

  it("clears a refusal when a field is edited, so the different-company button never re-sends an older form", async () => {
    const user = userEvent.setup();
    const reason = "Acme Cap looks like Acme Capital, already on file. Use that name, or say it is a different company.";
    m.proposeChange.mockResolvedValueOnce(refused(reason));
    view();
    await click(user, "Edit");
    await user.clear(screen.getByLabelText("Company"));
    await user.type(screen.getByLabelText("Company"), "Acme Cap");
    await click(user, "Review changes");
    expect(await screen.findByText(reason)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Title"), "x");
    expect(screen.queryByText(reason)).toBeNull();
    expect(screen.queryByRole("button", { name: "It's a different company" })).toBeNull();
    // Reviewing again sends the whole current form.
    m.proposeChange.mockResolvedValueOnce(refused(reason));
    await click(user, "Review changes");
    expect(m.proposeChange.mock.calls[1][0].changes).toEqual({ title: "Partnerx", company: "Acme Cap" });
    m.proposeChange.mockResolvedValueOnce(proposed(EDIT_SIGNED));
    await click(user, "It's a different company");
    expect(m.proposeChange.mock.calls[2][0]).toMatchObject({ changes: { title: "Partnerx", company: "Acme Cap" }, newCompany: true });
  });
});

describe("the change card", () => {
  async function openEditCard(user: User, signed: unknown = EDIT_SIGNED, props: Props = {}) {
    m.proposeChange.mockResolvedValue(proposed(signed));
    const v = view(PERSON, props);
    await click(user, "Edit");
    await user.type(screen.getByLabelText("Title"), "x");
    await click(user, "Review changes");
    await screen.findByText("Edit details");
    return v;
  }

  it("shows the contact, one line per change, and Confirm and Cancel", async () => {
    const user = userEvent.setup();
    await openEditCard(user);
    expect(screen.getByText("Jane Tan")).toBeInTheDocument();
    expect(screen.getByText("Acme Capital")).toBeInTheDocument();
    expect(screen.getByText("Title: Partner → Founder")).toBeInTheDocument();
    expect(screen.getByText("Phone: +65 9123 4567 → (empty)")).toBeInTheDocument();
    expect(screen.queryByText(/also adds/)).toBeNull();
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("shows the adds-to-pipeline line with the role's underscores as spaces", async () => {
    const user = userEvent.setup();
    const signed = { ...EDIT_SIGNED, proposal: { ...EDIT_SIGNED.proposal, addsToPipeline: "fund_manager" } };
    await openEditCard(user, signed);
    expect(screen.getByText("This also adds Jane Tan to the pipeline as fund manager.")).toBeInTheDocument();
  });

  it("Confirm sends the proposal and signature, shows the message, reloads, and cannot be confirmed again", async () => {
    const user = userEvent.setup();
    m.actOnCrm.mockResolvedValue(acted("Done. Jane Tan updated."));
    const { reload } = await openEditCard(user);
    await click(user, "Confirm");
    expect(await screen.findByText("Done. Jane Tan updated.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledWith({ estate: "traxo", proposal: EDIT_SIGNED.proposal, signature: "sig-edit" });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
  });

  it("a double tap sends once", async () => {
    const user = userEvent.setup();
    let resolve!: (v: never) => void;
    m.actOnCrm.mockImplementationOnce(() => new Promise((r) => (resolve = r as never)));
    await openEditCard(user);
    const confirm = screen.getByRole("button", { name: "Confirm" });
    await user.dblClick(confirm);
    expect(m.actOnCrm).toHaveBeenCalledTimes(1);
    resolve(acted("Done."));
    expect(await screen.findByText("Done.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledTimes(1);
  });

  it("a 403 marks it expired and removes Confirm", async () => {
    const user = userEvent.setup();
    m.actOnCrm.mockResolvedValue({ status: 403, body: { error: "expired" } } as never);
    const { reload } = await openEditCard(user);
    await click(user, "Confirm");
    expect(await screen.findByRole("alert")).toHaveTextContent("This change has expired. Ask again.");
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("a failure leaves it open to try again", async () => {
    const user = userEvent.setup();
    m.actOnCrm.mockRejectedValueOnce(new Error("offline"));
    await openEditCard(user);
    await click(user, "Confirm");
    expect(await screen.findByText("Could not save. Check signal and try again.")).toBeInTheDocument();
    m.actOnCrm.mockResolvedValueOnce(acted("Done."));
    await click(user, "Confirm");
    expect(await screen.findByText("Done.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledTimes(2);
  });

  it("a 401 reopens the card and asks for the passcode", async () => {
    const user = userEvent.setup();
    m.actOnCrm.mockResolvedValue({ status: 401, body: { error: "unauthorized" } } as never);
    const { onUnauthorized } = await openEditCard(user);
    await click(user, "Confirm");
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Confirm" })).toBeEnabled();
  });

  it("shows a partly-applied message as the server words it", async () => {
    const user = userEvent.setup();
    const msg = "Updated Title. Phone changed in the meantime and was left alone.";
    m.actOnCrm.mockResolvedValue(acted(msg));
    await openEditCard(user);
    await click(user, "Confirm");
    expect(await screen.findByText(msg)).toBeInTheDocument();
  });

  it("Cancel closes the card without sending", async () => {
    const user = userEvent.setup();
    await openEditCard(user);
    await click(user, "Cancel");
    expect(await screen.findByText("Cancelled.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(m.actOnCrm).not.toHaveBeenCalled();
  });

  it("a second proposal replaces the finished card", async () => {
    const user = userEvent.setup();
    m.actOnCrm.mockResolvedValue(acted("Done. Jane Tan updated."));
    await openEditCard(user);
    await click(user, "Confirm");
    await screen.findByText("Done. Jane Tan updated.");
    m.proposeChange.mockResolvedValue(proposed(NOTE_SIGNED));
    m.actOnCrm.mockResolvedValue(acted("Done. Note added to Jane Tan."));
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Hi");
    await click(user, "Save note");
    expect(await screen.findByText("Done. Note added to Jane Tan.")).toBeInTheDocument();
    expect(screen.queryByText("Done. Jane Tan updated.")).toBeNull();
    expect(screen.queryByText("Edit details")).toBeNull();
  });

  it("an add-note card carries the note's text into the confirm request", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(proposed({ ...NOTE_SIGNED, text: undefined }));
    m.actOnCrm.mockResolvedValue(acted("Done."));
    view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Fresh");
    await click(user, "Save note");
    await screen.findByText("Done.");
    expect(m.actOnCrm.mock.calls[0][0].text).toBe("Fresh");
  });
});

describe("busy reporting", () => {
  it("reports busy while proposing and while confirming, and releases after each", async () => {
    const user = userEvent.setup();
    let resolveProposal!: (v: never) => void;
    let resolveAct!: (v: never) => void;
    m.proposeChange.mockImplementationOnce(() => new Promise((r) => (resolveProposal = r as never)));
    m.actOnCrm.mockImplementationOnce(() => new Promise((r) => (resolveAct = r as never)));
    const { onBusy } = view();
    expect(onBusy).toHaveBeenLastCalledWith(false);
    await click(user, "Edit");
    await user.type(screen.getByLabelText("Title"), "x");
    await click(user, "Review changes");
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(true));
    expect(screen.getByRole("button", { name: "Add note" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ask about this contact" })).toBeDisabled();
    resolveProposal(proposed(EDIT_SIGNED));
    await screen.findByText("Edit details");
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(false));
    await click(user, "Confirm");
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(true));
    resolveAct(acted("Done."));
    await screen.findByText("Done.");
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(false));
  });

  it("releases when the view closes mid-request, and drops the late result", async () => {
    const user = userEvent.setup();
    let resolveProposal!: (v: never) => void;
    m.proposeChange.mockImplementationOnce(() => new Promise((r) => (resolveProposal = r as never)));
    const { onBusy, unmount } = view();
    await click(user, "Edit");
    await user.type(screen.getByLabelText("Title"), "x");
    await click(user, "Review changes");
    await waitFor(() => expect(onBusy).toHaveBeenLastCalledWith(true));
    unmount();
    expect(onBusy).toHaveBeenLastCalledWith(false);
    resolveProposal(proposed(EDIT_SIGNED));
    await Promise.resolve();
  });
});

describe("view busy reporting", () => {
  it("tells the view to lock while proposing and confirming, releases after each, and on close", async () => {
    const user = userEvent.setup();
    let resolveProposal!: (v: never) => void;
    let resolveAct!: (v: never) => void;
    m.proposeChange.mockImplementationOnce(() => new Promise((r) => (resolveProposal = r as never)));
    m.actOnCrm.mockImplementationOnce(() => new Promise((r) => (resolveAct = r as never)));
    const setViewBusy = vi.fn();
    const { unmount } = view(PERSON, { setViewBusy });
    await click(user, "Edit");
    await user.type(screen.getByLabelText("Title"), "x");
    await click(user, "Review changes");
    await waitFor(() => expect(setViewBusy).toHaveBeenLastCalledWith(true));
    resolveProposal(proposed(EDIT_SIGNED));
    await screen.findByText("Edit details");
    await waitFor(() => expect(setViewBusy).toHaveBeenLastCalledWith(false));
    await click(user, "Confirm");
    await waitFor(() => expect(setViewBusy).toHaveBeenLastCalledWith(true));
    resolveAct(acted("Done."));
    await screen.findByText("Done.");
    await waitFor(() => expect(setViewBusy).toHaveBeenLastCalledWith(false));
    unmount();
    expect(setViewBusy).toHaveBeenLastCalledWith(false);
  });

  it("releases when a proposal fails by network and when a 401 comes back", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockRejectedValueOnce(new Error("net")).mockResolvedValueOnce({ status: 401, body: {} } as never);
    const setViewBusy = vi.fn();
    const { onUnauthorized } = view(PERSON, { setViewBusy });
    await click(user, "Edit");
    await user.type(screen.getByLabelText("Title"), "x");
    await click(user, "Review changes");
    await screen.findByText("Could not reach the server. Check signal and try again.");
    expect(setViewBusy).toHaveBeenLastCalledWith(false);
    await click(user, "Review changes");
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
    expect(setViewBusy).toHaveBeenLastCalledWith(false);
  });
});

describe("drafts kept across the passcode screen", () => {
  it("reports the open editor's values and the note as they are typed, and null when there is nothing", async () => {
    const user = userEvent.setup();
    const onDraft = vi.fn();
    view(PERSON, { draftKey: "|p1|", onDraft });
    expect(onDraft).toHaveBeenLastCalledWith(null);
    await click(user, "Edit");
    await user.type(screen.getByLabelText("Title"), "x");
    const last = onDraft.mock.calls[onDraft.mock.calls.length - 1][0];
    expect(last).toMatchObject({ for: "|p1|", panel: "edit", values: { title: "Partnerx", name: "Jane Tan" } });
    await click(user, "Cancel");
    expect(onDraft).toHaveBeenLastCalledWith(null);
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Hi");
    expect(onDraft).toHaveBeenLastCalledWith({ for: "|p1|", panel: "note", note: "Hi", values: {} });
  });

  it("restores the editor values and the note from a draft for this contact", () => {
    view(PERSON, {
      draftKey: "|p1|",
      initialDraft: { for: "|p1|", panel: "edit", note: "", values: { name: "Jane Tan", title: "Typed title" } },
    });
    expect(screen.getByLabelText("Title")).toHaveValue("Typed title");
    cleanup();
    view(PERSON, { draftKey: "|p1|", initialDraft: { for: "|p1|", panel: "note", note: "Half a note", values: {} } });
    expect(screen.getByPlaceholderText("Type or dictate a note")).toHaveValue("Half a note");
  });

  it("ignores a draft that belongs to another contact", () => {
    view(PERSON, { draftKey: "|p1|", initialDraft: { for: "|p2|", panel: "note", note: "Not yours", values: {} } });
    expect(screen.queryByPlaceholderText("Type or dictate a note")).toBeNull();
  });
});

const RESEARCH_SIGNED = {
  proposal: {
    kind: "apply_research", estate: "traxo", person: { id: "p1", name: "Jane Tan" },
    company: { id: "o1", name: "Acme Capital" }, identity: "Matches her firm and city.",
    findings: [
      { id: "f1", target: "person", field: "linkedin", from: null, to: "https://linkedin.com/in/janetan", source: "https://linkedin.com/in/janetan" },
      { id: "f2", target: "person", field: "title", from: "Partner", to: "Founder", source: "https://acme.com/team" },
    ],
    summarySources: ["https://acme.com/team"], logMemberId: "m1", addsToPipeline: null, expires: 1,
  },
  signature: "sig-research",
};
const found = { status: 200, body: { status: "findings", signed: RESEARCH_SIGNED, summary: "She founded Acme." } } as never;

describe("Research started from the assistant", () => {
  it("runs once when autoResearch is set, reports it consumed, and not again on re-render", async () => {
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "Nothing I'd trust. No changes suggested." } } as never);
    const onAutoResearchDone = vi.fn();
    const { rerender, ...h } = view(PERSON, { autoResearch: true, onAutoResearchDone });
    await waitFor(() => expect(m.researchContact).toHaveBeenCalledTimes(1));
    expect(m.researchContact).toHaveBeenCalledWith({ estate: "traxo", personId: "p1" });
    expect(onAutoResearchDone).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Nothing I'd trust. No changes suggested.")).toBeInTheDocument();
    rerender(<ProfileActions estate={ESTATE} profile={PERSON as never} reload={h.reload} onUnauthorized={h.onUnauthorized} autoResearch onAutoResearchDone={onAutoResearchDone} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(m.researchContact).toHaveBeenCalledTimes(1);
  });

  it("does nothing without the flag", async () => {
    view(PERSON);
    await new Promise((r) => setTimeout(r, 20));
    expect(m.researchContact).not.toHaveBeenCalled();
  });
});

describe("Research", () => {
  it("is absent on a company profile", () => {
    view(COMPANY);
    expect(screen.queryByRole("button", { name: "Research" })).toBeNull();
  });

  it("shows the busy text with the company, disables the other actions, and a second press sends one request", async () => {
    const user = userEvent.setup();
    let release!: (v: never) => void;
    m.researchContact.mockReturnValue(new Promise((res) => (release = res)) as never);
    view();
    await click(user, "Research");
    expect(screen.getByText("Researching Jane Tan at Acme Capital...")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add note" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Research" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Research" }));
    expect(m.researchContact).toHaveBeenCalledTimes(1);
    expect(m.researchContact).toHaveBeenCalledWith({ estate: "traxo", personId: "p1" });
    release(found);
    expect(await screen.findByText("Research: Jane Tan")).toBeInTheDocument();
  });

  it("leaves out the company when there is none", async () => {
    const user = userEvent.setup();
    m.researchContact.mockReturnValue(new Promise(() => {}) as never);
    view({ ...PERSON, company: null });
    await click(user, "Research");
    expect(screen.getByText("Researching Jane Tan...")).toBeInTheDocument();
  });

  it("shows a none message", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValue({ status: 200, body: { status: "none", message: "Nothing I'd trust. No changes suggested." } } as never);
    view();
    await click(user, "Research");
    expect(await screen.findByText("Nothing I'd trust. No changes suggested.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Research" })).toBeEnabled();
  });

  it("a Claude problem names the problem instead of the signal", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValueOnce({ status: 503, body: { error: "claude_busy" } } as never);
    view();
    await click(user, "Research");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Research cannot run right now: Claude is busy or this account's rate limit was reached. Try again in a minute.",
    );
  });

  it("shows the failure copy, and goes to sign-in on a 401", async () => {
    const user = userEvent.setup();
    m.researchContact.mockRejectedValueOnce(new Error("net"));
    const { onUnauthorized } = view();
    await click(user, "Research");
    expect(await screen.findByText("Could not run research. Check signal and try again.")).toBeInTheDocument();
    m.researchContact.mockResolvedValueOnce({ status: 401, body: { error: "x" } } as never);
    await click(user, "Research");
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  });

  it("drops a late result when the view shows another contact, with the tree kept mounted", async () => {
    const user = userEvent.setup();
    let release!: (v: never) => void;
    m.researchContact.mockReturnValue(new Promise((res) => (release = res)) as never);
    const h = view();
    await click(user, "Research");
    h.rerender(
      <ProfileActions estate={ESTATE} profile={{ ...PERSON, personId: "p2", name: "Bo Lim" } as never} reload={h.reload} onUnauthorized={h.onUnauthorized} />,
    );
    release(found);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Research: Jane Tan")).toBeNull();
    expect(screen.queryByText("Nothing I'd trust. No changes suggested.")).toBeNull();
  });

  it("drops a late result when the estate changes, with the tree kept mounted", async () => {
    const user = userEvent.setup();
    let release!: (v: never) => void;
    m.researchContact.mockReturnValue(new Promise((res) => (release = res)) as never);
    const h = view();
    await click(user, "Research");
    h.rerender(
      <ProfileActions estate={{ ...ESTATE, key: "zeroone", label: "Zero One" }} profile={PERSON as never} reload={h.reload} onUnauthorized={h.onUnauthorized} />,
    );
    release(found);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Research: Jane Tan")).toBeNull();
  });

  it("drops a late result after the profile is left", async () => {
    const user = userEvent.setup();
    let release!: (v: never) => void;
    m.researchContact.mockReturnValue(new Promise((res) => (release = res)) as never);
    const { unmount } = view();
    await click(user, "Research");
    unmount();
    release(found);
    await Promise.resolve();
    expect(screen.queryByText("Research: Jane Tan")).toBeNull();
  });

  it("a research result that adds nothing is a headed box, brought into view", async () => {
    const user = userEvent.setup();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      m.researchContact.mockResolvedValueOnce({
        status: 200,
        body: { status: "none", message: "I found several people with this name and can't tell which is yours." },
      } as never);
      view();
      await click(user, "Research");
      const box = await screen.findByRole("status");
      expect(box).toHaveTextContent("Research finished: nothing to add");
      expect(box).toHaveTextContent("I found several people with this name and can't tell which is yours.");
      await waitFor(() => expect(scroll).toHaveBeenCalled());

      m.researchContact.mockRejectedValueOnce(new Error("net"));
      await click(user, "Research");
      const failed = await screen.findByRole("alert");
      expect(failed).toHaveTextContent("Research did not run");
      expect(failed).toHaveTextContent("Could not run research. Check signal and try again.");
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("shows a none result as a neutral status and a failure as an alert", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValueOnce({ status: 200, body: { status: "none", message: "Nothing I'd trust. No changes suggested." } } as never);
    view();
    await click(user, "Research");
    expect(await screen.findByRole("status")).toHaveTextContent("Nothing I'd trust. No changes suggested.");
    expect(screen.queryByRole("alert")).toBeNull();
    m.researchContact.mockRejectedValueOnce(new Error("net"));
    await click(user, "Research");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not run research. Check signal and try again.");
  });

  it("disables Research while a research card is open, and enables it after Discard", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValue(found);
    view();
    await click(user, "Research");
    await screen.findByText("Research: Jane Tan");
    expect(screen.getByRole("button", { name: "Research" })).toBeDisabled();
    await click(user, "Discard");
    expect(screen.getByRole("button", { name: "Research" })).toBeEnabled();
  });

  it.each([
    ["note", "Add note"],
    ["edit", "Edit"],
  ])("disables Research while the %s panel is open and keeps what was typed", async (_p, button) => {
    const user = userEvent.setup();
    view();
    await click(user, button);
    expect(screen.getByRole("button", { name: "Research" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Research" }));
    expect(m.researchContact).not.toHaveBeenCalled();
  });

  it("disables Research while a note card is open", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue(proposed(NOTE_SIGNED));
    m.actOnCrm.mockResolvedValue(failed);
    view();
    await click(user, "Add note");
    await user.type(screen.getByPlaceholderText("Type or dictate a note"), "Called her");
    await click(user, "Save note");
    await screen.findByRole("button", { name: "Confirm" });
    expect(screen.getByRole("button", { name: "Research" })).toBeDisabled();
  });

  it("drops an auto-start while a panel is open, and does not keep the request", async () => {
    const onAutoResearchDone = vi.fn();
    const h = view(PERSON, { initialDraft: { for: "k", panel: "note", note: "Typing", values: {} }, draftKey: "k" });
    h.rerender(
      <ProfileActions estate={ESTATE} profile={PERSON as never} reload={h.reload} onUnauthorized={h.onUnauthorized} draftKey="k" initialDraft={{ for: "k", panel: "note", note: "Typing", values: {} }} autoResearch onAutoResearchDone={onAutoResearchDone} />,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(onAutoResearchDone).toHaveBeenCalledTimes(1);
    expect(m.researchContact).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Typing")).toBeInTheDocument();
  });

  it("drops an auto-start when the profile has no person id, and reports the request consumed", async () => {
    const onAutoResearchDone = vi.fn();
    view({ ...PERSON, personId: null }, { autoResearch: true, onAutoResearchDone });
    await new Promise((r) => setTimeout(r, 20));
    expect(onAutoResearchDone).toHaveBeenCalledTimes(1);
    expect(m.researchContact).not.toHaveBeenCalled();
  });

  it("after a failed save, re-ticking and editing the summary sends the new values on retry", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValue(found);
    m.actOnCrm.mockRejectedValueOnce(new Error("net")).mockResolvedValueOnce(acted("Done. Research saved for Jane Tan."));
    view();
    await click(user, "Research");
    await screen.findByText("Research: Jane Tan");
    await click(user, "Save selected");
    await screen.findByText("Could not save. Check signal and try again.");
    expect(m.actOnCrm).toHaveBeenLastCalledWith(expect.objectContaining({ ticked: ["f1"], text: "She founded Acme." }));
    await user.click(screen.getAllByRole("checkbox")[1]);
    await user.click(screen.getAllByRole("checkbox")[0]);
    await user.clear(screen.getByLabelText("Summary (added to the timeline)"));
    await user.type(screen.getByLabelText("Summary (added to the timeline)"), "Second try.");
    await click(user, "Save selected");
    expect(await screen.findByText("Done. Research saved for Jane Tan.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledTimes(2);
    expect(m.actOnCrm).toHaveBeenLastCalledWith(expect.objectContaining({ ticked: ["f2"], text: "Second try." }));
  });

  it("saves the ticked ids and the edited summary, then shows the message and reloads", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValue(found);
    m.actOnCrm.mockResolvedValue(acted("Done. Research saved for Jane Tan."));
    const { reload } = view();
    await click(user, "Research");
    await screen.findByText("Research: Jane Tan");
    await user.clear(screen.getByLabelText("Summary (added to the timeline)"));
    await user.type(screen.getByLabelText("Summary (added to the timeline)"), "Edited.");
    await click(user, "Save selected");
    expect(await screen.findByText("Done. Research saved for Jane Tan.")).toBeInTheDocument();
    expect(m.actOnCrm).toHaveBeenCalledWith({
      estate: "traxo", proposal: RESEARCH_SIGNED.proposal, signature: "sig-research", ticked: ["f1"], text: "Edited.",
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("Discard closes the card and sends nothing; a 403 shows the expired message", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValue(found);
    view();
    await click(user, "Research");
    await screen.findByText("Research: Jane Tan");
    await click(user, "Discard");
    expect(screen.queryByText("Research: Jane Tan")).toBeNull();
    expect(m.actOnCrm).not.toHaveBeenCalled();
    await click(user, "Research");
    await screen.findByText("Research: Jane Tan");
    m.actOnCrm.mockResolvedValue({ status: 403, body: { error: "x" } } as never);
    await click(user, "Save selected");
    expect(await screen.findByText("This change has expired. Ask again.")).toBeInTheDocument();
  });

  it("keeps the card open with the save-failure message when saving fails", async () => {
    const user = userEvent.setup();
    m.researchContact.mockResolvedValue(found);
    m.actOnCrm.mockRejectedValue(new Error("net"));
    view();
    await click(user, "Research");
    await screen.findByText("Research: Jane Tan");
    await click(user, "Save selected");
    expect(await screen.findByText("Could not save. Check signal and try again.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save selected" })).toBeEnabled();
  });
});

describe("ProfileActions group chooser", () => {
  const GROUPED = { ...PERSON, group: "relationship", moveUp: null };
  const signed = {
    proposal: {
      kind: "set_group", estate: "traxo", memberId: "m1", memberKind: "person", memberName: "Jane Tan",
      company: "Acme Capital", about: null, fromGroup: "relationship", toGroup: "intel", customer: "c", expires: 1,
    },
    signature: "s".repeat(64),
  };

  it("chooser proposes set_group", async () => {
    const user = userEvent.setup();
    m.proposeChange.mockResolvedValue({ status: 200, body: { ok: true, signed } } as never);
    m.actOnCrm.mockResolvedValue({ status: 200, body: { status: "set", message: "Done. Jane Tan is now in intel." } } as never);
    const pick = picking("group");
    const h = view(GROUPED, pick);
    expect(["Relationship Current", "Intel", "Audience"].map((n) => screen.getByRole("button", { name: n })).length).toBe(3);
    await click(user, "Intel");
    expect(pick.stagePick.close).toHaveBeenCalled();
    expect(m.proposeChange).toHaveBeenCalledWith({ estate: "traxo", kind: "set_group", target: { memberId: "m1" }, group: "intel" });
    expect(await screen.findByText("Done. Jane Tan is now in intel.")).toBeInTheDocument();
    expect(h.reload).toHaveBeenCalled();
  });

  it("choosing the current group sends nothing", async () => {
    const user = userEvent.setup();
    const pick = picking("group");
    view({ ...GROUPED, group: "audience" }, pick);
    await click(user, "Audience Current");
    expect(pick.stagePick.close).toHaveBeenCalled();
    expect(m.proposeChange).not.toHaveBeenCalled();
  });

  it("no group controls on a v2 CRM", () => {
    view({ ...PERSON, group: null, moveUp: null }, picking("group"));
    expect(screen.queryByRole("button", { name: "Intel" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Audience" })).toBeNull();
  });
});
