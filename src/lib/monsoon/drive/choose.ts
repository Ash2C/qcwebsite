// Which files in Ready to send may be proposed for a contact. One whose name carries someone else's
// name is left out: the wrong contact's file must never be suggested. Pure.
import { MAX_DRIVE_FILE } from "../rain/types";
import type { DriveFile } from "./client";
import { sendable } from "./folder";

export { MAX_DRIVE_FILE };

type Contact = { name: string; company: string | null } | null;

const MIN_WORD = 4;
/** Words of files, months included, that are nobody's name even when the CRM has them. */
const FILE_WORDS = new Set(
  ("deck pitch introduction presentation draft final copy version " +
    "january february march april june july august sept september october november december").split(" "),
);
/** Words of businesses that tell no two of them apart. */
const BUSINESS_WORDS = new Set(
  ("capital capitals group groups partner partners holding holdings fund funds asset assets management investment investments investors " +
    "global international company companies corporation limited venture ventures equity equities securities finance financial advisors advisers advisory associates").split(" "),
);
/** Scripts that write names without spaces: a run of two or more counts as a word. */
const RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}ー]{2,}/gu;

/** Letters whose mark is part of them, so normalizing does not take it off. */
const MARKED: Record<string, string> = { ø: "o", Ø: "O", ł: "l", Ł: "L", đ: "d", Đ: "D", ı: "i", ß: "ss", æ: "ae", Æ: "AE", œ: "oe", Œ: "OE" };
const plain = (s: string): string => s.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[øØłŁđĐıßæÆœŒ]/g, (c) => MARKED[c]).normalize("NFC");
const runsIn = (s: string): string[] => plain(s).match(RUN) ?? [];

/** The words that can be a name, lower-cased; "TraxoFalcon" and "Falcon2026" give their parts too. */
function wordsIn(s: string): string[] {
  const text = plain(s).replace(RUN, " ");
  const parts = text
    .replace(/(\p{Ll})(?=\p{Lu})|(\p{Lu})(?=\p{Lu}\p{Ll})|(\p{L})(?=\p{N})|(\p{N})(?=\p{L})/gu, "$& ");
  const all = `${text} ${parts}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return all.filter((w) => w.length >= MIN_WORD && /\p{L}/u.test(w) && !FILE_WORDS.has(w) && !BUSINESS_WORDS.has(w));
}

type Index = { words: Set<string>; runs: Set<string>; unspaced: string[] };
// A plan compares hundreds of files with the same thousands of names, so these are read once.
const indexes = new WeakMap<string[], Index>();

function indexOf(crmNames: string[]): Index {
  const known = indexes.get(crmNames);
  if (known) return known;
  const index: Index = {
    words: new Set(crmNames.flatMap(wordsIn)),
    runs: new Set(crmNames.flatMap(runsIn)),
    unspaced: crmNames.filter((name) => runsIn(name).length > 0).map(plain),
  };
  indexes.set(crmNames, index);
  return index;
}

/**
 * Whether a file's name has a word of a name in this CRM that is neither the contact's nor the user's.
 * However many there have it: a file wrongly held back can still be chosen, one wrongly proposed may be sent.
 */
export function foreignName(fileName: string, contact: Contact, crmNames: string[], own: string[]): boolean {
  const { words, runs, unspaced } = indexOf(crmNames);
  const theirs = [contact?.name ?? "", contact?.company ?? "", ...own];

  const title = fileName.replace(/\.[a-z]+$/i, "");
  const known = new Set(theirs.flatMap(wordsIn));
  if (wordsIn(title).some((word) => !known.has(word) && words.has(word))) return true;

  // Without spaces a name is found as a part: the CRM's in the file's, or the file's in the CRM's.
  const written = runsIn(title);
  if (written.length === 0) return false;
  const mine = theirs.map(plain).join(" ");
  const named = [...written.filter((w) => unspaced.some((name) => name.includes(w))), ...[...runs].filter((run) => written.some((w) => w.includes(run)))];
  return named.some((run) => !mine.includes(run));
}

const stem = (name: string): string => name.replace(/\.[a-z]+$/i, "").trim().toLowerCase();
const isPdf = (file: DriveFile): boolean => /\.pdf$/i.test(file.name.trim());

/** The files that may be proposed for this contact: newest first, and a PDF before other types of the same name. */
export function offerable(files: DriveFile[], contact: Contact, crmNames: string[], own: string[]): DriveFile[] {
  const fit = files
    .filter((file) => sendable(file) && file.size <= MAX_DRIVE_FILE && !foreignName(file.name, contact, crmNames, own))
    .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
  const byName = new Map<string, DriveFile[]>();
  for (const file of fit) byName.set(stem(file.name), [...(byName.get(stem(file.name)) ?? []), file]);
  return [...byName.values()].flatMap((same) => same.sort((a, b) => Number(isPdf(b)) - Number(isPdf(a))));
}
