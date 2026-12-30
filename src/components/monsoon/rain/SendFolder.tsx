"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { NotCopied } from "@/lib/monsoon/drive/folder";
import { BAD_TYPE, fileEnding, isBackupName, MAX_PICKED } from "@/lib/monsoon/rain/types";
import { addDriveFiles, disconnectDrive, drivePicker, loadSendFolder, type DriveFile, type SendFolderReply } from "../api";
import { secondaryButton } from "../styles";
import { shortDate } from "../todoDates";
import { serverWords } from "./cardMemory";
import { openPicker } from "./picker";
import { Chevron } from "./RainGroup";
import { attempt } from "./rainSession";
import { alertText, muted, quiet } from "./rainStyles";
import { useSettling } from "./useSettling";

const NO_REACH = "Google Drive could not be reached. Try again.";
const NO_WINDOW = "Google's file window did not open. Try again.";

/** "many": beyond what is copied at a time. */
type Refused = { name: string; reason: NotCopied["reason"] | "many" };

function whyNot({ name, reason }: Refused): string {
  if (reason === "type") return `${name}: ${BAD_TYPE}`;
  if (reason === "backup") return `${name}: Backup files are not added.`;
  if (reason === "many") return `${name} was not copied. Choose up to ${MAX_PICKED} at a time.`;
  return `${name} was not copied. Upload it from this device instead.`;
}

// Monsoon's own folder in the user's Google Drive: one quiet line below the To Dos, opened for its files
// and "Add files". Shows nothing at all while Drive is off or the folder is not known yet.
export default function SendFolder({ estateKey, shown, unsaved, rereads = 0, onFiles, onUnauthorized }: {
  estateKey: string;
  /** The To Dos are on screen. It loads before that. */
  shown: boolean;
  /** Something is typed or selected that leaving the page would lose. */
  unsaved: boolean;
  /** Goes up when the page finds that the list is out of date. */
  rereads?: number;
  /** What is in it; null while that is not known. */
  onFiles?(files: DriveFile[] | null): void;
  onUnauthorized(): void;
}) {
  const [folder, setFolder] = useState<Exclude<SendFolderReply, { state: "off" }> | { state: "unknown" } | null>(null);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<"opening" | "copying" | "disconnecting" | null>(null);
  const [unread, setUnread] = useState<string | null>(null); // why the list could not be read
  const [said, setSaid] = useState<string[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const unauthorized = useRef(onUnauthorized);
  unauthorized.current = onUnauthorized;

  const newest = useRef(0);
  const load = useCallback(async () => {
    const mine = ++newest.current;
    const reply = await attempt(() => loadSendFolder(estateKey));
    if (mine !== newest.current) return;
    if (reply?.status === 401) return unauthorized.current();
    if (reply?.status === 200 && reply.body && "state" in reply.body) {
      setUnread(null);
      if (reply.body.state === "connect") setAsking(false); // that asked about Disconnect
      return setFolder(reply.body.state === "off" ? null : reply.body);
    }
    // Only the folder's own route answers 502: then Drive is on. Otherwise nothing is known, and nothing new shows.
    if (reply?.status === 502) setFolder((now) => now ?? { state: "unknown" });
    setUnread(serverWords(reply) ?? NO_REACH);
  }, [estateKey]);
  const adding = useRef<AbortController | null>(null);
  useEffect(() => {
    void load();
    return () => {
      newest.current += 1;
      adding.current?.abort(); // the page is left, or shows another CRM
      adding.current = null;
    };
  }, [load]);

  const reread = useRef(rereads);
  useEffect(() => {
    if (reread.current === rereads) return;
    reread.current = rereads;
    void load();
  }, [rereads, load]);

  function connectAgain() {
    newest.current += 1; // a list still on its way is of the old connection
    setFolder({ state: "connect" });
    setOpen(false);
    setAsking(false);
  }
  function clear() {
    setSaid([]);
    setProblems([]);
  }

  /** Ends without a word once the page is left: nothing opens over the next one, and no copy starts. */
  async function add() {
    const leaving = new AbortController();
    const { signal } = leaving;
    adding.current = leaving;
    clear();
    setBusy("opening");
    try {
      const key = await attempt(() => drivePicker(estateKey));
      if (signal.aborted) return;
      if (key?.status === 401) return unauthorized.current();
      if (key?.status === 409) return connectAgain();
      if (key?.status !== 200 || !key.body || !("token" in key.body)) return setProblems([serverWords(key) ?? NO_REACH]);
      const chosen = await openPicker(key.body, signal).catch(() => null);
      if (signal.aborted) return;
      if (!chosen) return setProblems([NO_WINDOW]);
      const { uploaded, picked, names } = chosen;
      if (uploaded.length + picked.length === 0) return;
      const name = (id: string) => names[id] || "A file";
      const refused: Refused[] = [];
      for (const id of uploaded) {
        // It is in the folder now, but the list will not show it.
        if (names[id] && fileEnding(names[id]) === null) refused.push({ name: names[id], reason: "type" });
        else if (isBackupName(names[id] ?? "")) refused.push({ name: names[id], reason: "backup" });
      }
      if (picked.length > 0) {
        setBusy("copying");
        const asked = picked.slice(0, MAX_PICKED);
        const reply = await attempt(() => addDriveFiles(estateKey, asked));
        if (signal.aborted) return;
        if (reply?.status === 401) return unauthorized.current();
        if (reply?.status === 409) return connectAgain();
        const done = reply?.status === 200 && reply.body && "copied" in reply.body ? reply.body : null;
        const failed = done?.failed ?? asked.map((id): NotCopied => ({ id, name: null, reason: "failed" }));
        refused.push(...failed.map((f) => ({ name: f.name ?? name(f.id), reason: f.reason })));
        refused.push(...picked.slice(MAX_PICKED).map((id): Refused => ({ name: name(id), reason: "many" })));
        if (done) setSaid([...(done.copied.length > 0 ? ["Copied to Ready to send"] : []), ...done.already.map((there) => `${there} is already in Ready to send.`)]);
      }
      setProblems(refused.map(whyNot));
      await load();
    } finally {
      if (adding.current === leaving || adding.current === null) setBusy(null);
    }
  }

  async function disconnect() {
    clear();
    setBusy("disconnecting");
    const reply = await attempt(() => disconnectDrive(estateKey));
    setBusy(null);
    if (reply?.status === 401) return unauthorized.current();
    if (reply?.status !== 200) {
      setAsking(false);
      return setProblems([serverWords(reply) ?? NO_REACH]);
    }
    connectAgain();
    setSaid(["Disconnected. Your files stay in Drive."]);
  }

  const files = folder?.state === "ready" ? folder.files : null;
  useEffect(() => onFiles?.(files), [onFiles, files]);
  // What arrives here pauses only its own buttons. What the user does here also moves the button below, so that pauses the page.
  const layout = [folder?.state, open, asking, files?.length, unread, said.join(), problems.join()].join(" ");
  const guard = useSettling("folder", shown && folder ? layout : "", true);
  const shownAfter = rereads > 0 ? `${folder?.state} ${files?.length} ${unread}` : ""; // the user is at a card by then
  useSettling("folder, by hand", `${open} ${asking} ${folder?.state === "connect" && said.length > 0} ${shownAfter}`);
  if (!shown || !folder) return null;

  const start = `/api/monsoon/drive/start?${new URLSearchParams({ estate: estateKey })}`;
  const line = `${quiet} -ml-2 self-start`;
  const link = `${line} inline-flex items-center`;
  const notes = (
    <>
      {said.map((words, i) => (
        <p key={i} role="status" className={`${muted} break-words px-1`}>{words}</p>
      ))}
      {problems.map((problem, i) => (
        <p key={i} role="alert" className={`${alertText} px-1`}>{problem}</p>
      ))}
    </>
  );

  if (folder.state === "connect") {
    return (
      <div onClickCapture={guard} className="flex min-w-0 flex-col">
        {!unsaved ? (
          <a href={start} className={link}>Connect Google Drive</a>
        ) : !asking ? (
          <button type="button" className={line} onClick={() => setAsking(true)}>Connect Google Drive</button>
        ) : (
          <>
            <p className={`${muted} px-1`}>Unsaved text on this page will be lost.</p>
            <div className="flex gap-2">
              <a href={start} className={link}>Connect</a>
              <button type="button" className={quiet} onClick={() => setAsking(false)}>Stay</button>
            </div>
          </>
        )}
        {notes}
      </div>
    );
  }
  return (
    <div onClickCapture={guard} className="flex min-w-0 flex-col">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-[44px] w-full items-center gap-2 px-1 text-left">
        <span className={`${muted} min-w-0 flex-1`}>{files ? `Ready to send · ${files.length}` : "Ready to send"}</span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div className="flex min-w-0 flex-col gap-2">
          {files && files.length > 0 ? (
            <ul className="flex flex-col gap-2 px-1">
              {files.map((file) => (
                <li key={file.id} className="flex min-w-0 items-baseline gap-3 text-[15px]">
                  <span className="min-w-0 flex-1 truncate text-neutral-900 dark:text-white">{file.name}</span>
                  <span className={`${muted} shrink-0`}>{shortDate(file.modifiedTime)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {folder.state === "ready" && folder.more ? <p className={`${muted} px-1`}>Showing the first 200 files.</p> : null}
          {unread ? (
            <div className="flex items-center justify-between gap-2">
              <p role="alert" className={`${alertText} min-w-0 px-1`}>{unread}</p>
              <button type="button" className={`${quiet} shrink-0`} onClick={() => void load()}>Try again</button>
            </div>
          ) : null}
          {files ? (
            <button type="button" className={secondaryButton} disabled={busy !== null} onClick={() => void add()}>
              {busy === "copying" ? "Copying…" : "Add files"}
            </button>
          ) : null}
          {notes}
          {files ? <p className={`${muted} px-1`}>Files dragged into Drive directly do not show here.</p> : null}
          {asking ? (
            <div className="flex gap-2">
              <button type="button" className={`${quiet} -ml-2`} disabled={busy !== null} onClick={() => void disconnect()}>Disconnect</button>
              <button type="button" className={quiet} disabled={busy !== null} onClick={() => setAsking(false)}>Keep</button>
            </div>
          ) : (
            <button type="button" className={line} disabled={busy !== null} onClick={() => setAsking(true)}>Disconnect</button>
          )}
        </div>
      ) : null}
    </div>
  );
}
