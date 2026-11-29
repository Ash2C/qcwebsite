// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWide, WIDE_QUERY } from "./useWide";
import { fakeMatchMedia } from "./testing/matchMedia";

function Probe() {
  return <p>{useWide() ? "wide" : "narrow"}</p>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useWide", () => {
  it("is false when matchMedia is missing", () => {
    vi.stubGlobal("matchMedia", undefined);
    render(<Probe />);
    expect(screen.getByText("narrow")).toBeTruthy();
  });

  it("is true when the query matches", () => {
    const mq = fakeMatchMedia(true);
    render(<Probe />);
    expect(screen.getByText("wide")).toBeTruthy();
    expect(mq.query()).toBe("(min-width: 1024px)");
    expect(WIDE_QUERY).toBe("(min-width: 1024px)");
  });

  it("follows a change", () => {
    const mq = fakeMatchMedia(false);
    render(<Probe />);
    expect(screen.getByText("narrow")).toBeTruthy();
    act(() => mq.set(true));
    expect(screen.getByText("wide")).toBeTruthy();
    act(() => mq.set(false));
    expect(screen.getByText("narrow")).toBeTruthy();
  });

  it("removes its listener on unmount", () => {
    const mq = fakeMatchMedia(false);
    const { unmount } = render(<Probe />);
    expect(mq.listeners()).toBe(1);
    unmount();
    expect(mq.listeners()).toBe(0);
  });
});
