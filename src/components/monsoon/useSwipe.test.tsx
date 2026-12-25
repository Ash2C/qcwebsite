// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSwipe } from "./useSwipe";

function Pad({ onLeft, onRight, onHoldRight }: { onLeft?: () => void; onRight?: () => void; onHoldRight?: () => void }) {
  return (
    <div data-testid="pad" {...useSwipe({ onLeft, onRight, onHoldRight })}>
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

  it("a finger that rests and then drags right is a hold-drag, not a swipe; a quick one is still a swipe", () => {
    const onRight = vi.fn();
    const onLeft = vi.fn();
    const onHoldRight = vi.fn();
    render(<Pad onRight={onRight} onLeft={onLeft} onHoldRight={onHoldRight} />);
    const el = screen.getByTestId("text");
    vi.useFakeTimers();
    const drag = (rest: number, to: number) => {
      fireEvent.touchStart(el, { touches: [{ clientX: 150, clientY: 300 }] });
      vi.advanceTimersByTime(rest);
      fireEvent.touchMove(el, { touches: [{ clientX: 150 + Math.sign(to - 150) * 30, clientY: 302 }] });
      vi.advanceTimersByTime(600);
      fireEvent.touchEnd(el, { changedTouches: [{ clientX: to, clientY: 305 }] });
    };
    drag(400, 330);
    expect(onHoldRight).toHaveBeenCalledTimes(1);
    expect(onRight).not.toHaveBeenCalled();
    // Resting and then dragging left is nothing.
    drag(400, 10);
    expect(onLeft).not.toHaveBeenCalled();
    expect(onHoldRight).toHaveBeenCalledTimes(1);
    // A quick one.
    fireEvent.touchStart(el, { touches: [{ clientX: 150, clientY: 300 }] });
    vi.advanceTimersByTime(40);
    fireEvent.touchMove(el, { touches: [{ clientX: 190, clientY: 301 }] });
    vi.advanceTimersByTime(120);
    fireEvent.touchEnd(el, { changedTouches: [{ clientX: 330, clientY: 303 }] });
    vi.useRealTimers();
    expect(onRight).toHaveBeenCalledTimes(1);
    expect(onHoldRight).toHaveBeenCalledTimes(1);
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
