import { NextResponse } from "next/server";
import { NotConnected, TrialPaused } from "./accounts/not-connected";

/**
 * A failure whose cause is the customer's Claude account, not the request: the app shows these by
 * name, so nobody retries a photo or blames the signal when the key is the problem.
 */
export type ClaudeFailure = "claude_key_missing" | "claude_key_rejected" | "claude_no_credit" | "claude_spend_limit" | "claude_busy" | "claude_trial_paused";

/** Which Claude problem `err` is, or null when it is something else (database, timeout, bad output). */
export function claudeFailure(err: unknown): ClaudeFailure | null {
  // An unconnected pipeline is a NotConnected too; only the missing key is a Claude problem.
  // The free trial's key is failing: nothing the person can fix but adding a key of their own.
  if (err instanceof TrialPaused) return "claude_trial_paused";
  if (err instanceof NotConnected) return err.message.startsWith("Claude key") ? "claude_key_missing" : null;
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== "number") return null;
  // The message is read here to tell "no credit" apart; it is never logged or returned.
  const message = err instanceof Error ? err.message : "";
  // A spending limit the customer set on their own Claude account was reached (a 400, or a 429
  // for some limits): waiting a minute does not help, so it is named apart from "busy".
  const code = (err as { error?: { error?: { details?: { error_code?: unknown } } } }).error?.error?.details?.error_code;
  if ((status === 400 || status === 429) && (code === "enforced_spend_limit_reached" || /usage limit|spend limit|spending limit/i.test(message))) {
    return "claude_spend_limit";
  }
  if (status === 402 || ((status === 400 || status === 403) && /credit balance/i.test(message))) return "claude_no_credit";
  if (status === 401 || status === 403) return "claude_key_rejected";
  if (status === 429 || status >= 500) return "claude_busy";
  return null;
}

/**
 * The response for a Claude problem, or null. 409 for the account's own state (never 401: the app
 * reads that as "signed out"), 503 when Claude is busy. The body carries the reason only.
 */
export function claudeFailureResponse(err: unknown): NextResponse | null {
  const reason = claudeFailure(err);
  if (reason === null) return null;
  return NextResponse.json({ error: reason }, { status: reason === "claude_busy" ? 503 : 409 });
}

// What a refused request (a 4xx from Claude) was refused about: the error type, Claude's own error
// code when it gives one, and one fixed topic word. The message itself is never logged: it can
// carry the question or contact data.
const REFUSAL_TOPICS: [string, RegExp][] = [
  ["credit", /credit balance|billing/i],
  ["spend_limit", /usage limit|spend limit|spending limit/i],
  ["retention", /data retention/i],
  ["thinking", /thinking/i],
  ["prefill", /prefill/i],
  ["citations", /citation/i],
  ["output_format", /output_config|output format|json_schema|schema/i],
  ["domains", /blocked_domains|allowed_domains|domain/i],
  ["web_search", /web_search|web search/i],
  ["tools", /tool/i],
  ["model", /model/i],
  ["length", /max_tokens|too long|context/i],
  ["rate", /rate limit|overloaded/i],
];
const CODE_SHAPE = /^[a-z0-9_]{1,60}$/;

/** `invalid_request_error/spend_limit` or `…/other/<error code>`; empty unless Claude answered 4xx. */
export function refusalNote(err: unknown): string {
  const e = err as { status?: unknown; message?: unknown; error?: { error?: { type?: unknown; details?: { error_code?: unknown } } } } | null;
  if (typeof e?.status !== "number" || e.status < 400 || e.status >= 500) return "";
  const inner = e.error?.error;
  const type = typeof inner?.type === "string" && CODE_SHAPE.test(inner.type) ? inner.type : "unknown_type";
  const code = inner?.details?.error_code;
  const text = typeof e.message === "string" ? e.message : "";
  const topic = REFUSAL_TOPICS.find(([, re]) => re.test(text))?.[0] ?? "other";
  return `${type}/${topic}${typeof code === "string" && CODE_SHAPE.test(code) ? `/${code}` : ""}`;
}
