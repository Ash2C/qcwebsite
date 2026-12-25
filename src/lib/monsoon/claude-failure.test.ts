import { describe, expect, it } from "vitest";
import { NotConnected } from "./accounts/not-connected";
import { claudeFailure, claudeFailureResponse, refusalNote } from "./claude-failure";

const api = (status: number, message = "secret detail") => Object.assign(new Error(message), { status });

describe("claudeFailure", () => {
  it("names a missing Claude key, but not an unconnected pipeline", () => {
    expect(claudeFailure(new NotConnected("Claude key"))).toBe("claude_key_missing");
    expect(claudeFailure(new NotConnected("Pipeline"))).toBeNull();
  });

  it("names a key Claude refuses (401, 403)", () => {
    expect(claudeFailure(api(401))).toBe("claude_key_rejected");
    expect(claudeFailure(api(403))).toBe("claude_key_rejected");
  });

  it("names an account that is out of credit (402, or the credit-balance refusal)", () => {
    expect(claudeFailure(api(402))).toBe("claude_no_credit");
    expect(claudeFailure(api(400, "Your credit balance is too low to access the Anthropic API."))).toBe("claude_no_credit");
    expect(claudeFailure(api(403, "Your credit balance is too low"))).toBe("claude_no_credit");
  });

  it("names Claude being busy, rate-limited or down (429, 5xx)", () => {
    for (const s of [429, 500, 503, 529]) expect(claudeFailure(api(s))).toBe("claude_busy");
  });

  it("leaves everything else alone", () => {
    expect(claudeFailure(api(400))).toBeNull();
    expect(claudeFailure(new Error("postgres://u:pw@h"))).toBeNull();
    expect(claudeFailure(Object.assign(new Error("x"), { status: "401" }))).toBeNull();
    expect(claudeFailure(null)).toBeNull();
    expect(claudeFailure("boom")).toBeNull();
  });
});

describe("claudeFailureResponse", () => {
  it("answers 409 with the reason for an account problem, never 401, never the message", async () => {
    for (const [err, reason] of [
      [new NotConnected("Claude key"), "claude_key_missing"],
      [api(401), "claude_key_rejected"],
      [api(402), "claude_no_credit"],
    ] as const) {
      const res = claudeFailureResponse(err);
      expect(res?.status).toBe(409);
      expect(await res?.json()).toEqual({ error: reason });
    }
  });

  it("answers 503 for a busy Claude", async () => {
    const res = claudeFailureResponse(api(529));
    expect(res?.status).toBe(503);
    expect(await res?.json()).toEqual({ error: "claude_busy" });
  });

  it("answers null when Claude is not the named problem", () => {
    expect(claudeFailureResponse(new Error("x"))).toBeNull();
  });
});

describe("refusalNote", () => {
  const refused = (status: number, message: string, details?: { error_code: string }) =>
    Object.assign(new Error(message), { status, error: { error: { type: "invalid_request_error", message, details } } });

  it("names a reached spending limit, and Claude's own error code when there is one", () => {
    expect(refusalNote(refused(400, "You have reached your specified API usage limits."))).toBe("invalid_request_error/spend_limit");
    expect(refusalNote(refused(400, "Something new", { error_code: "enforced_spend_limit_reached" }))).toBe(
      "invalid_request_error/other/enforced_spend_limit_reached",
    );
  });

  it("never carries the message, and is empty unless Claude answered with a 4xx", () => {
    expect(refusalNote(refused(400, "Jane Tan of Acme asked about pricing"))).toBe("invalid_request_error/other");
    expect(refusalNote(refused(400, "x", { error_code: "Jane Tan" }))).toBe("invalid_request_error/other");
    expect(refusalNote(refused(500, "usage limits"))).toBe("");
    expect(refusalNote(new Error("usage limits"))).toBe("");
  });
});

describe("claudeFailure: a reached spending limit", () => {
  const refused = (status: number, message: string, code?: string) =>
    Object.assign(new Error(message), { status, error: { error: { type: "x", message, details: code ? { error_code: code } : undefined } } });

  it("is named apart from a bad request and from busy", async () => {
    expect(claudeFailure(refused(400, "You have reached your specified API usage limits."))).toBe("claude_spend_limit");
    expect(claudeFailure(refused(429, "Limit reached", "enforced_spend_limit_reached"))).toBe("claude_spend_limit");
    expect(claudeFailure(refused(429, "Too many requests"))).toBe("claude_busy");
    expect(claudeFailure(refused(400, "messages: bad shape"))).toBeNull();
    const res = claudeFailureResponse(refused(400, "You have reached your specified API usage limits."));
    expect(res?.status).toBe(409);
    expect(await res?.json()).toEqual({ error: "claude_spend_limit" });
  });
});
