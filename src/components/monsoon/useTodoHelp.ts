"use client";

import { useEffect, useRef, useState } from "react";
import { todoHelp, type Help, type HelpChannel } from "./api";
import type { SentVia } from "./sendLinks";

export const HELP_FAILED = "Could not help with this to-do. Try again.";

export type HelpState =
  | { status: "idle" }
  | { status: "waiting" }
  /** `sentVia`: the message was handed to Mail, WhatsApp or the share sheet. Handing over is not sending. */
  | { status: "ready"; help: Help; sentVia: SentVia | null };

/**
 * "Help me do it" for one to-do. One request at a time; a reply that arrives after the to-do left
 * the screen is dropped, so an answer is never shown on another to-do. The answer lives only here:
 * it is kept while the app is open (going to Mail and back) and gone once the to-do is left.
 */
export function useTodoHelp(a: {
  estateKey: string;
  todoId: string;
  /** The words for a request that failed, or null to clear them. */
  onProblem(text: string | null): void;
  onUnauthorized(): void;
}): { state: HelpState; ask(channel?: HelpChannel): void; markSent(via: SentVia): void } {
  const [state, setState] = useState<HelpState>({ status: "idle" });
  const ref = useRef(a);
  ref.current = a;
  const stateRef = useRef(state);
  stateRef.current = state;
  const busy = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  function ask(channel?: HelpChannel) {
    if (busy.current) return;
    busy.current = true;
    const before = stateRef.current;
    const { estateKey, todoId } = ref.current;
    ref.current.onProblem(null);
    setState({ status: "waiting" });
    void (async () => {
      let res: Awaited<ReturnType<typeof todoHelp>> | null = null;
      try {
        res = await todoHelp(estateKey, todoId, channel);
      } catch {
        res = null;
      }
      busy.current = false;
      if (gone.current) return;
      if (res?.status === 401) {
        setState(before);
        return ref.current.onUnauthorized();
      }
      if (res && res.status === 200 && res.body && "kind" in res.body) {
        return setState({ status: "ready", help: res.body, sentVia: null });
      }
      // A failed Try again keeps the answer that was there.
      setState(before);
      const error = res?.body && "error" in res.body ? res.body.error : "";
      ref.current.onProblem(typeof error === "string" && error.trim() !== "" ? error : HELP_FAILED);
    })();
  }

  function markSent(via: SentVia) {
    setState((s) => (s.status === "ready" ? { ...s, sentVia: via } : s));
  }

  return { state, ask, markSent };
}
