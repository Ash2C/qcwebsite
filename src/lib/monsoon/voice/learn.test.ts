import { describe, expect, it, vi } from "vitest";
import type { GmailMessage } from "../gmail/client";
import { describeStyle, learnedText, ownWords, sampleOf } from "./learn";
import { failedChecks, toVoice } from "./styles";

const LONG = "Hi Anna,\n\nGood to see you at the dinner. Would a call in the second week of January suit you?\n\nBest,\nSam";
const mail = (over: Partial<GmailMessage> & { to?: string; cc?: string; subject?: string } = {}): GmailMessage => ({
  id: "m", threadId: "t", text: LONG, labelIds: ["SENT"], internalDate: 1,
  headers: { from: "sam@own.com", to: over.to ?? "Anna <Anna@acme.com>", cc: over.cc ?? "", date: "", subject: over.subject ?? "A call", "message-id": "" },
  ...over,
});
const CONTACTS = new Set(["anna@acme.com", "pat@own.com"]);
const take = (m: GmailMessage) => sampleOf(m, CONTACTS, ["own.com"]);

describe("ownWords", () => {
  it.each([
    ["> quoted"], ["On Sat, 14 Nov 2026 at 17:42 Anna wrote:"], ["On Sat, 14 Nov 2026 at 17:42, Anna Lee\n<anna@acme.com> wrote:"],
    ["-----Original Message-----"], ["From: Anna <anna@acme.com>"], ["--\nSam Example\nPartner"],
  ])("cuts what follows %j", (rest) => expect(ownWords(`Thanks.\n\n${rest}\nold text`)).toBe("Thanks."));

  it("keeps a sentence that only starts with On", () => {
    expect(ownWords("On Friday I can do 3pm.\nLet me know.")).toBe("On Friday I can do 3pm.\nLet me know.");
  });
});

describe("sampleOf", () => {
  it("takes a sent mail to a contact", () => expect(take(mail())).toEqual({ to: "anna@acme.com", sample: { subject: "A call", reply: false, text: LONG } }));

  it.each<[string, Parameters<typeof mail>[0]]>([
    ["received", { labelIds: ["INBOX"] }], ["a draft", { labelIds: ["SENT", "DRAFT"] }], ["to a stranger", { to: "x@y.com" }], ["to a colleague", { to: "pat@own.com" }],
    ["to many", { cc: "a@b.com, c@b.com, d@b.com, e@b.com" }], ["forwarded", { subject: "Fwd: news" }], ["an invitation", { subject: "Invitation: call" }], ["very short", { text: "Thanks!" }],
  ])("passes over one that is %s", (_, over) => expect(take(mail(over))).toBeNull());
});

describe("learnedText", () => {
  it("writes the habits by type, without addresses, numbers, amounts or links", () => {
    const text = learnedText({
      always: ["Opens with Hi and the first name", "Mail anna@acme.com", "Raised $200m"],
      types: [{ type: "Follow-up", when: "No answer after a week", opening: "", length: "Two sentences", tone: "see https://x.com", order: "", asking: "Call 91234567", closing: "Best," }, { type: "Empty" }, null],
    });
    expect(text).toBe("## In every email\n- Opens with Hi and the first name\n\n## Follow-up\n- When: No answer after a week\n- Length: Two sentences\n- Closes: Best,");
  });

  it("is null when nothing was found", () => expect([learnedText(null), learnedText({ always: "x", types: [{}] })]).toEqual([null, null]));
});

describe("describeStyle", () => {
  it("sends the mails as data and refuses a cut-off answer", async () => {
    const create = vi.fn().mockResolvedValue({ stop_reason: "end_turn", content: [{ type: "text", text: '{"always":["Short"],"types":[]}' }] });
    expect(await describeStyle({ create }, [take(mail())!.sample], 1000)).toBe("## In every email\n- Short");
    expect(create.mock.calls[0][0].system).not.toContain("Anna");
    create.mockResolvedValue({ stop_reason: "max_tokens", content: [] });
    await expect(describeStyle({ create }, [], 1000)).rejects.toThrow();
  });
});

describe("styles", () => {
  it("sorts the rows and drops what is empty or unknown", () => {
    expect(toVoice([
      { style: "general", rules: " Short. ", checks: "no", learned: null }, { style: "email", rules: " ", checks: [], learned: "Hi" }, { style: "fax", rules: "x", checks: [], learned: null },
    ])).toEqual({ general: "Short.", styles: {}, learned: { email: "Hi" }, checks: [] });
  });

  it("names each phrase once and passes over a pattern it cannot read", () => {
    const checks = [{ pattern: "[—–]", flags: "", label: "[—–]" }, { pattern: "(", flags: "", label: "broken" }, { pattern: "touch base", flags: "i", label: "touch base" }];
    expect(failedChecks(checks, "Touch base — soon — ok")).toEqual(["—", "Touch base"]);
  });
});
