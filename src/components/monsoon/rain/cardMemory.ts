"use client";

// What a card knows about its result beyond the row: what the user typed, a request under way, an answer
// still open. It is kept outside the card, by the result itself, so a card that is hidden and shown again
// goes on where it was and cannot send twice. It is gone with the result, or when the page is reloaded;
// what may have been saved by then is noted on the row (see Trying).
import { useSyncExternalStore } from "react";
import type { Sealed } from "@/lib/monsoon/rain/types";
import type { Trying } from "./rainState";

/** Holds the list of to-dos back while an approval is under way (see useRain). */
export type Around = { approving(id: string): void; approvalEnded(id: string): void };

/** Notes what is about to be saved, or null once the outcome is known. The request waits for it: the page may be gone before the answer. */
export type Attempting = { attempting(id: string, trying: Trying | null): Promise<void> };

export type CardState = { busy: boolean; problem: string | null };

export function cardMemory<T extends CardState>(blank: T) {
  const kept = new WeakMap<Sealed, T>();
  const listeners = new Set<() => void>();
  let changes = 0;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const of = (sealed: Sealed): T => kept.get(sealed) ?? blank;
  const put = (sealed: Sealed, patch: Partial<T>): void => {
    kept.set(sealed, { ...of(sealed), ...patch });
    changes += 1;
    for (const listener of listeners) listener();
  };
  const settle = (sealed: Sealed, state: CardState) => put(sealed, state as Partial<T>);

  return {
    of,
    put,
    /** For a result the page knows nothing of since it was loaded. Tells nobody, so a card can start with it. */
    seed: (sealed: Sealed, patch: Partial<T>): void => {
      if (!kept.has(sealed)) kept.set(sealed, { ...blank, ...patch });
    },
    /** Renders the component again when any of these cards changes. */
    useCards: (): void => void useSyncExternalStore(subscribe, () => changes, () => changes),
    /**
     * One approval at a time for each result, however fast the taps. `work` starts inside the tap, and
     * records its outcome before the list is let go, also when the card is gone by then.
     */
    async run(sealed: Sealed, around: Around, work: () => Promise<void>): Promise<void> {
      if (of(sealed).busy) return;
      settle(sealed, { busy: true, problem: null });
      around.approving(sealed.todoId);
      try {
        await work();
      } finally {
        settle(sealed, { ...of(sealed), busy: false });
        around.approvalEnded(sealed.todoId);
      }
    },
  };
}

/** Whether a write may have been saved although it did not say so: no answer, or a failure after the save. */
export function mayHaveSaved(reply: { status: number } | null): boolean {
  // Asked only of replies that were not recognised as a success, so a 200 is one that could not be read.
  return reply === null || reply.status === 200 || reply.status === 408 || reply.status >= 500;
}

/** The server's words for a failure, or null when it gave none. */
export function serverWords(reply: { body: unknown } | null): string | null {
  const error = (reply?.body as { error?: unknown } | null | undefined)?.error;
  return typeof error === "string" && error.trim() !== "" ? error : null;
}
