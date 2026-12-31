// How the user writes, for one CRM: the Voice Engine's rules for each kind of message, and what was
// learned from their sent mail. Monsoon only reads the rules; the engine sends them.
import { withAccountsDb } from "../accounts/store";

export type MessageStyle = "email" | "whatsapp" | "linkedin";
export const MESSAGE_STYLES: readonly MessageStyle[] = ["email", "whatsapp", "linkedin"];

/** A phrase or pattern no message may hold, as the engine sends it. */
export type VoiceCheck = { pattern: string; flags: string; label: string };
export type Voice = {
  /** Rules for every message. */
  general: string | null;
  styles: Partial<Record<MessageStyle, string>>;
  /** Habits seen in the user's own sent mail. The rules outrank them. */
  learned: Partial<Record<MessageStyle, string>>;
  checks: VoiceCheck[];
};
export const NO_VOICE: Voice = { general: null, styles: {}, learned: {}, checks: [] };

type Row = { style: string; rules: string | null; checks: unknown; learned: string | null };

const isCheck = (v: unknown): v is VoiceCheck => {
  const c = v as Partial<VoiceCheck> | null;
  return typeof c?.pattern === "string" && typeof c.flags === "string" && typeof c.label === "string";
};

export function toVoice(rows: Row[]): Voice {
  const voice: Voice = { general: null, styles: {}, learned: {}, checks: [] };
  for (const r of rows) {
    const rules = r.rules?.trim() || null;
    const learned = r.learned?.trim() || null;
    if (r.style === "general") {
      voice.general = rules;
      voice.checks = Array.isArray(r.checks) ? r.checks.filter(isCheck) : [];
      continue;
    }
    const style = MESSAGE_STYLES.find((s) => s === r.style);
    if (!style) continue;
    if (rules) voice.styles[style] = rules;
    if (learned) voice.learned[style] = learned;
  }
  return voice;
}

/** Rejects when it cannot be read within `timeoutMs`: a message must not be written without the rules. */
export async function loadVoice(who: { customerId: string; personId: string }, pipelineKey: string, timeoutMs = 3000): Promise<Voice> {
  const lookup = withAccountsDb(async (db) => {
    const r = await db.query<Row>(
      `SELECT v.style, v.rules, v.checks, v.learned FROM voice_styles v JOIN people p ON p.id = v.person_id
        WHERE v.person_id = $1 AND p.customer_id = $2 AND v.pipeline_key = $3`,
      [who.personId, who.customerId, pipelineKey],
    );
    return toVoice(r.rows);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Voice lookup timed out")), timeoutMs);
  });
  try {
    return await Promise.race([lookup, expired]);
  } finally {
    clearTimeout(timer);
    lookup.catch(() => undefined);
  }
}

/** The labels of the checks a text fails, each once. A pattern this engine cannot read is passed over. */
export function failedChecks(checks: VoiceCheck[], text: string): string[] {
  const failed = new Set<string>();
  for (const c of checks) {
    try {
      const hit = new RegExp(c.pattern, c.flags).exec(text);
      if (hit) failed.add(hit[0].trim() || c.label);
    } catch {
      continue;
    }
  }
  return [...failed];
}
