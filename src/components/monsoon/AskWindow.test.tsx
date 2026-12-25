// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AskWindow from "./AskWindow";

afterEach(cleanup);

type Props = Partial<React.ComponentProps<typeof AskWindow>>;
function setup(props: Props = {}) {
  const onCollapsed = vi.fn();
  const onClose = vi.fn();
  const utils = render(
    <AskWindow
      busy={false}
      collapsed={false}
      onCollapsed={onCollapsed}
      onClose={onClose}
      looking={null}
      hasConversation={false}
      sound={null}
      {...props}
    >
      <p>inside</p>
    </AskWindow>,
  );
  return { onCollapsed, onClose, ...utils };
}

describe("AskWindow", () => {
  it("is a non-modal dialog named Ask holding its children", () => {
    setup();
    const dialog = screen.getByRole("dialog", { name: "Ask" });
    expect(dialog).not.toHaveAttribute("aria-modal");
    expect(document.querySelector("[aria-modal]")).toBeNull();
    expect(dialog).toContainElement(screen.getByText("inside"));
    expect(screen.queryByTestId("ask-backdrop")).toBeNull();
  });

  it("leaves the page behind alone: no inert, no scroll lock", () => {
    document.body.style.overflow = "auto";
    const { unmount } = render(
      <div>
        <main data-testid="page" />
        <AskWindow busy={false} collapsed={false} onCollapsed={() => {}} onClose={() => {}} looking={null} hasConversation={false} sound={null}>
          <p>inside</p>
        </AskWindow>
      </div>,
    );
    expect(screen.getByTestId("page")).not.toHaveAttribute("inert");
    expect(document.body.style.overflow).toBe("auto");
    unmount();
    expect(document.body.style.overflow).toBe("auto");
    document.body.style.overflow = "";
  });

  it("shows the looking line when expanded, and none when null", () => {
    const { unmount } = setup({ looking: "Looking at Anna Lee · Northwind" });
    expect(screen.getByText("Looking at Anna Lee · Northwind")).toBeInTheDocument();
    unmount();
    setup({ looking: null });
    expect(screen.queryByText(/Looking at/)).toBeNull();
  });

  it("the header toggles collapse and reports aria-expanded", () => {
    const { onCollapsed } = setup();
    const header = screen.getByRole("button", { expanded: true });
    fireEvent.click(header);
    expect(onCollapsed).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Minimise Ask and keep reading" }));
    expect(onCollapsed).toHaveBeenCalledTimes(2);
  });

  it("collapsed keeps children mounted but hidden, and their state survives collapse and expand", () => {
    const Wrap = ({ collapsed }: { collapsed: boolean }) => (
      <AskWindow busy={false} collapsed={collapsed} onCollapsed={() => {}} onClose={() => {}} looking={null} hasConversation sound={null}>
        <input aria-label="draft" />
      </AskWindow>
    );
    const { rerender } = render(<Wrap collapsed={false} />);
    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "typed text" } });
    rerender(<Wrap collapsed />);
    const input = screen.getByLabelText("draft", { selector: "input" });
    expect(input).toBeInTheDocument();
    expect(input).not.toBeVisible();
    rerender(<Wrap collapsed={false} />);
    expect(screen.getByLabelText("draft")).toBeVisible();
    expect(screen.getByLabelText("draft")).toHaveValue("typed text");
  });

  it("collapsed shows only the header and offers to return or to ask", () => {
    const { onCollapsed, unmount } = setup({ collapsed: true, hasConversation: true, looking: "Looking at Anna Lee" });
    expect(screen.getByText("inside")).not.toBeVisible();
    expect(screen.getByText("Tap to return to your conversation")).toBeInTheDocument();
    expect(screen.queryByText(/Looking at/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(onCollapsed).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "Expand Ask" }));
    expect(onCollapsed).toHaveBeenCalledTimes(2);
    unmount();
    setup({ collapsed: true, hasConversation: false });
    expect(screen.getByText("Tap to ask a question")).toBeInTheDocument();
  });

  it("Close is disabled while busy and calls onClose when idle", () => {
    const first = setup({ busy: true });
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    first.unmount();
    const { onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe("a swipe down", () => {
    const swipe = (el: Element, from: [number, number], to: [number, number]) => {
      fireEvent.touchStart(el, { touches: [{ clientX: from[0], clientY: from[1] }] });
      fireEvent.touchEnd(el, { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
    };

    it("on the window closes it, from the header or the conversation", () => {
      const { onClose } = setup();
      swipe(screen.getByText("Ask"), [200, 300], [205, 420]);
      expect(onClose).toHaveBeenCalledTimes(1);
      swipe(screen.getByText("inside"), [200, 300], [195, 430]);
      expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("leaves a tap, a sideways swipe and a swipe up alone", () => {
      const { onClose } = setup();
      swipe(screen.getByText("inside"), [200, 300], [200, 320]);
      swipe(screen.getByText("inside"), [100, 300], [300, 340]);
      swipe(screen.getByText("inside"), [200, 400], [200, 250]);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("leaves the conversation to scroll when it is not at its top, and a drag in a text box alone", () => {
      const onClose = vi.fn();
      render(
        <AskWindow busy={false} collapsed={false} onCollapsed={() => {}} onClose={onClose} looking={null} hasConversation sound={null}>
          <p>long answer</p>
          <textarea aria-label="q" />
        </AskWindow>,
      );
      const scroller = screen.getByText("long answer").parentElement as HTMLElement;
      scroller.scrollTop = 120;
      swipe(screen.getByText("long answer"), [200, 300], [200, 430]);
      expect(onClose).not.toHaveBeenCalled();
      // The header still closes it, wherever the conversation is scrolled to.
      swipe(screen.getByText("Ask"), [200, 300], [200, 430]);
      expect(onClose).toHaveBeenCalledTimes(1);
      scroller.scrollTop = 0;
      swipe(screen.getByLabelText("q"), [200, 300], [200, 430]);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("while busy minimises instead, and does nothing to a minimised window", () => {
      const busy = setup({ busy: true });
      swipe(screen.getByText("inside"), [200, 300], [200, 430]);
      expect(busy.onClose).not.toHaveBeenCalled();
      expect(busy.onCollapsed).toHaveBeenCalledWith(true);
      busy.unmount();
      const min = setup({ collapsed: true });
      swipe(screen.getByText("Ask"), [200, 300], [200, 430]);
      expect(min.onClose).not.toHaveBeenCalled();
      expect(min.onCollapsed).not.toHaveBeenCalled();
    });
  });

  it("Escape closes when idle, not when busy, not during IME composition", () => {
    const busy = setup({ busy: true });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(busy.onClose).not.toHaveBeenCalled();
    busy.unmount();
    const idle = setup();
    fireEvent.keyDown(document, { key: "Escape", isComposing: true });
    fireEvent.keyDown(document, { key: "a" });
    expect(idle.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(idle.onClose).toHaveBeenCalledTimes(1);
  });

  it("Escape in a field on the page leaves Ask and the focus alone; in the window or on nothing it closes", () => {
    const onClose = vi.fn();
    render(
      <div>
        <input aria-label="page field" />
        <AskWindow busy={false} collapsed={false} onCollapsed={() => {}} onClose={onClose} looking={null} hasConversation={false} sound={null}>
          <input aria-label="question" />
        </AskWindow>
      </div>,
    );
    const field = screen.getByLabelText("page field");
    field.focus();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(field).toHaveFocus();
    const question = screen.getByLabelText("question");
    question.focus();
    fireEvent.keyDown(question, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    question.blur();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("Escape is left to a modal sheet on the page", () => {
    const onClose = vi.fn();
    render(
      <div>
        <div role="dialog" aria-modal="true" aria-label="Sheet" />
        <AskWindow busy={false} collapsed={false} onCollapsed={() => {}} onClose={onClose} looking={null} hasConversation={false} sound={null}>
          <p>inside</p>
        </AskWindow>
      </div>,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  describe("focus on minimise", () => {
    const Wrap = ({ collapsed }: { collapsed: boolean }) => (
      <div>
        <button type="button">page button</button>
        <AskWindow busy={false} collapsed={collapsed} onCollapsed={() => {}} onClose={() => {}} looking={null} hasConversation sound={null}>
          <input aria-label="question" />
        </AskWindow>
      </div>
    );

    it("focus left in the hidden conversation moves to the bar", async () => {
      const { rerender } = render(<Wrap collapsed={false} />);
      screen.getByLabelText("question").focus();
      rerender(<Wrap collapsed />);
      await waitFor(() => expect(screen.getByRole("button", { expanded: false })).toHaveFocus());
    });

    it("focus the page took itself is left where it is", async () => {
      const { rerender } = render(<Wrap collapsed={false} />);
      screen.getByLabelText("question").focus();
      rerender(<Wrap collapsed />);
      // The page moves focus to its own control before the window checks.
      screen.getByRole("button", { name: "page button" }).focus();
      await new Promise((r) => setTimeout(r, 10));
      expect(screen.getByRole("button", { name: "page button" })).toHaveFocus();
    });
  });

  it("sound null renders no sound button; otherwise it reflects on and toggles", () => {
    const none = setup({ sound: null });
    expect(screen.queryByRole("button", { name: /spoken answers/ })).toBeNull();
    none.unmount();
    const onToggle = vi.fn();
    const on = setup({ sound: { on: true, onToggle } });
    const btn = screen.getByRole("button", { name: "Turn spoken answers off" });
    expect(btn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(btn);
    expect(onToggle).toHaveBeenCalledTimes(1);
    on.unmount();
    setup({ sound: { on: false, onToggle } });
    expect(screen.getByRole("button", { name: "Turn spoken answers on" })).toHaveAttribute("aria-pressed", "false");
  });
});
