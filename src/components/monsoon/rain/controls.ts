// Which rows can be directed, and which controls of the list are on screen. Pure.
import type { DriveFile } from "../api";
import type { Arranged, Group } from "./arrange";
import { NEEDS_OBJECTIVES, type DriveMaterial, type Material, type RainRow } from "./rainState";

export const directable = (row: RainRow) => row.phase === "idle" || row.phase === "failed";
export const onPlan = (row: RainRow) => row.phase === "idle" && row.plan !== null && row.direction === row.plan.plan.trim();
/** Without a plan it may be a message, once the user has said what to do. What was added can always be removed. */
export const takesMaterial = (row: RainRow) =>
  directable(row) && (row.material !== null || (row.plan ? row.plan.kind === "message" : row.direction !== null));

/** The names of the page's editors: a To Do goes by its id. */
export const groupKey = (key: string) => `group ${key}`;
/** The open "File or link" of a row or group. */
export const fileKey = (key: string) => `file ${key}`;
/** What folds the skipped rows, among the groups that open and close. */
export const SKIPPED = "skipped";

/** What is kept of a file in Ready to send. */
export const fromDrive = ({ id, name, modifiedTime, url }: DriveFile): DriveMaterial => ({ kind: "drive", id, name, modifiedTime, url });
/** One version of one Drive file under one name; "" for anything else. */
export const driveKey = (m: Material | null): string => (m?.kind === "drive" ? `${m.id} ${m.modifiedTime} ${m.name}` : "");
/** The file Monsoon suggests for a row that has nothing yet, as long as the folder on screen has it. */
export const suggested = (row: RainRow, files: DriveFile[] | null): DriveFile | null =>
  (row.material === null && row.plan?.fileId !== undefined && files?.find((file) => file.id === row.plan?.fileId)) || null;

const sameMaterial = (a: Material | null, b: Material | null) =>
  a === b || (a?.kind === "link" && b?.kind === "link" && a.url === b.url) || (a?.kind === "upload" && b?.kind === "upload" && a.file === b.file) ||
  (driveKey(a) !== "" && driveKey(a) === driveKey(b));

/** The one value all have, or null. */
export const common = <T,>(values: T[], same: (a: T, b: T) => boolean = Object.is): T | null =>
  values.length > 0 && values.every((v) => same(v, values[0])) ? values[0] : null;

/** What goes along with a group: shown as the group's only when every member has it. Adding fills those `without`. */
export function groupMaterial(group: Group): { carriers: RainRow[]; without: RainRow[]; material: Material | null; shown: boolean } {
  const carriers = group.items.map((item) => item.row).filter(takesMaterial);
  const material = common(carriers.map((row) => row.material), sameMaterial);
  const without = carriers.filter((row) => row.material === null);
  return { carriers, without, material, shown: group.kind === "message" && (material !== null || without.length > 0) };
}

/** The members on screen. A failure is not hidden in a closed group; what makes a good fit is asked at the top. */
export const shownIn = (group: Group, open: boolean) =>
  open ? group.items : group.items.filter(({ row }) => row.phase === "failed" && row.problem !== NEEDS_OBJECTIVES);

/** Whether a group's own buttons show: "Nothing to do yet" is one line while closed. */
export const groupButtons = (group: Group, open: boolean) =>
  group.items.some(({ row }) => directable(row)) && (open || group.kind !== "waiting");

/** Nothing goes along yet, or a Drive file, which can be changed in place. */
const opens = (m: Material | null) => m === null || m.kind === "drive";

/** Whether the field or the "File or link" with this name is on screen. */
export function isShown(name: string, { groups, sections, waiting, skipped }: Arranged, opened: ReadonlySet<string>): boolean {
  const all = waiting ? [...groups, waiting] : groups;
  const forGroup = all.find((g) => name === groupKey(g.key) || name === fileKey(groupKey(g.key)));
  if (forGroup) {
    const files = groupMaterial(forGroup);
    return groupButtons(forGroup, opened.has(forGroup.key)) && (name === groupKey(forGroup.key) || (files.shown && opens(files.material)));
  }
  const listed = [...all.flatMap((g) => shownIn(g, opened.has(g.key))), ...sections.flatMap((s) => s.items)];
  if (listed.some(({ row }) => directable(row) && (name === row.todoId || (name === fileKey(row.todoId) && opens(row.material))))) return true;
  return opened.has(SKIPPED) && skipped.some(({ row }) => name === row.todoId);
}
