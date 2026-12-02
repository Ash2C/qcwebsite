import type { MoveUp } from "@/lib/monsoon/group-names";
import { actOnCrm, dismissMoveUp, proposeChange } from "./api";
import { shortDay } from "./ContactsPanel";

export const GROUP_SAVE_FAILURE = "Could not save. Check signal and try again.";

/** What a move-up flag rests on, as a short phrase: "meeting", "logged contact" or "3 emails, last 5 Mar". */
export function moveUpDetail(m: MoveUp): string {
  if (m.reason === "meeting") return "meeting";
  if (m.reason === "logged") return "logged contact";
  return `${m.emails} emails, last ${shortDay(m.lastAt)}`;
}

/** The outcome of a move-up button: signed out, saved (null), or the text to show. */
export type MoveOutcome = "unauthorized" | string | null;

/** The same propose then confirm the profile uses for a priority: one deliberate tap carries it out. */
export async function makeRelationship(estate: string, memberId: string): Promise<MoveOutcome> {
  const proposed = await proposeChange({ estate, kind: "set_group", target: { memberId }, group: "relationship" });
  if (proposed.status === 401) return "unauthorized";
  const body = proposed.body;
  if (proposed.status !== 200 || !body || !("ok" in body)) return GROUP_SAVE_FAILURE;
  if (!body.ok) return body.reason;
  const { proposal, signature } = body.signed;
  const done = await actOnCrm({ estate, proposal, signature });
  if (done.status === 401) return "unauthorized";
  if (done.status !== 200 || !done.body || !("message" in done.body)) return GROUP_SAVE_FAILURE;
  return null;
}

/** "Not now": the flag stays away until the contact engages again. */
export async function notNow(estate: string, memberId: string): Promise<MoveOutcome> {
  const res = await dismissMoveUp(estate, memberId);
  if (res.status === 401) return "unauthorized";
  return res.status === 200 ? null : GROUP_SAVE_FAILURE;
}
