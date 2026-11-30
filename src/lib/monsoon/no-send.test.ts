import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { GMAIL_ENDPOINTS } from "./gmail/owner";

// Monsoon never sends email. This scan fails the build if any server file reaches for a way to send,
// modify, trash or insert mail, or for a mail library. Same roots as no-delete.test.ts, plus every
// script under scripts/monsoon.
const ROOT = join(__dirname, "..", "..");
const SCAN = [join(ROOT, "lib", "monsoon"), join(ROOT, "app", "api", "monsoon")];
const TESTING = join(ROOT, "lib", "monsoon", "testing") + sep;
const SCRIPTS = join(ROOT, "..", "scripts", "monsoon");
const rel = (f: string): string => relative(ROOT, f).split(sep).join("/");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !full.startsWith(TESTING)) out.push(full);
  }
  return out;
}
const scanned = (): string[] => [...SCAN.flatMap(files), ...files(SCRIPTS)];

// Every quoted or template string literal in the text.
const LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
// smtp / nodemailer count only as a module specifier: import ... from "x", import("x"), require("x").
const MODULE_SPECIFIER = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(?\s*)(["'`])[^"'`\n]*(?:smtp|nodemailer)[^"'`\n]*\1/i;

const RULES: { name: string; hit: (t: string) => boolean }[] = [
  {
    name: "/send in a Gmail URL",
    hit: (t) => (t.match(LITERAL) ?? []).some((s) => /\/send\b/i.test(s) && /googleapis\.com|users\/me/i.test(s)),
  },
  { name: "messages.send", hit: (t) => /\bmessages\.send\b/.test(t) },
  { name: "drafts.send", hit: (t) => /\bdrafts\.send\b/.test(t) },
  { name: "gmail.send", hit: (t) => /\bgmail\.send\b/.test(t) },
  { name: "gmail.modify", hit: (t) => /\bgmail\.modify\b/.test(t) },
  { name: "gmail.insert", hit: (t) => /\bgmail\.insert\b/.test(t) },
  { name: "full-mailbox scope", hit: (t) => /["'`]https:\/\/mail\.google\.com\/?["'`]/.test(t) },
  { name: "mail library import", hit: (t) => MODULE_SPECIFIER.test(t) },
  { name: "/modify", hit: (t) => /\/modify\b/.test(t) },
  { name: "/trash", hit: (t) => /\/trash\b/.test(t) },
  { name: "batchModify", hit: (t) => /batchModify/.test(t) },
];

export function findSendPaths(text: string): string[] {
  return RULES.filter((r) => r.hit(text)).map((r) => r.name);
}

describe("never send", () => {
  it("flags each forbidden string on its own", () => {
    const samples: [string, string][] = [
      ["/send in a Gmail URL", 'fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send")'],
      ["/send in a Gmail URL", "const u = `${BASE}/users/me/drafts/send`;"],
      ["/send in a Gmail URL", '"https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media"'],
      ["messages.send", "gmail.users.messages.send({})"],
      ["drafts.send", "await gmail.users.drafts.send({})"],
      ["gmail.send", 'scope: "https://www.googleapis.com/auth/gmail.send"'],
      ["gmail.modify", 'scope: "https://www.googleapis.com/auth/gmail.modify"'],
      ["gmail.insert", 'scope: "https://www.googleapis.com/auth/gmail.insert"'],
      ["full-mailbox scope", 'scope: "https://mail.google.com/"'],
      ["full-mailbox scope", "scope: 'https://mail.google.com'"],
      ["mail library import", 'import nodemailer from "nodemailer";'],
      ["mail library import", 'const m = require("x-smtp");'],
      ["mail library import", 'const m = await import("Nodemailer");'],
      ["mail library import", "import { SMTPClient } from 'smtp-client';"],
      ["/modify", "post(`${base}/users/me/messages/${id}/modify`)"],
      ["/trash", 'post("users/me/messages/abc/trash")'],
      ["batchModify", "gmail.users.messages.batchModify({})"],
    ];
    for (const [name, text] of samples) expect(findSendPaths(text), text).toContain(name);
  });

  it("passes what the Gmail client is allowed to use, and prose", () => {
    for (const text of [
      'const p = "users/me/drafts";',
      '"https://www.googleapis.com/auth/gmail.compose"',
      '"https://www.googleapis.com/auth/gmail.readonly"',
      'fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/abc")',
      'const link = "https://mail.google.com/mail/u/0/#all/abc";',
      "// the smtp relay is not used; we never nodemailer anything",
      "Draft saved in Gmail",
      "const sender = 'smtp-free';",
    ]) {
      expect(findSendPaths(text), text).toEqual([]);
    }
  });

  it("finds the Monsoon server files and scripts to scan", () => {
    const found = scanned().map(rel);
    expect(found).toContain("lib/monsoon/capture.ts");
    expect(found).toContain("lib/monsoon/gmail/owner.ts");
    expect(found).toContain("app/api/monsoon/save/route.ts");
    expect(found).toContain("../scripts/monsoon/admin.ts");
    expect(found.some((f) => f.includes("/testing/"))).toBe(false);
    expect(found.some((f) => f.endsWith(".test.ts"))).toBe(false);
  });

  it("no Monsoon server file can send, modify, trash or insert mail", () => {
    const bad: string[] = [];
    for (const file of scanned()) {
      const hits = findSendPaths(readFileSync(file, "utf8"));
      if (hits.length) bad.push(`${rel(file)}: ${hits.join(", ")}`);
    }
    expect(bad).toEqual([]);
  });

  const CLIENT = join(ROOT, "lib", "monsoon", "gmail", "client.ts");
  // Skipped (with this note) until Task 3 creates client.ts.
  it.skipIf(!existsSync(CLIENT))("every Gmail URL path in client.ts is on the allow-list", () => {
    const source = readFileSync(CLIENT, "utf8");
    const paths = [...source.matchAll(/gmail\.googleapis\.com\/gmail\/v1\/([^"'`?\s]*)/g)].map((m) =>
      m[1].replace(/\$\{[^}]*\}/g, "{id}"),
    );
    for (const p of paths) expect(GMAIL_ENDPOINTS, p).toContain(p);
  });
});
