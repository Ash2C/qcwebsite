import { describe, expect, it } from "vitest";
import { onlyGiven, type Given } from "./message-text";

const LINK = "https://docsend.com/view/abc";
const given = (over: Partial<Given> = {}): Given => ({ link: null, said: "", names: [], sites: [], page: "", ...over });
const filter = (text: string, over: Partial<Given> = {}) => onlyGiven(text, given(over));

describe("onlyGiven", () => {
  it.each([
    "https://evil.com/x?a=1",
    "http://evil.com",
    "ftp://evil.com/x",
    "https://10.0.0.1/x",
    "www.evil.com",
    "evil.com",
    "Evil.Com",
    "acme-invest.com",
    "sub.acme-invest.co.uk/x",
    "evil.com?x=1",
    "evil.com:8080/x",
    "évil.com",
    "https://évil.com/x",
    "пример.рф",
    "例子.中国",
    "https://例子.中国/x",
    "xn--e1afmkfd.xn--p1ai",
    "anna@evil.com",
    "anna.lee+x@mail.evil.com",
    "+65 9123 4567",
    "+1 (415) 555-1234",
    "+49 30/12345678",
    "+65/9123/4567",
    "(+65)/9123/4567",
    "＋65/9123/4567",
    "0049 30/12345678",
    "0049/3012 345678",
    "0044 20 7946 0958",
    "+6591234567",
    "(+65) 9123 4567",
    "＋65 9123 4567",
    "+886 912 345 678",
    "+61 412 345 678",
    "+886 912 345 000",
    "+380 44 123 45 67",
    "＋886-912-345-678",
    "1.Com",
    "365.Top",
    "8823.Xyz",
    "X.Link",
    "T.Me",
    "EVIL.COM",
    "evil．com",
    "evil。com",
    "evil．com/x",
    "10.0.0.1/x",
    "10.0.0.1:8080/x",
    "evil.com/x.pdf",
    "evil.com?x=.pdf",
    "evil.com/#.pdf",
    "and.or/https://evil.com",
    "and.or?evil.com/x",
    "a.b.c.d.e.f.g.h.i.j.evil.com",
    "evil.com-",
    "x...evil.com",
    "evil\u200b.com",
    "evil\ufe0f.com",
    "evil.c\u034fom",
    "evil.com\ufe0f",
    "evil\ufeff.com",
    "evil\u115f.com",
    "evil\ufe0f\u3002com",
    "1688.CO/x",
    "anna@1688.CO",
    "evil\u2024com",
    "notes.md/x",
    "2330.TW/x",
    "anna@evil.It",
    "sub.evil.Site",
    "mailto:anna@evil.com",
    "acme.com,evil.com",
  ])("removes %s and names it", (x) => {
    expect(filter(`Hi Anna, see ${x}, thanks.`)).toEqual({ text: "Hi Anna, see, thanks.", removed: [x], check: [] });
  });

  it.each([
    "We raised US$10,000,000 (+12.5%) by 23.12.2026.",
    "On 2026-12-28 at 10:00 23.12.2026, e.g. at 5 p.m. in the U.S. or the U.K.",
    "i.e. 1.5bn vs. 2.3x, Ph.D. No.5",
    "J.P.Morgan and St. James",
    "+10,000,000 or +1.250.000 more",
    "1.First point, 2.Second point",
    "The file is Traxo deck.pdf, model.xlsx too.",
    "Ends here...\n\nBest,\nVincent",
    "great.We should",
    "yes.Then left",
    "St.Gallen",
    "deck.thanks",
    "謝謝。AI產業很強。台灣市場也是。IT 部門",
    "+12.5 2026-12-28",
    "up +5 (2025-2026 100)",
    "12.5 13.75 14.25 15.5",
    "+1 000 000 000",
    "2025-2026, 2025–2026 and 2026/12/28",
    "from 2026-12-28 - 2027-01-03, or 28.12.-31.12.2026, or 28-31.12.2026",
    "12/28/2026 10.30",
    "10,000,000 and 10.000.000 and +10 000 000 and 10 000 000",
    "10,000,000-12,000,000 or 10 000 000 - 12 000 000",
    "US$10000000, 10000000 USD, NT$ 100000000, €10000000, TWD 100000000",
    "10000000 million, 12345678 bn, 100000000元",
    "Traxo 20261228.pdf",
    "Tue 5 Jan 2027 1500 HKT works.",
    "28 Dec 2026 1400-1500",
    "ISIN TW0002330008",
    "US0378331005",
    "USD 10000000-15000000",
    "12/28/2026-01/05/2027",
    "FY2024/25-2025/26",
    "0900-1000 HKT",
    "UTC+8 0900-1000",
    "Suite 4501-4503",
    "Invoice 20261228 for 100000000",
    "Invoice 00123456",
    "2330.TW, 0700.HK and 2330.TW,2317.TW",
    "deck.pdf",
    "600519.SS, 000001.SZ, 1155.SI and 005930.KS",
    "005930/000660 pay",
    "005930/000660",
    "00878/00919",
    "0050/2330/2317",
    "0050/0056/2330/2317/2454, up 12",
    "ETFs 00878/00919 pay, as do 0050/0056/00878",
    "Growth was +15 2025-2026",
    "500+ 2025-2026",
    "9123 4567 or 91234567",
    "10.30-11.45 at 12.25-13.75",
    "+20000000 TWD and +12.5 13.75 14.25",
    "Hello...It was",
    "謝謝.我們明天見",
    "你好，謝謝。我們明天見。",
  ])("leaves %s alone", (text) => {
    expect(filter(text)).toEqual({ text, removed: [], check: [] });
  });

  it.each([
    "0912 345 678",
    "0912345678",
    "(415) 555-1234",
    "415-555-1234",
    "415.555.1234",
    "02-2345-6789",
    "030/12345678",
    "9123-4567",
    "01.23.45.67.89",
    "Thanks.Best",
    "1688.CO",
    "8888.CC",
    "notes.md",
    "1.Next",
    "evil.com-great",
    "evil.com_x",
    "great.It",
  ])("keeps %s and names it to check", (x) => {
    for (const text of [`Hi Anna, see ${x}, thanks.`, `See (${x}).`]) expect(filter(text)).toEqual({ text, removed: [], check: [x] });
  });

  it("stops at Chinese text beside an address", () => {
    expect(filter("請看evil.com謝謝")).toEqual({ text: "請看謝謝", removed: ["evil.com"], check: [] });
    expect(filter(`請看${LINK}，謝謝`, { link: LINK })).toEqual({ text: `請看${LINK}，謝謝`, removed: [], check: [] });
  });

  it("keeps what the user wrote, as they wrote it", () => {
    const said = "Point her to https://Traxo.com/Deck?v=2 or acme.com, mail bob@fund.com or call +65 9123-4567.";
    for (const x of ["https://Traxo.com/Deck?v=2", "acme.com", "bob@fund.com", "+65 9123 4567"]) {
      expect(filter(`See ${x}.`, { said }), x).toEqual({ text: `See ${x}.`, removed: [], check: [] });
    }
    for (const x of ["https://traxo.com/deck?v=2", "https://Traxo.com/Deck?v=3", "acme.com/x", "fund.com", "xbob@fund.com", "+65 9123 4568"]) {
      expect(filter(`See ${x}.`, { said }).removed, x).toEqual([x]);
    }
  });

  it("keeps the given link, and nothing that only starts like it", () => {
    expect(filter(`Here (${LINK}).`, { link: LINK })).toEqual({ text: `Here (${LINK}).`, removed: [], check: [] });
    expect(filter(`[deck](${LINK})`, { link: LINK }).text).toBe(`deck ${LINK}`);
    for (const x of [`${LINK}def`, `${LINK}?u=1`]) expect(filter(x, { link: LINK })).toEqual({ text: "", removed: [x], check: [] });
  });

  it("takes each number whole, and nothing of its neighbours", () => {
    expect(filter("In 2026-12-28 0912 345 678 or +65 9123 4567 +65 8000 1111, 12.5 up")).toEqual({
      text: "In 2026-12-28 0912 345 678 or, 12.5 up",
      removed: ["+65 9123 4567", "+65 8000 1111"],
      check: ["0912 345 678"],
    });
    for (const next of ["1500 HKT", "2026-12-28", "10:00", "5 Jan", "12.5 up", "20261228"]) {
      expect(filter(`On +65 9123 4567 ${next}`), next).toEqual({ text: `On ${next}`, removed: ["+65 9123 4567"], check: [] });
    }
  });

  it("makes no address by taking one out", () => {
    for (const [text, left] of [
      ["evil( https://x.com ).com", "evil .com"],
      ["evil https://x.com .com", "evil .com"],
      ["evil+6591234567 .com", "evil .com"],
      ["evil.( https://x.com )com", "evil. com"],
      ["evil https://x.com ( https://y.com ) .com", "evil .com"],
    ]) {
      const once = filter(text);
      expect(once.text, text).toBe(left);
      expect(filter(once.text), text).toEqual({ text: left, removed: [], check: [] });
    }
  });

  it("tidies only where something was taken out", () => {
    expect(filter("f()  is  here ,  see evil.com .\n  Next ( )  line")).toMatchObject({ text: "f()  is  here ,  see.\n  Next ( )  line" });
    expect(filter("One evil.com\nTwo\nevil.com three (evil.com, or not)").text).toBe("One\nTwo\nthree (, or not)");
  });

  it("names each of two in one word", () => {
    expect(filter("+6591234567+6581234567")).toEqual({ text: "", removed: ["+6591234567", "+6581234567"], check: [] });
    expect(filter("1688.CO,8888.CC").check).toEqual(["1688.CO", "8888.CC"]);
    expect(filter("Notes.md", { said: "send Notes.md" }).check).toEqual([]);
  });

  it("takes an address out of what is run into it", () => {
    expect(filter("evil.com.Thanks")).toEqual({ text: ".Thanks", removed: ["evil.com"], check: [] });
    expect(filter("Booking.com's and Booking.com.Thanks", { names: ["Booking.com"] }).removed).toEqual([]);
    expect(filter("great.It/x").removed).toEqual(["great.It/x"]);
    expect(filter('<a href="https://evil.com">deck</a>').removed).toEqual(["https://evil.com"]);
  });

  it("keeps a number the user gave, also without its country code", () => {
    const said = "call +886 912 345 678 or 9123 4567";
    for (const x of ["+886-912-345-678", "0912 345 678", "9123-4567"]) expect(filter(`On ${x}.`, { said }), x).toEqual({ text: `On ${x}.`, removed: [], check: [] });
    expect(filter("On +65 9123 4567.", { said }).removed).toEqual(["+65 9123 4567"]);
    expect(filter("On +49 30 12345678 or +49 30/12345678.", { said: "call +49 30/12345678" }).removed).toEqual([]);
    expect(filter("On 0912 345 679.", { said }).check).toEqual(["0912 345 679"]);
  });

  it("keeps the website on file in each plain form, and no page on it", () => {
    for (const sites of [["acme.com"], ["https://www.acme.com/"], ["http://acme.com/about"]]) {
      for (const x of ["acme.com", "www.acme.com", "https://acme.com", "https://acme.com/", "https://www.acme.com", "https://www.acme.com/"]) {
        expect(filter(`See ${x} now`, { sites }), x).toEqual({ text: `See ${x} now`, removed: [], check: [] });
      }
      for (const x of ["acme.com/pay", "https://acme.com/pay", "www.acme.com?x=1", "https://acme.com:8080", "https://pay.acme.com", "https://acme.com.evil.com"]) {
        expect(filter(`See ${x} now`, { sites }).removed, x).toEqual([x]);
      }
    }
    expect(filter("See https://acme.com/pay", { sites: ["acme.com"], said: "use https://acme.com/pay" }).removed).toEqual([]);
  });

  it("keeps a bare domain from the name or website on file, but no page on it", () => {
    const file = { names: ["Anna Lee", "Booking.com"], sites: ["https://www.acme-invest.com/about"] };
    expect(filter("Booking.com and acme-invest.com", file).removed).toEqual([]);
    expect(filter("booking.com/x and www.acme-invest.com/pay", file).removed).toEqual(["booking.com/x", "www.acme-invest.com/pay"]);
  });

  it("keeps what is on the user's own page", () => {
    const page = "vincent@01.co\n+886 912 345 678\nhttps://01.co";
    expect(filter("Vincent\nvincent@01.co\n+886 912 345 678\n01.co", { page }).removed).toEqual([]);
  });

  it("names each once", () => {
    expect(filter("evil.com and evil.com").removed).toEqual(["evil.com"]);
  });

  const LONG = 60_000;
  it.each([
    ["open brackets", "[".repeat(LONG)],
    ["closing brackets after an address", `https://evil.com/${")".repeat(LONG)}`],
    ["round brackets", "(".repeat(LONG)],
    ["spaces", `(${" ".repeat(LONG)}`],
    ["letters", "a".repeat(LONG)],
    ["dotted letters", "a.".repeat(LONG / 2)],
    ["at signs", "x@".repeat(LONG / 2)],
    ["digits", "1".repeat(LONG)],
    ["spaced digits", "1 ".repeat(LONG / 2)],
    ["grouped digits", "1.234 ".repeat(LONG / 6)],
    ["dashes", "1-".repeat(LONG / 2)],
    ["Chinese", "你".repeat(LONG)],
    ["letters before a dot", `${"a".repeat(LONG)}.`],
    ["hyphens before a letter", `x.${"-".repeat(LONG)}a`],
    ["plus signs", "+1".repeat(LONG / 2)],
    ["hyphens", "a-".repeat(LONG / 2)],
    ["domains", "a.com ".repeat(LONG / 6)],
    ["schemes", "a:/".repeat(LONG / 3)],
  ])("60,000 characters of %s take under 200 ms, in the text and in all that is given", (_n, long) => {
    filter("warm up evil.com");
    for (const run of [() => filter(long), () => filter(long, { said: long, page: long, names: [long], sites: [long] })]) {
      // The fastest of three: the other test files run at the same time.
      const times = [0, 1, 2].map(() => {
        const start = performance.now();
        run();
        return performance.now() - start;
      });
      expect(Math.min(...times)).toBeLessThan(200);
    }
  });
});
