import { describe, expect, it } from "vitest";
import { buildDraftRaw, isInternal, parseAddresses, plainText } from "./mail";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64url");
const decode = (raw: string): string => Buffer.from(raw, "base64url").toString("utf8");
// The raw message with each base64 MIME part decoded, so tests can assert on content.
function decodeParts(raw: string): string {
  return decode(raw).replace(
    /(Content-Transfer-Encoding: base64\r\n\r\n)([A-Za-z0-9+/=\r\n]+?)(\r\n--)/g,
    (_m, h: string, body: string, t: string) => h + Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") + t,
  );
}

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

describe("parseAddresses with hostile display names", () => {
  it.each([
    ['"<anna@fund.com>" <s@evil.io>', ["s@evil.io"]],
    ['"a \\" <anna@fund.com>" <s@evil.io>', ["s@evil.io"]],
    ["(<anna@fund.com>) <s@evil.io>", ["s@evil.io"]],
    ["S (x, anna@fund.com, y) <s@evil.io>", ["s@evil.io"]],
    ["(a (b) \\) <anna@fund.com>, x) <s@evil.io> (c; d: <e@f.io>)", ["s@evil.io"]],
    ['"anna@fund.com" <s@evil.io>, Bob <bob@x.io>', ["s@evil.io", "bob@x.io"]],
    ["s@evil.io (Sam)", ["s@evil.io"]],
    ["Doe, Jane <jane@acme.com>", ["jane@acme.com"]],
    ['Team: "<anna@fund.com>" <a@x.io>, b@y.io;', ["a@x.io", "b@y.io"]],
    ['"x: anna@fund.com" <s@evil.io>', ["s@evil.io"]],
    ["Acme: Sales: Jane <jane@x.io>", ["jane@x.io"]],
    ["Sales -> EMEA <jane@x.io>", ["jane@x.io"]],
    ["<a@x.io> <b@x.io>, c@x.io", ["c@x.io"]],
  ])("takes only the real address from %s", (header, expected) => {
    expect(parseAddresses(header)).toEqual(expected);
  });

  it.each([
    "<anna@fund.com> <s@evil.io>",
    "<anna@fund.com> : <s@evil.io>",
    "<anna@fund.com> s@evil.io",
    '<anna@fund.com> "x"',
    "<<anna@fund.com>>",
    "<anna@fund.com>>",
    "a: b: c@x.io",
    "anna@fund.com>",
    "<anna@fund.com",
    '"anna@fund.com',
    '<anna@fund.com> "open',
    "<anna@fund.com> (open",
    '"x:" anna@fund.com',
  ])("gives nothing rather than guess from %s", (header) => {
    expect(parseAddresses(header)).toEqual([]);
  });

  it("survives a deeply nested comment", () => {
    const deep = "(".repeat(200_000) + "<anna@fund.com>" + ")".repeat(200_000);
    expect(parseAddresses(`${deep} <s@evil.io>`)).toEqual(["s@evil.io"]);
  });
});

describe("isInternal", () => {
  it("matches only the exact domains given", () => {
    expect(isInternal("a@01.co", ["01.co"])).toBe(true);
    expect(isInternal("A@01.CO", ["01.co"])).toBe(true);
    expect(isInternal("a@01.co", ["traxocapital.com"])).toBe(false);
    expect(isInternal("a@not01.co", ["01.co"])).toBe(false);
    expect(isInternal("a@01.co.uk", ["01.co"])).toBe(false);
    expect(isInternal("a@sub.01.co", ["01.co"])).toBe(false);
    expect(isInternal("a@traxocapital.com", ["01.co", "traxocapital.com"])).toBe(true);
    expect(isInternal("a@01.co", [])).toBe(false);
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
    const msg = decodeParts(raw);
    expect(msg).toContain("Content-Type: multipart/alternative");
    expect(msg).toContain("Content-Transfer-Encoding: base64");
    expect(msg).not.toContain("8bit");
    expect(msg).toContain("Hi Jane,\r\n\r\nSee <b>this</b>\r\nthanks");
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
  it("splits a long subject in other letters into folded encoded words, never inside a character", () => {
    const words = (subject: string) => {
      const m = /^Subject: ((?:.*\r\n[ ])*.*)\r\n/m.exec(decode(buildDraftRaw({ ...base, subject })));
      return m![1].split("\r\n ");
    };
    for (const subject of ["第一季度基金更新".repeat(37), "🚀é".repeat(100), `a${"介".repeat(200)}`]) {
      const all = words(subject);
      expect(all.length).toBeGreaterThan(1);
      const texts = all.map((w) => {
        expect(w).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
        expect(w.length).toBeLessThanOrEqual(75);
        return Buffer.from(w.slice(10, -2), "base64").toString("utf8");
      });
      expect(texts.join("")).toBe(subject);
      for (const t of texts) expect(t).not.toContain("\ufffd");
    }
    // Short ones are as before: one word, or plain ASCII at any length.
    expect(words("Café")).toEqual([`=?UTF-8?B?${Buffer.from("Café").toString("base64")}?=`]);
    expect(words("Q1 deck")).toEqual(["Q1 deck"]);
    expect(words("x y ".repeat(74).trim())).toEqual(["x y ".repeat(74).trim()]);
  });
  it("keeps every line within 998 characters, even for a very long paragraph", () => {
    const long = "word ".repeat(600).trim() + " \u00e9";
    expect(long.length).toBeGreaterThan(2900);
    const raw = buildDraftRaw({ ...base, body: long });
    for (const line of decode(raw).split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
    const parts = decodeParts(raw);
    expect(parts).toContain(long);
    expect(parts).toContain(`<div>${long}</div>`);
  });

  describe("with an attachment", () => {
    const PDF = "application/pdf";
    const file = (name: string, type = PDF, data = Buffer.from("%PDF-1.7 deck")) => ({ name, type, data });
    const withFile = (name: string, type = PDF) => decode(buildDraftRaw({ ...base, attachments: [file(name, type)] }));
    // A folded header line continues with a space: unfolded, each entry is one header.
    const headersOf = (part: string) => part.split("\r\n\r\n")[0].replace(/\r\n[ \t]/g, " ").split("\r\n").filter(Boolean);
    const partsOf = (mime: string) => mime.split(`--${/multipart\/mixed; boundary="([^"]+)"/.exec(mime)![1]}`);

    it("an empty list gives the message as it is without one", () => {
      const plain = (raw: string) => decode(raw).replace(/mon_[0-9a-f]{32}/g, "B");
      expect(plain(buildDraftRaw({ ...base, attachments: [] }))).toBe(plain(buildDraftRaw(base)));
      expect(plain(buildDraftRaw(base))).not.toContain("multipart/mixed");
    });

    it("is multipart/mixed: the text and HTML part first, then the file in base64", () => {
      const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
      const mime = decode(buildDraftRaw({ ...base, attachments: [file("Q1 deck.pdf", PDF, data)] }));
      const [head, text, attached, end] = partsOf(mime);
      expect(head).toContain("Subject: Hello\r\n");
      expect(headersOf(text)).toEqual([expect.stringMatching(/^Content-Type: multipart\/alternative; boundary="mon_[0-9a-f]{32}"$/)]);
      expect(text).toContain('Content-Type: text/plain; charset="UTF-8"');
      expect(text).toContain('Content-Type: text/html; charset="UTF-8"');
      expect(headersOf(attached)).toEqual([
        "Content-Type: application/pdf",
        'Content-Disposition: attachment; filename="Q1 deck.pdf"',
        "Content-Transfer-Encoding: base64",
      ]);
      expect(Buffer.from(attached.split("\r\n\r\n")[1], "base64").equals(data)).toBe(true);
      expect(end).toBe("--\r\n");
      for (const line of mime.split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
    });

    it.each([
      ["a line break", "a.pdf\r\nBcc: evil@x.io\r\n\r\nhello.pdf"],
      ["a bare line feed", "a\nBcc: evil@x.io.pdf"],
      ["quotes", 'a"; name="b.exe".pdf'],
      ["a backslash", "a\\.pdf"],
      ["other alphabets", "介紹 Café.pdf"],
      ["half a character", "a\ud800.pdf"],
      ["great length", "é".repeat(200) + ".pdf"],
    ])("a name with %s stays one value of its own header", (_n, name) => {
      const mime = withFile(name);
      const parts = partsOf(mime);
      expect(parts).toHaveLength(4);
      const headers = headersOf(parts[2]);
      expect(headers.map((h) => h.split(":")[0])).toEqual(["Content-Type", "Content-Disposition", "Content-Transfer-Encoding"]);
      expect(mime).not.toMatch(/^Bcc:/m);
      expect(headers[1]).toMatch(/^Content-Disposition: attachment;( filename\*(\d+\*)?=[A-Za-z0-9%._'-]+;?)+$/);
      const value = [...headers[1].matchAll(/filename\*(?:\d+\*)?=([^;]+)/g)].map((m) => m[1]).join("");
      expect(decodeURIComponent(value.replace(/^UTF-8''/, ""))).toBe(Buffer.from(name.replace(/[\r\n]+/g, " "), "utf8").toString("utf8"));
      for (const line of mime.split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
    });

    it("a type that is not a plain one cannot add a header", () => {
      const headers = headersOf(partsOf(withFile("a.pdf", "application/pdf\r\nBcc: evil@x.io"))[2]);
      expect(headers[0]).toBe("Content-Type: application/octet-stream");
      expect(headers).toHaveLength(3);
    });
  });
});
