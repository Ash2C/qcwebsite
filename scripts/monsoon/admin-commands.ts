// Command logic for the Monsoon admin tool. Takes its database and output as dependencies so tests can drive it.
// Never reads the master key, so it can never decrypt or print a stored credential.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ClientBase } from "pg";
import { POOLER_HOST, PROJECT_REF } from "../../src/lib/monsoon/accounts/address";
import { generatePasscode, hashPasscode, hashToken, newToken } from "../../src/lib/monsoon/accounts/crypto";
import { ConsentError } from "./gmail-oauth";
import { setAccess } from "../../src/lib/monsoon/connector/store";
import { clearDriveLink } from "../../src/lib/monsoon/drive/link";
import { clearToken, findOwner } from "../../src/lib/monsoon/gmail/link";
import { GMAIL_MAILBOXES, mailboxFor, oauthClientFor, type GmailMailbox } from "../../src/lib/monsoon/gmail/owner";
import { CRM_LATEST_VERSION } from "../../src/lib/monsoon/accounts/crm-schema.generated";
import {
  checkSchemaName,
  generateSetupScript,
  loginAndPoliciesScript,
  groupGrantStatements,
  todoGrantStatements,
  type SetupVocabulary,
} from "../../src/lib/monsoon/accounts/setup-script";
import { clientNames } from "../../src/lib/monsoon/accounts/shared-names";

export type PostReply = { status: number; body: { ok?: boolean; error?: string; failure?: string } };

export interface AdminDeps {
  db: ClientBase;
  out: (line: string) => void;
  env?: Record<string, string | undefined>;
  readFile?: (path: string) => string;
  now?: () => Date;
  /** Opens a connection to a client's Supabase project as its owner (`host`). */
  connectOwner?: (url: string) => Promise<ClientBase & { end(): Promise<void> }>;
  /** Posts JSON to the live server (`host` submits its setup link there). */
  post?: (url: string, body: Record<string, string>) => Promise<PostReply>;
  randomPassword?: () => string;
  /** Test-only: Postgres roles are cluster-wide, so tests give the login their own name. */
  appRole?: string;
  /** Runs the local Google consent for a mailbox (real one: gmail-oauth.ts). The live server checks the token. */
  gmailConsent?: (mailbox: GmailMailbox, client: { id: string; secret: string }) => Promise<{ refreshToken: string }>;
  /** GETs the live server with headers (`gmail sync` calls the cron route with the cron secret). */
  get?: (url: string, headers: Record<string, string>) => Promise<{ status: number; body: unknown }>;
}

const USAGE = [
  "Usage:",
  "  migrate",
  '  customer add <code> "<name>" [--model <id>]',
  '  person add <code> "<display name>" <OWNER> [--passcode-from-env MONSOON_PASSCODE]',
  "  person reset|suspend|resume <code> <OWNER>",
  '  pipeline add <code> <key> "<label>" --default-role <role> --stages <json> --roles <json>',
  "  host <code> <pipeline key> --ref <ref> --pooler <host> --owner-password-from-env <VAR> [--replace]",
  "  upgrade <code> <pipeline key> [--owner-password-from-env <VAR> --pooler <host>]",
  "  upgrade --all-shared",
  "  link <code>",
  "  script <code> <pipeline key> [--login-only]",
  "  status",
  "  connector on|off <code> <OWNER>",
  "  connector list <code>",
  "  ask-review",
  "  usage [<code>] [--days <1-365>]",
  "  people <code>",
  "  suspend|resume <code>",
  "  forget <code>",
  "  gmail connect <pipeline key> [--server <url>]",
  "  gmail status",
  "  gmail disconnect <pipeline key>",
  "  gmail sync [--days <1-90>] [--server <url>]",
];

const MAX_PEOPLE = 50;
const LINK_DAYS = 7;
const HOST_LINK_MINUTES = 15;
const GMAIL_LINK_MINUTES = 10;
/** What `forget` leaves in place of the email and name on a sign-up request. */
const FORGOTTEN = "forgotten";
const NOT_CONNECTED = "The pipeline is not connected until host runs again successfully.";
/**
 * Joins a person `p` to the grants `g` that still work: not revoked, holding tokens, and made since the
 * person's last passcode reset or suspension.
 */
const LIVE_GRANT = "g.person_id = p.id AND g.revoked_at IS NULL AND g.refresh_hash IS NOT NULL AND g.session_no = p.session_no";
/** Names are typed by other people (an app at registration, a person at sign-up), so control characters are dropped. */
const printable = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
const CODE_RE = /^[a-z0-9-]{3,32}$/;
const KEY_RE = /^[a-z0-9-]{2,32}$/;
const OWNER_RE = /^[A-Z]{2,4}$/;

class Fail extends Error {}
const fail = (msg: string): never => {
  throw new Fail(msg);
};

/** Any flag not listed for the command is refused, so a typo cannot silently change what it does. */
function parseArgs(
  args: string[],
  valueFlags: string[] = [],
  switches: string[] = [],
): { pos: string[]; flags: Map<string, string | true> } {
  const pos: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      if (valueFlags.includes(a)) {
        const v = args[++i];
        if (v === undefined) fail(`${a} needs a value`);
        flags.set(a, v);
      } else if (switches.includes(a)) flags.set(a, true);
      else fail(`unknown flag ${a}`);
    } else pos.push(a);
  }
  return { pos, flags };
}

function need(pos: string[], n: number): void {
  if (pos.length < n) fail("missing arguments");
}

function checkCode(code: string): string {
  if (!CODE_RE.test(code)) fail("company code must be 3-32 characters: a-z, 0-9, hyphen");
  return code;
}
function checkOwner(key: string): string {
  if (!OWNER_RE.test(key)) fail("owner key must be 2-4 capital letters");
  return key;
}

function parseJsonArray(raw: string | true | undefined, flag: string): unknown[] {
  if (typeof raw !== "string") return fail(`${flag} is required`);
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) return v;
  } catch {
    // fall through
  }
  return fail(`${flag} must be a JSON array`);
}

const VOCAB_KEY_RE = /^[a-z0-9_]{1,40}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const goodLabel = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= 60;

/** The vocabulary the setup script writes into the customer's stages and roles tables. Throws on a bad one. */
export function checkVocabulary(stages: unknown[], roles: unknown[], defaultRole: string): void {
  if (stages.length === 0) fail("--stages must list at least one stage");
  const keys = new Set<string>();
  const ords = new Set<number>();
  for (const st of stages) {
    if (!isRecord(st)) return fail("each stage must be an object with key, ord, label, terminal");
    const { key, ord, label, terminal } = st;
    if (typeof key !== "string" || !VOCAB_KEY_RE.test(key)) return fail("stage keys must be 1-40 characters: a-z, 0-9, underscore");
    if (typeof ord !== "number" || !Number.isInteger(ord)) return fail(`stage ${key}: ord must be a whole number`);
    if (!goodLabel(label)) fail(`stage ${key}: label must be 1-60 characters`);
    if (typeof terminal !== "boolean") fail(`stage ${key}: terminal must be true or false`);
    if (keys.has(key)) fail(`stage ${key} is listed twice`);
    if (ords.has(ord)) fail(`stage ord ${ord} is used twice`);
    keys.add(key);
    ords.add(ord);
  }
  if (roles.length === 0) fail("--roles must list at least one role");
  const roleKeys = new Set<string>();
  for (const r of roles) {
    if (!isRecord(r)) return fail("each role must be an object with key and label");
    const { key, label } = r;
    if (typeof key !== "string" || !VOCAB_KEY_RE.test(key)) return fail("role keys must be 1-40 characters: a-z, 0-9, underscore");
    if (!goodLabel(label)) fail(`role ${key}: label must be 1-60 characters`);
    if (roleKeys.has(key)) fail(`role ${key} is listed twice`);
    roleKeys.add(key);
  }
  if (!roleKeys.has(defaultRole)) fail("--default-role must be one of the keys in --roles");
}

function parseEnvFile(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    let v = t.slice(eq + 1).trim();
    if (/^(".*"|'.*')$/.test(v)) v = v.slice(1, -1);
    m.set(t.slice(0, eq).trim(), v);
  }
  return m;
}

function errorLine(err: unknown): string {
  if (err instanceof Fail || err instanceof ConsentError) return `Error: ${err.message}`;
  // Never echo driver messages: they can carry connection details.
  const code = (err as { code?: string } | null)?.code;
  const name = err instanceof Error ? err.name : "Error";
  return `Error: ${name}${typeof code === "string" && code.length === 5 ? ` (${code})` : ""}`;
}

/** The schema files this tool applies, by version number, read from the repo at run time. */
function schemaFiles(): { version: number; sql: string }[] {
  const dir = join(process.cwd(), "src", "lib", "monsoon", "testing");
  return readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()
    .map((f) => ({ version: Number(f.slice(0, 4)), sql: readFileSync(join(dir, f), "utf8") }))
    .filter((f) => f.version <= CRM_LATEST_VERSION);
}

/**
 * Brings one CRM to the newest version in one transaction: every schema file numbered above the CRM's
 * highest recorded version, one by one, then the restricted login's rights on what they added.
 * Returns what to print, `1 -> 2` or `already at 2`. Rolls back and throws on any failure.
 */
async function upgradeSchema(conn: ClientBase, schema: string, role: string, files: { version: number; sql: string }[]): Promise<string> {
  const sch = checkSchemaName(schema);
  await conn.query("BEGIN");
  try {
    await conn.query(`SET LOCAL search_path TO ${sch}`);
    const t = await conn.query("SELECT to_regclass('schema_migrations') AS t");
    if (!t.rows[0].t) fail("this database holds no Monsoon CRM");
    const cur = (await conn.query("SELECT coalesce(max(version), 0)::int AS v FROM schema_migrations")).rows[0].v as number;
    if (cur >= CRM_LATEST_VERSION) {
      await conn.query("COMMIT");
      return `already at ${cur}`;
    }
    // Every version up to the newest must be on disk before anything is applied.
    for (let v = cur + 1; v <= CRM_LATEST_VERSION; v++) {
      if (!files.some((f) => f.version === v)) fail(`the schema file for version ${v} is missing; run this from the app checkout root`);
    }
    for (const f of files.filter((x) => x.version > cur)) {
      await conn.query(f.sql);
      await conn.query("INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING", [f.version]);
    }
    await conn.query(todoGrantStatements(role, sch));
    await conn.query(groupGrantStatements(role, sch));
    await conn.query("COMMIT");
    return `${cur} -> ${CRM_LATEST_VERSION}`;
  } catch (err) {
    await conn.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

// Some networks reset the session pooler port (5432). MONSOON_OWNER_PORT=6543 sends the owner's
// connection through the transaction pooler; every owner command runs inside one transaction, so both work.
const OWNER_PORT_ERROR = "MONSOON_OWNER_PORT must be 5432 or 6543";
export function ownerPort(env: Record<string, string | undefined>): "5432" | "6543" | null {
  const port = env.MONSOON_OWNER_PORT ?? "5432";
  return port === "5432" || port === "6543" ? port : null;
}

function usage(out: (line: string) => void): number {
  for (const l of USAGE) out(l);
  return 1;
}

/**
 * Removes every Drive link of these people and returns how many. Call it inside the transaction, after
 * their rows were changed: a link being saved at that moment is then either refused or removed. An
 * accounts database still at version 11 has no such table, and so nothing to remove.
 */
async function removeDriveLinks(db: ClientBase, customerId: string, personIds: string[]): Promise<number> {
  const t = await db.query("SELECT to_regclass('public.drive_link') AS t");
  if (!t.rows[0].t) return 0;
  const links = await db.query("SELECT person_id, pipeline_key FROM drive_link WHERE person_id = ANY($1::uuid[])", [personIds]);
  for (const link of links.rows as { person_id: string; pipeline_key: string }[]) {
    await clearDriveLink(db, { customerId, personId: link.person_id, sessionNo: null }, link.pipeline_key);
  }
  return links.rows.length;
}

export async function runAdmin(argv: string[], deps: AdminDeps): Promise<number> {
  const { db, out } = deps;
  const env = deps.env ?? process.env;
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, "utf8"));
  const now = deps.now ?? (() => new Date());

  async function customer(code: string): Promise<{ id: string; name: string }> {
    const r = await db.query("SELECT id, name FROM customers WHERE code = $1", [checkCode(code)]);
    return r.rows[0] ?? fail(`no customer with code ${code}`);
  }
  async function pipeline(customerId: string, key: string) {
    const r = await db.query(
      "SELECT id, vocab, label, project_ref, shared_schema, (db_url_enc IS NOT NULL) AS connected FROM pipelines WHERE customer_id = $1 AND key = $2",
      [customerId, key],
    );
    return r.rows[0] ?? fail(`no pipeline ${key}`);
  }
  /** What the setup script writes: the pipeline's stages and roles, and the customer's active people as owners. */
  async function setupVocabulary(
    customerId: string,
    p: { vocab?: { stages?: SetupVocabulary["stages"]; roles?: SetupVocabulary["roles"] } | null },
  ): Promise<SetupVocabulary> {
    const people = await db.query(
      "SELECT owner_key, display_name FROM people WHERE customer_id = $1 AND status = 'active' ORDER BY owner_key",
      [customerId],
    );
    return {
      stages: p.vocab?.stages ?? [],
      roles: p.vocab?.roles ?? [],
      owners: people.rows.map((r: { owner_key: string; display_name: string }) => ({ key: r.owner_key, name: r.display_name })),
    };
  }
  /** The live server a Gmail command talks to: --server, else the public address. https only (or localhost). */
  const serverBase = (flag: string | true | undefined): string => {
    const raw = typeof flag === "string" ? flag : publicBase();
    let u: URL | null = null;
    try {
      u = new URL(raw);
    } catch {
      u = null;
    }
    if (!u || (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1")) return fail("the server address must be https");
    return u.origin;
  };
  const publicBase = () => (env.MONSOON_PUBLIC_URL || "https://quantcloud.com").replace(/\/+$/, "");

  try {
    const [cmd, sub] = argv;
    switch (cmd) {
      case "migrate": {
        parseArgs(argv.slice(1));
        const t = await db.query("SELECT to_regclass('public.accounts_migrations') AS t");
        if (t.rows[0].t) {
          const v = await db.query("SELECT 1 FROM accounts_migrations WHERE version = 14");
          if (v.rowCount) {
            out("Schema already applied (version 14).");
            return 0;
          }
        }
        await db.query(readFile(join(process.cwd(), "src", "lib", "monsoon", "accounts", "schema.sql")));
        out("Schema applied (version 14).");
        return 0;
      }
      case "customer": {
        if (sub !== "add") return usage(out);
        const { pos, flags } = parseArgs(argv.slice(2), ["--model"]);
        need(pos, 2);
        const code = checkCode(pos[0]);
        const model = typeof flags.get("--model") === "string" ? (flags.get("--model") as string) : null;
        if (code === "quantcloud" && model && /opus|fable/i.test(model)) fail("that model is not allowed for quantcloud");
        const r = model
          ? await db.query("INSERT INTO customers (code, name, model) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING RETURNING id", [code, pos[1], model])
          : await db.query("INSERT INTO customers (code, name) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING RETURNING id", [code, pos[1]]);
        if (!r.rowCount) fail(`customer ${code} already exists`);
        out(`Customer ${code} added.`);
        return 0;
      }
      case "person": {
        const { pos, flags } = parseArgs(argv.slice(2), sub === "add" ? ["--passcode-from-env"] : []);
        if (sub === "add") {
          need(pos, 3);
          const c = await customer(pos[0]);
          const owner = checkOwner(pos[2]);
          const count = await db.query("SELECT count(*)::int AS n FROM people WHERE customer_id = $1", [c.id]);
          if (count.rows[0].n >= MAX_PEOPLE) fail(`a customer can have at most ${MAX_PEOPLE} people`);
          let passcode: string;
          const fromEnv = flags.get("--passcode-from-env");
          if (typeof fromEnv === "string") {
            const file = parseEnvFile(readFile(join(homedir(), ".quantcloud", "monsoon.env")));
            passcode = file.get(fromEnv) ?? fail(`${fromEnv} not found in monsoon.env`);
          } else passcode = generatePasscode();
          const hash = await hashPasscode(passcode);
          const r = await db.query(
            "INSERT INTO people (customer_id, display_name, owner_key, passcode_hash) VALUES ($1, $2, $3, $4) ON CONFLICT (customer_id, owner_key) DO NOTHING RETURNING id",
            [c.id, pos[1], owner, hash],
          );
          if (!r.rowCount) fail(`${owner} already exists for ${pos[0]}`);
          // The first person of a customer keeps its Claude key until `keyholder` names someone else.
          await db.query("UPDATE customers SET key_person_id = $2 WHERE id = $1 AND key_person_id IS NULL", [c.id, r.rows[0].id]);
          out(`Person ${owner} added.`);
          if (typeof fromEnv === "string") out(`Passcode set from ${fromEnv}`);
          else {
            out(passcode);
            out("Send this passcode to the person now. It cannot be shown again.");
          }
          return 0;
        }
        if (sub === "reset" || sub === "suspend" || sub === "resume") {
          need(pos, 2);
          const c = await customer(pos[0]);
          const owner = checkOwner(pos[1]);
          let r;
          if (sub === "reset") {
            let drive = 0;
            const passcode = generatePasscode();
            const hash = await hashPasscode(passcode);
            await db.query("BEGIN");
            try {
              r = await db.query(
                // A reset can hand the seat to someone else: their Granola connection, Google link and Drive links do not go with it.
                "UPDATE people SET passcode_hash = $3, session_no = session_no + 1, google_sub = NULL, granola_key_enc = NULL, granola_status = NULL, granola_checked_at = NULL, granola_key_set_at = NULL WHERE customer_id = $1 AND owner_key = $2 RETURNING id",
                [c.id, owner, hash],
              );
              // Nor does the connector: only `connector on` gives it.
              if (r.rowCount) {
                await setAccess(r.rows[0].id, false, db);
                drive = await removeDriveLinks(db, c.id, [r.rows[0].id]);
              }
              await db.query("COMMIT");
            } catch (err) {
              await db.query("ROLLBACK").catch(() => undefined);
              throw err;
            }
            if (r.rowCount) {
              out(passcode);
              out("Send this passcode to the person now. It cannot be shown again.");
              out(`Google Drive links removed: ${drive}.`);
            }
          } else if (sub === "suspend") {
            r = await db.query(
              "UPDATE people SET status = 'suspended', session_no = session_no + 1 WHERE customer_id = $1 AND owner_key = $2 RETURNING id",
              [c.id, owner],
            );
            if (r.rowCount) out(`Person ${owner} suspended.`);
          } else {
            r = await db.query("UPDATE people SET status = 'active' WHERE customer_id = $1 AND owner_key = $2 RETURNING id", [c.id, owner]);
            if (r.rowCount) out(`Person ${owner} resumed.`);
          }
          if (!r.rowCount) fail(`no person ${owner} for ${pos[0]}`);
          return 0;
        }
        return usage(out);
      }
      case "keyholder": {
        // Names the one person who may change the customer's Claude key in the app.
        const { pos } = parseArgs(argv.slice(1));
        need(pos, 2);
        const c = await customer(pos[0]);
        const owner = checkOwner(pos[1]);
        const r = await db.query(
          "UPDATE customers SET key_person_id = (SELECT id FROM people WHERE customer_id = $1 AND owner_key = $2) WHERE id = $1 AND EXISTS (SELECT 1 FROM people WHERE customer_id = $1 AND owner_key = $2) RETURNING id",
          [c.id, owner],
        );
        if (!r.rowCount) fail(`no person ${owner} for ${pos[0]}`);
        out(`${owner} now keeps the Claude key for ${pos[0]}.`);
        return 0;
      }
      case "pipeline": {
        if (sub !== "add") return usage(out);
        const { pos, flags } = parseArgs(argv.slice(2), ["--default-role", "--stages", "--roles"]);
        need(pos, 3);
        const c = await customer(pos[0]);
        if (!KEY_RE.test(pos[1])) fail("pipeline key must be 2-32 characters: a-z, 0-9, hyphen");
        const role = flags.get("--default-role");
        if (typeof role !== "string") fail("--default-role is required");
        const stages = parseJsonArray(flags.get("--stages"), "--stages");
        const roles = parseJsonArray(flags.get("--roles"), "--roles");
        checkVocabulary(stages, roles, role as string);
        const r = await db.query(
          `INSERT INTO pipelines (customer_id, key, label, default_role, position, vocab)
           VALUES ($1, $2, $3, $4, (SELECT COALESCE(MAX(position), 0) + 1 FROM pipelines WHERE customer_id = $1), $5)
           ON CONFLICT (customer_id, key) DO NOTHING RETURNING id`,
          [c.id, pos[1], pos[2], role, JSON.stringify({ stages, roles })],
        );
        if (!r.rowCount) fail(`pipeline ${pos[1]} already exists`);
        out(`Pipeline ${pos[1]} added.`);
        return 0;
      }
      case "link": {
        // A key link carries the customer's Claude key only; databases are set up with `host`.
        const { pos } = parseArgs(argv.slice(1));
        need(pos, 1);
        if (pos.length > 1) fail("link takes only the company code; use host for a pipeline's database");
        const c = await customer(pos[0]);
        const token = newToken();
        const expires = new Date(now().getTime() + LINK_DAYS * 86400_000);
        await db.query(
          "INSERT INTO setup_links (customer_id, pipeline_id, token_hash, purpose, expires_at) VALUES ($1, NULL, $2, 'key', $3)",
          [c.id, hashToken(token), expires],
        );
        out(`${publicBase()}/monsoon/setup/${token}`);
        out(`Valid ${LINK_DAYS} days, single use. It cannot be shown again.`);
        return 0;
      }
      case "host": {
        // Builds the client's CRM in their Supabase project as its owner, then hands the project, pooler and a
        // generated login password to the live server, which checks the login and stores the connection encrypted.
        const { pos, flags } = parseArgs(argv.slice(1), ["--ref", "--pooler", "--owner-password-from-env"], ["--replace"]);
        need(pos, 2);
        if (pos.length > 2) fail("host takes a company code and a pipeline key");
        const ref = flags.get("--ref");
        if (typeof ref !== "string") return fail("--ref is required");
        if (!PROJECT_REF.test(ref)) fail("--ref must be a 20-character project reference: a-z, 0-9");
        const poolerFlag = flags.get("--pooler");
        if (typeof poolerFlag !== "string") return fail("--pooler is required");
        const pooler = poolerFlag.toLowerCase();
        if (!POOLER_HOST.test(pooler)) fail("--pooler must be a Supabase pooler host ending in .pooler.supabase.com");
        const pwVar = flags.get("--owner-password-from-env");
        if (typeof pwVar !== "string") return fail("--owner-password-from-env is required");
        const replace = flags.has("--replace");
        const ownerPassword = env[pwVar];
        if (!ownerPassword) return fail(`environment variable ${pwVar} is not set`);
        const { connectOwner, post } = deps;
        if (!connectOwner || !post) return fail("host is not available here");
        let publicUrl: URL | null = null;
        try {
          publicUrl = new URL(publicBase());
        } catch {
          publicUrl = null;
        }
        if (!publicUrl || (publicUrl.protocol !== "https:" && publicUrl.hostname !== "localhost" && publicUrl.hostname !== "127.0.0.1")) {
          return fail("MONSOON_PUBLIC_URL must be an https address");
        }

        const c = await customer(pos[0]);
        const p = await pipeline(c.id, pos[1]);
        if (p.connected && !replace) fail(`pipeline ${pos[1]} is already connected. Pass --replace to host it again.`);
        const taken = await db.query("SELECT 1 FROM pipelines WHERE project_ref = $1 AND id <> $2", [ref, p.id]);
        if (taken.rowCount) fail("That project is already used by another pipeline.");

        const vocabulary = await setupVocabulary(c.id, p);
        const password = (deps.randomPassword ?? (() => randomBytes(32).toString("base64url")))();
        const hostPort = ownerPort(env);
        if (!hostPort) fail(OWNER_PORT_ERROR);
        const owner = await connectOwner(`postgresql://postgres.${ref}:${encodeURIComponent(ownerPassword)}@${pooler}:${hostPort}/postgres`);
        try {
          const t = await owner.query("SELECT to_regclass('public.people') AS t");
          if (t.rows[0].t) {
            const held = await owner.query("SELECT EXISTS (SELECT 1 FROM public.people) AS found");
            // --replace may rebuild over existing people only in the project this pipeline already uses.
            if (held.rows[0].found && !replace) {
              fail("That project already holds Monsoon data. Check the project reference, or pass --replace.");
            }
            if (held.rows[0].found && ref !== p.project_ref) fail("That project already holds Monsoon data. Check the project reference.");
          }
          await owner.query(generateSetupScript({ ...vocabulary, roleName: deps.appRole ?? "monsoon_app", password }));
          out(`CRM built in project ${ref}.`);

          // From here the login's password has changed: every failure also says the pipeline is not connected.
          try {
            const token = newToken();
            await db.query(
              "INSERT INTO setup_links (customer_id, pipeline_id, token_hash, purpose, expires_at) VALUES ($1, $2, $3, 'host', $4)",
              [c.id, p.id, hashToken(token), new Date(now().getTime() + HOST_LINK_MINUTES * 60_000)],
            );
            let reply: PostReply;
            try {
              reply = await post(`${publicBase()}/api/monsoon/setup`, { token, projectRef: ref, poolerHost: pooler, password });
            } catch (err) {
              // A network error can echo the request, so only its class name is shown.
              out(`Error: could not reach the setup route (${err instanceof Error ? err.name : "error"}).`);
              out(NOT_CONNECTED);
              return 1;
            }
            if (reply.status !== 200 || reply.body?.ok !== true) {
              const error = typeof reply.body?.error === "string" ? reply.body.error : `the server refused (status ${reply.status})`;
              out(`Error: ${error}`);
              out(NOT_CONNECTED);
              return 1;
            }
            out(`Pipeline ${pos[1]} hosted on project ${ref}.`);
            return 0;
          } catch (err) {
            out(errorLine(err));
            out(NOT_CONNECTED);
            return 1;
          }
        } finally {
          await owner.end().catch(() => undefined);
        }
      }
      case "upgrade": {
        // Brings existing client CRMs to the newest schema version on the owner's connection. One transaction
        // per CRM; a failed CRM is reported and the rest are still tried. Nothing here prints an address or password.
        const { pos, flags } = parseArgs(argv.slice(1), ["--owner-password-from-env", "--pooler"], ["--all-shared"]);
        const { connectOwner } = deps;
        if (!connectOwner) return fail("upgrade is not available here");
        const files = schemaFiles();
        const sharedUrl = () => env.MONSOON_SHARED_DB_ADMIN_URL || fail("MONSOON_SHARED_DB_ADMIN_URL is not set");
        const reason = (err: unknown) => errorLine(err).replace(/^Error: /, "");
        const runOn = async (url: string, targets: { label: string; schema: string; role: string }[]): Promise<boolean> => {
          let conn: ClientBase & { end(): Promise<void> };
          try {
            conn = await connectOwner(url);
          } catch (err) {
            for (const t of targets) out(`${t.label}: failed (${reason(err)})`);
            return false;
          }
          let ok = true;
          try {
            for (const t of targets) {
              try {
                out(`${t.label}: ${await upgradeSchema(conn, t.schema, t.role, files)}`);
              } catch (err) {
                ok = false;
                out(`${t.label}: failed (${reason(err)})`);
              }
            }
          } finally {
            await conn.end().catch(() => undefined);
          }
          return ok;
        };

        if (flags.has("--all-shared")) {
          if (pos.length > 0 || flags.size > 1) fail("upgrade --all-shared takes nothing else");
          const url = sharedUrl();
          const r = await db.query(
            `SELECT c.id, c.code, p.key, p.shared_schema FROM pipelines p JOIN customers c ON c.id = p.customer_id
              WHERE p.shared_schema IS NOT NULL ORDER BY c.code, p.key`,
          );
          if (r.rowCount === 0) {
            out("No pipelines in the shared database.");
            return 0;
          }
          const targets: { label: string; schema: string; role: string }[] = [];
          let allGood = true;
          for (const row of r.rows as { id: string; code: string; key: string; shared_schema: string }[]) {
            const names = clientNames(row.id);
            if (row.shared_schema !== names.schema) {
              out(`${row.code}/${row.key}: failed (the stored schema is not this customer's)`);
              allGood = false;
            } else targets.push({ label: `${row.code}/${row.key}`, schema: names.schema, role: names.role });
          }
          return (await runOn(url, targets)) && allGood ? 0 : 1;
        }

        need(pos, 2);
        if (pos.length > 2) fail("upgrade takes a company code and a pipeline key");
        const c = await customer(pos[0]);
        const p = await pipeline(c.id, pos[1]);
        const label = `${pos[0]}/${pos[1]}`;
        if (p.shared_schema) {
          const names = clientNames(c.id);
          if (p.shared_schema !== names.schema) fail("The stored schema is not this customer's.");
          return (await runOn(sharedUrl(), [{ label, schema: names.schema, role: names.role }])) ? 0 : 1;
        }
        if (!p.project_ref) return fail("This CRM is upgraded by the Quantcloud core, not here.");
        const pwVar = flags.get("--owner-password-from-env");
        if (typeof pwVar !== "string") return fail("This pipeline has its own database: pass --owner-password-from-env.");
        const ownerPassword = env[pwVar];
        if (!ownerPassword) return fail(`environment variable ${pwVar} is not set`);
        const poolerFlag = flags.get("--pooler");
        if (typeof poolerFlag !== "string") return fail("--pooler is required for a pipeline with its own database");
        const pooler = poolerFlag.toLowerCase();
        if (!POOLER_HOST.test(pooler)) fail("--pooler must be a Supabase pooler host ending in .pooler.supabase.com");
        if (!PROJECT_REF.test(p.project_ref)) fail("The project on file is not a valid project reference.");
        const upgradePort = ownerPort(env);
        if (!upgradePort) return fail(OWNER_PORT_ERROR);
        const ownerUrl = `postgresql://postgres.${p.project_ref}:${encodeURIComponent(ownerPassword)}@${pooler}:${upgradePort}/postgres`;
        return (await runOn(ownerUrl, [{ label, schema: "public", role: deps.appRole ?? "monsoon_app" }])) ? 0 : 1;
      }
      case "script": {
        const { pos, flags } = parseArgs(argv.slice(1), [], ["--login-only"]);
        if (flags.has("--login-only")) {
          out(loginAndPoliciesScript());
          return 0;
        }
        need(pos, 2);
        const c = await customer(pos[0]);
        const p = await pipeline(c.id, pos[1]);
        out(generateSetupScript(await setupVocabulary(c.id, p)));
        return 0;
      }
      case "status": {
        parseArgs(argv.slice(1));
        const cs = await db.query(
          `SELECT c.id, c.code, c.status, (c.claude_key_enc IS NOT NULL) AS has_key,
                  (SELECT owner_key FROM people k WHERE k.id = c.key_person_id) AS key_person,
                  (SELECT count(*)::int FROM people p WHERE p.customer_id = c.id) AS people
           FROM customers c ORDER BY c.code`,
        );
        for (const c of cs.rows) {
          const ps = await db.query(
            "SELECT key, (db_url_enc IS NOT NULL) AS connected, connected_at FROM pipelines WHERE customer_id = $1 ORDER BY position",
            [c.id],
          );
          const pipes = ps.rows
            .map((p: { key: string; connected: boolean; connected_at: Date | null }) =>
              p.connected && p.connected_at ? `${p.key} connected ${p.connected_at.toISOString().slice(0, 10)}` : `${p.key} not connected`,
            )
            .join(", ");
          const con = await db.query(
            `SELECT count(DISTINCT p.id)::int AS people, count(g.id)::int AS apps
               FROM connector_access a JOIN people p ON p.id = a.person_id
               LEFT JOIN connector_grants g ON ${LIVE_GRANT}
              WHERE p.customer_id = $1 AND a.enabled`,
            [c.id],
          );
          out(`${c.code} | ${c.status} | ${c.people} people | ${pipes || "no pipelines"} | Claude key ${c.has_key ? "set" : "missing"} | key holder ${c.key_person ?? "none"} | connector: ${con.rows[0].people} people, ${con.rows[0].apps} apps`);
        }
        if (cs.rowCount === 0) out("No customers.");
        return 0;
      }
      case "ask-review": {
        parseArgs(argv.slice(1));
        // Counts only, read-only: nothing here comes from a customer's CRM, and no question or answer is stored anywhere.
        const failures = ["no_speech", "mic_blocked", "unsupported"]; // the kinds that carry a detail
        const kinds = ["up", "down", ...failures, "replay", "stopped", "typed_instead"];
        const windows = [7, 30];
        const cs = await db.query("SELECT id, code FROM customers ORDER BY code");
        let shown = 0;
        for (const c of cs.rows) {
          const counts = async (days: number) => {
            const a = await db.query(
              `SELECT count(*) FILTER (WHERE action = 'ask')::int AS questions,
                      count(*) FILTER (WHERE action = 'speak')::int AS spoken
                 FROM activity WHERE customer_id = $1 AND at > now() - make_interval(days => $2)`,
              [c.id, days],
            );
            const f = await db.query(
              `SELECT kind, count(*)::int AS n FROM ask_feedback
                WHERE customer_id = $1 AND at > now() - make_interval(days => $2) GROUP BY kind`,
              [c.id, days],
            );
            const byKind = new Map<string, number>(f.rows.map((r: { kind: string; n: number }) => [r.kind, r.n]));
            return { questions: a.rows[0].questions as number, spoken: a.rows[0].spoken as number, byKind };
          };
          const rows = await Promise.all(windows.map(counts));
          const any = rows[1].questions + rows[1].spoken + [...rows[1].byKind.values()].reduce((x, y) => x + y, 0);
          if (any === 0) continue;
          shown++;
          windows.forEach((days, i) => {
            const r = rows[i];
            const parts = [
              `${c.code} | last ${days} days`,
              `questions ${r.questions}`,
              `spoken ${r.spoken}`,
              ...kinds.map((k) => `${k} ${r.byKind.get(k) ?? 0}`),
            ];
            out(parts.join(" | "));
          });
          for (const kind of failures) {
            const d = await db.query(
              `SELECT left(split_part(detail, ';', 1), 40) AS prefix, count(*)::int AS n
                 FROM ask_feedback
                WHERE customer_id = $1 AND kind = $2 AND detail IS NOT NULL AND at > now() - interval '30 days'
                GROUP BY 1 ORDER BY n DESC, prefix LIMIT 3`,
              [c.id, kind],
            );
            if (d.rowCount) out(`${c.code} | ${kind} details | ${d.rows.map((r: { prefix: string; n: number }) => `${r.prefix.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")} x${r.n}`).join(" | ")}`);
          }
        }
        if (shown === 0) out("No Ask activity or feedback in the last 30 days.");
        return 0;
      }
      case "usage": {
        // Read-only. What the AI actions cost, from the usage log: estimates at list price, not the bill.
        const { pos, flags } = parseArgs(argv.slice(1), ["--days"]);
        if (pos.length > 1) return usage(out);
        const raw = flags.get("--days");
        const days = raw === undefined ? 30 : typeof raw === "string" && /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
        if (!(days >= 1 && days <= 365)) fail("--days must be a whole number from 1 to 365");
        const only = pos.length === 1 ? await customer(pos[0]) : null;
        const where = "u.at > now() - make_interval(days => $1) AND ($2::uuid IS NULL OR u.customer_id = $2)";
        const args = [days, only?.id ?? null];
        // A sum or average is null when none of its rows has a price. The average leaves out runs whose
        // calls all failed: they cost nothing on record and would make the action look cheaper.
        const money = (v: number | null, digits: number) => (v === null ? "n/a" : `$${v.toFixed(digits)}`);
        const actions = await db.query(
          `SELECT u.action, count(*)::int AS runs, (avg(u.cost_usd) FILTER (WHERE u.failed_calls < u.calls))::float8 AS avg, sum(u.cost_usd)::float8 AS total,
                  avg(u.calls)::float8 AS calls, sum(u.failed_calls)::int AS failed,
                  count(*) FILTER (WHERE u.cost_usd IS NULL)::int AS unpriced
             FROM ai_usage u WHERE ${where}
            GROUP BY u.action ORDER BY total DESC NULLS LAST, u.action`,
          args,
        );
        if (actions.rowCount === 0) {
          out(`No AI usage in the last ${days} days.`);
          return 0;
        }
        // Only runs Claude answered: a failed one would read as a run that needed no search.
        const searches = await db.query(
          `SELECT least(u.web_searches, 6) AS n, count(*)::int AS runs, sum(u.web_searches)::int AS total
             FROM ai_usage u WHERE ${where} AND u.action = 'research' AND u.failed_calls < u.calls GROUP BY 1`,
          args,
        );
        const customers = await db.query(
          `SELECT c.code, u.key_source, sum(u.cost_usd)::float8 AS total
             FROM ai_usage u JOIN customers c ON c.id = u.customer_id WHERE ${where}
            GROUP BY c.code, u.key_source ORDER BY total DESC NULLS LAST, c.code, u.key_source`,
          args,
        );
        const total = actions.rows.reduce((sum: number, a) => sum + ((a.total as number | null) ?? 0), 0);
        out(`Last ${days} days | ${only ? pos[0] : "all customers"} | estimated ${money(total, 2)}`);
        for (const a of actions.rows) {
          const parts = [a.action, `${a.runs} runs`, `avg ${money(a.avg, 4)}`, `total ${money(a.total, 2)}`, `${(a.calls as number).toFixed(1)} calls per run`];
          if (a.failed > 0) parts.push(`${a.failed} failed calls`);
          if (a.action === "research") {
            const answered = searches.rows.reduce((sum: number, s) => sum + (s.runs as number), 0);
            const used = searches.rows.reduce((sum: number, s) => sum + (s.total as number), 0);
            const byCount = new Map<number, number>(searches.rows.map((s) => [s.n as number, s.runs as number]));
            parts.push(`searches avg ${answered === 0 ? "n/a" : (used / answered).toFixed(1)}`);
            parts.push(`runs by searches ${[0, 1, 2, 3, 4, 5, 6].map((n) => `${n}:${byCount.get(n) ?? 0}`).join(" ")}`);
          }
          out(parts.join(" | "));
        }
        out("By customer");
        for (const c of customers.rows) out(`${c.code} | ${c.key_source} key | ${money(c.total, 2)}`);
        const unpriced = actions.rows.reduce((sum: number, a) => sum + (a.unpriced as number), 0);
        if (unpriced > 0) out(`${unpriced} rows have no price on file.`);
        return 0;
      }
      case "suspend":
      case "resume": {
        const { pos } = parseArgs(argv.slice(1));
        need(pos, 1);
        const c = await customer(pos[0]);
        await db.query("UPDATE customers SET status = $2 WHERE id = $1", [c.id, cmd === "suspend" ? "suspended" : "active"]);
        if (cmd === "suspend") {
          const l = await db.query(
            "UPDATE setup_links SET expires_at = now() WHERE customer_id = $1 AND used_at IS NULL AND expires_at > now()",
            [c.id],
          );
          out(`Customer ${pos[0]} suspended; unused setup links expired: ${l.rowCount ?? 0}.`);
        } else out(`Customer ${pos[0]} resumed.`);
        return 0;
      }
      case "people": {
        const { pos } = parseArgs(argv.slice(1));
        need(pos, 1);
        const c = await customer(pos[0]);
        const r = await db.query(
          "SELECT display_name, owner_key, status FROM people WHERE customer_id = $1 ORDER BY owner_key",
          [c.id],
        );
        for (const p of r.rows) out(`${p.display_name} | ${p.owner_key} | ${p.status}`);
        if (r.rowCount === 0) out(`No people for ${pos[0]}.`);
        return 0;
      }
      case "forget": {
        // Offboarding: clears every stored secret and signs everyone out, and blanks the user pages of the
        // customer's people. Account rows stay (UPDATE only); only the page's work details and notes are removed.
        const { pos } = parseArgs(argv.slice(1));
        need(pos, 1);
        const c = await customer(pos[0]);
        await db.query("BEGIN");
        try {
          const before = await db.query("SELECT claude_key_enc IS NOT NULL AS had_key FROM customers WHERE id = $1 FOR UPDATE", [c.id]);
          const pipes = await db.query(
            "SELECT key, db_url_enc IS NOT NULL AS had_address FROM pipelines WHERE customer_id = $1 ORDER BY position, key FOR UPDATE",
            [c.id],
          );
          const gmail = await db.query(
            "SELECT count(*)::int AS n FROM gmail_link WHERE refresh_token_enc IS NOT NULL AND person_id IN (SELECT id FROM people WHERE customer_id = $1)",
            [c.id],
          );
          await db.query("UPDATE gmail_link SET refresh_token_enc = NULL WHERE person_id IN (SELECT id FROM people WHERE customer_id = $1)", [c.id]);
          await db.query("UPDATE customers SET claude_key_enc = NULL, status = 'suspended' WHERE id = $1", [c.id]);
          await db.query("UPDATE pipelines SET db_url_enc = NULL, shared_schema = NULL, connected_at = NULL WHERE customer_id = $1", [c.id]);
          const people = await db.query("UPDATE people SET session_no = session_no + 1 WHERE customer_id = $1 RETURNING id", [c.id]);
          const drive = await removeDriveLinks(db, c.id, people.rows.map((p) => p.id));
          // The user page (docs/superpowers/specs/2026-11-24-monsoon-user-page-design.md): an administrator
          // erasing people, not the app deleting a note. The names stay; they are the account, not the page.
          const notes = await db.query("DELETE FROM person_notes WHERE person_id IN (SELECT id FROM people WHERE customer_id = $1)", [c.id]);
          const work = await db.query("DELETE FROM person_work WHERE person_id IN (SELECT id FROM people WHERE customer_id = $1)", [c.id]);
          const details = await db.query(
            "UPDATE people SET phone = NULL, email = NULL WHERE customer_id = $1 AND (phone IS NOT NULL OR email IS NOT NULL)",
            [c.id],
          );
          // Each person's own Granola key: cleared like every other stored secret (an UPDATE; the person stays).
          const granola = await db.query(
            `UPDATE people
                SET granola_key_enc = NULL, granola_status = NULL, granola_checked_at = NULL, granola_key_set_at = NULL
              WHERE customer_id = $1
                AND (granola_key_enc IS NOT NULL OR granola_status IS NOT NULL OR granola_checked_at IS NOT NULL OR granola_key_set_at IS NOT NULL)`,
            [c.id],
          );
          // The connector goes off for each of them, which also ends their chat apps' grants.
          const connector = await db.query(
            "SELECT p.id, COALESCE(a.enabled, false) AS enabled FROM people p LEFT JOIN connector_access a ON a.person_id = p.id WHERE p.customer_id = $1",
            [c.id],
          );
          for (const row of connector.rows as { id: string }[]) await setAccess(row.id, false, db);
          // Sign-up requests that became this customer, or whose Google id one of its people linked: the
          // email and name are blanked. The row, its Google id and its status stay, so the same Google
          // account cannot quietly ask again. Before the links below are cleared, while they still say whose they are.
          const requests = await db.query(
            `UPDATE signups SET email = $2, name = $2
              WHERE (customer_id = $1
                     OR google_sub IN (SELECT google_sub FROM people WHERE customer_id = $1 AND google_sub IS NOT NULL))
                AND (email <> $2 OR name <> $2)`,
            [c.id, FORGOTTEN],
          );
          // The Google link goes too: a forgotten customer's people cannot sign back in with Google.
          const google = await db.query("UPDATE people SET google_sub = NULL WHERE customer_id = $1 AND google_sub IS NOT NULL", [c.id]);
          const links = await db.query(
            "UPDATE setup_links SET expires_at = now() WHERE customer_id = $1 AND used_at IS NULL AND expires_at > now()",
            [c.id],
          );
          await db.query("COMMIT");
          out(`Customer ${pos[0]} suspended.`);
          out(`Claude key: ${before.rows[0]?.had_key ? "cleared" : "was not set"}.`);
          out(`Gmail: ${gmail.rows[0]?.n ? "cleared" : "was not set"}.`);
          out(`Google Drive links removed: ${drive}.`);
          for (const row of pipes.rows as { key: string; had_address: boolean }[]) {
            out(`Pipeline ${row.key}: database address ${row.had_address ? "cleared" : "was not set"}.`);
          }
          out(`People signed out: ${people.rowCount ?? 0}. Unused setup links expired: ${links.rowCount ?? 0}.`);
          out(`Granola keys cleared: ${granola.rowCount ?? 0}.`);
          out(`Connector access switched off: ${(connector.rows as { enabled: boolean }[]).filter((p) => p.enabled).length}.`);
          out(`Google links cleared: ${google.rowCount ?? 0}.`);
          out(`Sign-up requests blanked: ${requests.rowCount ?? 0}.`);
          out(
            `User pages blanked: notes removed ${notes.rowCount ?? 0}, work details removed ${work.rowCount ?? 0}, phone and email cleared for ${details.rowCount ?? 0}.`,
          );
        } catch (err) {
          await db.query("ROLLBACK").catch(() => undefined);
          throw err;
        }
        return 0;
      }
      case "connector": {
        // Who may connect a chat app (ChatGPT, Claude) to their CRM. Never selects a token or code hash.
        if (sub !== "on" && sub !== "off" && sub !== "list") return usage(out);
        const { pos } = parseArgs(argv.slice(2));
        const wanted = sub === "list" ? 1 : 2;
        need(pos, wanted);
        if (pos.length > wanted) fail(`connector ${sub} takes a company code${sub === "list" ? " only" : " and an owner key"}`);
        const c = await customer(pos[0]);
        if (sub === "list") {
          const r = await db.query(
            `SELECT p.owner_key, p.display_name, k.name AS app, g.last_used_at
               FROM connector_access a JOIN people p ON p.id = a.person_id
               LEFT JOIN connector_grants g ON ${LIVE_GRANT}
               LEFT JOIN connector_clients k ON k.id = g.client_id
              WHERE p.customer_id = $1 AND a.enabled
              ORDER BY p.owner_key, k.name, g.created_at`,
            [c.id],
          );
          for (const row of r.rows as { owner_key: string; display_name: string; app: string | null; last_used_at: Date | null }[]) {
            const app =
              row.app === null
                ? "no apps connected"
                : `${printable(row.app)} | ${row.last_used_at ? `last used ${row.last_used_at.toISOString().slice(0, 10)}` : "never used"}`;
            out(`${row.owner_key} | ${printable(row.display_name)} | ${app}`);
          }
          if (r.rowCount === 0) out(`No one in ${pos[0]} has the connector.`);
          return 0;
        }
        const owner = checkOwner(pos[1]);
        // Read before the change: the lines below say whom it touched and what it took away.
        const found = await db.query(
          `SELECT p.id, p.display_name, COALESCE(a.enabled, false) AS enabled, count(g.id)::int AS apps
             FROM people p
             LEFT JOIN connector_access a ON a.person_id = p.id
             LEFT JOIN connector_grants g ON ${LIVE_GRANT}
            WHERE p.customer_id = $1 AND p.owner_key = $2
            GROUP BY p.id, p.display_name, a.enabled`,
          [c.id, owner],
        );
        const person = found.rows[0] ?? fail(`no person ${owner} for ${pos[0]}`);
        await setAccess(person.id, sub === "on", db);
        const who = `${printable(person.display_name)} (${owner}) at ${printable(c.name)} (${pos[0]})`;
        if (sub === "on") out(`Connector on for ${who}.`);
        else if (!person.enabled && person.apps === 0) out(`Connector was already off for ${who}.`);
        else out(`Connector off for ${who}; apps disconnected: ${person.apps}.`);
        return 0;
      }
      case "gmail": {
        if (sub === "status") {
          parseArgs(argv.slice(2));
          const owner = await findOwner(db);
          for (const m of GMAIL_MAILBOXES) {
            // Reads state columns only: the token is never selected, so it cannot be printed.
            const r = owner
              ? await db.query(
                  "SELECT (refresh_token_enc IS NOT NULL) AS connected, last_run_at, last_ok_at, last_error FROM gmail_link WHERE person_id = $1 AND pipeline_key = $2",
                  [owner.personId, m.pipelineKey],
                )
              : { rows: [] as Record<string, unknown>[] };
            const row = r.rows[0] as { connected: boolean; last_run_at: Date | null; last_ok_at: Date | null; last_error: string | null } | undefined;
            const when = (d: Date | null | undefined) => (d ? d.toISOString() : "never");
            out(
              `${m.pipelineKey} | ${m.address} | ${row?.connected ? "Connected" : "Not connected"} | last run ${when(row?.last_run_at)} | last OK ${when(row?.last_ok_at)} | last error ${row?.last_error ?? "none"}`,
            );
          }
          return 0;
        }
        if (sub === "disconnect") {
          const { pos } = parseArgs(argv.slice(2));
          need(pos, 1);
          if (pos.length > 1) fail("gmail disconnect takes one pipeline key");
          const owner = (await findOwner(db)) ?? fail("the Gmail owner (quantcloud / VF) is not set up");
          out((await clearToken(db, owner, pos[0])) ? "Gmail disconnected." : "Gmail was not connected.");
          return 0;
        }
        if (sub === "connect") {
          // Consent runs here; the live server checks the address and stores the token encrypted, like `host`.
          const { pos, flags } = parseArgs(argv.slice(2), ["--server"]);
          need(pos, 1);
          if (pos.length > 1) fail("gmail connect takes one pipeline key");
          const key = pos[0];
          const mailbox = mailboxFor(key);
          if (!mailbox) {
            out(`Refused: no mailbox configured for ${key}.`);
            return 1;
          }
          const client = oauthClientFor(mailbox, env);
          if (!client) {
            out(`Refused: no OAuth client configured for ${key}.`);
            return 1;
          }
          const base = serverBase(flags.get("--server"));
          const { gmailConsent, post } = deps;
          if (!gmailConsent || !post) return fail("gmail connect is not available here");
          const owner = (await findOwner(db)) ?? fail("the Gmail owner (quantcloud / VF) is not set up");

          const { refreshToken } = await gmailConsent(mailbox, client);
          const token = newToken();
          await db.query(
            "INSERT INTO setup_links (customer_id, pipeline_id, token_hash, purpose, expires_at) VALUES ($1, NULL, $2, 'gmail', $3)",
            [owner.customerId, hashToken(token), new Date(now().getTime() + GMAIL_LINK_MINUTES * 60_000)],
          );
          let reply: PostReply;
          try {
            reply = await post(`${base}/api/monsoon/gmail/connect`, { token, pipelineKey: key, refreshToken });
          } catch (err) {
            // A network error can echo the request, so only its class name is shown.
            out(`Error: could not reach the server (${err instanceof Error ? err.name : "error"}).`);
            return 1;
          }
          if (reply.status !== 200 || reply.body?.ok !== true) {
            const error = typeof reply.body?.error === "string" ? reply.body.error : `the server refused (status ${reply.status})`;
            out(`Refused: ${error}`);
            return 1;
          }
          out(`Gmail connected: ${mailbox.address} -> ${key}.`);
          return 0;
        }
        if (sub === "sync") {
          const { flags } = parseArgs(argv.slice(2), ["--days", "--server"]);
          const raw = flags.get("--days");
          let days: number | undefined;
          if (raw !== undefined) {
            days = typeof raw === "string" && /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
            if (!(days >= 1 && days <= 90)) fail("--days must be a whole number from 1 to 90");
          }
          const base = serverBase(flags.get("--server"));
          const secret = env.CRON_SECRET;
          if (!secret) return fail("CRON_SECRET is not set in the environment");
          if (!deps.get) return fail("gmail sync is not available here");
          let reply: { status: number; body: unknown };
          try {
            reply = await deps.get(`${base}/api/monsoon/gmail/sync${days !== undefined ? `?days=${days}` : ""}`, {
              Authorization: `Bearer ${secret}`,
            });
          } catch (err) {
            out(`Error: could not reach the server (${err instanceof Error ? err.name : "error"}).`);
            return 1;
          }
          if (reply.status !== 200) {
            out(`Error: the server refused (status ${reply.status}).`);
            return 1;
          }
          const result = reply.body;
          if (!Array.isArray(result)) {
            out("Gmail not connected.");
            return 0;
          }
          for (const r of result as Record<string, unknown>[]) {
            if (r.skipped === "busy") out(`${String(r.pipelineKey)} | busy`);
            else {
              out(
                `${String(r.pipelineKey)} | scanned ${Number(r.scanned)} | logged ${Number(r.logged)} | skipped ${Number(r.skipped)}${r.stoppedEarly ? " | stopped early" : ""}${typeof r.error === "string" ? ` | error ${r.error.slice(0, 20)}` : ""}`,
              );
            }
          }
          return 0;
        }
        return usage(out);
      }
      default:
        return usage(out);
    }
  } catch (err) {
    out(errorLine(err));
    return 1;
  }
}
