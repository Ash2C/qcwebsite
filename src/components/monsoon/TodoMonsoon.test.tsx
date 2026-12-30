// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Todo } from "./api";
import TodoMonsoon from "./TodoMonsoon";

const todo = (id: string, title: string): Todo => ({
  id, title, dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null,
});
const GROUPS = [{ bucket: "undated" as const, heading: "No date", todos: [todo("t1", "Call Anna"), todo("t2", "Send the deck")] }];

function show(over: Partial<React.ComponentProps<typeof TodoMonsoon>> = {}) {
  const props = { estateKey: "traxo", groups: GROUPS, onOpen: vi.fn(), onShowList: vi.fn(), ...over };
  render(<TodoMonsoon {...props} />);
  return props;
}
const dot = (name: string) => screen.getByRole("button", { name });
/** A quick swipe to the left on the page. */
function swipeLeft() {
  fireEvent.touchStart(document.body, { touches: [{ clientX: 300, clientY: 200 }] });
  fireEvent.touchEnd(document.body, { changedTouches: [{ clientX: 100, clientY: 200 }] });
}

afterEach(cleanup);

describe("TodoMonsoon: on the phone", () => {
  it("a tap names the to-do, a tap on the name opens it, and so does a page swipe", async () => {
    const user = userEvent.setup();
    const p = show();
    await user.click(dot("Call Anna"));
    expect(dot("Call Anna")).toHaveAttribute("aria-pressed", "true");
    expect(p.onOpen).not.toHaveBeenCalled();
    await user.click(dot("Open: Call Anna"));
    expect(p.onOpen).toHaveBeenCalledWith("t1");
    swipeLeft();
    expect(p.onOpen).toHaveBeenCalledTimes(2);
  });

  it("keeps the phone's classes in their order", () => {
    show();
    expect(document.querySelector("[data-swipe-area]")?.className).toBe("flex min-h-[55dvh] flex-1 flex-col");
  });
});

describe("TodoMonsoon: direct, the desktop form", () => {
  it("a click on a dot opens its to-do, with no name button", async () => {
    const user = userEvent.setup();
    const p = show({ direct: true });
    await user.click(dot("Send the deck"));
    expect(p.onOpen).toHaveBeenCalledWith("t2");
    expect(screen.queryByRole("button", { name: /^Open: / })).not.toBeInTheDocument();
  });

  it("only the open dot is pressed, and a click on it closes", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const p = show({ direct: true, openId: "t1", onClose });
    expect(dot("Call Anna")).toHaveAttribute("aria-pressed", "true");
    expect(dot("Send the deck")).toHaveAttribute("aria-pressed", "false");
    await user.click(dot("Call Anna"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(p.onOpen).not.toHaveBeenCalled();
  });

  it("listens for no page swipe and takes only the height it needs", () => {
    const p = show({ direct: true });
    swipeLeft();
    expect(p.onOpen).not.toHaveBeenCalled();
    expect(document.querySelector("[data-swipe-area]")).not.toHaveClass("min-h-[55dvh]");
  });
});
