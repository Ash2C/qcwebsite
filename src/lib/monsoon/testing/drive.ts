// A made-up Google Drive for tests: answers the calls of drive/client.ts from a list of items, as
// Google would for file-only access (an item that is not in the list is a 404).
import { vi } from "vitest";

export const DRIVE_FOLDER = "application/vnd.google-apps.folder";
export type FakeItem = { id: string; name: string; parent: string; mimeType?: string; trashed?: boolean; modifiedTime?: string; copyFails?: true; size?: number; content?: Buffer };

export function fakeDrive(items: FakeItem[] = []) {
  let made = 0;
  const raw = (i: FakeItem) => ({
    id: i.id, name: i.name, mimeType: i.mimeType ?? "application/pdf", size: String(i.size ?? i.content?.length ?? 10), trashed: i.trashed ?? false, parents: [i.parent],
    modifiedTime: i.modifiedTime ?? "2026-12-28T10:00:00.000Z", webViewLink: `https://drive.google.com/file/d/${i.id}/view`,
  });
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const add = (name: string, parent: string, mimeType?: string) => {
    const item: FakeItem = { id: `made-${++made}`, name, parent, mimeType };
    items.push(item);
    return reply(raw(item));
  };
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const [id, verb] = url.pathname.replace("/drive/v3/files", "").split("/").slice(1);
    const body = init?.body ? JSON.parse(init.body as string) : null;
    if (!id && init?.method === "POST") return add(body.name, body.parents?.[0] ?? "root", body.mimeType);
    if (!id) {
      const parent = /^'([^']+)' in parents/.exec(url.searchParams.get("q") ?? "")?.[1];
      return reply({ files: items.filter((i) => i.parent === parent && !i.trashed).map(raw) });
    }
    const item = items.find((i) => i.id === id);
    if (!item) return reply({ error: { message: "SECRET google text" } }, 404);
    if (verb === "copy") return item.copyFails ? reply({ error: { message: `SECRET ${item.name}` } }, 403) : add(body.name, body.parents[0], item.mimeType);
    if (url.searchParams.get("alt") === "media") return new Response(new Uint8Array(item.content ?? []));
    return reply(raw(item));
  });
  const calls = (method: string) => fetchFn.mock.calls.filter(([, init]) => init?.method === method).length;
  return { items, fetchFn, calls };
}
