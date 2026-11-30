// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShownContact } from "@/lib/monsoon/ask/show";
import AskList from "./AskList";

afterEach(cleanup);

const YEAR = new Date().getFullYear();
const JANE: ShownContact = {
  ref: { memberId: "m1", name: "Jane Tan", company: "Acme Capital", kind: "person", personId: "p1" },
  stage: "meeting_held",
  lastActionAt: `${YEAR}-09-10T12:00:00.000Z`,
  reason: "Asked for the Q3 deck; never followed up",
};
const NORTHWIND: ShownContact = {
  ref: { memberId: "m2", name: "Northwind Partners", company: null, kind: "company", orgId: "o2" },
  stage: "lead",
  lastActionAt: null,
  reason: null,
};

function setup(over: Partial<React.ComponentProps<typeof AskList>> = {}) {
  const props = {
    title: "Quiet investors",
    contacts: [JANE, NORTHWIND],
    onOpen: vi.fn(),
    onAddTodo: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  render(<AskList {...props} />);
  return { props, user: userEvent.setup() };
}
const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

describe("AskList", () => {
  it("shows the title with the count, and each contact with stage, last touch and reason", () => {
    setup();
    expect(screen.getByRole("status")).toHaveTextContent("From Ask: Quiet investors · 2");
    const jane = within(row("Jane Tan"));
    expect(jane.getByText("Meeting held")).toBeInTheDocument();
    expect(jane.getByText(/Acme Capital · last touch 10 Sept?/)).toBeInTheDocument();
    expect(jane.getByText("Asked for the Q3 deck; never followed up")).toBeInTheDocument();
    const co = within(row("Northwind Partners"));
    expect(co.getByText("Lead")).toBeInTheDocument();
    expect(co.getByText("Company · no touch yet")).toBeInTheDocument();
  });

  it("Open reports the person when the ref has one, else the company, else the member", async () => {
    const { props, user } = setup({ contacts: [JANE, NORTHWIND, { ...NORTHWIND, ref: { memberId: "m3", name: "Solo Member", company: null, kind: "person" } }] });
    await user.click(within(row("Jane Tan")).getByRole("button", { name: "Open Jane Tan" }));
    expect(props.onOpen).toHaveBeenLastCalledWith({ personId: "p1" });
    await user.click(within(row("Northwind Partners")).getByRole("button", { name: "Open Northwind Partners" }));
    expect(props.onOpen).toHaveBeenLastCalledWith({ orgId: "o2" });
    await user.click(within(row("Solo Member")).getByRole("button", { name: "Open Solo Member" }));
    expect(props.onOpen).toHaveBeenLastCalledWith({ memberId: "m3" });
  });

  it("Add to-do reports the contact; without the handler there is no button", async () => {
    const { props, user } = setup();
    await user.click(within(row("Jane Tan")).getByRole("button", { name: "Add a to-do for Jane Tan" }));
    expect(props.onAddTodo).toHaveBeenCalledWith(JANE);
    cleanup();
    setup({ onAddTodo: undefined });
    expect(screen.queryByRole("button", { name: /Add a to-do/ })).not.toBeInTheDocument();
  });

  it("the close button reports", async () => {
    const { props, user } = setup();
    await user.click(screen.getByRole("button", { name: "Back to all contacts" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("disabled disables the row buttons", () => {
    setup({ disabled: true });
    expect(within(row("Jane Tan")).getByRole("button", { name: "Open Jane Tan" })).toBeDisabled();
    expect(within(row("Jane Tan")).getByRole("button", { name: "Add a to-do for Jane Tan" })).toBeDisabled();
  });

  it("a reason is rendered as text, never as markup", () => {
    setup({ contacts: [{ ...JANE, reason: "<b>x</b>" }] });
    expect(screen.getByText("<b>x</b>")).toBeInTheDocument();
    expect(document.querySelector("li b")).toBeNull();
  });
});
