import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GMAIL_CUSTOMER,
  GMAIL_ENDPOINTS,
  GMAIL_MAILBOXES,
  GMAIL_OWNER_KEY,
  GMAIL_SCOPES,
  isGmailOwner,
  mailboxFor,
  oauthClientFor,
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

describe("mailbox per pipeline", () => {
  it("maps zeroone to vincent@01.co with the 01.co internal domain", () => {
    expect(mailboxFor("zeroone")).toEqual({ pipelineKey: "zeroone", address: "vincent@01.co", internalDomains: ["01.co"] });
    expect(mailboxFor("zeroone")?.address).toBe("vincent@01.co");
  });
  it("has exactly the zeroone and traxo mailboxes, each on its own domain", () => {
    expect(GMAIL_MAILBOXES.map((m) => m.pipelineKey)).toEqual(["zeroone", "traxo"]);
    expect(mailboxFor("traxo")?.address).toBe("vincent@traxocapital.com");
    expect(mailboxFor("traxo")?.internalDomains).toEqual(["traxocapital.com"]);
  });
  it("matches the key exactly", () => {
    expect(mailboxFor("ZeroOne")).toBeUndefined();
    expect(mailboxFor("zeroone ")).toBeUndefined();
    expect(mailboxFor("")).toBeUndefined();
  });
});

describe("oauthClientFor", () => {
  afterEach(() => vi.unstubAllEnvs());
  const box = { pipelineKey: "zeroone", address: "vincent@01.co", internalDomains: ["01.co"] };
  it("reads the pair for the pipeline key, uppercased", () => {
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_ZEROONE", "cid");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_ZEROONE", "csecret");
    expect(oauthClientFor(box)).toEqual({ id: "cid", secret: "csecret" });
  });
  it("reads a passed env instead of process.env when given one", () => {
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_ZEROONE", "proc");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_ZEROONE", "proc");
    expect(oauthClientFor(box, { GMAIL_OAUTH_CLIENT_ID_ZEROONE: "f", GMAIL_OAUTH_CLIENT_SECRET_ZEROONE: "fs" })).toEqual({ id: "f", secret: "fs" });
    expect(oauthClientFor(box, {})).toBeNull();
  });
  it("returns null when either value is missing", () => {
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_ZEROONE", "cid");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_ZEROONE", "");
    expect(oauthClientFor(box)).toBeNull();
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_ZEROONE", "");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_ZEROONE", "csecret");
    expect(oauthClientFor(box)).toBeNull();
  });
  it("does not read another pipeline's pair or the old global names", () => {
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "g");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "g");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID_TRAXO", "t");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET_TRAXO", "t");
    expect(oauthClientFor(box)).toBeNull();
    expect(oauthClientFor({ ...box, pipelineKey: "traxo" })).toEqual({ id: "t", secret: "t" });
  });
});
