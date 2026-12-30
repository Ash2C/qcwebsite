// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AlphaSignup from "./AlphaSignup";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Monsoon alpha sign-up page (paused)", () => {
  it("shows the logo, the line, and the sign-in link", () => {
    render(<AlphaSignup />);
    expect(screen.getByRole("img", { name: "Monsoon" })).toHaveAttribute("src", "/monsoon/brand/monsoon-logo-marigold-on-dark.svg");
    expect(screen.getByRole("heading", { name: "Make it rain." })).toBeInTheDocument();
    expect(screen.getByText("Private alpha")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/monsoon");
  });

  it("says nothing under the line: the dots are left to explain themselves", () => {
    render(<AlphaSignup />);
    expect(screen.queryByText(/every contact is a drop/i)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Make it rain." }).nextElementSibling?.tagName).not.toBe("P");
  });

  it("beside the line is the app on a phone, open on the Monsoon view of Contacts, as a picture", () => {
    render(<AlphaSignup />);
    const phone = screen.getByRole("img", { name: /^The Monsoon app on a phone/ });
    expect(screen.getByRole("heading", { name: "Make it rain." }).nextElementSibling).toBe(phone);
    for (const stage of ["New", "Researched", "Contacted", "In conversation", "Meeting", "Won"]) expect(phone).toHaveTextContent(stage);
    for (const tab of ["To do", "Contacts", "Ask", "Add", "Search"]) expect(phone).toHaveTextContent(tab);
    // A picture: nothing in it can be pressed or followed.
    expect(phone.querySelector("button, a, input")).toBeNull();
  });

  it("while paused the form says Opening soon and cannot send anything", async () => {
    render(<AlphaSignup />);
    const button = screen.getByRole("button", { name: "Opening soon" });
    expect(button).toBeDisabled();
    expect(screen.getByLabelText("Email")).toBeDisabled();
    await userEvent.click(button);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("without Sign in with Google the page is as it was: the paused form, no Google button, no extra line", () => {
    render(<AlphaSignup google={false} signups={true} />);
    expect(screen.getByRole("button", { name: "Opening soon" })).toBeDisabled();
    expect(screen.getByLabelText("Email")).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Sign in with Google" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Google/)).not.toBeInTheDocument();
    // Sign in, and the two at the foot that Google asks an app's home page to carry.
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/monsoon", "/privacy", "/terms"]);
  });
});

describe("Monsoon home page with Sign in with Google", () => {
  it("replaces the paused form with the button and one line", () => {
    render(<AlphaSignup google signups />);
    const link = screen.getByRole("link", { name: "Sign in with Google" });
    expect(link).toHaveAttribute("href", "/api/monsoon/google/start");
    expect(link).not.toHaveAttribute("target");
    expect(link.className).toContain("google");
    expect(screen.getByText("Sign in with Google to request access.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    // The rest of the page stays.
    expect(screen.getByRole("heading", { name: "Make it rain." })).toBeInTheDocument();
    expect(screen.getByText("Private alpha")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/monsoon");
    expect(document.querySelector("img[src*='google' i]")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says nothing about requesting access while new sign-ups cannot be taken", () => {
    render(<AlphaSignup google signups={false} />);
    expect(screen.getByRole("link", { name: "Sign in with Google" })).toHaveAttribute("href", "/api/monsoon/google/start");
    expect(screen.queryByText("Sign in with Google to request access.")).not.toBeInTheDocument();
    expect(screen.queryByText(/request access/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
  });
});

describe("the page is the pipeline, in the dots of the Monsoon view", () => {
  it("draws six stages that narrow, a dot for every contact counted", () => {
    render(<AlphaSignup />);
    const stages = [...document.querySelectorAll<HTMLElement>("[data-stage]")];
    expect(stages.map((s) => s.dataset.stage)).toEqual(["New", "Researched", "Contacted", "In conversation", "Meeting", "Won"]);
    const counts = stages.map((s) => s.querySelectorAll("[data-dot]").length);
    expect(counts).toEqual([60, 40, 26, 14, 7, 3]);
    stages.forEach((s, i) => expect(s).toHaveTextContent(String(counts[i])));
  });

  it("where the rain lands every dot is marigold; higher up most are not", () => {
    render(<AlphaSignup />);
    const high = (stage: string) => document.querySelectorAll(`[data-stage="${stage}"] [data-high]`).length;
    expect(high("Won")).toBe(3);
    expect(high("New")).toBe(6);
  });

  it("keeps the dots from a screen reader and draws no canvas", () => {
    render(<AlphaSignup />);
    expect(document.querySelector("canvas")).toBeNull();
    expect(document.querySelector("[data-rain]")).toHaveAttribute("aria-hidden", "true");
    for (const dot of document.querySelectorAll("[data-dot]")) expect(dot.closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("without an observer every stage has landed, so no dot stays hidden", () => {
    render(<AlphaSignup />);
    for (const stage of document.querySelectorAll("[data-stage]")) expect(stage.className).toContain("landed");
  });

  it("a stage lands when it comes on screen, and not before", () => {
    let seen: (entries: Partial<IntersectionObserverEntry>[]) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: typeof seen) {
          seen = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    render(<AlphaSignup />);
    const stages = [...document.querySelectorAll<HTMLElement>("[data-stage]")];
    expect(stages.some((s) => s.className.includes("landed"))).toBe(false);
    act(() => seen([{ isIntersecting: true, target: stages[0] }, { isIntersecting: false, target: stages[1] }]));
    expect(stages[0].className).toContain("landed");
    expect(stages[1].className).not.toContain("landed");
  });

  it("dots keep falling from each stage to the next, fewer each time, and none below the last", () => {
    render(<AlphaSignup />);
    const stages = [...document.querySelectorAll<HTMLElement>("[data-stage]")];
    const falling = stages.map((s) => s.parentElement?.querySelector("[data-falling]")?.children.length ?? 0);
    expect(falling).toEqual([9, 7, 5, 3, 2, 0]);
    for (const lane of document.querySelectorAll("[data-falling]")) expect(lane).toHaveAttribute("aria-hidden", "true");
  });

  it("a dot is a made-up person, company or to-do, and shows its name when it is pointed at", async () => {
    render(<AlphaSignup />);
    const dots = [...document.querySelectorAll<HTMLElement>("[data-dot]")];
    expect(new Set(dots.map((d) => d.dataset.kind))).toEqual(new Set(["person", "company", "todo"]));
    expect(document.querySelector("[data-name]")).toBeNull();
    const todo = dots.find((d) => d.dataset.kind === "todo")!;
    await userEvent.hover(todo);
    expect(document.querySelectorAll("[data-name]")).toHaveLength(1);
    expect(todo.querySelector("[data-name]")?.textContent).toMatch(/^To do · \S/);
    const person = dots.find((d) => d.dataset.kind === "person")!;
    await userEvent.hover(person);
    expect(document.querySelectorAll("[data-name]")).toHaveLength(1);
    expect(person.querySelector("[data-name]")?.textContent).toMatch(/^\S+ \S+ · \S/);
    await userEvent.unhover(person);
    expect(document.querySelector("[data-name]")).toBeNull();
  });

  it("on a touch screen a tap shows the name and a second tap puts it away", async () => {
    render(<AlphaSignup />);
    const dot = document.querySelector<HTMLElement>("[data-dot]")!;
    await userEvent.pointer({ keys: "[TouchA]", target: dot });
    expect(dot.querySelector("[data-name]")).not.toBeNull();
    await userEvent.pointer({ keys: "[TouchA]", target: dot });
    expect(document.querySelector("[data-name]")).toBeNull();
  });

  it("left alone, a name comes up by itself here and there for a moment, one to a stage", () => {
    vi.useFakeTimers();
    try {
      render(<AlphaSignup />);
      expect(document.querySelector("[data-name]")).toBeNull();
      act(() => void vi.advanceTimersByTime(1500));
      expect(document.querySelectorAll("[data-name]")).toHaveLength(1);
      const first = document.querySelector("[data-name]")!;
      act(() => void vi.advanceTimersByTime(1400));
      const names = [...document.querySelectorAll("[data-name]")];
      expect(names).toHaveLength(2);
      expect(new Set(names.map((n) => n.closest("[data-stage]"))).size).toBe(2);
      // The first goes again after its moment, before the next one comes.
      act(() => void vi.advanceTimersByTime(1000));
      expect(first.isConnected).toBe(false);
      expect(document.querySelectorAll("[data-name]")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pointing at a dot puts the names that came by themselves away: only the one pointed at shows", () => {
    vi.useFakeTimers();
    try {
      render(<AlphaSignup />);
      act(() => void vi.advanceTimersByTime(3000));
      expect(document.querySelectorAll("[data-name]").length).toBeGreaterThan(0);
      const dot = document.querySelector<HTMLElement>("[data-dot]")!;
      fireEvent.pointerDown(dot, { pointerType: "touch" });
      expect(document.querySelectorAll("[data-name]")).toHaveLength(1);
      expect(dot.querySelector("[data-name]")).not.toBeNull();
      act(() => void vi.advanceTimersByTime(5000));
      expect(document.querySelectorAll("[data-name]")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
