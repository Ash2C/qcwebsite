// Where a request's time went: how long each step took and how many times it ran. A route wrapped in
// timedRoute collects the steps reported below it (through AsyncLocalStorage, so nothing is passed
// down), answers with a Server-Timing header and writes one log line. Durations and counts only:
// never a query, an address or anything a person typed.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

// Which running copy of the server answered, how long it has been up and how many requests it has
// taken: kept connections live in one copy, so this says whether a request could have reused one.
const INSTANCE = randomBytes(3).toString("hex");
const BORN = Date.now();
let served = 0;

type Step = { ms: number; n: number };
type Marks = { steps: Map<string, Step> };

const store = new AsyncLocalStorage<Marks>();

function add(name: string, ms: number, n: number): void {
  const marks = store.getStore();
  if (!marks) return;
  const step = marks.steps.get(name) ?? { ms: 0, n: 0 };
  step.ms += ms;
  step.n += n;
  marks.steps.set(name, step);
}

/** Runs fn and adds its duration to step `name`. Outside a timed route it just runs fn. */
export async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  if (!store.getStore()) return fn();
  const start = performance.now();
  try {
    return await fn();
  } finally {
    add(name, performance.now() - start, 1);
  }
}

/** Adds one run of step `name` that took `ms`, for a step timed by its caller. */
export function noted(name: string, ms: number): void {
  add(name, ms, 1);
}

/** Adds `n` to the count of step `name` without a duration (for example, queries sent). */
export function counted(name: string, n = 1): void {
  add(name, 0, n);
}

/** `total;dur=812, connect;dur=640;desc="x1", queries;desc="x12"`: steps in the order first seen. */
export function serverTimingValue(totalMs: number, steps: ReadonlyMap<string, Step>): string {
  const parts = [`total;dur=${Math.round(totalMs)}`];
  for (const [name, s] of steps) {
    parts.push(s.ms > 0 ? `${name};dur=${Math.round(s.ms)};desc="x${s.n}"` : `${name};desc="x${s.n}"`);
  }
  return parts.join(", ");
}

type Handler = (request: Request) => Promise<Response>;

/** Wraps a route handler: the answer carries Server-Timing and one log line says where the time went. */
export function timedRoute(label: string, handler: Handler): Handler {
  return (request) => {
    const marks: Marks = { steps: new Map() };
    return store.run(marks, async () => {
      const start = performance.now();
      const response = await handler(request);
      const total = performance.now() - start;
      const value = serverTimingValue(total, marks.steps);
      try {
        response.headers.set("Server-Timing", value);
      } catch {
        // A response with fixed headers still gets its log line.
      }
      served += 1;
      if (!process.env.VITEST) {
        const age = Math.round((Date.now() - BORN) / 1000);
        console.log(`monsoon: timing ${request.method} ${label} ${response.status} ${value} inst=${INSTANCE} age=${age}s n=${served}`);
      }
      return response;
    });
  };
}
