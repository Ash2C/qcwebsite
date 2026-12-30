import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hmacHex, signProposal, type Proposal } from "../ask/proposal";
import { openSealed, RESULT_TTL_MS, sealResult } from "./seal";
import type { Sealed } from "./types";

const NOW = 1_800_000_000_000;
const CUSTOMER = "c0000000-0000-4000-8000-00000000000a";
const OTHER_CUSTOMER = "c0000000-0000-4000-8000-00000000000b";
const TODO = "33333333-3333-4333-8333-333333333333";
const MEMBER = "11111111-1111-4111-8111-111111111111";
const bind = { customer: CUSTOMER, estate: "zeroone" };

const body: Omit<Sealed, "seal"> = {
  customer: CUSTOMER,
  estate: "zeroone",
  todoId: TODO,
  title: "Send Jane the deck",
  memberId: MEMBER,
  personId: MEMBER,
  personPlace: { orgId: null, memberId: MEMBER },
  result: {
    kind: "message",
    method: "Drafted an email",
    channel: "email",
    subject: "The deck",
    body: "Hi Jane, here it is.",
    to: { personId: MEMBER, name: "Jane Tan" },
    found: true,
    threadId: null,
    note: null,
  },
  expires: NOW + RESULT_TTL_MS,
};

beforeEach(() => {
  vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sealed results", () => {
  it("opens what it sealed", () => {
    expect(RESULT_TTL_MS).toBe(604_800_000);
    const sealed = sealResult(body);
    expect(sealed).toEqual({ ...body, seal: expect.stringMatching(/^[0-9a-f]{64}$/) });
    // The browser holds it as JSON.
    expect(openSealed(JSON.parse(JSON.stringify(sealed)), bind, NOW)).toEqual(sealed);
  });

  it("signs what JSON keeps: an undefined property does not break the seal", () => {
    const result = { ...body.result, extra: undefined, note: null } as unknown as Sealed["result"];
    const sealed = sealResult({ ...body, result });
    expect("extra" in sealed.result).toBe(false);
    expect(openSealed(JSON.parse(JSON.stringify(sealed)), bind, NOW)).toEqual(sealed);
  });

  it("refuses a changed result", () => {
    const sealed = sealResult(body);
    const changed = [
      { ...sealed, result: { ...sealed.result, method: "Something else" } },
      { ...sealed, todoId: "44444444-4444-4444-8444-444444444444" },
      { ...sealed, title: "Send Jane the money" },
      { ...sealed, memberId: null },
      { ...sealed, personId: null },
      { ...sealed, personPlace: null },
      { ...sealed, expires: sealed.expires + 1 },
      { ...sealed, extra: true },
    ];
    for (const x of changed) expect(openSealed(x, bind, NOW), JSON.stringify(x)).toBeNull();
  });

  it("refuses another customer or CRM", () => {
    const sealed = sealResult(body);
    expect(openSealed(sealed, { ...bind, customer: OTHER_CUSTOMER }, NOW)).toBeNull();
    expect(openSealed(sealed, { ...bind, estate: "traxo" }, NOW)).toBeNull();
  });

  it("refuses after seven days", () => {
    const sealed = sealResult(body);
    expect(openSealed(sealed, bind, sealed.expires - 1)).toEqual(sealed);
    expect(openSealed(sealed, bind, sealed.expires + 1)).toBeNull();
  });

  it("a proposal signature is not a seal", () => {
    expect(openSealed({ ...body, seal: hmacHex("monsoon-rain-v1:", body) }, bind, NOW)).not.toBeNull();
    expect(openSealed({ ...body, seal: signProposal(body as unknown as Proposal) }, bind, NOW)).toBeNull();
  });

  it("refuses junk", () => {
    const sealed = sealResult(body);
    const junk = [null, undefined, "x", 1, [], {}, { ...sealed, seal: sealed.seal.slice(2) }, { ...sealed, seal: 5 }];
    for (const x of junk) expect(openSealed(x, bind, NOW), JSON.stringify(x)).toBeNull();
  });

  it("refuses badly shaped fields, even when sealed", () => {
    const bad: Record<string, unknown>[] = [{ todoId: 1 }, { title: null }, { memberId: 2 }, { personId: 2 }, { personId: undefined }, { personPlace: undefined }, { personPlace: "x" }, { personPlace: { orgId: null } }, { personPlace: { orgId: 1, memberId: null } }, { result: null }, { result: [] }, { expires: "later" }];
    for (const change of bad) {
      const x = { ...body, ...change };
      expect(openSealed({ ...x, seal: hmacHex("monsoon-rain-v1:", x) }, bind, NOW), JSON.stringify(change)).toBeNull();
    }
  });
});
