// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MonsoonView, { forgetBoards } from "./MonsoonView";
import * as api from "./api";

vi.mock("./api", () => ({ loadBoard: vi.fn() }));
const m = vi.mocked(api);

const ESTATE = { key: "zeroone", label: "Zero One" } as never;
const dot = (id: string, name: string, more: object = {}) => ({ memberId: `m-${id}`, personId: `p-${id}`, name, company: null, high: false, fresh: false, ...more });
const many = (n: number) => Array.from({ length: n }, (_, i) => dot(`u${i}`, `U ${i}`));
const BOARD = [
  { key: "uncontacted", label: "Uncontacted", count: 212, added: 6, movedIn: 0, dots: many(150) },
  { key: "contacted", label: "Contacted", count: 0, added: 0, movedIn: 0, dots: [] },
  { key: "engaged", label: "Engaged", count: 2, added: 0, movedIn: 0, dots: [dot("a", "Abe High", { high: true, company: "Harbour Capital" }), dot("c", "Cara Low")] },
  { key: "client", label: "Client", count: 1, added: 1, movedIn: 3, dots: [{ memberId: "m-z", personId: null, name: "Zulu Holdings", company: null, high: false, fresh: false }] },
];
const ok = (board: unknown = BOARD, asOf = "2026-12-25T10:00:00.000Z") => ({ status: 200, body: { board, asOf, groupFilter: null } }) as never;

function view(props: Partial<React.ComponentProps<typeof MonsoonView>> = {}) {
  const handlers = { onOpen: vi.fn(), onShowStage: vi.fn(), onUnauthorized: vi.fn() };
  const result = render(<MonsoonView estate={ESTATE} group="default" {...handlers} {...props} />);
  return { ...handlers, ...result };
}
const stage = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name},`) });

function memoryStorage() {
  const kept = new Map<string, string>();
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, String(v)),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("localStorage", memoryStorage());
  forgetBoards();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MonsoonView", () => {
  it("draws every stage top to bottom with its count; small stages are open, large and empty ones are one line", async () => {
    m.loadBoard.mockResolvedValue(ok());
    view();
    expect(await screen.findByRole("button", { name: "Uncontacted, 212 contacts" })).toHaveAttribute("aria-expanded", "false");
    expect(m.loadBoard).toHaveBeenCalledWith("zeroone", "default", undefined, undefined);
    const names = screen.getAllByRole("button", { expanded: false }).concat(screen.getAllByRole("button", { expanded: true }));
    expect(names).toHaveLength(4);
    expect(stage("Contacted")).toHaveAttribute("aria-expanded", "false");
    expect(stage("Engaged")).toHaveAttribute("aria-expanded", "true");
    expect(stage("Client")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Abe High" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "U 0" })).toBeNull();
  });

  it("a tap on a dot names the contact; Open opens them (a person by id, a company by its pipeline entry)", async () => {
    const user = userEvent.setup();
    m.loadBoard.mockResolvedValue(ok());
    const { onOpen } = view();
    await user.click(await screen.findByRole("button", { name: "Abe High" }));
    expect(screen.getByText("Abe High · Harbour Capital")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open Abe High" }));
    expect(onOpen).toHaveBeenCalledWith({ personId: "p-a" }, [{ personId: "p-a" }, { personId: "p-c" }]);
    await user.click(screen.getByRole("button", { name: "Zulu Holdings" }));
    await user.click(screen.getByRole("button", { name: "Open Zulu Holdings" }));
    expect(onOpen).toHaveBeenLastCalledWith({ memberId: "m-z" }, [{ memberId: "m-z" }]);
  });

  it("a stage opens and closes on a tap, and the choice is kept for next time", async () => {
    const user = userEvent.setup();
    m.loadBoard.mockResolvedValue(ok());
    const first = view();
    await user.click(await screen.findByRole("button", { name: "Engaged, 2 contacts" }));
    expect(screen.queryByRole("button", { name: "Abe High" })).toBeNull();
    await user.click(stage("Uncontacted"));
    expect(screen.getByRole("button", { name: "U 0" })).toBeInTheDocument();
    first.unmount();
    view();
    expect(await screen.findByRole("button", { name: "U 0" })).toBeInTheDocument();
    expect(stage("Engaged")).toHaveAttribute("aria-expanded", "false");
  });

  it("an open stage with more contacts than dots offers the rest as the list for that stage", async () => {
    const user = userEvent.setup();
    m.loadBoard.mockResolvedValue(ok());
    const { onShowStage } = view();
    await user.click(await screen.findByRole("button", { name: "Uncontacted, 212 contacts" }));
    await user.click(screen.getByRole("button", { name: "+ 62 more" }));
    expect(onShowStage).toHaveBeenCalledWith("uncontacted");
  });

  it("marks high-priority dots", async () => {
    m.loadBoard.mockResolvedValue(ok());
    view();
    const high = await screen.findByRole("button", { name: "Abe High" });
    expect(high.querySelector("[data-high]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cara Low" }).querySelector("[data-high]")).toBeNull();
  });

  it("a contact that changed stage since the last look drops into its new stage", async () => {
    m.loadBoard.mockResolvedValue(ok());
    const first = view();
    await screen.findByRole("button", { name: "Cara Low" });
    first.unmount();
    const moved = BOARD.map((s) =>
      s.key === "engaged" ? { ...s, count: 1, dots: [s.dots[0]] } : s.key === "client" ? { ...s, count: 2, dots: [...s.dots, dot("c", "Cara Low")] } : s,
    );
    m.loadBoard.mockResolvedValue(ok(moved));
    view();
    // The last picture shows first, with her where she was; the fresh one moves her.
    await waitFor(() => expect(within(stage("Client").parentElement as HTMLElement).queryByRole("button", { name: "Cara Low" })).not.toBeNull());
    const cara = screen.getByRole("button", { name: "Cara Low" });
    expect(cara).toHaveAttribute("data-dropped");
    expect(screen.getByRole("button", { name: "Abe High" })).not.toHaveAttribute("data-dropped");
  });

  it("a swipe to the left opens the picked contact; off any stage with no dot picked it does nothing", async () => {
    const user = userEvent.setup();
    m.loadBoard.mockResolvedValue(ok());
    const { onOpen } = view();
    const board = await screen.findByRole("region", { name: "Monsoon view" });
    const swipeLeft = () => {
      fireEvent.touchStart(board, { touches: [{ clientX: 300, clientY: 200 }] });
      fireEvent.touchEnd(board, { changedTouches: [{ clientX: 100, clientY: 205 }] });
    };
    swipeLeft();
    expect(onOpen).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cara Low" }));
    swipeLeft();
    expect(onOpen).toHaveBeenCalledWith({ personId: "p-c" }, [{ personId: "p-a" }, { personId: "p-c" }]);
  });

  it("with no dot picked, a swipe to the left on a stage opens that stage's first contact, open or closed", async () => {
    m.loadBoard.mockResolvedValue(ok());
    const { onOpen } = view();
    const swipeOn = (el: Element) => {
      fireEvent.touchStart(el, { touches: [{ clientX: 300, clientY: 200 }] });
      fireEvent.touchEnd(el, { changedTouches: [{ clientX: 100, clientY: 205 }] });
    };
    swipeOn(await screen.findByRole("button", { name: "Cara Low" }));
    expect(onOpen).toHaveBeenLastCalledWith({ personId: "p-a" }, [{ personId: "p-a" }, { personId: "p-c" }]);
    swipeOn(stage("Uncontacted"));
    expect(onOpen).toHaveBeenLastCalledWith({ personId: "p-u0" }, expect.arrayContaining([{ personId: "p-u149" }]));
    onOpen.mockClear();
    swipeOn(stage("Contacted"));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("asks for one role's contacts when a prospect type is chosen, and slides in when come back to", async () => {
    m.loadBoard.mockResolvedValue(ok());
    view({ role: "lp_prospect", slideIn: true });
    const board = await screen.findByRole("region", { name: "Monsoon view" });
    expect(m.loadBoard).toHaveBeenCalledWith("zeroone", "default", "lp_prospect", undefined);
    expect(board.className).toContain("animate-ms-in-left");
  });

  it("shows the week beside a stage as two small numbers, added and moved in, and nothing where both are zero", async () => {
    m.loadBoard.mockResolvedValue(ok());
    view();
    const week = (name: string) => (await_stage(name).querySelector("[data-week]") as HTMLElement | null)?.textContent ?? null;
    const await_stage = (name: string) => stage(name);
    await screen.findByRole("button", { name: "Abe High" });
    expect(week("Uncontacted")).toBe("+6");
    expect(week("Client")).toBe("+1↓3");
    expect(week("Engaged")).toBeNull();
  });

  it("asks what is new since the last visit, and a contact added or moved since then rains in", async () => {
    const rained = BOARD.map((s) => (s.key === "engaged" ? { ...s, dots: [s.dots[0], { ...s.dots[1], fresh: true }] } : s));
    m.loadBoard.mockResolvedValue(ok(rained, "2026-12-25T11:00:00.000Z"));
    const first = view();
    expect(await screen.findByRole("button", { name: "Cara Low" })).toHaveAttribute("data-dropped");
    expect(screen.getByRole("button", { name: "Abe High" })).not.toHaveAttribute("data-dropped");
    expect(m.loadBoard).toHaveBeenLastCalledWith("zeroone", "default", undefined, undefined);
    first.unmount();
    m.loadBoard.mockResolvedValue(ok());
    view();
    await screen.findByRole("button", { name: "Cara Low" });
    expect(m.loadBoard).toHaveBeenLastCalledWith("zeroone", "default", undefined, "2026-12-25T11:00:00.000Z");
    expect(screen.getByRole("button", { name: "Cara Low" })).not.toHaveAttribute("data-dropped");
  });

  it("come back to, it shows the last picture at once while the fresh one is read, and keeps it if that read fails", async () => {
    m.loadBoard.mockResolvedValue(ok());
    const first = view();
    await screen.findByRole("button", { name: "Abe High" });
    first.unmount();
    let land: (v: never) => void = () => {};
    m.loadBoard.mockReturnValue(new Promise((r) => (land = r as never)) as never);
    const second = view();
    expect(screen.getByRole("button", { name: "Abe High" })).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).toBeNull();
    const fresh = BOARD.map((s) => (s.key === "engaged" ? { ...s, count: 3, dots: [...s.dots, dot("n", "New Nell")] } : s));
    land(ok(fresh));
    expect(await screen.findByRole("button", { name: "New Nell" })).toBeInTheDocument();
    second.unmount();
    m.loadBoard.mockResolvedValue({ status: 502, body: { error: "x" } } as never);
    view();
    await waitFor(() => expect(m.loadBoard).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("button", { name: "New Nell" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a picture is not kept past a sign-out, a refusal or the pipeline being gone", async () => {
    for (const status of [401, 403, 404]) {
      forgetBoards();
      m.loadBoard.mockResolvedValue(ok());
      const first = view();
      await screen.findByRole("button", { name: "Abe High" });
      first.unmount();
      m.loadBoard.mockResolvedValue({ status, body: { error: "x" } } as never);
      const second = view();
      await waitFor(() => expect(screen.queryByRole("button", { name: "Abe High" })).toBeNull());
      if (status === 401) expect(second.onUnauthorized).toHaveBeenCalled();
      else expect(await screen.findByRole("alert")).toBeInTheDocument();
      second.unmount();
      // The next look starts from nothing.
      m.loadBoard.mockReturnValue(new Promise(() => {}) as never);
      const third = view();
      expect(screen.queryByRole("button", { name: "Abe High" })).toBeNull();
      expect(screen.getByText("Loading…")).toBeInTheDocument();
      third.unmount();
    }
  });

  it("says so when the board cannot be read, and Retry reads it again", async () => {
    const user = userEvent.setup();
    m.loadBoard.mockResolvedValueOnce({ status: 502, body: { error: "x" } } as never).mockResolvedValue(ok());
    view();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach the server");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Abe High" })).toBeInTheDocument();
  });

  it("signs out on 401, and reads again for another group", async () => {
    m.loadBoard.mockResolvedValue({ status: 401, body: { error: "x" } } as never);
    const { onUnauthorized, rerender } = view();
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalled());
    m.loadBoard.mockResolvedValue(ok());
    rerender(<MonsoonView estate={ESTATE} group="all" onOpen={vi.fn()} onShowStage={vi.fn()} onUnauthorized={vi.fn()} />);
    await waitFor(() => expect(m.loadBoard).toHaveBeenLastCalledWith("zeroone", "all", undefined, undefined));
  });
});
