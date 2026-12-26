// The links that hand a drafted message to the app that sends it. Monsoon sends nothing itself: each
// link opens Mail, the Gmail app or WhatsApp with the text filled in, and the user presses send there.
import { plainEmail, whatsappDigits } from "@/lib/monsoon/reach";
import type { Help } from "@/lib/monsoon/todo-help";

type Message = Extract<Help, { kind: "message" }>;
export type SentVia = "email" | "whatsapp" | "share";

const OUTCOME_WORDS = 80;

/** True on an iPhone or an iPad (which may say it is a Mac): the only place the Gmail app link opens anything. */
export function isIOS(): boolean {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const agent = nav?.userAgent ?? "";
  return /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && (nav?.maxTouchPoints ?? 0) > 1);
}

/**
 * A link that opens a new email to `to` with the subject and body filled in; null unless `to` is one
 * plain address. With `mailbox` (the CRM's Gmail address) it opens the Gmail app writing from it.
 */
export function emailLink(to: string, subject: string | null, body: string, mailbox?: string): string | null {
  const address = plainEmail(to);
  if (address === null) return null;
  const [local, domain] = address.split("@");
  const recipient = `${encodeURIComponent(local)}@${encodeURIComponent(domain)}`;
  // Mail programs expect CRLF between lines of a mailto body.
  const fields = [
    ...(subject ? [`subject=${encodeURIComponent(subject)}`] : []),
    `body=${encodeURIComponent(body.replace(/\r\n|\r|\n/g, "\r\n"))}`,
  ];
  if (mailbox) return `googlegmail://co?to=${recipient}&from=${encodeURIComponent(mailbox)}&${fields.join("&")}`;
  return `mailto:${recipient}?${fields.join("&")}`;
}

/** A link that opens a WhatsApp chat with this number and the text typed in; null unless the number has its country code. */
export function whatsappLink(phone: string, body: string): string | null {
  const digits = whatsappDigits(phone);
  if (digits === null) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(body.replace(/\r\n|\r/g, "\n"))}`;
}

/** The phone's share sheet, else the clipboard. A share sheet the user closed is `failed`: nothing went anywhere. */
export async function shareText(text: string): Promise<"shared" | "copied" | "failed"> {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  if (typeof nav?.share === "function") {
    try {
      await nav.share({ text });
      return "shared";
    } catch {
      return "failed";
    }
  }
  try {
    if (!nav?.clipboard?.writeText) return "failed";
    await nav.clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}

/** How a message starts, on one line, cut at 80 characters with an ellipsis. */
function opening(body: string): string {
  const line = body.replace(/\s+/g, " ").trim();
  return line.length <= OUTCOME_WORDS ? line : `${line.slice(0, OUTCOME_WORDS).trimEnd()}…`;
}

/** What "Sent, done" records as the to-do's outcome. */
export function sentOutcome(help: Message, via: SentVia): string {
  const name = help.to?.name;
  if (!name || via === "share") return `Sent: ${opening(help.body)}`;
  if (via === "whatsapp") return `WhatsApp to ${name}: ${opening(help.body)}`;
  return `Emailed ${name}: ${help.subject ?? opening(help.body)}`;
}
