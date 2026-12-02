// Small label helpers shared by the profile, the contact list and the match line.

export function stageLabel(key: string): string {
  const text = key.replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "5 Mar" this year, "5 Mar 2025" otherwise. Takes a YYYY-MM-DD day or an ISO time. */
export function shortDay(value: string, now: Date = new Date()): string {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00`) : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
