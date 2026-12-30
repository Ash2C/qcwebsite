// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isInSight, useOffScreen } from "./inSight";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const at = (el: Element, top: number, bottom: number) => {
  el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
};

describe("isInSight", () => {
  it.each([[0, true], [100, true], [-1, false], [window.innerHeight, false], [window.innerHeight + 9, false]])("a place at %s px: %s", (top, seen) => {
    const el = document.createElement("div");
    at(el, top, top);
    expect(isInSight(el)).toBe(seen);
  });
  it("counts what a scrolling pane cuts off, as on desktop", () => {
    const pane = document.createElement("div");
    pane.style.overflowY = "auto";
    const el = pane.appendChild(document.createElement("div"));
    document.body.append(pane);
    at(pane, 60, 700);
    at(el, 40, 40);
    expect(isInSight(el)).toBe(false);
    at(el, 60, 60);
    expect(isInSight(el)).toBe(true);
    pane.remove();
  });
  it.each([[58, false], [59, true], [400, true], [window.innerHeight - 131, true], [window.innerHeight - 130, false]])(
    "leaves out what the phone's top and the bottom bar cover: %s px",
    (top, seen) => {
      const el = document.createElement("div");
      vi.stubGlobal("getComputedStyle", (of: Element) => (of === el ? { scrollMarginTop: "75px", scrollMarginBottom: "130px" } : { overflowY: "visible" }));
      at(el, top, top);
      expect(isInSight(el)).toBe(seen);
    },
  );
  it("is false for nothing", () => expect(isInSight(null)).toBe(false));
});

describe("useOffScreen", () => {
  function Probe({ on }: { on: boolean }) {
    const ref = useRef<HTMLDivElement>(null);
    return <div ref={ref}>{String(useOffScreen(ref, on))}</div>;
  }
  it("follows the element while asked to", () => {
    let tell!: (seen: boolean) => void;
    const stop = vi.fn();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
        tell = (isIntersecting) => cb([{ isIntersecting }]);
      }
      observe() {}
      disconnect = stop;
    });
    const view = render(<Probe on />);
    expect(screen.getByText("false")).toBeTruthy();
    act(() => tell(false));
    expect(screen.getByText("true")).toBeTruthy();
    act(() => tell(true));
    expect(screen.getByText("false")).toBeTruthy();
    act(() => tell(false));
    view.rerender(<Probe on={false} />);
    expect(screen.getByText("false")).toBeTruthy();
    expect(stop).toHaveBeenCalled();
  });
  it("is false where the browser cannot tell", () => {
    render(<Probe on />);
    expect(screen.getByText("false")).toBeTruthy();
  });
});
