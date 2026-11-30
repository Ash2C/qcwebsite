import { vi } from "vitest";

/** A window.matchMedia for tests: one media query whose answer can be flipped. */
export function fakeMatchMedia(initial: boolean) {
  let matches = initial;
  let asked = "";
  const listeners = new Set<(e: { matches: boolean }) => void>();
  vi.stubGlobal("matchMedia", (query: string) => {
    asked = query;
    return {
      get matches() {
        return matches;
      },
      media: query,
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) => void listeners.add(fn),
      removeEventListener: (_: string, fn: (e: { matches: boolean }) => void) => void listeners.delete(fn),
    };
  });
  return {
    set(next: boolean) {
      matches = next;
      for (const fn of [...listeners]) fn({ matches: next });
    },
    query: () => asked,
    listeners: () => listeners.size,
  };
}
