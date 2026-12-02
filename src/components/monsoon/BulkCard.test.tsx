// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import BulkCard, { bulkFromGroup, isSaved, type AskBulk } from "./BulkCard";

afterEach(cleanup);

const stage = (memberId: string, memberName: string, over: Record<string, unknown> = {}) =>
  ({
    proposal: { kind: "move_stage", customer: "c", estate: "traxo", memberId, memberKind: "person", memberName, company: "Acme Capital", about: null, fromStage: "lead", toStage: "meeting_held", expires: 1, ...over },
    signature: `sig-${memberId}`,
  }) as never;

function bulk(over: Partial<AskBulk> = {}): AskBulk {
  return { ...bulkFromGroup("b1", { title: "Move 2 contacts to Meeting held", proposals: [stage("m1", "Jane Tan"), stage("m2", "Ravi Patel", { company: null })] }), ...over };
}
function setup(b: AskBulk, blocked = false) {
  const props = { onToggle: vi.fn(), onConfirm: vi.fn(), onCancel: vi.fn() };
  render(<BulkCard bulk={b} blocked={blocked} {...props} />);
  return { props, user: userEvent.setup() };
}
const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

describe("bulkFromGroup", () => {
  it("starts open with every contact ticked", () => {
    const b = bulk();
    expect(b).toMatchObject({ id: "b1", title: "Move 2 contacts to Meeting held", state: "open" });
    expect(b.items.map((i) => i.checked)).toEqual([true, true]);
  });
});

describe("BulkCard", () => {
  it("lists every contact, ticked, with what changes", () => {
    setup(bulk());
    expect(screen.getByText("Move 2 contacts to Meeting held")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Jane Tan" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Ravi Patel" })).toBeChecked();
    expect(within(row("Jane Tan")).getByText("Acme Capital")).toBeInTheDocument();
    expect(within(row("Jane Tan")).getByText("Lead → Meeting held")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm 2" })).toBeEnabled();
  });

  it("describes priority, type and to-do changes", () => {
    const pr = { proposal: { kind: "set_priority", memberId: "m1", memberName: "Jane Tan", company: null, about: null, fromPriority: null, toPriority: "high" }, signature: "s" } as never;
    const role = { proposal: { kind: "set_role", memberId: "m2", memberName: "Ravi Patel", company: null, about: null, fromRole: "lp_prospect", toRole: "introducer" }, signature: "s" } as never;
    const todo = { proposal: { kind: "add_todo", memberId: "m3", memberName: "Acme Capital", company: null, about: "Mia Chen", aboutPersonId: "p3", title: "Send deck", dueDate: null }, signature: "s" } as never;
    setup(bulkFromGroup("b", { title: "Mixed", proposals: [pr, role, todo] }));
    expect(within(row("Jane Tan")).getByText("No priority → High")).toBeInTheDocument();
    expect(within(row("Ravi Patel")).getByText("Lp prospect → Introducer")).toBeInTheDocument();
    // A person filed under their company is named by the person, with the company beside.
    expect(screen.getByRole("checkbox", { name: "Mia Chen" })).toBeInTheDocument();
    expect(within(row("Mia Chen")).getByText("Acme Capital")).toBeInTheDocument();
    expect(within(row("Mia Chen")).getByText("No date")).toBeInTheDocument();
  });

  it("unticking reports the row, and the button counts what is ticked", async () => {
    const b = bulk();
    b.items[1].checked = false;
    const { props, user } = setup(b);
    expect(screen.getByRole("button", { name: "Confirm 1" })).toBeEnabled();
    await user.click(screen.getByRole("checkbox", { name: "Ravi Patel" }));
    expect(props.onToggle).toHaveBeenCalledWith(1);
    await user.click(screen.getByRole("button", { name: "Confirm 1" }));
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("with nothing ticked, or while blocked, Confirm is disabled", () => {
    const none = bulk();
    none.items.forEach((i) => (i.checked = false));
    setup(none);
    expect(screen.getByRole("button", { name: "Confirm 0" })).toBeDisabled();
    cleanup();
    setup(bulk(), true);
    expect(screen.getByRole("button", { name: "Confirm 2" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("while saving, nothing can be changed", () => {
    setup(bulk({ state: "working" }));
    expect(screen.getByRole("button", { name: "Saving..." })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Jane Tan" })).toBeDisabled();
  });

  it("when done, each row shows what happened and the card says how many were saved", () => {
    const b = bulk({ state: "done" });
    b.items[0].result = { status: "moved", message: "Done. Jane Tan moved to Meeting held." };
    b.items[1].result = { status: "changed", message: "Ravi Patel is now in Won; nothing changed." };
    setup(b);
    expect(within(row("Jane Tan")).getByText("Done. Jane Tan moved to Meeting held.")).toBeInTheDocument();
    expect(within(row("Ravi Patel")).getByText("Ravi Patel is now in Won; nothing changed.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 saved");
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Confirm/ })).not.toBeInTheDocument();
  });

  it("a row left unticked is shown as left out when done", () => {
    const b = bulk({ state: "done" });
    b.items[0].result = { status: "moved", message: "Done. Jane Tan moved to Meeting held." };
    b.items[1].checked = false;
    setup(b);
    expect(within(row("Ravi Patel")).getByText("Left out.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1 of 1 saved");
  });

  it("shows a failure message, and Cancelled", () => {
    setup(bulk({ state: "open", message: "Could not save. Check signal and try again." }));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not save. Check signal and try again.");
    expect(screen.getByRole("button", { name: "Confirm 2" })).toBeEnabled();
    cleanup();
    setup(bulk({ state: "failed", message: "This change has expired. Ask again." }));
    expect(screen.getByRole("alert")).toHaveTextContent("This change has expired. Ask again.");
    expect(screen.queryByRole("button", { name: /Confirm/ })).not.toBeInTheDocument();
    cleanup();
    setup(bulk({ state: "cancelled" }));
    expect(screen.getByText("Cancelled.")).toBeInTheDocument();
  });
});

describe("BulkCard group moves", () => {
  it("set_group bulk shows each contact and the group change", () => {
    const g = (id: string, name: string) =>
      ({ proposal: { kind: "set_group", memberId: id, memberName: name, company: "Acme Capital", about: null, fromGroup: "intel", toGroup: "relationship" }, signature: "s" }) as never;
    setup(bulkFromGroup("b", { title: "Move 2 to relationship", proposals: [g("m1", "Jane Tan"), g("m2", "Ravi Patel")] }));
    expect(screen.getByText("Move 2 to relationship")).toBeInTheDocument();
    expect(within(row("Jane Tan")).getByText("intel → relationship")).toBeInTheDocument();
    expect(within(row("Jane Tan")).getByText("Acme Capital")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm 2" })).toBeEnabled();
  });
});

describe("isSaved", () => {
  it("counts the statuses that mean a change was written", () => {
    expect(["moved", "set", "added"].every(isSaved)).toBe(true);
    expect(["already", "changed", "missing", "refused", "failed", "invalid"].some(isSaved)).toBe(false);
  });
});
