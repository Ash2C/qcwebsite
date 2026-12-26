// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import type { Todo } from "./api";
import { useTodoActions, type TodoActionHandlers } from "./useTodoActions";

vi.mock("./api", () => ({ todoAction: vi.fn() }));
const m = vi.mocked(api);

const T: Todo = { id: "t1", title: "Send deck", dueDate: null, firstDueDate: null, movedCount: 0, status: "open", outcome: null, closedAt: null, owner: null, mine: true, due: "undated", contact: null };
const written = (t: Todo, status: "ok" | "already" = "ok") => ({ status: 200, body: { status, todo: t } }) as never;

function handlers(): TodoActionHandlers {
  return {
    estateKey: "traxo",
    onUnauthorized: vi.fn(),
    current: () => true,
    problem: vi.fn(),
    reload: vi.fn(),
    ticking: vi.fn(),
    ticked: vi.fn(),
    tickFailed: vi.fn(),
    reopened: vi.fn(),
  };
}

beforeEach(() => vi.resetAllMocks());

describe("useTodoActions tick", () => {
  it("a plain tick sends no outcome and says so", async () => {
    const h = handlers();
    const saved = { ...T, status: "done" as const };
    m.todoAction.mockResolvedValue(written(saved));
    const { result } = renderHook(() => useTodoActions(h));
    await act(() => result.current.tick(T));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "complete", id: "t1" });
    expect(h.ticked).toHaveBeenCalledWith(saved, T, "traxo", false);
  });

  it("a tick with an outcome sends it in the same write", async () => {
    const h = handlers();
    const saved = { ...T, status: "done" as const, outcome: "Emailed Anna: Q1 deck" };
    m.todoAction.mockResolvedValue(written(saved));
    const { result } = renderHook(() => useTodoActions(h));
    await act(() => result.current.tick(T, "Emailed Anna: Q1 deck"));
    expect(m.todoAction).toHaveBeenCalledWith("traxo", { action: "complete", id: "t1", outcome: "Emailed Anna: Q1 deck" });
    expect(h.ticked).toHaveBeenCalledWith(saved, T, "traxo", true);
  });

  it("an already-done to-do is ticked, but its outcome was not written", async () => {
    const h = handlers();
    const saved = { ...T, status: "done" as const };
    m.todoAction.mockResolvedValue(written(saved, "already"));
    const { result } = renderHook(() => useTodoActions(h));
    await act(() => result.current.tick(T, "Emailed Anna: Q1 deck"));
    expect(h.ticked).toHaveBeenCalledWith(saved, T, "traxo", false);
    expect(h.tickFailed).not.toHaveBeenCalled();
    // The user is told: what they sent is not on the record.
    expect(h.problem).toHaveBeenLastCalledWith("This to-do was already done, so what you sent was not recorded.");
  });

  it("a plain tick on an already-done to-do says nothing", async () => {
    const h = handlers();
    m.todoAction.mockResolvedValue(written({ ...T, status: "done" as const }, "already"));
    const { result } = renderHook(() => useTodoActions(h));
    await act(() => result.current.tick(T));
    expect(vi.mocked(h.problem).mock.calls).toEqual([[null]]);
  });
});
