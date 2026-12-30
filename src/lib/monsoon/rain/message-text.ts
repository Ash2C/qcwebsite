// What a drafted message may name: a web address, an email address or an international phone number
// stays in only when the user gave it or has it on file. The model may have read any other in a mail
// or a note, or made it up. What is only likely to be one stays, and is named for the user to check. Pure.
import { domainToUnicode } from "node:url";
import { TLDS } from "./tlds";

export type Given = {
  /** The link the user attached. */
  link: string | null;
  /** The user's own words: the direction, the change, the to-do's title. */
  said: string;
  /** The contact's and company's names (these allow a bare domain only), and the company's websites. */
  names: string[];
  sites: string[];
  /** What is on the user's own page. */
  page: string;
};

type Hit = { kind: "address" | "number"; value: string; start: number; certain: boolean };

// A message is cut far below this; the rest is not looked at, and not kept.
const MAX_TEXT = 10_000;

// --- addresses, word by word ---------------------------------------------------------------------

// Chinese, Japanese, Korean and Thai are written without spaces, so a word also ends where they meet
// another script, and at their punctuation. Their full stop is a dot to a browser, but only between
// words that are not theirs: after one of theirs it ends a sentence.
const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}`;
// Characters that show nothing. They can sit inside a domain, and are dropped when it is opened.
const HIDDEN = String.raw`\p{Cf}\p{Default_Ignorable_Code_Point}`;
const THEIRS = String.raw`(?![${HIDDEN}])[${CJK}]`;
const OTHER = String.raw`(?!${THEIRS})[\p{L}\p{M}\p{N}${HIDDEN}]`;
const WORD_END = new RegExp(
  [
    String.raw`(?:(?!\ufeff)[\s|<>"\x60\u2012-\u2023\u2025-\u2027\u3001\u3003-\u303f\uff01-\uff0c\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff60\uff62-\uff65])+`,
    String.raw`(?<!${OTHER})[\u3002\uff61]|[\u3002\uff61](?!${OTHER})`,
    String.raw`(?<=${THEIRS})(?=${OTHER})|(?<=${OTHER})(?=${THEIRS})`,
  ].join("|"),
  "gu",
);
const DOT = /[.\u2024\uff0e\u3002\uff61]/;
// Labels joined by single dots, however many: an ellipsis is no part of a domain.
const LABEL = String.raw`[\p{L}\p{M}\p{N}${HIDDEN}_\u2010\u2011-]`;
const IS_THEIRS = new RegExp(`^${THEIRS}$`, "u");
const HOST_RUN = new RegExp(String.raw`(?<!${LABEL})${LABEL}+(?:${DOT.source}${LABEL}+)+`, "gu");
const OPENING = new Set("([{'*_");
const CLOSING = new Set(".,;:!?)]}'*_");

const ENDINGS = new Set([...TLDS].flatMap((t) => (t.startsWith("xn--") ? [t, domainToUnicode(t)] : [t])));
const ALL_HIDDEN = new RegExp(`[${HIDDEN}]`, "gu");
const plainHost = (s: string): string =>
  /^[\x20-\x7e]*$/.test(s) ? s.toLowerCase() : s.normalize("NFKC").replace(ALL_HIDDEN, "").replace(/[\u3002\uff61]/g, ".").toLowerCase();
const isEnding = (label: string): boolean => ENDINGS.has(plainHost(label).replace(/(?<!-)-+$/, ""));

const IP = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const TICKER = /^\d{4,6}\.[A-Z]{2}$/;
const EXCHANGE = /\.(?:TW|HK|SS|SZ|SI|KS)$/;
const FILE = /\.md$/i; // the one usual file ending that is also a top-level domain
const RUN_ON = new RegExp(String.raw`(?<=${DOT.source}[^._\u2010\u2011-]+)[_\u2010\u2011-][^.]*$`, "u");
const LIST_ITEM = new RegExp(String.raw`^\d{1,2}\.(?:\p{Lu}\p{Ll}+|[${CJK}]+)$`, "u");
const RUN_TOGETHER = /^[\p{L}\p{N}-]*\p{Ll}[.\u2024\uff0e\u3002\uff61]\p{Lu}\p{Ll}*$/u;
const NO_SENTENCE = /[.\u2024\uff0e\u3002\uff61](?:com|net|org|co|io|ai|info|biz|xyz|dev)$/i; // "Evil.Com" is no new sentence

/** A run of host characters as a domain with a real ending, or null. Words run into it are left out. */
function domainIn(run: string): string | null {
  const labels = run.split(DOT);
  while (labels.length > 2 && !isEnding(labels.at(-1)!) && /^\p{Lu}\p{Ll}+$/u.test(labels.at(-1)!)) labels.pop();
  return labels.length > 1 && isEnding(labels.at(-1)!) ? run.slice(0, labels.join(".").length) : null;
}

const mayHold = (s: string): boolean => DOT.test(s) || s.includes("://");

/** The address a word holds, which is the whole word; or else what is only likely to be one. */
function addressIn(word: string, start: number): Hit[] {
  const sure = (value: string): Hit[] => [{ kind: "address", value, start, certain: true }];
  const likely: Hit[] = [];
  if (!mayHold(word)) return likely;
  if (word.includes("://") || (/^www$/i.test(word.slice(0, 3)) && DOT.test(word[3] ?? ""))) return sure(word);
  // Not matchAll: it copies the pattern, which costs more than the search in a short word.
  HOST_RUN.lastIndex = 0;
  for (let m = HOST_RUN.exec(word); m; m = HOST_RUN.exec(word)) {
    const { 0: run, index } = m;
    const next = word[index + run.length] ?? "";
    const name = (value: string) => likely.push({ kind: "address", value, start: start + index, certain: false });
    if (IP.test(plainHost(run)) && (next === "/" || next === ":")) return sure(word);
    const domain = domainIn(run);
    if (domain === null) {
      // "evil.com-great": no domain as it stands, but some programs link its first part.
      if (domainIn(run.replace(RUN_ON, "")) !== null) name(run);
    } else if (TICKER.test(run) && !/[/?#:@]/.test(next) && word[index - 1] !== "@") {
      if (!EXCHANGE.test(run)) name(run);
    } else if (run !== word) return sure(word);
    else if (FILE.test(run) || ((LIST_ITEM.test(run) || RUN_TOGETHER.test(domain)) && !NO_SENTENCE.test(domain))) name(domain);
    else return sure(domain);
  }
  return likely;
}

/** A word without the brackets, quotes and punctuation around it. */
function trimmed(text: string, from: number, to: number): { word: string; start: number } {
  let start = from;
  let end = to;
  while (start < end && OPENING.has(text[start])) start += 1;
  while (end > start && CLOSING.has(text[end - 1])) end -= 1;
  if (end - start > 2 && text.slice(end - 2, end) === "'s") end -= 2;
  return { word: text.slice(start, end), start };
}

/** Every address in the text, in order. */
function addressHits(text: string): Hit[] {
  const out: Hit[] = [];
  if (!mayHold(text)) return out;
  let from = 0;
  const add = (to: number) => {
    const { word, start } = trimmed(text, from, to);
    out.push(...addressIn(word, start));
  };
  for (const m of text.matchAll(WORD_END)) {
    if (m.index > from) add(m.index);
    from = m.index + m[0].length;
  }
  add(text.length);
  return out;
}

// --- phone numbers -------------------------------------------------------------------------------

const DASH = String.raw`\-\u2010-\u2015`;
const GAP = String.raw`[ \t\u00a0\u2000-\u200d\u202f${HIDDEN}.${DASH}/]`;
const DATE = String.raw`(?:(?:19|20)\d\d[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./](?:19|20)\d\d)(?!\d)`;
const GROUP = new RegExp(String.raw`(${GAP}{0,3})(\(\p{Nd}{1,5}\)|\p{Nd}{1,16})(?!:\d)`, "uy");
// A leading + or 00, a leading 0 or area code in brackets, or groups joined by hyphens or dots.
const START = new RegExp(
  [
    String.raw`(?<plus>\((?=[+\uff0b]\p{Nd}{1,3}\))[+\uff0b]\p{Nd}{1,3}\)|(?<!\p{N}|(?:GMT|UTC) ?)[+\uff0b]|(?<=\p{N})[+\uff0b](?=\p{Nd})|(?<![\p{L}\p{N}]|\p{N}[ .,:'-])00(?= ?[1-9]))`,
    String.raw`(?<home>(?<![\p{L}\p{N}]|\p{N}[.,:/${DASH}])(?=0(?!\.|00)|\(\d{2,5}\)))`,
    String.raw`(?<joined>(?<![\p{L}\p{N}]|\p{N}[.,:/${DASH}])(?!${DATE})[1-9]\d{0,6}(?:[.${DASH}]\d{1,7})+(?![\p{L}\p{N}]|[/:,]\p{N}))`,
  ].join("|"),
  "gu",
);
const DATE_HERE = new RegExp(DATE, "y");
const countDigits = (s: string): number => (/^\d+$/.test(s) ? s.length : s.replace(/\P{Nd}/gu, "").length);

/** Where the number ends that goes on at `at`: before a date, and before a next number once it is long enough. */
function endOfNumber(text: string, at: number, digits: number): number {
  let last = 0;
  for (;;) {
    GROUP.lastIndex = at;
    const m = GROUP.exec(text);
    if (!m) return at;
    DATE_HERE.lastIndex = at + m[1].length;
    if (/[-./]/.test(text[GROUP.lastIndex] ?? "") && DATE_HERE.test(text)) return at;
    const n = countDigits(m[2]);
    const pairs = n <= 2 && n === last && digits + n <= 12;
    // "005930/000660" are two stock codes.
    if (/^00\d{2,4}$/.test(m[2]) && /(?<!\d)00\d{2,4}$/.test(text.slice(Math.max(0, at - 7), at))) return at;
    if (digits + n > 15 || (digits >= 10 && /\s/.test(m[1]) && !pairs)) return at;
    at += m[0].length;
    digits += n;
    last = n;
  }
}

const MONEY = String.raw`\p{Sc}|(?:USD|EUR|GBP|JPY|CNY|RMB|HKD|TWD|NTD|SGD|KRW|CHF|AUD)`;
const MONEY_BEFORE = new RegExp(String.raw`(?:${MONEY})\s?$`, "u");
const MONEY_AFTER = new RegExp(String.raw`^\s?(?:%|(?:${MONEY}|m|bn|million|billion|shares)(?!\p{L}))`, "u");
const DECIMAL = /^\+?\d{1,3}\.\d{1,2}(?![\d.])/;
const HAS_DATE = new RegExp(String.raw`(?<!\d)${DATE}`);
const THOUSANDS = /^\+?[1-9]\d{0,2}(?:([ .\u00a0])\d{3}\1\d{3}|(?:[ .\u00a0]\d{3})*[ .\u00a0]000[ .\u00a0]000)$/;
const CODES = /^\d{4,6}(?:\/\d{4,6})+$/; // "0050/2330/2317" are three share codes
const YEARS_AFTER_PLUS = /^[+\uff0b]\d{1,3} (?:19|20)\d\d[-\u2010-\u2015]20\d\d$/;
const TIMES = /^(?:[01]\d|2[0-4])[0-5]\d[-\u2010-\u2015](?:[01]\d|2[0-4])[0-5]\d(?!\d)/;

/** Two figures of one length that start alike, the higher last ("4501-4503"), or two years. */
function isRange(s: string): boolean {
  const m = /^(\d{4,7})[-\u2010-\u2015](\d{4,7})$/.exec(s);
  return m !== null && m[1].length === m[2].length && m[1] < m[2] && (m[1].slice(0, 2) === m[2].slice(0, 2) || /^(?:19|20)\d\d\D20\d\d$/.test(s));
}

function numbersIn(text: string): Hit[] {
  const out: Hit[] = [];
  START.lastIndex = 0;
  for (let m = START.exec(text); m; m = START.exec(text)) {
    const start = m.index;
    const certain = m.groups?.plus !== undefined;
    const joined = m.groups?.joined;
    const lead = m[0] === "00" ? 0 : countDigits(m[0]);
    const end = joined ? start + joined.length : endOfNumber(text, start + m[0].length, lead);
    START.lastIndex = Math.max(end, start + 1);
    const value = text.slice(start, end);
    const digits = countDigits(value) - (m[0] === "00" ? 2 : 0);
    if (digits < 8 || digits > 15 || DECIMAL.test(text.slice(start, start + 9)) || THOUSANDS.test(value) || CODES.test(value)) continue;
    const whole = /^\+?\d+$/.test(value) || joined !== undefined;
    if (whole && (MONEY_BEFORE.test(text.slice(Math.max(0, start - 5), start)) || MONEY_AFTER.test(text.slice(end, end + 10)))) continue;
    if (certain && YEARS_AFTER_PLUS.test(value)) continue;
    if (!certain && (TIMES.test(value) || HAS_DATE.test(value) || isRange(value))) continue;
    // One dot makes a decimal, unless it parts two groups of four; and an amount in thousands may be a range.
    if (joined && ((/^\d+\.\d+$/.test(value) && !/^\d{4}\.\d{4}$/.test(value)) || value.split(/[-\u2010-\u2015]/).every((v) => THOUSANDS.test(v)))) continue;
    out.push({ kind: "number", value, start, certain });
  }
  return out;
}

// --- the filter ----------------------------------------------------------------------------------

/** Every address and number in the text, in order. */
function hitsIn(text: string): Hit[] {
  const found = addressHits(text);
  let rest = "";
  let at = 0;
  for (const { start, value } of found) {
    rest += text.slice(at, start) + "\ue000".repeat(value.length);
    at = start + value.length;
  }
  return [...found, ...numbersIn(rest + text.slice(at))].sort((a, b) => a.start - b.start);
}

const digitsOf = (value: string): string => value.replace(/[^\p{Nd}]/gu, "").normalize("NFKC").replace(/^00/, "");

/** One form for the same address: case ignored where it means nothing, a path kept exactly. */
function sameAddress(value: string): string {
  const scheme = /^[a-z][a-z0-9+.-]{0,20}:\/\//i.exec(value)?.[0] ?? "";
  const path = value.slice(scheme.length).search(/[/?#]/);
  const end = path < 0 ? value.length : scheme.length + path;
  const rest = value.slice(end);
  return plainHost(value.slice(0, end)).replace(/^https:\/\//, "").replace(/^www\./, "") + (rest === "/" ? "" : rest);
}

const addressesIn = (text: string): string[] => addressHits(text).map((h) => h.value);

/** Every run of digits the user wrote, in whatever form. */
function givenNumbers(text: string): string[] {
  const out: string[] = [];
  const digit = /[+\uff0b(]?(?<!\p{Nd})\p{Nd}/gu;
  for (let m = digit.exec(text); m; m = digit.exec(text)) {
    const from = m.index + (/^[+\uff0b]/.test(m[0]) ? 1 : 0);
    const end = endOfNumber(text, from, 0);
    if (end > from) out.push(digitsOf(text.slice(from, end)));
    digit.lastIndex = Math.max(end, m.index + m[0].length);
  }
  return out.filter((n) => n.length >= 8);
}

const isSpace = (c: string | undefined): boolean => c === " " || c === "\t";
const JOINS = new RegExp(String.raw`^(?:${LABEL}|${DOT.source})$`, "u");
const ENDS_THERE = /[.,;:!?]+(?=$|(?!\ufeff)[\s)\]}"'])/y;

/**
 * Tidies the spot where something was taken out, between `left` and `text` from `at`: no empty
 * brackets, no double space, none before punctuation. Two words are never joined: that could make an address.
 */
function closeGap(left: string, text: string, at: number): [string, number] {
  let end = left.length;
  let to = at;
  const skip = () => {
    while (isSpace(left[end - 1])) end -= 1;
    while (isSpace(text[to])) to += 1;
  };
  skip();
  while (left[end - 1] === "(" && text[to] === ")") {
    end -= 1;
    to += 1;
    skip();
  }
  const spaced = end < left.length || to > at;
  const before = [...left.slice(Math.max(0, end - 2), end)].at(-1) ?? "\n";
  const after = String.fromCodePoint(text.codePointAt(to) ?? 10);
  ENDS_THERE.lastIndex = to;
  const tight = before === "\n" || after === "\n" || after === "\r" || ENDS_THERE.test(text);
  const joins = JOINS.test(before) && JOINS.test(after) && !(IS_THEIRS.test(before) && IS_THEIRS.test(after));
  return [left.slice(0, end) + (!tight && (spaced || joins) ? " " : ""), to];
}

/**
 * The text with every address and international number the user did not give taken out, what was taken
 * out, and what was left in for the user to check.
 */
export function onlyGiven(text: string, given: Given): { text: string; removed: string[]; check: string[] } {
  const own = `${given.said}\n${given.page}`;
  const allowed = new Set(addressesIn(own).map(sameAddress));
  // The website itself is allowed, no page on it.
  for (const s of given.sites) allowed.add(sameAddress(s.trim().replace(/^http:/i, "https:")).replace(/[/?#].*$/s, ""));
  const named = new Set(given.names.flatMap(addressesIn).map(sameAddress));
  const link = new Set(given.link === null ? [] : addressesIn(given.link));
  const numbers = new Set(givenNumbers(own));

  const isGiven = ({ kind, value }: Hit): boolean => {
    if (kind === "address") {
      const key = sameAddress(value);
      return link.has(value) || allowed.has(key) || (!/[/?#:]/.test(value) && named.has(key));
    }
    const digits = digitsOf(value);
    if (numbers.has(digits)) return true;
    // A number the user gave, written without its country code.
    const home = digits.replace(/^0/, "");
    return home.length >= 8 && [...numbers].some((n) => n.endsWith(home) && n.length - home.length <= 3);
  };

  const plain = text.slice(0, MAX_TEXT).replace(/\[([^[\]\n]*)\]\(([^\s()]+)\)/g, "$1 $2");
  const removed = new Set<string>();
  const check = new Set<string>();
  let out = "";
  let at = 0;
  for (const hit of hitsIn(plain)) {
    if (isGiven(hit)) continue;
    (hit.certain ? removed : check).add(hit.value);
    if (!hit.certain) continue;
    [out, at] = closeGap(out + plain.slice(at, hit.start), plain, hit.start + hit.value.length);
  }
  out += plain.slice(at);
  if (removed.size > 0) out = out.trim();
  return { text: out, removed: [...removed], check: [...check] };
}
