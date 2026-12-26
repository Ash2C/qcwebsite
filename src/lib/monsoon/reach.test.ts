import { describe, expect, it } from "vitest";
import { plainEmail, whatsappDigits } from "./reach";

describe("plainEmail", () => {
  it.each([
    ["jane@acme.com", "jane@acme.com"],
    ["  jane@acme.com ", "jane@acme.com"],
    ["a@b.co, c@d.co", null],
    ["a@b.co?cc=x@y.co", null],
    ["jane", null],
    ["", null],
    [null, null],
  ])("plainEmail(%j)", (v, out) => expect(plainEmail(v)).toBe(out));
});

describe("whatsappDigits", () => {
  it.each([
    ["+65 9123 4567", "6591234567"],
    ["+44 (0)20 7946 0958", "442079460958"],
    ["+1 (415) 555-0100", "14155550100"],
    ["9123 4567", null],
    ["020 7946 0958", null],
    ["+65 9123 4567 / +65 9000 0000", null],
    ["+65 9123 4567 ext 12", null],
    ["+12", null],
    ["", null],
    [null, null],
  ])("whatsappDigits(%j)", (v, out) => expect(whatsappDigits(v)).toBe(out));
});
