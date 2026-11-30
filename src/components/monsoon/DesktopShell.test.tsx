// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DesktopShell from "./DesktopShell";

vi.mock("./UpdateBanner", () => ({ default: () => null }));

afterEach(cleanup);

describe("DesktopShell", () => {
  it("renders header, children in the left pane and ask in an aside named Ask Monsoon", () => {
    render(
      <DesktopShell header={<header>Top bar</header>} ask={<p>Chat here</p>}>
        <p>Panel</p>
      </DesktopShell>,
    );
    expect(screen.getByText("Top bar")).toBeInTheDocument();
    expect(within(screen.getByTestId("desktop-left")).getByText("Panel")).toBeInTheDocument();
    expect(within(screen.getByRole("complementary", { name: "Ask Monsoon" })).getByText("Chat here")).toBeInTheDocument();
  });

  it("with ask null there is no aside", () => {
    render(
      <DesktopShell header={<header>Top bar</header>} ask={null}>
        <p>Panel</p>
      </DesktopShell>,
    );
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.getByText("Panel")).toBeInTheDocument();
  });

  it("the left pane is the containing block for fixed children", () => {
    render(
      <DesktopShell header={null} ask={null}>
        <p>Panel</p>
      </DesktopShell>,
    );
    const left = screen.getByTestId("desktop-left");
    expect(left).toHaveClass("transform-gpu");
    expect(left.children).toHaveLength(1);
    const scroller = left.children[0];
    expect(scroller).toHaveClass("overflow-y-auto");
    expect(scroller.className).not.toMatch(/\b(relative|absolute|fixed|sticky|transform\S*)\b/);
  });
});
