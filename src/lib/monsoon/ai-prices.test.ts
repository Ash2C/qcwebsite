import { describe, expect, it } from "vitest";
import { callCost, type CallUsage } from "./ai-prices";

const u = (o: Partial<CallUsage> = {}): CallUsage => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0, webSearches: 0, ...o });

describe("callCost", () => {
  it("prices a normal Haiku call", () => {
    expect(callCost("claude-haiku-5-5", u({ input: 10_000, output: 2_000 }))).toBeCloseTo(0.002, 10);
  });
  it("keeps the lower price at exactly 100,000 prompt tokens", () => {
    expect(callCost("claude-haiku-5-5", u({ input: 100_000 }))).toBeCloseTo(0.01, 10);
  });
  it("uses the higher price above it, counting cached tokens", () => {
    expect(callCost("claude-haiku-5-5", u({ input: 1_000, cacheRead: 100_000, output: 1_000 }))).toBeCloseTo(0.0005 + 0.005 + 0.0025, 10);
  });
  it("prices cache writes and reads", () => {
    expect(callCost("claude-sonnet-5-6", u({ cacheWrite: 1_000_000, cacheRead: 1_000_000 }))).toBeCloseTo(2.6, 10);
  });
  it("adds web searches", () => {
    expect(callCost("claude-haiku-5-5", u({ webSearches: 6 }))).toBeCloseTo(0.06, 10);
  });
  it("has no price for an unknown model", () => {
    expect(callCost("claude-new-9", u({ input: 5 }))).toBeNull();
  });
});
