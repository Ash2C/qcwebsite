import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { aiRecorder, type AiUsageRow } from "./ai-usage";

const HAIKU = "claude-haiku-5-5";
type Create = (params: unknown, options?: unknown) => Promise<unknown>;

const client = (create: Create) => ({ messages: { create } }) as unknown as Anthropic;
const call = (c: Anthropic, params: Record<string, unknown> = {}, options?: unknown) =>
  (c.messages.create as unknown as Create)({ model: HAIKU, ...params }, options);

function setup() {
  const tasks: (() => Promise<void>)[] = [];
  const write = vi.fn<(rows: AiUsageRow[]) => Promise<void>>(async () => undefined);
  const schedule = vi.fn((task: () => Promise<void>) => void tasks.push(task));
  const recorder = aiRecorder(write, schedule);
  const flush = async () => {
    for (const t of tasks) await t();
  };
  return { recorder, write, schedule, flush };
}

describe("aiRecorder", () => {
  afterEach(() => vi.restoreAllMocks());

  it("several calls become one row", async () => {
    const { recorder, write, schedule, flush } = setup();
    const usage = {
      input_tokens: 100,
      output_tokens: 10,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 7,
      server_tool_use: { web_search_requests: 2 },
    };
    const c = recorder.wrap(client(async () => ({ usage })), "ask", "own");
    await call(c);
    await call(c);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
    await flush();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toEqual([
      {
        action: "ask",
        model: HAIKU,
        keySource: "own",
        calls: 2,
        failedCalls: 0,
        input: 200,
        output: 20,
        cacheWrite: 10,
        cacheRead: 14,
        webSearches: 4,
        costUsd: expect.closeTo(0.0400314, 7),
      },
    ]);
  });

  it("the reply and arguments pass through unchanged", async () => {
    const { recorder } = setup();
    const reply = { usage: { input_tokens: 1, output_tokens: 1 } };
    const create = vi.fn<Create>(async () => reply);
    const c = recorder.wrap(client(create), "read", "own");
    const params = { model: HAIKU, max_tokens: 5 };
    const options = { timeout: 9 };
    expect(await (c.messages.create as unknown as Create)(params, options)).toBe(reply);
    expect(create.mock.calls[0][0]).toBe(params);
    expect(create.mock.calls[0][1]).toBe(options);
  });

  it("a failed call is counted and its error rethrown", async () => {
    const { recorder, write, flush } = setup();
    const boom = new Error("boom");
    const c = recorder.wrap(client(async () => Promise.reject(boom)), "tidy", "trial");
    await expect(call(c)).rejects.toBe(boom);
    await flush();
    expect(write.mock.calls[0][0]).toMatchObject([{ action: "tidy", keySource: "trial", calls: 1, failedCalls: 1, costUsd: 0 }]);
  });

  it("two actions share one write", async () => {
    const { recorder, write, flush } = setup();
    const ok: Create = async () => ({ usage: { input_tokens: 1, output_tokens: 1 } });
    await call(recorder.wrap(client(ok), "todo_help", "own"));
    await call(recorder.wrap(client(ok), "todo_help", "own"));
    await call(recorder.wrap(client(ok), "ask", "own"));
    await flush();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0].map((r) => [r.action, r.calls])).toEqual([
      ["todo_help", 2],
      ["ask", 1],
    ]);
  });

  it("missing usage counts as zero", async () => {
    const { recorder, write, flush } = setup();
    const replies = [{}, { usage: { input_tokens: 3, output_tokens: 4, cache_creation_input_tokens: null, cache_read_input_tokens: null, server_tool_use: null } }];
    const c = recorder.wrap(client(async () => replies.shift()), "read", "own");
    await call(c);
    await call(c);
    await flush();
    expect(write.mock.calls[0][0]).toMatchObject([{ calls: 2, failedCalls: 0, input: 3, output: 4, cacheWrite: 0, cacheRead: 0, webSearches: 0 }]);
  });

  it("cost is worked out per call", async () => {
    const { recorder, write, flush } = setup();
    const c = recorder.wrap(client(async () => ({ usage: { input_tokens: 60_000, output_tokens: 0 } })), "ask", "own");
    await call(c);
    await call(c);
    await flush();
    expect(write.mock.calls[0][0][0].costUsd).toBeCloseTo(0.012, 10);
  });

  it("an unpriced model has no cost", async () => {
    const { recorder, write, flush } = setup();
    const c = recorder.wrap(client(async () => ({ usage: { input_tokens: 1, output_tokens: 1 } })), "ask", "own");
    await call(c, { model: "claude-new-9" });
    await call(c, { model: "claude-new-9" });
    await flush();
    expect(write.mock.calls[0][0]).toMatchObject([{ model: "claude-new-9", calls: 2, costUsd: null }]);
  });

  it("a scheduler that throws does not lose the reply", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const recorder = aiRecorder(async () => undefined, () => {
      throw new Error("secret text");
    });
    const reply = { usage: { input_tokens: 1, output_tokens: 1 } };
    expect(await call(recorder.wrap(client(async () => reply), "ask", "own"))).toBe(reply);
    expect(log.mock.calls).toEqual([["monsoon: recordAiUsage failed (Error)"]]);
  });

  it("a failed write is swallowed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { recorder, write, flush } = setup();
    write.mockRejectedValue(new TypeError("secret text"));
    await call(recorder.wrap(client(async () => ({})), "ask", "own"));
    await expect(flush()).resolves.toBeUndefined();
    expect(log.mock.calls).toEqual([["monsoon: recordAiUsage failed (TypeError)"]]);
  });

  it("nothing from the prompt or reply reaches the row", async () => {
    const { recorder, write, flush } = setup();
    const c = recorder.wrap(client(async () => ({ content: [{ type: "text", text: "REPLY-Y" }], usage: { input_tokens: 1, output_tokens: 1 } })), "ask", "own");
    await call(c, { messages: [{ role: "user", content: "PROMPT-X" }] });
    await flush();
    expect(JSON.stringify(write.mock.calls)).not.toMatch(/PROMPT-X|REPLY-Y/);
  });

  it("no calls, no write", () => {
    const { recorder, schedule } = setup();
    recorder.wrap(client(async () => ({})), "ask", "own");
    expect(schedule).not.toHaveBeenCalled();
  });
});
