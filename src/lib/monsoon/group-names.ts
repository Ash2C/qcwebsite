// The group and process names, with no imports, so client code and cycle-sensitive modules can use them.
export const GROUPS = ["relationship", "intel", "audience"] as const;
export type ContactGroup = (typeof GROUPS)[number];
export const PROCESSES = ["contacts", "nudges", "ask", "email_log"] as const;
export type GroupProcess = (typeof PROCESSES)[number];
export type GroupSwitches = Record<ContactGroup, Record<GroupProcess, boolean>>;

/** What the schema seeds: a relationship takes part in everything, the others only have email logged. */
export const DEFAULT_SWITCHES: GroupSwitches = {
  relationship: { contacts: true, nudges: true, ask: true, email_log: true },
  intel: { contacts: false, nudges: false, ask: false, email_log: true },
  audience: { contacts: false, nudges: false, ask: false, email_log: true },
};

export type MoveUp = {
  memberId: string;
  name: string;
  company: string | null;
  group: Exclude<ContactGroup, "relationship">;
  reason: "two_way_email" | "meeting" | "logged";
  emails: number;
  lastAt: string;
};
