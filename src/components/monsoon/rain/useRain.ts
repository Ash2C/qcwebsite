"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { Todo } from "../api";
import { RainSession, type RainSnapshot, type Typing } from "./rainSession";
import type { GroupMode, Handed, Material, Trying } from "./rainState";
import { sweepRain } from "./rainStore";

export { NEEDS_OBJECTIVES } from "./rainState";

// One session for each CRM of the person signed in. They live here, not in the page, so a run survives
// closing it; another person's sessions are dropped.
let owner = "";
const sessions = new Map<string, RainSession>();

/** Drops every session. For tests. */
export function resetRain(): void {
  for (const session of sessions.values()) session.drop();
  sessions.clear();
  owner = "";
}

/** The server confirmed who is signed in: nothing of anyone else stays in this browser, also if rain is never opened. */
export function confirmRainPerson(personId: string): void {
  if (owner !== "" && owner !== personId) resetRain();
  void sweepRain(personId);
}

function sessionFor(personId: string, estateKey: string): RainSession {
  // Not known yet: a session that is never opened, so nothing is loaded or kept under a blank name.
  if (personId === "" || estateKey === "") return new RainSession(personId, estateKey);
  if (personId !== owner) resetRain();
  owner = personId;
  const session = sessions.get(estateKey) ?? new RainSession(personId, estateKey);
  sessions.set(estateKey, session);
  return session;
}

/** The page's actions. They stay with the session they were made for, whichever CRM is shown by then. */
const actionsOf = (s: RainSession) => ({
  /** Directs these rows, by themselves or through their group. */
  use: (ids: string[], direction: string, group: GroupMode = false) => s.act({ type: "direct", ids, direction, group }),
  skip: (ids: string[]) => s.act({ type: "skip", ids }),
  undo: () => s.act({ type: "undoDirect" }),
  attach: (ids: string[], material: Material | null) => s.act({ type: "material", ids, material }),
  directMany: (text: string) => s.directMany(text),
  /** Starts the selected rows, the first ones in this order when there are too many for one press. */
  start: (order?: string[]) => s.act({ type: "start", order }),
  /** Goes on with all rows that wait, after Claude stopped the run. */
  resume: () => s.resume(),
  type: (patch: Partial<Typing>) => s.type(patch),
  retry: (id: string) => s.act({ type: "retry", id }),
  change: (id: string, words: string) => s.act({ type: "change", id, words }),
  /**
   * Holds the list back while the approval of `id` is under way. Call approvalEnded when that ends, also when it
   * failed or the card is gone, and only after approved, applied or sent: until then no new list is read.
   */
  approving: (id: string) => s.approving(id),
  approvalEnded: (id: string) => s.approvalEnded(id),
  attempting: (id: string, trying: Trying | null) => s.attempting(id, trying),
  /** A message was handed over, in these final words; it waits for the user to send it. */
  approved: (id: string, handed: Handed) => s.act({ type: "approved", id, handed }),
  applied: (id: string) => s.act({ type: "applied", id }),
  sent: (id: string) => s.act({ type: "sent", id }),
});

export type Rain = RainSnapshot & ReturnType<typeof actionsOf>;

/**
 * Runs "Make it Rain" for one person and CRM: plans the to-dos, works on the ones the user started, three at
 * a time, and keeps each result for a single approval. It never writes to the CRM or saves a draft.
 */
export function useRain(a: {
  estateKey: string;
  personId: string;
  /** This CRM's open to-dos, freshly read; null until they are in. Never a list kept from before. */
  todos: Todo[] | null;
  onUnauthorized(): void;
  /** A to-do turned out to be gone or changed: read the list again. */
  onChanged(): void;
}): Rain {
  const { estateKey, personId, todos } = a;
  const latest = useRef(a);
  latest.current = a;
  const session = useMemo(() => sessionFor(personId, estateKey), [personId, estateKey]);
  const actions = useMemo(() => actionsOf(session), [session]);
  const shown = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);

  useEffect(() => {
    if (personId === "" || estateKey === "") return;
    return session.open({
      onUnauthorized: () => latest.current.onUnauthorized(),
      onChanged: () => latest.current.onChanged(),
    });
  }, [session, personId, estateKey]);
  // After opening, so a list that is already here counts for this view.
  useEffect(() => session.list(todos), [session, todos]);

  return { ...shown, ...actions };
}
