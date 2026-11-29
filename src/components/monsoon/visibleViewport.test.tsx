// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { driftOf, useVisibleViewport } from "./visibleViewport";

class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
  scale = 1;
  set(height: number, offsetTop = 0) {
    this.height = height;
    this.offsetTop = offsetTop;
    this.dispatchEvent(new Event("resize"));
  }
}

function Probe() {
  const { keyboard } = useVisibleViewport();
  return (
    <>
      <textarea aria-label="What" />
      <p>{keyboard ? "keyboard" : "no keyboard"}</p>
    </>
  );
}

const shift = () => document.documentElement.style.getPropertyValue("--vv-shift");

let vv: FakeViewport;
beforeEach(() => {
  vv = new FakeViewport();
  vi.stubGlobal("visualViewport", vv);
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 800 });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    cb(0);
    return 0;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("driftOf", () => {
  it("is 0 when the visible area is the layout viewport", () => {
    expect(driftOf({ offsetTop: 0, height: 800 }, 800)).toBe(0);
  });
  it("is how far the visible bottom has moved below the pinned bottom", () => {
    expect(driftOf({ offsetTop: 240, height: 800 }, 800)).toBe(240);
  });
  it("ignores rounding and pinch zoom", () => {
    expect(driftOf({ offsetTop: 1, height: 800 }, 800)).toBe(0);
    expect(driftOf({ offsetTop: 240, height: 400, scale: 2 }, 800)).toBe(0);
  });
});

describe("useVisibleViewport", () => {
  it("publishes the drift as --vv-shift so the bars follow the visible bottom", () => {
    render(<Probe />);
    expect(shift()).toBe("0px");
    act(() => vv.set(800, 300));
    expect(shift()).toBe("300px");
    act(() => vv.set(800, 0));
    expect(shift()).toBe("0px");
  });

  it("reports the keyboard only while a field is focused and the visible area has shrunk, and holds the shift at 0", () => {
    render(<Probe />);
    const field = screen.getByLabelText("What");
    const reveal = vi.fn();
    field.scrollIntoView = reveal;
    act(() => vv.set(460));
    expect(screen.getByText("no keyboard")).toBeTruthy();
    act(() => field.focus());
    expect(screen.getByText("keyboard")).toBeTruthy();
    expect(shift()).toBe("0px");
    expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
    act(() => {
      field.blur();
      vv.set(800);
    });
    expect(screen.getByText("no keyboard")).toBeTruthy();
  });

  it("clears --vv-shift when unmounted", () => {
    const { unmount } = render(<Probe />);
    unmount();
    expect(shift()).toBe("");
  });
});
