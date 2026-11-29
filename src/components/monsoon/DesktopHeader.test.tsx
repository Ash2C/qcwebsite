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

function setup(over: Partial<React.ComponentProps<typeof DesktopHeader>> = {}) {
  const props: React.ComponentProps<typeof DesktopHeader> = {
    mode: "capture",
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
  it("shows the three tabs and marks the current one", () => {
    setup({ mode: "todo" });
    expect(tab("To do")).toHaveAttribute("aria-pressed", "true");
    expect(tab("Capture")).toHaveAttribute("aria-pressed", "false");
    expect(tab("Contacts")).toHaveAttribute("aria-pressed", "false");
  });

  it("no tab is pressed when mode is null", () => {
    setup({ mode: null });
    for (const name of ["Capture", "To do", "Contacts"]) expect(tab(name)).toHaveAttribute("aria-pressed", "false");
  });

  it("a tab click reports the mode; a disabled tab does not", async () => {
    const { props, user } = setup({ modeDisabled: (m) => m === "contacts" });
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
});
