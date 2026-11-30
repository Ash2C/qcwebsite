import { describe, expect, it } from "vitest";
import {
  GMAIL_CUSTOMER,
  GMAIL_ENDPOINTS,
  GMAIL_MAILBOX,
  GMAIL_OWNER_KEY,
  GMAIL_SCOPES,
  isGmailOwner,
} from "./owner";

const who = (code: string, ownerKey: string) => ({ customer: { code }, person: { ownerKey } });

describe("gmail owner gate", () => {
  it("accepts only quantcloud / VF", () => {
    expect(isGmailOwner(who("quantcloud", "VF"))).toBe(true);
  });

  it("matches exactly, with no case folding", () => {
    expect(isGmailOwner(who("QuantCloud", "VF"))).toBe(false);
    expect(isGmailOwner(who("quantcloud", "vf"))).toBe(false);
    expect(isGmailOwner(who("quantcloud ", "VF"))).toBe(false);
  });

  it("rejects another owner key or customer", () => {
    expect(isGmailOwner(who("quantcloud", "PK"))).toBe(false);
    expect(isGmailOwner(who("traxo", "VF"))).toBe(false);
    expect(isGmailOwner(who("", ""))).toBe(false);
  });

  it("holds the owner literals", () => {
    expect(GMAIL_CUSTOMER).toBe("quantcloud");
    expect(GMAIL_OWNER_KEY).toBe("VF");
    expect(GMAIL_MAILBOX).toBe("vincent@01.co");
  });

  it("asks for exactly the read and compose scopes", () => {
    expect(GMAIL_SCOPES).toEqual([
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
    ]);
  });

  it("allows exactly the six Gmail paths", () => {
    expect([...GMAIL_ENDPOINTS]).toEqual([
      "users/me/profile",
      "users/me/history",
      "users/me/messages",
      "users/me/messages/{id}",
      "users/me/threads/{id}",
      "users/me/drafts",
    ]);
  });
});
