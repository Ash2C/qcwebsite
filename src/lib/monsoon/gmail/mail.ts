import { randomUUID } from "node:crypto";

// Pure mail helpers: address parsing, plain-text extraction, draft MIME. No network here.

const BARE_ADDRESS = /^[^\s@<>,"()]+@[^\s@<>,"()]+$/;

/**
 * Lowercased bare addresses from an address header. Handles display names, quoted commas, groups.
 * The sender writes this header, so nothing quoted or commented is ever read as an address, and a
 * malformed part gives none. An unclosed quote or comment takes the rest of the header with it.
 */
export function parseAddresses(header: string): string[] {
  const out = new Set<string>();
  let text = ""; // the part outside brackets: a comment is a space, a quoted string a lone quote
  let inside = ""; // what the brackets hold
  let angled = false;
  let open = false;
  let named = false; // a group name was dropped
  let renamed = false; // a second colon: only brackets can still say which address is meant
  let bad = false;
  let quoted = false;
  let depth = 0; // comments nest: counted, so no nesting can overflow the stack

  const add = (c: string): void => {
    if (open) inside += c;
    else {
      text += c;
      if (angled && c.trim()) bad = true; // only space or comments may follow the brackets
    }
  };
  const endPart = (): void => {
    const address = (angled ? inside : text).trim().toLowerCase();
    if (!bad && !open && !quoted && !depth && (angled || !renamed) && BARE_ADDRESS.test(address)) out.add(address);
    text = inside = "";
    angled = open = named = renamed = bad = false;
  };

  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (quoted || depth) {
      if (c === "\\") i++;
      else if (quoted) quoted = c !== '"';
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    } else if (c === '"') {
      quoted = true;
      add(c);
    } else if (c === "(") {
      depth = 1;
      add(" ");
    } else if (c === "<") {
      if (angled) bad = true;
      angled = open = true;
    } else if (c === ">" && open) {
      open = false;
    } else if (!open && (c === "," || c === ";")) endPart();
    else if (!open && c === ":") {
      if (angled) bad = true;
      if (named) renamed = true;
      named = true;
      text = "";
    } else add(c);
  }
  endPart();
  return [...out];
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
export const headerLine = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();
// 39 bytes are 52 characters of base64: with "Subject: " in front the first line stays within the 76 RFC 2047 allows.
const WORD_BYTES = 39;

/** As it is in ASCII; else in encoded words, one to a line, each of whole characters. */
function encodeSubject(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const words = [""];
  for (const c of s) {
    if (Buffer.byteLength(words[words.length - 1] + c, "utf8") > WORD_BYTES) words.push("");
    words[words.length - 1] += c;
  }
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ");
}

export type Attachment = { name: string; type: string; data: Buffer };

// What a file name may hold to be written as it is; any other name is percent-encoded.
const PLAIN_NAME = /^[\w .,()&+'-]{1,200}$/;
const PLAIN_TYPE = /^[\w.+-]+\/[\w.+-]+$/;
const NAME_CHUNK = 60; // encoded characters on one line

/** The filename parameter: quoted, or per RFC 2231 in ASCII only and in short pieces. No name can end it or start a header. */
function filenameParam(name: string): string {
  const text = headerLine(name);
  if (PLAIN_NAME.test(text)) return ` filename="${text}"`;
  const chunks = [""];
  for (const byte of Buffer.from(text, "utf8")) {
    const c = String.fromCharCode(byte);
    const next = /[A-Za-z0-9._-]/.test(c) ? c : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    if (chunks[chunks.length - 1].length + next.length > NAME_CHUNK) chunks.push("");
    chunks[chunks.length - 1] += next;
  }
  if (chunks.length === 1) return ` filename*=UTF-8''${chunks[0]}`;
  return chunks.map((c, i) => `\r\n filename*${i}*=${i === 0 ? "UTF-8''" : ""}${c}`).join(";");
}

export type DraftInput = {
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
  attachments?: Attachment[];
};

const newBoundary = (): string => `mon_${randomUUID().replace(/-/g, "")}`;

/** The RFC 2822 message: multipart/alternative with text/plain and text/html; with files, inside a multipart/mixed. */
export function buildDraftMime(d: DraftInput): Buffer {
  const files = d.attachments ?? [];
  const boundary = newBoundary();
  const outer = newBoundary();
  const alternative = `Content-Type: multipart/alternative; boundary="${boundary}"`;
  const headers = [
    `From: ${headerLine(d.from)}`,
    `To: ${d.to.map(headerLine).join(", ")}`,
    ...(d.cc.length ? [`Cc: ${d.cc.map(headerLine).join(", ")}`] : []),
    `Subject: ${encodeSubject(headerLine(d.subject))}`,
    ...(d.inReplyTo ? [`In-Reply-To: ${headerLine(d.inReplyTo)}`] : []),
    ...(d.references ? [`References: ${headerLine(d.references)}`] : []),
    "MIME-Version: 1.0",
    ...(files.length ? [`Content-Type: multipart/mixed; boundary="${outer}"`, "", `--${outer}`] : []),
    alternative,
  ];
  const text = d.body.replace(/\r\n?/g, "\n").replace(/\n/g, "\r\n");
  const b64 = (data: string | Buffer): string =>
    ((typeof data === "string" ? Buffer.from(data, "utf8") : data).toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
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
    ...files.flatMap((f) => [
      `--${outer}`,
      `Content-Type: ${PLAIN_TYPE.test(f.type) ? f.type : "application/octet-stream"}`,
      `Content-Disposition: attachment;${filenameParam(f.name)}`,
      "Content-Transfer-Encoding: base64",
      "",
      b64(f.data),
    ]),
    ...(files.length ? [`--${outer}--`] : []),
    "",
  ];
  return Buffer.from(lines.join("\r\n"), "utf8");
}

/** The same in base64url, as Gmail takes it inside JSON. */
export const buildDraftRaw = (d: DraftInput): string => buildDraftMime(d).toString("base64url");
