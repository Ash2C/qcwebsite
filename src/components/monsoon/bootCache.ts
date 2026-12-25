// The last answer to "which CRMs does this person have", kept in this browser so the app can show
// its screen the moment it opens instead of waiting for the server. The fresh answer always follows
// and replaces it. It holds the CRM names and roles, the person's name and the Claude chip state:
// never a contact, a to-do or a note. It is dropped whenever the passcode screen shows.
import type { ClaudeChipStatus } from "./claudeStatus";
import type { EstateInfo } from "./api";

const KEY = "monsoon.boot.v1";

export type Boot = {
  estates: EstateInfo[];
  person?: { id: string; name: string };
  customer?: { name: string };
  claude?: { status: ClaudeChipStatus };
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isEstate(v: unknown): v is EstateInfo {
  return (
    isObj(v) &&
    typeof v.key === "string" &&
    typeof v.label === "string" &&
    typeof v.defaultRole === "string" &&
    typeof v.available === "boolean" &&
    Array.isArray(v.roles) &&
    v.roles.every((r) => isObj(r) && typeof r.key === "string" && typeof r.label === "string")
  );
}

/** The stored answer, or null when there is none or it is not in the shape the app expects. */
export function readBoot(): Boot | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!isObj(parsed) || !Array.isArray(parsed.estates) || parsed.estates.length === 0 || !parsed.estates.every(isEstate)) return null;
    const person = parsed.person;
    if (person !== undefined && !(isObj(person) && typeof person.id === "string" && typeof person.name === "string")) return null;
    return parsed as Boot;
  } catch {
    return null;
  }
}

export function storeBoot(boot: Boot): void {
  try {
    const { estates, person, customer, claude } = boot;
    localStorage.setItem(KEY, JSON.stringify({ estates, person, customer, claude }));
  } catch {
    // Private mode or full storage: the app just opens the slower way next time.
  }
}

export function clearBoot(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored, nothing to drop
  }
}
