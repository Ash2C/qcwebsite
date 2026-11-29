// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVisibleViewport } from "./visibleViewport";

class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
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

describe("useVisibleViewport", () => {
  it("keeps --vv-top and --vv-height on the visible area", () => {
    render(<Probe />);
    expect(document.documentElement.style.getPropertyValue("--vv-height")).toBe("800px");
    act(() => vv.set(460, 40));
    expect(document.documentElement.style.getPropertyValue("--vv-height")).toBe("460px");
    expect(document.documentElement.style.getPropertyValue("--vv-top")).toBe("40px");
  });

  it("reports the keyboard only while a field is focused and the visible area has shrunk", () => {
    render(<Probe />);
    const field = screen.getByLabelText("What");
    const reveal = vi.fn();
    field.scrollIntoView = reveal;
    act(() => vv.set(460));
    expect(screen.getByText("no keyboard")).toBeTruthy();
    act(() => field.focus());
    expect(screen.getByText("keyboard")).toBeTruthy();
    // The field being typed in is brought back into view.
    expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
    act(() => {
      field.blur();
      vv.set(800);
    });
    expect(screen.getByText("no keyboard")).toBeTruthy();
  });

  it("clears its properties when unmounted", () => {
    const { unmount } = render(<Probe />);
    unmount();
    expect(document.documentElement.style.getPropertyValue("--vv-height")).toBe("");
  });
});
