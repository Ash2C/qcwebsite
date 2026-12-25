// The last To do list and the last plain Contacts list of each CRM, kept in this browser so the tabs
// can show them the moment they open. The fresh answer always follows and replaces them. Unlike
// bootCache this does hold contact names and to-dos, which the user agreed to keep on the phone; it
// is dropped whenever the passcode screen shows. Bump the key when the shape of a row changes.
import type { Profile } from "@/lib/monsoon/contacts";
import type { ContactsReply, Nudges, Todo } from "./api";
import { clearPages } from "./pageStore";
import { clearSyncMarks } from "./pageSync";

const KEY = "monsoon.kept.v1";
// Larger than any real list; a list past this is simply not kept.
const MAX_CHARS = 1_500_000;

export type KeptTodos = { open: Todo[]; done: Todo[]; nudges?: Nudges };
type KeptEstate = { todos?: KeptTodos; contacts?: ContactsReply };
type Kept = Record<string, KeptEstate>;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isRows = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isObj);

function readAll(): Kept {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return isObj(parsed) ? (parsed as Kept) : {};
  } catch {
    return {};
  }
}

function change(estate: string, fn: (kept: KeptEstate) => KeptEstate): void {
  try {
    const all = readAll();
    all[estate] = fn(isObj(all[estate]) ? all[estate] : {});
    const text = JSON.stringify(all);
    if (text.length <= MAX_CHARS) localStorage.setItem(KEY, text);
  } catch {
    // Private mode or full storage: the tab just opens the slower way next time.
  }
}

/** The kept To do list of one CRM, or null when there is none or it is not in the shape the tab expects. */
export function readKeptTodos(estate: string): KeptTodos | null {
  const t = readAll()[estate]?.todos;
  if (!isObj(t) || !isRows(t.open) || !isRows(t.done)) return null;
  if (![...t.open, ...t.done].every((row) => typeof row.id === "string" && typeof row.title === "string")) return null;
  if (t.nudges !== undefined && !(isObj(t.nudges) && isRows(t.nudges.noNextStep) && isRows(t.nudges.quiet))) return null;
  return t as KeptTodos;
}

export function storeKeptTodos(estate: string, todos: KeptTodos): void {
  const { open, done, nudges } = todos;
  change(estate, (kept) => ({ ...kept, todos: { open, done, nudges } }));
}

/** The kept plain Contacts list of one CRM (no search, no filter), or null. */
export function readKeptContacts(estate: string): ContactsReply | null {
  const c = readAll()[estate]?.contacts;
  if (!isObj(c) || !isRows(c.contacts)) return null;
  return c as ContactsReply;
}

export function storeKeptContacts(estate: string, reply: ContactsReply): void {
  const { contacts, total, groupFilter, allShown } = reply;
  change(estate, (kept) => ({ ...kept, contacts: { contacts, total, groupFilter, allShown } }));
}

// --- contact pages -------------------------------------------------------------------------------
// The contact pages opened most recently are kept here too, newest first, because this store can
// be read at once, before the first paint. Every other page is in pageStore, which holds them all
// but answers a moment later.

const PROFILES_KEY = "monsoon.kept.profiles.v1";
const MAX_PROFILES = 60;
// With the lists above this stays inside the smallest storage a phone browser allows.
const MAX_PROFILE_CHARS = 800_000;

export type ProfileTarget = { memberId?: string; personId?: string; orgId?: string };
type KeptProfile = { id: string; profile: Profile };

const profileId = (estate: string, t: ProfileTarget) => `${estate}|${t.memberId ?? ""}|${t.personId ?? ""}|${t.orgId ?? ""}`;

function readProfiles(): KeptProfile[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PROFILES_KEY) ?? "null");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is KeptProfile => isObj(e) && typeof e.id === "string" && isObj(e.profile));
  } catch {
    return [];
  }
}

function writeProfiles(list: KeptProfile[]): void {
  try {
    let kept = list.slice(0, MAX_PROFILES);
    let text = JSON.stringify(kept);
    // Too large: the oldest half goes, until it fits.
    while (text.length > MAX_PROFILE_CHARS && kept.length > 0) {
      kept = kept.slice(0, Math.floor(kept.length / 2));
      text = JSON.stringify(kept);
    }
    localStorage.setItem(PROFILES_KEY, text);
  } catch {
    // Private mode or full storage: the page just opens the slower way next time.
  }
}

/** The kept page of one contact, or null. */
export function readKeptProfile(estate: string, target: ProfileTarget): Profile | null {
  const id = profileId(estate, target);
  return readProfiles().find((e) => e.id === id)?.profile ?? null;
}

export function storeKeptProfile(estate: string, target: ProfileTarget, profile: Profile): void {
  const id = profileId(estate, target);
  writeProfiles([{ id, profile }, ...readProfiles().filter((e) => e.id !== id)]);
}

/** A contact that is gone is not shown again. */
export function dropKeptProfile(estate: string, target: ProfileTarget): void {
  const id = profileId(estate, target);
  const all = readProfiles();
  if (all.some((e) => e.id === id)) writeProfiles(all.filter((e) => e.id !== id));
}

export function clearKept(): void {
  try {
    localStorage.removeItem(PROFILES_KEY);
    localStorage.removeItem(KEY);
    clearSyncMarks();
    void clearPages();
  } catch {
    // nothing stored, nothing to drop
  }
}
