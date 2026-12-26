"use client";

import { useState } from "react";
import { telHref } from "@/lib/monsoon/reach";
import type { HelpChannel } from "./api";
import { emailLink, isIOS, shareText, whatsappLink, type SentVia } from "./sendLinks";
import { primaryButton, primaryLink } from "./styles";
import type { HelpState } from "./useTodoHelp";

const quiet =
  "min-h-[44px] rounded-xl px-3 text-[16px] font-medium text-ms-blue active:bg-neutral-100 dark:text-ms-marigold dark:active:bg-white/10";
const muted = "text-[15px] text-neutral-500 dark:text-neutral-400";
const box = "flex flex-col gap-2 rounded-2xl bg-white px-4 py-3 ring-1 ring-black/5 dark:bg-ms-night-soft dark:ring-white/10";

// A draft longer than this is shown by its opening, so the button that opens it and Done stay on
// screen; Show all gives the rest. (It is read in full, and edited, in the app it opens in.)
const LONG_DRAFT = 280;
const LONG_LINES = 6;
export const isLongDraft = (body: string) => body.length > LONG_DRAFT || body.split("\n").length > LONG_LINES;

// What "Help me do it" came back with, under a to-do: a drafted message with one button that opens
// it ready to send, points for a call or a meeting, or the reason nothing can be done. The draft is
// read here and edited in the app it opens in. Nothing is sent from Monsoon.
export default function TodoHelp({
  state,
  mailbox,
  onAsk,
  onSent,
  onFullBriefing,
}: {
  state: HelpState;
  /** The CRM's Gmail address: with it an email opens in the Gmail app, written from that address. */
  mailbox?: string;
  /** Ask again; with a channel, for the message on that channel. */
  onAsk(channel?: HelpChannel): void;
  /** The message was handed to Mail, WhatsApp or the share sheet. */
  onSent(via: SentVia): void;
  /** The fuller briefing in Ask, offered under points when the to-do has a contact. */
  onFullBriefing?(): void;
}) {
  const [all, setAll] = useState(false);
  if (state.status === "idle") return null;
  if (state.status === "waiting") {
    return (
      <p role="status" className={`${muted} motion-safe:animate-pulse`}>
        Working on it…
      </p>
    );
  }
  const help = state.help;

  if (help.kind === "none") return <p className="text-[17px] text-neutral-700 dark:text-neutral-200">{help.reason}</p>;

  if (help.kind === "points") {
    const call = telHref(help.phone);
    return (
      <section aria-label="Help with this to-do" className="flex flex-col gap-2">
        <div className={box}>
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-[17px] text-neutral-900 dark:text-white">
            {help.points.map((p, i) => (
              <li key={i} className="break-words">
                {p}
              </li>
            ))}
          </ul>
          {help.note ? <p className={muted}>{help.note}</p> : null}
        </div>
        {call ? (
          <a href={call} className={primaryLink}>
            Call
          </a>
        ) : null}
        <div className="-ml-3 flex flex-wrap gap-1">
          {onFullBriefing ? (
            <button type="button" className={quiet} onClick={onFullBriefing}>
              Full briefing
            </button>
          ) : null}
          <button type="button" className={quiet} onClick={() => onAsk()}>
            Try again
          </button>
        </div>
      </section>
    );
  }

  const name = help.to?.name;
  const href =
    help.channel === "email" && help.to?.email
      ? // The Gmail app link opens nothing off an iPhone or iPad: everywhere else the email is a mailto.
        emailLink(help.to.email, help.subject, help.body, mailbox && isIOS() ? mailbox : undefined)
      : help.channel === "whatsapp" && help.to?.phone
        ? whatsappLink(help.to.phone, help.body)
        : null;
  const label = !href || !name ? "Message" : help.channel === "email" ? `Email to ${name}` : `WhatsApp to ${name}`;
  const via: SentVia = href && help.channel ? help.channel : "share";
  // A message to someone Monsoon found itself is shown whole: it is read before it is opened.
  const long = !help.found && isLongDraft(help.body);
  return (
    <section aria-label="Help with this to-do" className="flex flex-col gap-2">
      <div className={box}>
        <p className="text-[13px] font-semibold text-neutral-500 dark:text-neutral-400">{label}</p>
        {help.subject ? <p className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{help.subject}</p> : null}
        <p className={`whitespace-pre-wrap break-words text-[17px] leading-snug text-neutral-900 dark:text-white ${long && !all ? "line-clamp-6" : ""}`}>
          {help.body}
        </p>
        {long ? (
          <button type="button" aria-expanded={all} className={`${quiet} -mx-3 -mb-2 self-start`} onClick={() => setAll(!all)}>
            {all ? "Show less" : "Show all"}
          </button>
        ) : null}
      </div>
      {help.note ? <p className={muted}>{help.note}</p> : null}
      {href ? (
        <a
          href={href}
          // WhatsApp opens beside the app; a mail link hands over without leaving the page.
          {...(help.channel === "whatsapp" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          className={primaryLink}
          onClick={() => onSent(via)}
        >
          {help.channel === "email" ? "Open in Mail" : "Open in WhatsApp"}
        </a>
      ) : (
        <button
          type="button"
          className={primaryButton}
          onClick={async () => {
            const went = await shareText(help.subject ? `${help.subject}\n\n${help.body}` : help.body);
            if (went !== "failed") onSent("share");
          }}
        >
          Share
        </button>
      )}
      <div className="-ml-3 flex flex-wrap gap-1">
        {help.other ? (
          <button type="button" className={quiet} onClick={() => onAsk(help.other as HelpChannel)}>
            {help.other === "whatsapp" ? "WhatsApp instead" : "Email instead"}
          </button>
        ) : null}
        <button type="button" className={quiet} onClick={() => onAsk(help.channel ?? undefined)}>
          Try again
        </button>
      </div>
    </section>
  );
}
