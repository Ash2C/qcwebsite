import { randomUUID } from "node:crypto";

// Pure mail helpers: address parsing, plain-text extraction, draft MIME. No network here.

const BARE_ADDRESS = /^[^\s@<>,"()]+@[^\s@<>,"()]+$/;

/** Lowercased bare addresses from an address header. Handles display names, quoted commas, groups. */
export function parseAddresses(header: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = false;
  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (quoted) {
      if (c === "\\") {
        cur += c + (header[++i] ?? "");
        continue;
      }
      if (c === '"') quoted = false;
      cur += c;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "<") angle = true;
    else if (c === ">") angle = false;
    if ((c === "," || c === ";") && !angle) {
      parts.push(cur);
      cur = "";
    } else cur += c;
  }
  parts.push(cur);

  const out: string[] = [];
  for (const part of parts) {
    const inAngle = part.match(/<([^<>]*)>/);
    let candidate = inAngle ? inAngle[1] : part.replace(/^[^:]*:/, "");
    candidate = candidate.trim().toLowerCase();
    if (BARE_ADDRESS.test(candidate) && !out.includes(candidate)) out.push(candidate);
  }
  return out;
}

/** True only when the address is on exactly one of the domains (not subdomains, not look-alikes). */
export function isInternal(addr: string, domains: readonly string[]): boolean {
  const a = addr.trim().toLowerCase();
  return domains.some((d) => a.endsWith(`@${d.toLowerCase()}`));
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type Part = { mimeType?: string; filename?: string; body?: { data?: string }; parts?: Part[] };

function collect(part: Part, mime: string, into: string[]): void {
  if (part.filename) return; // attachments are never mail text
  if (part.mimeType === mime && part.body?.data) into.push(decodeBase64Url(part.body.data));
  for (const p of part.parts ?? []) collect(p, mime, into);
}

/** Message text from a Gmail payload: text/plain parts if any, else HTML stripped to text. */
export function plainText(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const root = payload as Part;
  const plain: string[] = [];
  collect(root, "text/plain", plain);
  if (plain.some((t) => t.trim())) return plain.join("\n").trim();
  const html: string[] = [];
  collect(root, "text/html", html);
  return html.map(htmlToText).join("\n").trim();
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function bodyToHtml(body: string): string {
  return body
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => `<div>${escapeHtml(p).replace(/\n/g, "<br>")}</div>`)
    .join("<div><br></div>");
}

// One header value on one line: CR/LF can never start a new header.
const oneLine = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();
const encodeSubject = (s: string): string =>
  /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;

export type DraftInput = {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
};

/** base64url RFC 2822 message: multipart/alternative with text/plain and text/html. */
export function buildDraftRaw(d: DraftInput): string {
  const boundary = `mon_${randomUUID().replace(/-/g, "")}`;
  const headers = [
    `From: ${oneLine(d.from)}`,
    `To: ${d.to.map(oneLine).join(", ")}`,
    ...(d.cc.length ? [`Cc: ${d.cc.map(oneLine).join(", ")}`] : []),
    `Subject: ${encodeSubject(oneLine(d.subject))}`,
    ...(d.inReplyTo ? [`In-Reply-To: ${oneLine(d.inReplyTo)}`] : []),
    ...(d.references ? [`References: ${oneLine(d.references)}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const text = d.body.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
  const b64 = (s: string): string => (Buffer.from(s, "utf8").toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
  const lines = [
    ...headers,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(bodyToHtml(d.body)),
    `--${boundary}--`,
    "",
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}
