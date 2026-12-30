"use client";

import { useId, useRef, useState } from "react";
import { BAD_TYPE, FILE_ENDINGS, fileEnding, MAX_DRIVE_FILE, MAX_FILE_NAME, MAX_LINK, MAX_UPLOAD } from "@/lib/monsoon/rain/types";
import type { DriveFile } from "../api";
import { card, fieldInput, fieldLabel, secondaryButton } from "../styles";
import { shortDate } from "../todoDates";
import { fromDrive } from "./controls";
import type { Material } from "./rainState";
import { alertText, muted, quiet } from "./rainStyles";
import { useSettling } from "./useSettling";

const ACCEPT = FILE_ENDINGS.map((ending) => `.${ending}`).join(",");
const TOO_BIG = "Files can be up to 3 MB.";
const TOO_LARGE = "Use a link for a larger file";

/** The link as it is kept, by the work route's own rules; or what is wrong with it. */
export function readLink(text: string): { url: string } | { problem: string } {
  try {
    const url = new URL(text.trim());
    if (url.protocol === "https:" && !url.username && !url.password) {
      return url.href.length <= MAX_LINK ? { url: url.href } : { problem: "This link is too long." };
    }
  } catch {
    // Not a link at all: the same words.
  }
  return { problem: "Use a link that starts with https://" };
}

/** Why this file cannot be added, or null. The draft route checks it again, with its content. */
export function refuseFile(file: File, filesOnly: boolean): string | null {
  if (file.name.trim().length > MAX_FILE_NAME) return "The file name is too long.";
  if (fileEnding(file.name) === null) return BAD_TYPE;
  if (file.size === 0) return "This file is empty.";
  return file.size > MAX_UPLOAD ? (filesOnly ? TOO_BIG : `${TOO_BIG} Use a link for a larger file.`) : null;
}

const nameOf = (m: Material) => (m.kind === "link" ? m.url.replace(/^https:\/\//, "").replace(/\/$/, "") : m.kind === "upload" ? m.file.name : m.name);

// What goes along with a message: one file or one https link. On a result it is a file only, as the
// text is written by then, and the card itself shows the file's name. With files in Ready to send it also
// offers those, and shows the one Monsoon suggests; that goes along only once the user takes it.
export default function FileOrLink({ name, material, filesOnly = false, prominent = false, open = false, onOpen, onAttach, files = null, suggestion = null, differ = false }: {
  /** What it is for, for a screen reader. */
  name: string;
  material: Material | null;
  filesOnly?: boolean;
  /** The plan needs something to go along. */
  prominent?: boolean;
  /** Whether the link field and the file button show. Held by the page, which keeps the row in its place meanwhile. */
  open?: boolean;
  onOpen?(open: boolean): void;
  onAttach(material: Material | null): void;
  /** What is in Ready to send; null without it. */
  files?: DriveFile[] | null;
  suggestion?: DriveFile | null;
  /** The members of a group have different suggestions. */
  differ?: boolean;
}) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [opened, setOpened] = useState(false); // on a card, where the page does not hold it
  const folder = files && files.length > 0 ? files : null;
  const isOpen = onOpen ? open : opened;
  const setOpen = onOpen ?? setOpened;
  // On a card this moves the approve button: that pauses, as for anything that moves there. So does a list that changes while it is open.
  useSettling(filesOnly ? "card file" : "row file", isOpen ? `open ${folder?.map((file) => file.id).join() ?? ""}` : "closed");

  function attach(next: Material | null) {
    setOpen(false);
    setLink("");
    setProblem(null);
    onAttach(next);
  }
  function choose(file: File | undefined) {
    if (!file) return;
    const refused = refuseFile(file, filesOnly);
    if (refused !== null) return setProblem(refused);
    attach({ kind: "upload", file });
  }
  function take(file: DriveFile) {
    if (file.size > MAX_DRIVE_FILE) return setProblem(TOO_LARGE);
    attach(fromDrive(file));
  }
  function addLink() {
    const read = readLink(link);
    if ("problem" in read) return setProblem(read.problem);
    attach({ kind: "link", url: read.url });
  }

  const drive = material?.kind === "drive" ? material : null;
  if (material && !drive) {
    const shown = nameOf(material);
    return (
      <div className="flex min-w-0 items-center gap-1">
        {filesOnly ? null : <span className={`${muted} min-w-0 truncate`}>{shown}</span>}
        <button type="button" aria-label={`Remove ${shown}: ${name}`} className={`${quiet} shrink-0 ${filesOnly ? "-ml-3" : ""}`} onClick={() => attach(null)}>
          {filesOnly ? "Remove file" : "Remove"}
        </button>
      </div>
    );
  }
  const label = differ ? "Different files" : folder && prominent ? "Which file?" : filesOnly ? "File" : "File or link";
  const pick = () => picker.current?.click();
  const inPlace = !filesOnly || folder !== null || drive !== null; // opens here, not the device's own window
  const shown = drive ?? suggestion;
  const change = filesOnly ? "Change file" : "Change";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {shown ? (
        // As high as the button it takes the place of, so a suggestion that comes in moves nothing.
        <div className={`flex h-11 min-w-0 items-center gap-2 ${filesOnly ? "-ml-3" : ""}`}>
          {filesOnly ? null : (
            <>
              <span className={`line-clamp-2 min-w-0 flex-1 break-words text-[15px] leading-5 ${drive ? "font-medium text-neutral-900 dark:text-white" : "text-neutral-500 dark:text-neutral-400"}`}>
                {drive ? shown.name : `Suggested: ${shown.name}`}
              </span>
              <span className={`${muted} shrink-0`}>{shortDate(shown.modifiedTime)}</span>
            </>
          )}
          <button type="button" aria-label={`${change} ${shown.name}: ${name}`} aria-expanded={isOpen} className={`${quiet} shrink-0`} onClick={() => setOpen(!isOpen)}>
            {change}
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-label={`${label}: ${name}`}
          aria-expanded={inPlace ? isOpen : undefined}
          className={prominent ? secondaryButton : `${quiet} -ml-3 self-start`}
          onClick={() => (inPlace ? setOpen(!isOpen) : pick())}
        >
          {label.startsWith("File") ? `+ ${label}` : label}
        </button>
      )}
      {isOpen && inPlace ? (
        <>
          {folder ? (
            <ul className={`${card} max-h-72 divide-y divide-black/5 overflow-y-auto dark:divide-white/10`}>
              {folder.map((file) => (
                <li key={file.id}>
                  <button
                    type="button"
                    aria-label={`${file.name}, ${shortDate(file.modifiedTime)}`}
                    className="flex min-h-[44px] w-full min-w-0 items-center gap-3 px-3 py-2 text-left active:bg-neutral-100 dark:active:bg-white/10"
                    onClick={() => take(file)}
                  >
                    <span className="min-w-0 flex-1 break-words text-[15px] text-neutral-900 dark:text-white">{file.name}</span>
                    <span className={`${muted} shrink-0`}>{shortDate(file.modifiedTime)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {filesOnly ? null : (
            <div className={card}>
              <label htmlFor={id} className={fieldLabel}>
                Link
              </label>
              <input id={id} type="url" inputMode="url" autoComplete="off" value={link} onChange={(e) => setLink(e.target.value)} className={fieldInput} />
            </div>
          )}
          <div className="flex gap-2">
            {filesOnly ? null : (
              <button type="button" className={secondaryButton} disabled={link.trim() === ""} onClick={addLink}>
                Add link
              </button>
            )}
            <button type="button" className={secondaryButton} onClick={pick}>
              {folder ? "From this device" : "Choose a file"}
            </button>
          </div>
          {drive ? (
            <button type="button" aria-label={`Remove ${drive.name}: ${name}`} className={`${quiet} -ml-3 self-start`} onClick={() => attach(null)}>
              Remove file
            </button>
          ) : null}
        </>
      ) : null}
      <input
        ref={picker}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(e) => {
          choose(e.target.files?.[0]);
          e.target.value = ""; // the same file can be chosen again
        }}
      />
      {problem ? <p role="alert" className={alertText}>{problem}</p> : null}
    </div>
  );
}
