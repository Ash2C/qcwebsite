// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSwipe } from "./useSwipe";

function Pad({ onLeft, onRight, onDown }: { onLeft?: () => void; onRight?: () => void; onDown?: () => void }) {
  return (
    <div data-testid="pad" {...useSwipe({ onLeft, onRight, onDown })}>
      <span data-testid="text">text</span>
      <textarea data-testid="box" />
    </div>
  );
}
const swipe = (el: Element, from: [number, number], to: [number, number]) => {
  fireEvent.touchStart(el, { touches: [{ clientX: from[0], clientY: from[1] }] });
  fireEvent.touchEnd(el, { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
};
afterEach(cleanup);

describe("useSwipe", () => {
  it("a quick sideways swipe calls the side it went to", () => {
    const onLeft = vi.fn();
    const onRight = vi.fn();
    render(<Pad onLeft={onLeft} onRight={onRight} />);
    swipe(screen.getByTestId("text"), [40, 300], [200, 310]);
    expect(onRight).toHaveBeenCalledTimes(1);
    swipe(screen.getByTestId("text"), [300, 300], [120, 290]);
    expect(onLeft).toHaveBeenCalledTimes(1);
  });

  it("leaves a tap, a short wobble and a page scroll alone", () => {
    const onRight = vi.fn();
    render(<Pad onRight={onRight} onLeft={onRight} />);
    swipe(screen.getByTestId("text"), [40, 300], [70, 300]);
    swipe(screen.getByTestId("text"), [40, 300], [130, 420]);
    swipe(screen.getByTestId("text"), [40, 300], [40, 600]);
    expect(onRight).not.toHaveBeenCalled();
  });

  it("leaves a swipe in a text box alone, and any swipe while typing", () => {
    const onRight = vi.fn();
    render(<Pad onRight={onRight} />);
    swipe(screen.getByTestId("box"), [40, 300], [240, 300]);
    expect(onRight).not.toHaveBeenCalled();
    screen.getByTestId("box").focus();
    swipe(screen.getByTestId("text"), [40, 300], [240, 300]);
    expect(onRight).not.toHaveBeenCalled();
  });

  it("a quick swipe down with the page at its top calls onDown; scrolled down the page, it is scrolling", () => {
    const onDown = vi.fn();
    const onRight = vi.fn();
    render(<Pad onDown={onDown} onRight={onRight} onLeft={onRight} />);
    const el = screen.getByTestId("text");
    swipe(el, [200, 200], [205, 320]);
    expect(onDown).toHaveBeenCalledTimes(1);
    // Too short, or more sideways than down.
    swipe(el, [200, 200], [200, 250]);
    swipe(el, [200, 200], [280, 290]);
    expect(onDown).toHaveBeenCalledTimes(1);
    Object.defineProperty(window, "scrollY", { value: 140, configurable: true });
    swipe(el, [200, 200], [205, 320]);
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
    expect(onDown).toHaveBeenCalledTimes(1);
    expect(onRight).not.toHaveBeenCalled();
  });

  it("leaves a slow drag and a two-finger touch alone", () => {
    const onRight = vi.fn();
    render(<Pad onRight={onRight} />);
    const el = screen.getByTestId("text");
    vi.useFakeTimers();
    fireEvent.touchStart(el, { touches: [{ clientX: 40, clientY: 300 }] });
    vi.advanceTimersByTime(900);
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: 240, clientY: 300 }] });
    vi.useRealTimers();
    fireEvent.touchStart(el, { touches: [{ clientX: 40, clientY: 300 }, { clientX: 80, clientY: 300 }] });
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: 240, clientY: 300 }] });
    expect(onRight).not.toHaveBeenCalled();
  });
});
