import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

// Monsoon creates folders, copies files in and reads them; it does nothing else in Google Drive.
// This scan fails the build if any file in src or scripts asks for more Drive access than
// drive.file, or reaches for a way to share, change, move or delete a file. Built like no-send.test.ts.
const ROOT = join(__dirname, "..", "..");
const SCAN = [ROOT, join(ROOT, "..", "scripts")];
const TESTING = join(ROOT, "lib", "monsoon", "testing") + sep;
const rel = (f: string): string => relative(ROOT, f).split(sep).join("/");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full));
    else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !full.startsWith(TESTING)) out.push(full);
  }
  return out;
}
const scanned = (): string[] => SCAN.flatMap(files);

// The method and /permissions rules look only at files that work with Drive: Monsoon's own routes
// use DELETE and PUT too.
const USES_DRIVE = /googleapis\.com\/(?:upload\/)?drive\b|\/drive\/client\b/;
const DRIVE_FILES = /lib\/monsoon\/drive\//;

const RULES: { name: string; driveOnly?: true; hit: (t: string) => boolean }[] = [
  { name: "other Drive scope", hit: (t) => /auth\/drive(?!\.file(?![\w.]))/.test(t) || /["'`]drive\.(?!file["'`])[a-z.]+["'`]/.test(t) },
  { name: "/permissions", driveOnly: true, hit: (t) => /\/permissions\b|\bpermissions\.(?:create|update|delete)\b/.test(t) },
  { name: "DELETE, PUT or PATCH", driveOnly: true, hit: (t) => /["'`](?:DELETE|PUT|PATCH)["'`]/i.test(t) },
  { name: "moving a file", driveOnly: true, hit: (t) => /\b(?:add|remove)Parents\b/.test(t) },
  { name: "files.delete", hit: (t) => /\bfiles\.(?:delete|emptyTrash)\b/.test(t) },
  { name: "files.update", hit: (t) => /\bfiles\.update\b/.test(t) },
];

export function findDriveLimits(text: string, file = ""): string[] {
  const drive = USES_DRIVE.test(text) || DRIVE_FILES.test(file);
  return RULES.filter((r) => (drive || !r.driveOnly) && r.hit(text)).map((r) => r.name);
}

const API = 'const API = "https://www.googleapis.com/drive/v3/files"; ';

describe("file-only Drive access", () => {
  it("flags each forbidden thing on its own", () => {
    const samples: [string, string][] = [
      ["other Drive scope", '"https://www.googleapis.com/auth/drive"'],
      ["other Drive scope", '"https://www.googleapis.com/auth/drive.readonly"'],
      ["other Drive scope", "`https://www.googleapis.com/auth/drive.metadata.readonly`"],
      ["other Drive scope", '"openid https://www.googleapis.com/auth/drive.appdata"'],
      ["other Drive scope", 'const s = BASE + "drive.readonly";'],
      ["/permissions", `${API}fetch(\`\${API}/\${id}/permissions\`)`],
      ["/permissions", `${API}drive.permissions.create({})`],
      ["DELETE, PUT or PATCH", `${API}fetch(API, { method: "DELETE" })`],
      ["DELETE, PUT or PATCH", `${API}fetch(API, { method: 'PUT' })`],
      ["DELETE, PUT or PATCH", `${API}fetch(API, { method: "patch" })`],
      ["DELETE, PUT or PATCH", 'import { x } from "@/lib/monsoon/drive/client"; call("PATCH")'],
      ["DELETE, PUT or PATCH", 'fetch("https://www.googleapis.com/upload/drive/v3/files/a", { method: "PATCH" })'],
      ["moving a file", `${API}query.set("addParents", id)`],
      ["files.delete", "drive.files.delete({ fileId })"],
      ["files.update", "await drive.files.update({ fileId })"],
    ];
    for (const [name, text] of samples) expect(findDriveLimits(text), text).toContain(name);
    expect(findDriveLimits('send("DELETE")', "lib/monsoon/drive/folder.ts")).toContain("DELETE, PUT or PATCH");
  });

  it("passes what Monsoon may do, and other code", () => {
    for (const text of [
      '"https://www.googleapis.com/auth/drive.file"',
      '"openid email https://www.googleapis.com/auth/drive.file"',
      `${API}fetch(\`\${API}/\${id}/copy\`, { method: "POST" })`,
      `${API}fetch(\`\${API}/\${id}?alt=media\`, { method: "GET" })`,
      'fetch("/api/monsoon/granola", { method: "DELETE" })',
      "// Monsoon never deletes a file",
    ]) {
      expect(findDriveLimits(text), text).toEqual([]);
    }
  });

  it("finds the files to scan", () => {
    const found = scanned().map(rel);
    expect(found).toContain("lib/monsoon/drive/client.ts");
    expect(found).toContain("lib/monsoon/drive/oauth.ts");
    expect(found).toContain("app/api/monsoon/drive/callback/route.ts");
    expect(found).toContain("../scripts/monsoon/admin.ts");
    expect(found.some((f) => f.startsWith("lib/monsoon/testing/"))).toBe(false);
    expect(found.some((f) => /\.test\.tsx?$/.test(f))).toBe(false);
  });

  it("no file asks Drive for more", () => {
    const bad: string[] = [];
    for (const file of scanned()) {
      const hits = findDriveLimits(readFileSync(file, "utf8"), rel(file));
      if (hits.length) bad.push(`${rel(file)}: ${hits.join(", ")}`);
    }
    expect(bad).toEqual([]);
  });
});
