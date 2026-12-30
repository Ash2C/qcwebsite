// Google's own file window (the Picker), for "Add files". Its script is loaded on the first use only.
// The access token lives in memory for the one window it opens.
import { MAX_PICKED } from "@/lib/monsoon/rain/types";

const SCRIPT = "https://apis.google.com/js/api.js";
const LOAD_MS = 20_000;
// Google's largest. Its documented smallest, 566 x 350, is wider than a phone; it does not say what happens
// below that. The window's own size is the closest that can be seen whole.
const SIZE = { width: 1051, height: 650 };

type Doc = { id: string; name?: string; isNew?: boolean };
type Answer = { action: string; docs?: Doc[] };
interface UploadView { setParent(id: string): UploadView }
interface DriveView { setIncludeFolders(on: boolean): DriveView; setSelectFolderEnabled(on: boolean): DriveView }
interface FileWindow { setVisible(on: boolean): void; dispose(): void }
interface Builder {
  addView(view: UploadView | DriveView): Builder;
  enableFeature(feature: string): Builder;
  setMaxItems(n: number): Builder;
  setSize(width: number, height: number): Builder;
  setAppId(id: string): Builder;
  setOAuthToken(token: string): Builder;
  setDeveloperKey(key: string): Builder;
  setOrigin(origin: string): Builder;
  setCallback(done: (answer: Answer) => void): Builder;
  build(): FileWindow;
}
type Google = {
  gapi: { load(name: string, on: { callback(): void; onerror(): void }): void };
  google: {
    picker: {
      DocsUploadView: new () => UploadView;
      DocsView: new () => DriveView;
      PickerBuilder: new () => Builder;
      Action: { PICKED: string; CANCEL: string; ERROR: string };
      Feature: { MULTISELECT_ENABLED: string };
    };
  };
};
const page = () => window as unknown as Google;

let loading: Promise<void> | null = null;

function loadPicker(): Promise<void> {
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    const failed = () => {
      clearTimeout(timer);
      script.remove();
      loading = null; // the next tap tries again
      reject(new Error("picker"));
    };
    const timer = setTimeout(failed, LOAD_MS);
    script.src = SCRIPT;
    script.async = true;
    script.onerror = failed;
    script.onload = () => {
      const callback = () => {
        clearTimeout(timer);
        resolve();
      };
      try {
        page().gapi.load("picker", { callback, onerror: failed });
      } catch {
        failed();
      }
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Opens the window with two tabs: an upload into the folder, and the person's own Drive. Resolves with the
 * ids once it closes, both lists empty when nothing was chosen; `names` has each file's name. Rejects when it
 * does not open, and as soon as `left` says that the page it was opened from is gone: then it closes too.
 */
export function openPicker(a: { token: string; folderId: string; apiKey: string; appId: string }, left: AbortSignal): Promise<{
  uploaded: string[];
  picked: string[];
  names: Record<string, string>;
}> {
  return new Promise((resolve, reject) => {
    let shown: FileWindow | null = null;
    const close = () => {
      left.removeEventListener("abort", leave);
      shown?.dispose();
      shown = null;
    };
    const fail = () => {
      close();
      reject(new Error("picker"));
    };
    const leave = () => {
      shown?.setVisible(false);
      fail();
    };
    if (left.aborted) return fail();
    left.addEventListener("abort", leave);
    const open = () => {
      if (left.aborted) return;
      const { picker } = page().google;
      const { PICKED, CANCEL, ERROR } = picker.Action;
      shown = new picker.PickerBuilder()
        .addView(new picker.DocsUploadView().setParent(a.folderId))
        .addView(new picker.DocsView().setIncludeFolders(false).setSelectFolderEnabled(false))
        .enableFeature(picker.Feature.MULTISELECT_ENABLED)
        .setMaxItems(MAX_PICKED)
        .setSize(Math.min(SIZE.width, window.innerWidth), Math.min(SIZE.height, window.innerHeight))
        .setAppId(a.appId)
        .setOAuthToken(a.token)
        .setDeveloperKey(a.apiKey)
        .setOrigin(window.location.origin)
        .setCallback(({ action, docs = [] }) => {
          if (![PICKED, CANCEL, ERROR].includes(action) || left.aborted) return; // it has loaded, or the page is gone
          if (action === ERROR) return fail();
          close();
          const chosen = action === PICKED ? docs : [];
          resolve({
            uploaded: chosen.filter((doc) => doc.isNew === true).map((doc) => doc.id),
            picked: chosen.filter((doc) => doc.isNew !== true).map((doc) => doc.id),
            names: Object.fromEntries(chosen.map((doc) => [doc.id, doc.name ?? ""])),
          });
        })
        .build();
      shown.setVisible(true);
    };
    loadPicker().then(open).catch(fail);
  });
}
