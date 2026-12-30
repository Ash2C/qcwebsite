import { describe, expect, it } from "vitest";
import type { GmailMessage } from "./client";
import { classify, touchSummary } from "./log";
import type { GmailMailbox } from "./owner";

const mailbox: GmailMailbox = { pipelineKey: "zeroone", address: "vincent@01.co", internalDomains: ["01.co"] };

function msg(h: Partial<GmailMessage["headers"]>, text = "", labelIds: string[] = []): GmailMessage {
  return {
    id: "m1",
    threadId: "t1",
    headers: { from: "", to: "", cc: "", date: "", subject: "", "message-id": "", ...h },
    text,
    labelIds,
    internalDate: 0,
  };
}

describe("classify", () => {
  it("is out when Gmail labelled it SENT", () => {
    expect(classify(msg({ from: "Vincent <vincent@01.co>", to: "jane@acme.com" }, "", ["SENT"]), mailbox)).toEqual({
      direction: "out",
      external: ["jane@acme.com"],
    });
  });
  it("skips a spoofed From of the mailbox without SENT (neither in nor out)", () => {
    expect(classify(msg({ from: "Vincent <vincent@01.co>", to: "jane@acme.com" }, "", ["INBOX"]), mailbox)).toBeNull();
    expect(classify(msg({ from: "vincent@01.co", to: "vincent@01.co", cc: "jane@acme.com" }, "", ["INBOX"]), mailbox)).toBeNull();
  });
  it("skips drafts, spam and trash", () => {
    for (const label of ["DRAFT", "SPAM", "TRASH"]) {
      expect(classify(msg({ from: "vincent@01.co", to: "jane@acme.com" }, "", ["SENT", label]), mailbox)).toBeNull();
      expect(classify(msg({ from: "jane@acme.com", to: "vincent@01.co" }, "", ["INBOX", label]), mailbox)).toBeNull();
    }
  });
  it("is in for inbound mail, and still needs the mailbox in From/To/Cc", () => {
    expect(classify(msg({ from: "jane@acme.com", to: "vincent@01.co" }, "", ["INBOX"]), mailbox)).toEqual({
      direction: "in",
      external: ["jane@acme.com"],
    });
    expect(classify(msg({ from: "jane@acme.com", to: "list@x.org" }, "", ["INBOX"]), mailbox)).toBeNull();
  });
  it("is in when a colleague sends and the contact is on cc", () => {
    const r = classify(msg({ from: "pk@01.co", to: "vincent@01.co", cc: '"Doe, Jane" <JANE@Acme.com>' }), mailbox);
    expect(r).toEqual({ direction: "in", external: ["jane@acme.com"] });
  });
  it("never takes an address out of a sender's display name", () => {
    const r = classify(msg({ from: '"<anna@fund.com>" <s@evil.io>', to: "vincent@01.co" }, "", ["INBOX"]), mailbox);
    expect(r).toEqual({ direction: "in", external: ["s@evil.io"] });
  });
  it("skips all-internal mail", () => {
    expect(classify(msg({ from: "vincent@01.co", to: "pk@01.co" }, "", ["SENT"]), mailbox)).toBeNull();
  });
  it("skips mail where the mailbox is not in the headers", () => {
    expect(classify(msg({ from: "a@x.com", to: "jane@acme.com" }), mailbox)).toBeNull();
  });
  it("never matches on addresses that appear only in the body", () => {
    expect(
      classify(msg({ from: "vincent@01.co", to: "pk@01.co" }, "Forwarded: jane@acme.com wrote"), mailbox),
    ).toBeNull();
  });
});

describe("touchSummary", () => {
  it("formats subject, line, thread url and marker", () => {
    const s = touchSummary({ mailbox: "vincent@01.co", direction: "in", subject: "Hello", line: "Wants a call", threadId: "t1", messageId: "m1" });
    expect(s).toBe("Email in: Hello - Wants a call (gmail:https://mail.google.com/mail/u/vincent%4001.co/#all/t1) [gm:m1]");
  });
  it("caps at 500 characters and keeps the marker", () => {
    const s = touchSummary({
      mailbox: "vincent@01.co",
      direction: "out",
      subject: "x".repeat(2000),
      line: "y".repeat(500),
      threadId: "t1",
      messageId: "abc123",
    });
    expect(s.length).toBeLessThanOrEqual(500);
    expect(s.endsWith("[gm:abc123]")).toBe(true);
  });
  it("strips CR and LF", () => {
    const s = touchSummary({ mailbox: "vincent@01.co", direction: "in", subject: "a\r\nb", line: "c\nd", threadId: "t", messageId: "m" });
    expect(s).not.toMatch(/[\r\n]/);
  });
  it("neutralises marker text in the subject and line", () => {
    const s = touchSummary({ mailbox: "vincent@01.co", direction: "in", subject: "Re: [GM:abc] hi", line: "see [gm:zzz]", threadId: "t", messageId: "real" });
    expect(s.split("[gm:")).toHaveLength(2);
    expect(s.endsWith("[gm:real]")).toBe(true);
  });
});
