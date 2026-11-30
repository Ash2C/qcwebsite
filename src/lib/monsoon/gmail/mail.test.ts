import { describe, expect, it } from "vitest";
import { buildDraftRaw, isInternal, parseAddresses, plainText } from "./mail";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64url");
const decode = (raw: string): string => Buffer.from(raw, "base64url").toString("utf8");

describe("parseAddresses", () => {
  it("returns lowercased bare addresses, honouring quoted commas", () => {
    expect(parseAddresses('"Doe, Jane" <JANE@Acme.com>, bob@x.io')).toEqual(["jane@acme.com", "bob@x.io"]);
  });
  it("handles empty input, groups, duplicates and junk", () => {
    expect(parseAddresses("")).toEqual([]);
    expect(parseAddresses("undisclosed-recipients:;")).toEqual([]);
    expect(parseAddresses("A <a@x.io>, a@X.io, not an address")).toEqual(["a@x.io"]);
    expect(parseAddresses("Team: a@x.io, b@y.io;")).toEqual(["a@x.io", "b@y.io"]);
  });
});

describe("isInternal", () => {
  it("matches only the exact 01.co domain", () => {
    expect(isInternal("a@01.co")).toBe(true);
    expect(isInternal("A@01.CO")).toBe(true);
    expect(isInternal("a@not01.co")).toBe(false);
    expect(isInternal("a@01.co.uk")).toBe(false);
    expect(isInternal("a@sub.01.co")).toBe(false);
  });
});

describe("plainText", () => {
  it("prefers text/plain parts", () => {
    const payload = {
      mimeType: "multipart/alternative",
      parts: [
        { mimeType: "text/html", body: { data: b64("<p>html</p>") } },
        { mimeType: "text/plain", body: { data: b64("plain body") } },
      ],
    };
    expect(plainText(payload)).toBe("plain body");
  });
  it("strips tags from an HTML-only payload", () => {
    const html = "<html><style>p{}</style><body><p>Hi &amp; welcome</p><div>Line<br>two</div></body></html>";
    const out = plainText({ mimeType: "text/html", body: { data: b64(html) } });
    expect(out).not.toMatch(/[<>]/);
    expect(out).toContain("Hi & welcome");
    expect(out).toContain("Line\ntwo");
    expect(out).not.toContain("p{}");
  });
  it("skips attachments and tolerates junk", () => {
    expect(plainText({ mimeType: "text/plain", filename: "a.txt", body: { data: b64("secret") } })).toBe("");
    expect(plainText(null)).toBe("");
    expect(plainText("x")).toBe("");
  });
});

describe("buildDraftRaw", () => {
  const base = { from: "vincent@01.co", to: ["jane@acme.com"], cc: [], subject: "Hello", body: "Hi Jane,\n\nSee <b>this</b>\nthanks" };
  it("builds multipart/alternative with escaped HTML paragraphs", () => {
    const raw = buildDraftRaw(base);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
    const msg = decode(raw);
    expect(msg).toContain("Content-Type: multipart/alternative");
    expect(msg).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(msg).toContain('Content-Type: text/html; charset="UTF-8"');
    expect(msg).toContain("<div>Hi Jane,</div><div><br></div>");
    expect(msg).toContain("<div>See &lt;b&gt;this&lt;/b&gt;<br>thanks</div>");
    expect(msg).toContain("From: vincent@01.co");
    expect(msg).toContain("To: jane@acme.com");
    expect(msg).not.toContain("\r\nCc:");
  });
  it("adds threading headers only when given", () => {
    expect(decode(buildDraftRaw(base))).not.toMatch(/In-Reply-To|References/);
    const msg = decode(buildDraftRaw({ ...base, cc: ["c@x.io", "d@x.io"], inReplyTo: "<m1@x>", references: "<m0@x> <m1@x>" }));
    expect(msg).toContain("In-Reply-To: <m1@x>");
    expect(msg).toContain("References: <m0@x> <m1@x>");
    expect(msg).toContain("Cc: c@x.io, d@x.io");
  });
  it("cannot inject headers and encodes non-ASCII subjects", () => {
    const msg = decode(buildDraftRaw({ ...base, subject: "Hi\r\nBcc: evil@x.io" }));
    expect(msg).not.toMatch(/\r\nBcc:/);
    const enc = decode(buildDraftRaw({ ...base, subject: "Café" }));
    expect(enc).toContain("Subject: =?UTF-8?B?");
  });
});
