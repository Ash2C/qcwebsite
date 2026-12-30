// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "../api";
import type { Todo } from "../api";
import * as store from "./rainStore";
import { confirmRainPerson, resetRain, useRain } from "./useRain";

// Every write is mocked as well: the hook must never reach for one.
vi.mock("../api", () => ({
  rainPlan: vi.fn(), rainDirect: vi.fn(), rainWork: vi.fn(), researchContact: vi.fn(),
  rainPrepare: vi.fn(), rainDraft: vi.fn(), actOnCrm: vi.fn(), actOnCrmBatch: vi.fn(), todoAction: vi.fn(),
}));
vi.mock("./rainStore", () => ({ loadRain: vi.fn(), keepRain: vi.fn(), sweepRain: vi.fn() }));
const m = vi.mocked(api);
const kept = vi.mocked(store);

type Reply = (status: number, body: unknown) => Promise<void>;
let works: { estate: string; id: string; reply: Reply }[];
const todo = (id: string, title = `Title ${id}`) => ({ id, title, contact: null }) as Todo;
const TODOS = ["a", "b", "c", "d", "e"].map((id) => todo(id));
const OTHER = [todo("x")];
const done = (todoId: string) => ({
  sealed: { todoId, title: `Title ${todoId}`, memberId: null, personId: null, result: { kind: "points", method: "P", points: ["One"] } },
  reach: { gmail: true, email: true, whatsapp: null, linkedin: null, mailto: null },
});

type Props = { estateKey: string; personId: string; todos: Todo[] | null };
const onUnauthorized = vi.fn();
const onChanged = vi.fn();
const ME: Props = { estateKey: "traxo", personId: "me", todos: TODOS };
async function mount(props: Props = ME, strict = false) {
  const hook = renderHook((p: Props) => useRain({ ...p, onUnauthorized, onChanged }), {
    initialProps: props,
    ...(strict ? { wrapper: StrictMode } : {}),
  });
  await act(async () => {});
  return hook;
}

beforeEach(() => {
  resetRain();
  vi.resetAllMocks();
  works = [];
  m.rainWork.mockImplementation(((estate: string, body: { id: string }) =>
    new Promise((resolve) => {
      works.push({ estate, id: body.id, reply: (status, reply) => act(async () => resolve({ status, body: reply })) });
    })) as never);
  m.rainPlan.mockResolvedValue({ status: 200, body: { plans: [] } });
  kept.loadRain.mockResolvedValue(null);
  kept.keepRain.mockResolvedValue(undefined);
});

type Hook = Awaited<ReturnType<typeof mount>>;
const startAll = (hook: Hook, ids = ["a", "b", "c", "d", "e"]) =>
  act(async () => {
    hook.result.current.use(ids, "Go");
    hook.result.current.start();
  });
const phases = (hook: Hook) => Object.values(hook.result.current.state.rows).map((r) => r.phase).join(" ");

describe("useRain", () => {
  it("directs, runs three at a time and shows the results", async () => {
    const hook = await mount();
    await startAll(hook);
    expect(phases(hook)).toBe("working working working queued queued");
    await works[0].reply(200, done("a"));
    expect(phases(hook)).toBe("ready working working working queued");
    expect(works.map((w) => w.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps a member's own direction when its group is directed, and only then", async () => {
    const { result } = await mount();
    act(() => result.current.use(["a"], "Mine"));
    act(() => result.current.use(["a", "b"], "Ours", true));
    expect([result.current.state.rows.a.direction, result.current.state.rows.b.direction]).toEqual(["Mine", "Ours"]);
    act(() => result.current.use(["a", "b"], "All"));
    expect(result.current.state.rows.a.direction).toBe("All");
  });

  it("passes on every other action of the page", async () => {
    const { result } = await mount();
    const link = { kind: "link", url: "https://a.co/" } as const;
    act(() => result.current.attach(["a"], link));
    expect(result.current.state.rows.a.material).toEqual(link);
    m.rainDirect.mockResolvedValue({ status: 200, body: { matches: [{ todoId: "b", direction: "Chase" }], say: "One" } });
    await act(() => result.current.directMany("Chase b"));
    expect(result.current).toMatchObject({ say: "One", state: { rows: { b: { direction: "Chase" } } } });
    act(() => result.current.undo());
    expect(result.current.state.rows.b.direction).toBeNull();
    act(() => result.current.skip(["c"]));
    expect(result.current.state.rows.c.phase).toBe("skipped");
    await act(async () => {
      result.current.use(["a"], "Go");
      result.current.start();
    });
    await works[0].reply(502, null);
    await act(async () => result.current.retry("a"));
    const message = { ...done("a"), sealed: { ...done("a").sealed, result: { kind: "message" } } };
    await works[1].reply(200, message);
    await act(async () => result.current.change("a", "Shorter"));
    expect(m.rainWork.mock.calls[2][1]).toMatchObject({ change: "Shorter", previous: message.sealed });
    await works[2].reply(200, message);
    act(() => result.current.approving("a"));
    const handed = { via: "email", subject: "Hi", body: "Hello", link: null } as const;
    act(() => result.current.approved("a", handed));
    act(() => result.current.approvalEnded("a"));
    expect(result.current.state.rows.a).toMatchObject({ phase: "to_send", handed });
    act(() => result.current.sent("a"));
    expect(result.current.state.rows.a.phase).toBe("closed");
  });

  it("switching CRM mid-run keeps late replies with the old CRM, and coming back shows them", async () => {
    const hook = await mount();
    await startAll(hook);
    const old = hook.result.current;
    hook.rerender({ ...ME, estateKey: "zero", todos: null });
    expect(hook.result.current.state).toMatchObject({ estate: "zero", rows: {} });
    hook.rerender({ ...ME, estateKey: "zero", todos: OTHER });
    await act(async () => {});
    await works[0].reply(200, done("a"));
    expect(Object.keys(hook.result.current.state.rows)).toEqual(["x"]);
    expect(works).toHaveLength(3);
    expect(kept.keepRain.mock.calls.at(-1)?.[0]).toMatchObject({ estate: "traxo", rows: { a: { phase: "ready" } } });
    // An approval that was under way there also ends there.
    act(() => old.applied("a"));
    expect(Object.keys(hook.result.current.state.rows)).toEqual(["x"]);
    hook.rerender({ ...ME, todos: null });
    expect(phases(hook)).toBe("closed working working queued queued");
    expect(works).toHaveLength(3);
    hook.rerender(ME);
    await act(async () => {});
    expect(works.map((w) => `${w.estate} ${w.id}`)).toEqual(["traxo a", "traxo b", "traxo c", "traxo d"]);
    expect(kept.loadRain).toHaveBeenCalledTimes(2);
  });

  it("unmounting stops new requests, and mounting again goes on", async () => {
    const hook = await mount();
    await startAll(hook);
    hook.unmount();
    await works[0].reply(200, done("a"));
    expect(works).toHaveLength(3);
    const again = await mount();
    expect(phases(again)).toBe("ready working working working queued");
    expect(works).toHaveLength(4);
  });

  it("a 401 is told once and leaves the rows queued", async () => {
    const hook = await mount();
    await startAll(hook);
    for (const w of [...works]) await w.reply(401, null);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(phases(hook)).toBe("queued queued queued queued queued");
    expect(works).toHaveLength(3);
  });

  it("another person starts from nothing, and the first one's replies go nowhere", async () => {
    const hook = await mount();
    await startAll(hook);
    hook.rerender({ ...ME, personId: "you" });
    await act(async () => {});
    kept.keepRain.mockClear();
    await works[0].reply(200, done("a"));
    expect(phases(hook)).toBe("idle idle idle idle idle");
    expect(kept.keepRain).not.toHaveBeenCalled();
    hook.rerender(ME);
    await act(async () => {});
    expect(kept.loadRain.mock.calls.map((c) => c[0])).toEqual(["me", "you", "me"]);
  });

  it("a person the server confirmed sweeps what others kept, and ends the run of another person here", async () => {
    const hook = await mount();
    await startAll(hook);
    act(() => confirmRainPerson("me"));
    await works[0].reply(200, done("a"));
    expect(phases(hook)).toBe("ready working working working queued");
    act(() => confirmRainPerson("you"));
    expect(kept.sweepRain.mock.calls).toEqual([["me"], ["you"]]);
    kept.keepRain.mockClear();
    await works[1].reply(200, done("b"));
    expect(kept.keepRain).not.toHaveBeenCalled();
    expect(works).toHaveLength(4);
  });

  it("does nothing until the person and the CRM are known", async () => {
    const hook = await mount({ ...ME, personId: "" });
    expect(kept.loadRain).not.toHaveBeenCalled();
    hook.rerender(ME);
    await act(async () => {});
    expect(phases(hook)).toBe("idle idle idle idle idle");
  });

  it("asks for nothing twice under StrictMode", async () => {
    await mount(ME, true);
    expect(kept.loadRain).toHaveBeenCalledTimes(1);
    expect(m.rainPlan).toHaveBeenCalledTimes(1);
  });

  it("never writes to the CRM or saves a draft", async () => {
    const hook = await mount();
    await startAll(hook, ["a"]);
    await works[0].reply(200, done("a"));
    act(() => hook.result.current.applied("a"));
    for (const write of [m.rainPrepare, m.rainDraft, m.actOnCrm, m.actOnCrmBatch, m.todoAction]) expect(write).not.toHaveBeenCalled();
  });
});
