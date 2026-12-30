// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import DesktopHeader from "./DesktopHeader";

afterEach(cleanup);

const ESTATES = [
  { key: "traxo", label: "Traxo", available: true },
  { key: "zeroone", label: "Zero One", available: true },
];

const twoChoices = () => [
  { label: "New contact", disabled: false, onSelect: vi.fn() },
  { label: "New to-do", disabled: false, onSelect: vi.fn() },
];

function setup(over: Partial<React.ComponentProps<typeof DesktopHeader>> = {}) {
  const props: React.ComponentProps<typeof DesktopHeader> = {
    mode: "todo",
    onMode: vi.fn(),
    modeDisabled: () => false,
    estates: ESTATES,
    estateKey: "traxo",
    onEstate: vi.fn(),
    estateDisabled: false,
    chip: <span>Chip</span>,
    personName: "Dana Lee",
    menu: [
      { label: "Your page", onSelect: vi.fn() },
      { label: "Claude key", onSelect: vi.fn() },
    ],
    menuDisabled: false,
    add: { disabled: false, choices: twoChoices() },
    ...over,
  };
  render(
    <>
      <DesktopHeader {...props} />
      <button type="button">Elsewhere</button>
    </>,
  );
  return { props, user: userEvent.setup() };
}

const tab = (name: string) => within(screen.getByRole("group", { name: "Mode" })).getByRole("button", { name });

describe("DesktopHeader", () => {
  it("shows the two tabs and marks the current one", () => {
    setup({ mode: "todo" });
    expect(within(screen.getByRole("group", { name: "Mode" })).getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Capture" })).not.toBeInTheDocument();
    expect(tab("To do")).toHaveAttribute("aria-pressed", "true");
    expect(tab("Contacts")).toHaveAttribute("aria-pressed", "false");
  });

  it("keeps the view switch's place when there is no switch, so Add does not move", () => {
    setup({ viewSwitch: null });
    const slot = document.querySelector("[data-view-slot]") as HTMLElement;
    expect(slot).toHaveClass("h-10", "w-10", "shrink-0");
    expect(slot).toBeEmptyDOMElement();
    cleanup();
    setup({ viewSwitch: { on: true, toggle: vi.fn() } });
    expect(document.querySelector("[data-view-slot]")).toContainElement(screen.getByRole("button", { name: "Monsoon view" }));
  });

  it("names the view switch on hover", () => {
    setup({ viewSwitch: { on: true, toggle: vi.fn() } });
    expect(screen.getByRole("button", { name: "Monsoon view" })).toHaveAttribute("title", "Monsoon view");
  });

  it("no tab is pressed when mode is null", () => {
    setup({ mode: null });
    for (const name of ["To do", "Contacts"]) expect(tab(name)).toHaveAttribute("aria-pressed", "false");
  });

  it("a tab click reports the mode; a disabled tab does not", async () => {
    const { props, user } = setup({ mode: null, modeDisabled: (m) => m === "contacts" });
    await user.click(tab("To do"));
    expect(props.onMode).toHaveBeenCalledWith("todo");
    expect(tab("Contacts")).toBeDisabled();
    await user.click(tab("Contacts"));
    expect(props.onMode).toHaveBeenCalledTimes(1);
  });

  it("one CRM shows no switcher", () => {
    setup({ estates: [ESTATES[0]] });
    expect(screen.queryByRole("combobox", { name: "CRM" })).not.toBeInTheDocument();
  });

  it("several CRMs show a select named CRM with the current one chosen", () => {
    setup({ estateKey: "zeroone" });
    expect(screen.getByRole("combobox", { name: "CRM" })).toHaveValue("zeroone");
  });

  it("choosing another CRM reports its key", async () => {
    const { props, user } = setup();
    await user.selectOptions(screen.getByRole("combobox", { name: "CRM" }), "zeroone");
    expect(props.onEstate).toHaveBeenCalledWith("zeroone");
  });

  it("an unavailable CRM is a disabled option labelled (unavailable)", () => {
    setup({ estates: [ESTATES[0], { key: "zeroone", label: "Zero One", available: false }] });
    expect(screen.getByRole("option", { name: "Zero One (unavailable)" })).toBeDisabled();
  });

  it("estateDisabled disables the select", () => {
    setup({ estateDisabled: true });
    expect(screen.getByRole("combobox", { name: "CRM" })).toBeDisabled();
  });

  it("the name opens a menu of the given items; choosing one calls it and closes the menu", async () => {
    const { props, user } = setup();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dana Lee" }));
    expect(screen.getByRole("button", { name: "Dana Lee" })).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("menuitem", { name: "Claude key" }));
    expect(props.menu[1].onSelect).toHaveBeenCalledTimes(1);
    expect(props.menu[0].onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("Escape closes the menu and returns focus to the name", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Dana Lee" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dana Lee" })).toHaveFocus();
  });

  it("a click outside closes the menu", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Dana Lee" }));
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("menuDisabled disables the name button", () => {
    setup({ menuDisabled: true });
    expect(screen.getByRole("button", { name: "Dana Lee" })).toBeDisabled();
  });

  it("with no menu items the name is plain text", () => {
    setup({ menu: [] });
    expect(screen.getByText("Dana Lee")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Dana Lee" })).not.toBeInTheDocument();
  });

  it("no name, no menu", () => {
    setup({ personName: null });
    expect(screen.queryByRole("button", { name: /Your page|Dana/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("renders the chip it is given", () => {
    setup();
    expect(screen.getByText("Chip")).toBeInTheDocument();
  });

  it("draws the view switch when given, and a click toggles it", async () => {
    const toggle = vi.fn();
    const { user } = setup({ viewSwitch: { on: true, toggle } });
    const button = screen.getByRole("button", { name: "Monsoon view" });
    expect(button).toHaveAttribute("aria-pressed", "true");
    await user.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("the view switch says when the list is shown", () => {
    setup({ viewSwitch: { on: false, toggle: vi.fn() } });
    expect(screen.getByRole("button", { name: "Monsoon view" })).toHaveAttribute("aria-pressed", "false");
  });

  it("without a view switch there is no such button", () => {
    setup({ viewSwitch: null });
    expect(screen.queryByRole("button", { name: "Monsoon view" })).not.toBeInTheDocument();
  });

  const addButton = () => screen.getByRole("button", { name: "Add" });

  it("Add with two choices opens a menu; choosing one calls it and closes the menu", async () => {
    const { props, user } = setup();
    expect(addButton()).toHaveAttribute("aria-haspopup", "menu");
    expect(addButton()).toHaveAttribute("aria-expanded", "false");
    await user.click(addButton());
    expect(addButton()).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "Add" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["New contact", "New to-do"]);
    await user.click(within(menu).getByRole("menuitem", { name: "New to-do" }));
    expect(props.add.choices[1].onSelect).toHaveBeenCalledTimes(1);
    expect(props.add.choices[0].onSelect).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("Escape closes the Add menu and returns focus to the button", async () => {
    const { user } = setup();
    await user.click(addButton());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(addButton()).toHaveFocus();
  });

  it("a click outside closes the Add menu", async () => {
    const { user } = setup();
    await user.click(addButton());
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("a disabled choice cannot be chosen", async () => {
    const choices = twoChoices();
    choices[1].disabled = true;
    const { user } = setup({ add: { disabled: false, choices } });
    await user.click(addButton());
    const item = screen.getByRole("menuitem", { name: "New to-do" });
    expect(item).toBeDisabled();
    await user.click(item);
    expect(choices[1].onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("menu", { name: "Add" })).toBeInTheDocument();
  });

  it("Add with one choice runs it on click, with no menu", async () => {
    const [only] = twoChoices();
    const { user } = setup({ add: { disabled: false, choices: [only] } });
    expect(addButton()).not.toHaveAttribute("aria-haspopup");
    expect(addButton()).not.toHaveAttribute("aria-expanded");
    await user.click(addButton());
    expect(only.onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("add.disabled disables the button", async () => {
    const [only] = twoChoices();
    const { user } = setup({ add: { disabled: true, choices: [only] } });
    expect(addButton()).toBeDisabled();
    await user.click(addButton());
    expect(only.onSelect).not.toHaveBeenCalled();
  });

  it("an open Add menu closes when Add is disabled, and stays closed when Add is back", async () => {
    const { props, user } = setup();
    const again = (disabled: boolean) => (
      <>
        <DesktopHeader {...props} add={{ ...props.add, disabled }} />
        <button type="button">Elsewhere</button>
      </>
    );
    cleanup();
    const { rerender } = render(again(false));
    await user.click(addButton());
    expect(screen.getByRole("menu", { name: "Add" })).toBeInTheDocument();
    rerender(again(true));
    rerender(again(false));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(addButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("a single disabled choice disables the button", () => {
    const [only] = twoChoices();
    only.disabled = true;
    setup({ add: { disabled: false, choices: [only] } });
    expect(addButton()).toBeDisabled();
  });

  it("shows the done count, with its title, directly after Add", () => {
    setup({ doneWeek: 3 });
    const count = screen.getByTitle("3 done in the last 7 days");
    expect(count).toHaveTextContent("✓3");
    expect(count).toHaveAttribute("data-done-week");
    expect(screen.getByRole("button", { name: "Add" }).parentElement!.nextElementSibling).toBe(count);
  });

  it("shows no done count when it is 0 or left out", () => {
    setup({ doneWeek: 0 });
    expect(document.querySelector("[data-done-week]")).toBeNull();
    cleanup();
    setup();
    expect(document.querySelector("[data-done-week]")).toBeNull();
  });

  it("with no choices there is no Add button", () => {
    setup({ add: { disabled: false, choices: [] } });
    expect(screen.queryByRole("button", { name: "Add" })).not.toBeInTheDocument();
  });
});
