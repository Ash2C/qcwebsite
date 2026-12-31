"use client";

import { useEffect, type ReactNode } from "react";
import { dayLabel } from "@/lib/monsoon/ask/describe";
import { MAX_UPLOAD, type RainResult, type Reach, type Sealed } from "@/lib/monsoon/rain/types";
import { driveWhose, rainDraft, rainReach } from "../api";
import { copyText, emailLink, isIOS, linkedinLink, openLink, whatsappLink } from "../sendLinks";
import { card, fieldInput, fieldLabel, primaryButton, secondaryButton } from "../styles";
import { shortDate } from "../todoDates";
import { cardMemory, serverWords, type Around, type Attempting, type CardState } from "./cardMemory";
import { driveKey, fromDrive } from "./controls";
import { attempt } from "./rainSession";
import type { DriveMaterial, Handed, Material } from "./rainState";
import { alertText, muted, quiet } from "./rainStyles";

export type MessageResult = Extract<RainResult, { kind: "message" }>;
type Words = { subject: string | null; body: string };
type MessageCard = CardState & {
  typed: Partial<Words>; // over the result's own words
  unsure: Words | null; // went to Gmail in these words, and no answer says whether they were saved
  again: boolean; // the server failed: the button says Try again
  noGmail: boolean; // the server found Gmail not connected
  opened: boolean; // LinkedIn is open, only the copy failed
  over: boolean; // handed over: never a second time
  about: string | null; // the Drive file the problem is about: with another file it is over
  check: Check | null; // how the contact can be reached now; null: not asked
  whose: { file: string; answer: "asked" | "fine" | "foreign" | "unknown" } | null; // whether its name is someone else's
};

/** `reach` is only good for a tap when the state is "ok"; before that it is what was read last. `token`: the newest question. */
type Check = { token: object; at: number; state: "asked" | "ok" | "stale" | "failed"; reach: Omit<Reach, "gmail"> | null; words: string | null };

/** The message cards' memory; the frame reads it for its own buttons. */
export const messageCards = cardMemory<MessageCard>({
  busy: false, problem: null, typed: {}, unsure: null, again: false, noGmail: false, opened: false, over: false, about: null, check: null, whose: null,
});

/** Whether the user changed the message's words. */
export function isEdited(sealed: Sealed): boolean {
  const { result } = sealed;
  if (result.kind !== "message") return false;
  const { typed } = messageCards.of(sealed);
  return (typed.body ?? result.body) !== result.body || (typed.subject ?? result.subject ?? "") !== (result.subject ?? "");
}

/** What the buttons under the message mean now, for the pause. Not that the contact is checked: that only switches one on. */
export function messageShown(sealed: Sealed, reach: Reach | null): string {
  if (sealed.result.kind !== "message") return "";
  const { busy, problem, unsure, again, noGmail, opened, whose, check } = messageCards.of(sealed);
  const warned = whose?.answer === "foreign" || whose?.answer === "unknown";
  const { via } = wayNow(sealed, sealed.result, reach);
  const checked = check?.state === "stale" || check?.state === "failed" ? check.state : "";
  return `${warned} ${busy} ${problem !== null} ${unsure !== null} ${again} ${noGmail} ${opened} ${via} ${checked}`;
}

/** A message in one piece, for the clipboard. */
export const wholeText = ({ subject, body }: Words): string => (subject?.trim() ? `${subject}\n\n${body}` : body);

/** The field over an unseen copy of its text, which makes both as tall as the whole message: nothing to measure,
 * and it works in every browser. The copy is a little narrower, as Safari insets the text of a field; at worst a line too tall. */
const grows =
  "grid grid-cols-[minmax(0,1fr)] after:invisible after:col-start-1 after:row-start-1 after:whitespace-pre-wrap after:break-words after:px-5 after:py-2.5 after:text-[17px] after:content-[attr(data-text)_'_']";

const LABELS: Record<Handed["via"], string> = {
  gmail: "Save Gmail draft", email: "Open in Mail", whatsapp: "Open in WhatsApp", linkedin: "Copy and open LinkedIn", share: "Copy the text",
};
const CHECK_DRAFTS = "Check your Gmail drafts before trying again.";
const NOT_SAVED = "Could not save the draft. Try again.";
export const NOT_COPIED = "Could not copy the text. Try again.";
const FOREIGN = "This name belongs to another contact.";
const CHECKING = "Checking the file…";
const CHECKING_CONTACT = "Checking the contact…";
const CONTACT_NOT_CHECKED = "Could not check the contact.";
/** Shown again after this long, a contact is read again. */
const CHECKED_MS = 60_000;
const NOT_CHECKED = "Could not check whose file this is.";
/** Where Google itself opens a file. */
const GOOGLE_URL = /^https:\/\/(drive|docs)\.google\.com\//;
const TOO_BIG = "Files can be up to 3 MB. Use a link for a larger file.";
// The browser's copy of the draft route's limits (a server module, so not imported here).
const MAX_SUBJECT = 300;
const MAX_BODY = 20_000;

/** The address of a mailto: link the server built, or "". */
function addressOf(mailto: string | null): string {
  try {
    return decodeURIComponent((mailto ?? "").replace(/^mailto:/, ""));
  } catch {
    return "";
  }
}

/** How this message can leave Monsoon; when its channel cannot be used, what is missing. */
function wayOf(r: MessageResult, reach: Reach | null, noGmail: boolean): { via: Handed["via"]; missing: string | null } {
  // The note already says it when the server found no way.
  if (r.to === null) return { via: "share", missing: r.note ? null : "No contact on this To Do." };
  const { name } = r.to;
  if (r.channel === null) return { via: "share", missing: r.note ? null : `No way to reach ${name} on file.` };
  if (r.channel === "linkedin") return { via: "linkedin", missing: null };
  if (r.channel === "whatsapp") {
    return reach?.whatsapp ? { via: "whatsapp", missing: null } : { via: "share", missing: `No mobile number with a country code for ${name}.` };
  }
  if (!reach?.email) return { via: "share", missing: `No email on file for ${name}.` };
  return { via: reach.gmail && !noGmail ? "gmail" : "email", missing: null };
}

/** The same by the contact as last read. Whether Gmail is connected comes with the result; the server says when that is over. */
function wayNow(sealed: Sealed, r: MessageResult, reach: Reach | null) {
  const { check, noGmail } = messageCards.of(sealed);
  const now = check?.reach ? { ...check.reach, gmail: reach?.gmail === true } : reach;
  return { ...wayOf(r, now, noGmail), now };
}

/** The file's content in base64; rejects when it was moved or deleted since it was added. */
function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

export type MessageProps = Around & Attempting & {
  sealed: Sealed;
  result: MessageResult;
  reach: Reach | null;
  material: Material | null;
  estate: { key: string; mailbox?: string };
  onMaterial?: ReactNode;
  onFile?(material: DriveMaterial): void;
  onFolder?(): void;
  onApproved(handed: Handed): void;
  onUnauthorized(): void;
};

export default function RainMessage(p: MessageProps) {
  messageCards.useCards();
  const { sealed, result, reach, material } = p;
  const state = messageCards.of(sealed);
  const put = (patch: Partial<MessageCard>) => messageCards.put(sealed, patch);
  const { via, missing, now } = wayNow(sealed, result, reach);

  // The server addresses a Gmail draft itself. Everything else opens here, so the contact is read first: inside the
  // tap there is no time to ask, as the browser opens a link only at once.
  const checks = result.to !== null && via !== "gmail";
  const checked = !checks || state.check?.state === "ok";
  async function checkContact() {
    const token = {};
    const start: Check = { token, at: performance.now(), state: "asked", reach: messageCards.of(sealed).check?.reach ?? null, words: null };
    put({ check: start });
    const reply = await attempt(() => rainReach(p.estate.key, sealed));
    if (messageCards.of(sealed).check?.token !== token) return;
    const got = reply?.status === 200 && reply.body && "ok" in reply.body ? reply.body : null;
    if (got?.ok) put({ check: { ...start, state: "ok", reach: got.reach } });
    // An expired result cannot be tried again either.
    else if (got || reply?.status === 403) put({ check: { ...start, state: "stale", words: got ? got.stale : serverWords(reply) } });
    else put({ check: { ...start, state: "failed" } });
    if (reply?.status === 401) p.onUnauthorized();
  }
  useEffect(() => {
    if (!checks) return;
    const { check } = messageCards.of(sealed);
    if (check === null || check.state === "failed" || performance.now() - check.at >= CHECKED_MS) void checkContact();
    // The contact may have been corrected in another window, or on another device.
    const back = () => {
      if (document.visibilityState === "visible" && !messageCards.of(sealed).over) void checkContact();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
    // each time the card is shown; `sealed` stands for the message
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checks, sealed]);

  const isEmail = result.channel === "email";
  const isReply = isEmail && result.threadId !== null; // Gmail keeps a thread together by its subject
  const subject = !isEmail ? null : isReply ? result.subject : (state.typed.subject ?? result.subject ?? "");
  const body = state.typed.body ?? result.body;
  const blank = body.trim() === "" || (isEmail && !isReply && subject?.trim() === "");
  const drive = material?.kind === "drive" ? material : null;
  const file = material?.kind === "upload" ? material.file.name : null;
  const goesAlong = via === "gmail";
  const retry = via === "gmail" && (state.again || state.unsure !== null);

  const asked = driveKey(material);
  const problem = state.about === null || state.about === asked ? state.problem : null;

  // Only the server knows the other contacts' names. Asked once for each file, whoever chose it.
  const answer = state.whose?.file === asked ? state.whose.answer : null;
  const checking = via === "gmail" && drive !== null && (answer === null || answer === "asked");
  const personId = result.to?.personId ?? null;
  useEffect(() => {
    if (drive === null || personId === null || messageCards.of(sealed).whose?.file === asked) return;
    messageCards.put(sealed, { whose: { file: asked, answer: "asked" } });
    void attempt(() => driveWhose(p.estate.key, personId, drive.name)).then((reply) => {
      if (messageCards.of(sealed).whose?.file !== asked) return;
      const known = reply?.status === 200 && reply.body && "foreign" in reply.body ? reply.body : null;
      messageCards.put(sealed, { whose: { file: asked, answer: known ? (known.foreign ? "foreign" : "fine") : "unknown" } });
      if (reply?.status === 401) p.onUnauthorized();
    });
    // `asked` stands for the file; nothing else is a reason to ask again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, personId, sealed]);

  function handOver(handed: Handed) {
    put({ over: true });
    p.onApproved(handed);
  }

  async function saveDraft() {
    put({ about: null });
    let attached: { name: string; base64: string } | undefined;
    if (material?.kind === "upload") {
      const { name, size } = material.file;
      if (size > MAX_UPLOAD) return put({ problem: TOO_BIG });
      const base64 = await base64Of(material.file).catch(() => null);
      if (base64 === null) return put({ problem: `Could not read ${name}. Add it again.` });
      attached = { name, base64 };
    }
    const driveFile = drive && { id: drive.id, name: drive.name, modifiedTime: drive.modifiedTime };
    await p.attempting(sealed.todoId, { kind: "draft", subject, body });
    /** What still may be there after this answer. */
    const open = (words: Words | null) => void p.attempting(sealed.todoId, words && { kind: "draft", ...words });
    const reply = await attempt(() =>
      rainDraft(p.estate.key, { sealed, subject: subject ?? "", body, ...(attached ? { file: attached } : {}), ...(driveFile ? { driveFile } : {}) }),
    );
    if (reply?.status === 401) {
      open(state.unsure);
      return p.onUnauthorized();
    }
    const saved = reply?.status === 200 && reply.body && "link" in reply.body ? reply.body : null;
    if (saved) return handOver({ via: "gmail", subject: saved.subject, body, link: saved.link });

    const words = serverWords(reply);
    const status = reply?.status ?? 0;
    const refused = status >= 400 && status < 500 && status !== 408;
    // Only a refusal, or a 502 that does not say to look, proves that nothing was saved.
    if (!refused && (status !== 502 || words === null || /drafts/i.test(words))) {
      open({ subject, body });
      return put({ unsure: { subject, body }, again: false });
    }
    open(state.unsure);
    // Neither can be put right on this card, so it offers Mail.
    const noGmail = refused && /^Gmail (is not connected|access has expired)/.test(words ?? "");
    // What is wrong with a Drive file goes away with it; one that changed is shown as it is now.
    const changed = drive && reply?.body && "file" in reply.body ? (reply.body.file ? fromDrive(reply.body.file) : drive) : null;
    // It says nothing about an earlier try that got no answer: that draft may still be there.
    put({ problem: words ?? NOT_SAVED, unsure: state.unsure, again: !refused, noGmail: state.noGmail || noGmail, about: changed && driveKey(changed) });
    if (changed && changed !== drive) p.onFile?.(changed);
    if (changed && refused) p.onFolder?.();
  }

  /** Copying and opening come before any await: later, the browser blocks them. */
  async function hand() {
    if (via === "gmail") return saveDraft();
    if (!checked) return;
    if (via === "email") {
      // The Gmail app link opens nothing off an iPhone or iPad (see TodoHelp).
      const link = emailLink(addressOf(now?.mailto ?? null), subject, body, p.estate.mailbox && isIOS() ? p.estate.mailbox : undefined);
      if (link === null) return put({ problem: "This email address cannot be opened. Correct it in the CRM." });
      openLink(link);
    } else if (via === "whatsapp") {
      const link = whatsappLink(`+${(now?.whatsapp ?? "").replace(/^https:\/\/wa\.me\//, "")}`, body);
      if (link === null) return put({ problem: "This number cannot be opened. Correct it in the CRM." });
      openLink(link);
    } else {
      const copying = copyText(wholeText({ subject, body }));
      if (via === "linkedin" && !state.opened) openLink(linkedinLink(now?.linkedin ?? null, result.to?.name ?? ""));
      if (!(await copying)) return put({ problem: NOT_COPIED, opened: true });
    }
    handOver({ via, subject, body, link: null });
  }
  const approve = () => {
    if (!messageCards.of(sealed).over) void messageCards.run(sealed, p, hand);
  };
  const draftIsThere = ({ subject: s, body: b }: Words) => {
    if (messageCards.of(sealed).over) return;
    void messageCards.run(sealed, p, async () => handOver({ via: "gmail", subject: s, body: b, link: null }));
  };

  const label = retry ? "Try again" : via === "linkedin" && state.opened ? LABELS.share : LABELS[via];
  return (
    <>
      {result.found ? <p className="text-[15px] font-semibold text-neutral-900 dark:text-white">Check it is the right person.</p> : null}
      {isReply && subject ? <p className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{subject}</p> : null}
      <div className={card}>
        {isEmail && !isReply ? (
          <label className="block border-b border-black/5 dark:border-white/10">
            <span className={fieldLabel}>Subject</span>
            <input
              type="text"
              maxLength={MAX_SUBJECT}
              value={subject ?? ""}
              onChange={(e) => put({ typed: { ...state.typed, subject: e.target.value } })}
              className={fieldInput}
            />
          </label>
        ) : null}
        <label className="block">
          <span className={fieldLabel}>Message</span>
          <span data-text={body} className={grows}>
            <textarea
              rows={8}
              maxLength={MAX_BODY}
              value={body}
              onChange={(e) => put({ typed: { ...state.typed, body: e.target.value } })}
              className={`${fieldInput} col-start-1 row-start-1 resize-none`}
            />
          </span>
        </label>
      </div>
      {missing ? <p className={muted}>{missing}</p> : null}
      {result.note ? <p className={muted}>{result.note}</p> : null}
      {result.later ? <p className={`${muted} break-words`}>{`After sending: ${result.later.title} · ${dayLabel(result.later.dueDate)}`}</p> : null}
      {drive ? (
        <div className="flex min-w-0 items-center gap-2">
          <p className="min-w-0 flex-1 text-[15px]">
            <span className="break-words font-medium text-neutral-900 dark:text-white">{goesAlong ? drive.name : `Attach ${drive.name} yourself`}</span>{" "}
            <span className={`${muted} whitespace-nowrap`}>{shortDate(drive.modifiedTime)}</span>
          </p>
          {GOOGLE_URL.test(drive.url) ? (
            <a href={drive.url} target="_blank" rel="noopener noreferrer" aria-label={`${goesAlong ? "Open" : "Open file"} ${drive.name}`} className={`${quiet} inline-flex shrink-0 items-center`}>
              {goesAlong ? "Open" : "Open file"}
            </a>
          ) : null}
        </div>
      ) : null}
      {file ? <p className={`${muted} break-words`}>{goesAlong ? file : `Attach ${file} yourself`}</p> : null}
      {p.onMaterial}
      {problem ? <p role="alert" className={alertText}>{problem}</p> : null}
      {state.unsure && !state.busy ? (
        <>
          <p role="alert" className={alertText}>{CHECK_DRAFTS}</p>
          <button type="button" className={secondaryButton} disabled={state.over} onClick={() => state.unsure && draftIsThere(state.unsure)}>
            The draft is there
          </button>
        </>
      ) : null}
      {/* Its line is there from the start and stays, so the answer moves nothing. */}
      {drive && personId !== null ? (
        <p role="status" className={`min-h-[1.5rem] ${answer === "foreign" ? alertText : muted}`}>
          {answer === "foreign" ? FOREIGN : answer === "unknown" ? NOT_CHECKED : answer === "fine" ? null : CHECKING}
        </p>
      ) : null}
      {checks ? (
        <p role={state.check?.words || state.check?.state === "failed" ? "alert" : "status"} className={`min-h-[1.5rem] ${state.check?.state === "stale" || state.check?.state === "failed" ? alertText : muted}`}>
          {state.check?.state === "ok" ? null : state.check?.state === "stale" ? (state.check.words ?? CONTACT_NOT_CHECKED) : state.check?.state === "failed" ? CONTACT_NOT_CHECKED : CHECKING_CONTACT}
        </p>
      ) : null}
      {checks && state.check?.state === "failed" ? (
        <button type="button" className={secondaryButton} onClick={() => void checkContact()}>
          Try again
        </button>
      ) : null}
      <button type="button" className={state.unsure ? secondaryButton : primaryButton} disabled={blank || checking || !checked || state.over} onClick={approve}>
        {label}
      </button>
    </>
  );
}
