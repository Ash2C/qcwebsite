// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import AskPane, { ASK_INPUT_ID } from "./AskPane";

afterEach(cleanup);

function setup(looking: string | null = null) {
  return render(
    <>
      <input aria-label="Name" defaultValue="Jane" />
      <AskPane looking={looking}>
        <textarea id={ASK_INPUT_ID} aria-label="Your question" />
      </AskPane>
    </>,
  );
}

describe("AskPane", () => {
  it("shows the title and the looking line", () => {
    setup("Looking at Jane Tan · Acme");
    expect(screen.getByRole("heading", { name: "Ask Monsoon" })).toBeInTheDocument();
    expect(screen.getByText("Looking at Jane Tan · Acme")).toBeInTheDocument();
  });

  it("no looking line when null", () => {
    setup(null);
    expect(screen.queryByText(/Looking at/)).not.toBeInTheDocument();
  });

  it("Ctrl+K focuses the question box", () => {
    setup();
    const name = screen.getByLabelText("Name") as HTMLInputElement;
    name.focus();
    const notPrevented = fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(screen.getByLabelText("Your question")).toHaveFocus();
    expect(name.value).toBe("Jane");
    expect(notPrevented).toBe(false);
  });

  it("Cmd+K works too", () => {
    setup();
    fireEvent.keyDown(document, { key: "K", metaKey: true });
    expect(screen.getByLabelText("Your question")).toHaveFocus();
  });

  it("plain k does nothing", () => {
    setup();
    screen.getByLabelText("Name").focus();
    expect(fireEvent.keyDown(document, { key: "k" })).toBe(true);
    expect(screen.getByLabelText("Name")).toHaveFocus();
  });

  it("stops listening when unmounted", () => {
    const { unmount } = setup();
    unmount();
    const box = document.createElement("textarea");
    box.id = ASK_INPUT_ID;
    document.body.appendChild(box);
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(box).not.toHaveFocus();
    box.remove();
  });
});
