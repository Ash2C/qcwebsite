// What Claude calls cost, for the usage log only: an estimate at list price, never a bill.
// US dollars per million tokens, read 2026-12-29 from
// https://platform.claude.com/docs/en/about-claude/pricing. Cache writes are the 5-minute price.

export type CallUsage = { input: number; cacheWrite: number; cacheRead: number; output: number; webSearches: number };

type Price = { input: number; cacheWrite: number; cacheRead: number; output: number };

const WEB_SEARCH_USD = 10 / 1_000;

/** `long` applies to the whole call when its prompt is over `longAbove` tokens, cached ones included. */
const PRICES: Record<string, { base: Price; longAbove?: number; long?: Price }> = {
  "claude-haiku-5-5": {
    base: { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
    longAbove: 100_000,
    long: { input: 0.5, cacheWrite: 0.625, cacheRead: 0.05, output: 2.5 },
  },
  "claude-sonnet-5-6": { base: { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 } },
  "claude-opus-5-6": { base: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 } },
};

/** Estimated US dollars for ONE call; null when the model has no price on file. */
export function callCost(model: string, u: CallUsage): number | null {
  const entry = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (!entry) return null;
  const prompt = u.input + u.cacheWrite + u.cacheRead;
  const p = entry.long && entry.longAbove !== undefined && prompt > entry.longAbove ? entry.long : entry.base;
  const tokens = u.input * p.input + u.cacheWrite * p.cacheWrite + u.cacheRead * p.cacheRead + u.output * p.output;
  return tokens / 1_000_000 + u.webSearches * WEB_SEARCH_USD;
}
