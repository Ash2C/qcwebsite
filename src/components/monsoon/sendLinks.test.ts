// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Help } from "@/lib/monsoon/todo-help";
import { copyText, copyWordsOnly, emailLink, isIOS, linkedinLink, openLink, sentOutcome, shareText, whatsappLink } from "./sendLinks";

type Message = Extract<Help, { kind: "message" }>;
const HARD = "Hi Anna & team,\n\n50% off? See #3 — 你好 👋\r\nRegards";

function params(link: string): URLSearchParams {
  return new URLSearchParams(link.slice(link.indexOf("?") + 1));
}

describe("copyWordsOnly", () => {
  const event = (target: EventTarget | null) => ({ target, clipboardData: { setData: vi.fn() } as unknown as DataTransfer, preventDefault: vi.fn() });

  it("puts only the marked words of a field on the clipboard", () => {
    const field = document.createElement("textarea");
    field.value = "Hi Anna,\n\nThanks.";
    field.setSelectionRange(0, 8);
    const e = event(field);
    copyWordsOnly(e);
    expect(vi.mocked(e.clipboardData.setData).mock.calls).toEqual([["text/plain", "Hi Anna,"]]);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it("leaves a copy of nothing to the browser", () => {
    const e = event(document.createElement("textarea"));
    copyWordsOnly(e);
    expect(e.preventDefault).not.toHaveBeenCalled();
  });
});

describe("emailLink", () => {
  it("builds a mailto with the subject and the body", () => {
    const link = emailLink("anna@acme.com", "Q1 deck", "Hi Anna") as string;
    expect(link).toBe("mailto:anna@acme.com?subject=Q1%20deck&body=Hi%20Anna");
  });

  it("leaves the subject out when there is none", () => {
    expect(emailLink("anna@acme.com", null, "Hi")).toBe("mailto:anna@acme.com?body=Hi");
  });

  it("keeps & # ? % new lines, emoji and Chinese intact", () => {
    const link = emailLink("anna@acme.com", "Re: 50% & more #1?", HARD) as string;
    // Decoded as a mail program does (percent-decoding, + is a plus).
    const query = link.slice(link.indexOf("?") + 1).split("&").map((kv) => kv.split("=").map(decodeURIComponent));
    expect(query).toEqual([
      ["subject", "Re: 50% & more #1?"],
      ["body", "Hi Anna & team,\r\n\r\n50% off? See #3 — 你好 👋\r\nRegards"],
    ]);
    expect(link).not.toMatch(/[\r\n #]/);
    const wa = whatsappLink("+65 9123 4567", HARD) as string;
    expect(decodeURIComponent(wa.slice(wa.indexOf("text=") + 5))).toBe("Hi Anna & team,\n\n50% off? See #3 — 你好 👋\nRegards");
  });

  it("refuses an address that could carry a second recipient", () => {
    expect(emailLink("a@b.co, c@d.co", "s", "b")).toBeNull();
    expect(emailLink("a@b.co?cc=x@y.co", "s", "b")).toBeNull();
    expect(emailLink("", "s", "b")).toBeNull();
  });

  it("opens the Gmail app, writing from the CRM's mailbox, when there is one", () => {
    const link = emailLink("anna@acme.com", "Q1 deck", "Hi & bye", "vf@fund.com") as string;
    expect(link.startsWith("googlegmail://co?")).toBe(true);
    const p = params(link);
    expect([p.get("to"), p.get("from"), p.get("subject"), p.get("body")]).toEqual(["anna@acme.com", "vf@fund.com", "Q1 deck", "Hi & bye"]);
  });
});

describe("isIOS", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", 5, true],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", 5, true], // an iPad asking for the desktop site
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", 0, false],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130", 0, false],
    ["Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile", 5, false],
  ])("isIOS for %s with %i touch points", (userAgent, maxTouchPoints, out) => {
    vi.stubGlobal("navigator", { userAgent, maxTouchPoints });
    expect(isIOS()).toBe(out);
  });
});

describe("whatsappLink", () => {
  it("builds a wa.me link from a number with its country code", () => {
    expect(whatsappLink("+65 9123 4567", "Hi Anna")).toBe("https://wa.me/6591234567?text=Hi%20Anna");
  });

  it("no WhatsApp link for a number without a country code", () => {
    expect(whatsappLink("9123 4567", "Hi")).toBeNull();
    expect(whatsappLink("+65 9123 4567 / +65 9000 0000", "Hi")).toBeNull();
  });
});

describe("linkedinLink", () => {
  const search = "https://www.linkedin.com/search/results/people/?keywords=Zo%C3%AB%20%26%20Co";
  it.each([
    ["https://www.linkedin.com/in/zoe", "https://www.linkedin.com/in/zoe"],
    ["https://linkedin.com/in/zoe", "https://linkedin.com/in/zoe"],
    ["https://sg.linkedin.com/in/zoe", "https://sg.linkedin.com/in/zoe"],
    [null, search],
    ["", search],
    ["linkedin.com/in/zoe", search],
    ["http://www.linkedin.com/in/zoe", search],
    ["https://notlinkedin.com/in/zoe", search],
    ["https://linkedin.com.evil.com/in/zoe", search],
    ["https://linkedin.com@evil.com/", search],
    ["https://evil.com/?u=linkedin.com", search],
    ["javascript:alert(1)//linkedin.com", search],
  ])("%s opens %s", (url, out) => expect(linkedinLink(url, "Zoë & Co")).toBe(out));
});

describe("copyText and openLink", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("copies at once, and says when it could not", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const copying = copyText("Hi");
    expect(writeText).toHaveBeenCalledWith("Hi");
    expect(await copying).toBe(true);
    writeText.mockRejectedValue(new Error("no"));
    expect(await copyText("Hi")).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(await copyText("Hi")).toBe(false);
  });

  it("opens a web page beside the app, and a mail link in place", () => {
    const opened: string[][] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      opened.push([this.href, this.target, this.rel]);
    });
    openLink("https://wa.me/6591234567?text=Hi");
    openLink("mailto:a@b.co?body=Hi");
    expect(opened).toEqual([["https://wa.me/6591234567?text=Hi", "_blank", "noopener noreferrer"], ["mailto:a@b.co?body=Hi", "", ""]]);
  });
});

describe("shareText", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the share sheet when there is one", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share });
    expect(await shareText("Hi")).toBe("shared");
    expect(share).toHaveBeenCalledWith({ text: "Hi" });
  });

  it("shareText copies when there is no share sheet", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(await shareText("Hi")).toBe("copied");
    expect(writeText).toHaveBeenCalledWith("Hi");
  });

  it("a share sheet the user closed is not a send, and nothing is copied", async () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { share: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { name: "AbortError" })), clipboard: { writeText } });
    expect(await shareText("Hi")).toBe("failed");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("fails when neither is there", async () => {
    vi.stubGlobal("navigator", {});
    expect(await shareText("Hi")).toBe("failed");
  });
});

describe("sentOutcome", () => {
  const base: Message = {
    kind: "message", channel: "email", subject: "Q1 deck", body: "Hi Anna,\nas promised here is the Q1 deck.",
    to: { name: "Anna Lee", email: "anna@acme.com", phone: null }, other: null, note: null,
  };
  const long = "word ".repeat(40).trim();

  it("an email is named by its subject", () => {
    expect(sentOutcome(base, "email")).toBe("Emailed Anna Lee: Q1 deck");
  });
  it("an email with no subject is named by how it starts", () => {
    expect(sentOutcome({ ...base, subject: null }, "email")).toBe("Emailed Anna Lee: Hi Anna, as promised here is the Q1 deck.");
  });
  it("a WhatsApp message is named by its first 80 characters on one line", () => {
    expect(sentOutcome({ ...base, body: long }, "whatsapp")).toBe(`WhatsApp to Anna Lee: ${long.slice(0, 80).trimEnd()}…`);
    expect(sentOutcome(base, "whatsapp")).toBe("WhatsApp to Anna Lee: Hi Anna, as promised here is the Q1 deck.");
  });
  it("a LinkedIn message is named by how it starts", () => {
    expect(sentOutcome({ ...base, subject: null }, "linkedin")).toBe("LinkedIn to Anna Lee: Hi Anna, as promised here is the Q1 deck.");
  });
  it("a blank subject is no name for an email", () => {
    expect(sentOutcome({ ...base, subject: " " }, "email")).toBe("Emailed Anna Lee: Hi Anna, as promised here is the Q1 deck.");
  });
  it("a shared message, or one with no recipient, is just Sent", () => {
    expect(sentOutcome(base, "share")).toBe("Sent: Hi Anna, as promised here is the Q1 deck.");
    expect(sentOutcome({ ...base, to: null }, "email")).toBe("Sent: Hi Anna, as promised here is the Q1 deck.");
  });
});
