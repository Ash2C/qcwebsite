// What the CRM holds on a to-do's person or company, read the same way when a result is made and when
// its changes are prepared. Pure.
import type { DetailField } from "../ask/proposal";
import type { ContactDetail } from "../ask/queries";
import type { SubjectRead } from "../research-subject";
import type { PersonPlace } from "./types";

/** The details that can be changed: the person's, or without one the company's. null when there is neither. */
export function detailsOnFile(person: SubjectRead | null, org: ContactDetail["org"] | undefined): Partial<Record<DetailField, string | null>> | null {
  if (person?.ok) {
    const { name, title, email, phone, linkedin, country, company } = person.subject;
    return { name, title, email, phone, linkedin, country, company };
  }
  return org ? { website: org.website, country: org.country } : null;
}

/** Where the person stands: their company, and the contact they are in the pipeline by (their own, else the company's). */
export function placeOf(person: SubjectRead | null): PersonPlace | null {
  return person?.ok ? { orgId: person.company?.id ?? null, memberId: person.logMemberId } : null;
}
