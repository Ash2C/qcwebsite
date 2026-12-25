// Every contact page of a CRM, kept in this browser's database (IndexedDB, which has room for all
// of them) so a contact opens at once even the first time. pageSync fills it in the background;
// each page that is opened is put here too. The fresh page always follows and replaces what is
// shown. Dropped, with everything else kept, whenever the passcode screen shows.
import type { Profile } from "@/lib/monsoon/contacts";

const DB_NAME = "monsoon-kept";
const STORE = "pages";

export type PageTarget = { memberId?: string; personId?: string; orgId?: string };
type Row = { id: string; profile: Profile };

/** False where the browser has no database (or forbids it): nothing is kept and nothing is read. */
export function pagesSupported(): boolean {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
}

const idOf = (estate: string, kind: "m" | "p" | "o", id: string) => `${estate}|${kind}:${id}`;

function targetId(estate: string, t: PageTarget): string | null {
  if (t.memberId) return idOf(estate, "m", t.memberId);
  if (t.personId) return idOf(estate, "p", t.personId);
  if (t.orgId) return idOf(estate, "o", t.orgId);
  return null;
}

/**
 * Every id a page can be opened by: its own person or company id, and the member id when the
 * membership is its own (a person shown with their company's membership is not that member's page).
 */
function idsOf(estate: string, p: Profile): string[] {
  const ids: string[] = [];
  if (p.kind === "person" && p.personId) ids.push(idOf(estate, "p", p.personId));
  if (p.kind === "company" && p.orgId) ids.push(idOf(estate, "o", p.orgId));
  if (p.member && p.memberOf === "self") ids.push(idOf(estate, "m", p.member.memberId));
  return ids;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("blocked"));
  });
}

/** Runs `work` in one transaction and resolves when it has completed; the database is closed after. */
async function within<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** The kept page for what is being opened, or null. Never throws. */
export async function readPage(estate: string, target: PageTarget): Promise<Profile | null> {
  const id = targetId(estate, target);
  if (id === null || !pagesSupported()) return null;
  try {
    const row = (await within<Row | undefined>("readonly", (store) => store.get(id))) as Row | undefined;
    return row && typeof row.profile === "object" && row.profile !== null ? row.profile : null;
  } catch {
    return null;
  }
}

/** Keeps these pages under every id they can be opened by. Never throws. */
export async function keepPages(estate: string, profiles: Profile[]): Promise<void> {
  if (profiles.length === 0 || !pagesSupported()) return;
  try {
    await within("readwrite", (store) => {
      for (const profile of profiles) for (const id of idsOf(estate, profile)) store.put({ id, profile } satisfies Row);
    });
  } catch {
    // Private mode or no room: the page just opens the slower way.
  }
}

/** A contact that is gone is not shown again. Never throws. */
export async function dropPage(estate: string, target: PageTarget): Promise<void> {
  const id = targetId(estate, target);
  if (id === null || !pagesSupported()) return;
  try {
    await within("readwrite", (store) => void store.delete(id));
  } catch {
    // nothing kept, nothing to drop
  }
}

/** Drops every kept page of every CRM. Never throws. */
export async function clearPages(): Promise<void> {
  if (!pagesSupported()) return;
  try {
    await within("readwrite", (store) => void store.clear());
  } catch {
    // nothing kept, nothing to drop
  }
}
