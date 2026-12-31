import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken, verifyPasscode } from "@/lib/monsoon/accounts/crypto";
import { clientNames } from "@/lib/monsoon/accounts/shared-names";
import { makeAccountsTestDb, makeTestDb, makeV1TestDb, testRoleName } from "@/lib/monsoon/testing/db";
import { loadDriveLink, saveDriveLink } from "@/lib/monsoon/drive/link";
import { runAdmin } from "./admin-commands";
import { buildConsentUrl, checkCallback, ConsentError } from "./gmail-oauth";

const db = makeAccountsTestDb();
const STAGES = JSON.stringify([
  { key: "new", ord: 0, label: "New", terminal: false },
  { key: "won", ord: 1, label: "Won", terminal: true },
]);
const ROLES = JSON.stringify([{ key: "investor", label: "Investor" }]);

describe.skipIf(!db.available)("monsoon admin", () => {
  let client: Client;
  let lines: string[];
  const run = async (argv: string[], extra: Record<string, unknown> = {}) => {
    lines = [];
    const code = await runAdmin(argv, { db: client, out: (l) => lines.push(l), env: {}, ...extra });
    return code;
  };
  const text = () => lines.join("\n");

  beforeAll(async () => {
    client = await db.connect();
  });
  afterAll(async () => {
    await client.end();
  });
  beforeEach(async () => {
    await client.query("DROP SCHEMA public CASCADE");
    await client.query("CREATE SCHEMA public");
    await run(["migrate"]);
  });

  it("migrate is idempotent", async () => {
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toContain("Schema already applied (version 14).");
    expect((await client.query("SELECT max(version)::int AS v FROM accounts_migrations")).rows[0].v).toBe(14);
  });

  it("migrate applies version 14 to an empty database and says so", async () => {
    await client.query("DROP SCHEMA public CASCADE");
    await client.query("CREATE SCHEMA public");
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema applied (version 14).");
    expect((await client.query("SELECT to_regclass('public.person_notes') AS t")).rows[0].t).not.toBeNull();
    expect((await client.query("SELECT to_regclass('public.gmail_link') AS t")).rows[0].t).not.toBeNull();
  });

  it("migrate brings a version 3 database up to version 14", async () => {
    await client.query("DELETE FROM accounts_migrations WHERE version >= 4");
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema applied (version 14).");
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema already applied (version 14).");
  });

  it("migrate brings a version 4 database up to version 14", async () => {
    // A database as the live one is today: version 4 applied, with no Granola columns, the version 4
    // action list, a profile activity row, and no version 5 marker.
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await client.query("INSERT INTO activity (customer_id, action) SELECT id, 'profile' FROM customers");
    await client.query("DELETE FROM accounts_migrations WHERE version >= 5");
    await client.query(
      "ALTER TABLE people DROP COLUMN granola_key_enc, DROP COLUMN granola_status, DROP COLUMN granola_checked_at, DROP COLUMN granola_key_set_at",
    );
    await client.query(
      `ALTER TABLE activity DROP CONSTRAINT activity_action_check,
         ADD CONSTRAINT activity_action_check CHECK (action IN (
           'sign_in', 'capture', 'batch_save', 'tidy', 'ask', 'act_note', 'act_stage',
           'act_details', 'act_research', 'research', 'setup', 'replace', 'host', 'key', 'profile'))`,
    );
    const granola = () => client.query("INSERT INTO activity (customer_id, action) SELECT id, 'granola' FROM customers");
    await expect(granola()).rejects.toMatchObject({ code: "23514" });

    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema applied (version 14).");
    expect((await client.query("SELECT max(version)::int AS v FROM accounts_migrations")).rows[0].v).toBe(14);
    const p = await client.query("SELECT display_name, granola_key_enc, granola_status, granola_checked_at, granola_key_set_at FROM people");
    expect(p.rows).toEqual([
      { display_name: "Ann", granola_key_enc: null, granola_status: null, granola_checked_at: null, granola_key_set_at: null },
    ]);
    await granola();
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema already applied (version 14).");
  });

  it("migrate brings a version 5 database up to version 14, keeping people and their passcodes", async () => {
    // A database as the live one is today: version 5, no signups table, passcodes required, no Google
    // id, no shared schema, and the version 5 action list.
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await client.query("INSERT INTO activity (customer_id, action) SELECT id, 'granola' FROM customers");
    await client.query("DROP TABLE signups");
    await client.query("ALTER TABLE people DROP COLUMN google_sub, ALTER COLUMN passcode_hash SET NOT NULL");
    await client.query("ALTER TABLE pipelines DROP COLUMN shared_schema");
    await client.query("DELETE FROM accounts_migrations WHERE version >= 6");
    await client.query(
      `ALTER TABLE activity DROP CONSTRAINT activity_action_check,
         ADD CONSTRAINT activity_action_check CHECK (action IN (
           'sign_in', 'capture', 'batch_save', 'tidy', 'ask', 'act_note', 'act_stage',
           'act_details', 'act_research', 'research', 'setup', 'replace', 'host', 'key', 'profile', 'granola'))`,
    );
    const before = (await client.query("SELECT passcode_hash FROM people")).rows[0].passcode_hash;
    const approve = () => client.query("INSERT INTO activity (customer_id, action) SELECT id, 'approve' FROM customers");
    await expect(approve()).rejects.toMatchObject({ code: "23514" });

    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema applied (version 14).");
    const p = await client.query("SELECT display_name, passcode_hash, google_sub FROM people");
    expect(p.rows).toEqual([{ display_name: "Ann", passcode_hash: before, google_sub: null }]);
    expect((await client.query("SELECT to_regclass('public.signups') AS t")).rows[0].t).not.toBeNull();
    await approve();
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema already applied (version 14).");
  });

  it("migrate brings a version 8 database up to version 14 (the Gmail link), keeping its rows", async () => {
    // A database as the live one is before Gmail: version 8, no gmail_link table, the version 8 action
    // list and setup link purposes, a speak activity row and an unused key link, and no version 9 marker.
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await client.query("INSERT INTO activity (customer_id, action) SELECT id, 'speak' FROM customers");
    await client.query(
      "INSERT INTO setup_links (customer_id, token_hash, purpose, expires_at) SELECT id, 'v8key', 'key', now() + interval '10 minutes' FROM customers",
    );
    await client.query("DELETE FROM accounts_migrations WHERE version >= 9");
    await client.query("DROP TABLE gmail_link");
    await client.query(
      `ALTER TABLE activity DROP CONSTRAINT activity_action_check,
         ADD CONSTRAINT activity_action_check CHECK (action IN (
           'sign_in', 'capture', 'batch_save', 'tidy', 'ask', 'act_note', 'act_stage',
           'act_details', 'act_research', 'research', 'setup', 'replace', 'host', 'key', 'profile', 'granola',
           'google_link', 'approve', 'speak'))`,
    );
    await client.query(
      `ALTER TABLE setup_links DROP CONSTRAINT setup_links_purpose_check,
         ADD CONSTRAINT setup_links_purpose_check CHECK (purpose IN ('connect', 'replace', 'host', 'key'))`,
    );
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema applied (version 14).");
    expect((await client.query("SELECT max(version)::int AS v FROM accounts_migrations")).rows[0].v).toBe(14);
    expect((await client.query("SELECT to_regclass('public.gmail_link') AS t")).rows[0].t).not.toBeNull();
    expect((await client.query("SELECT count(*)::int AS n FROM activity WHERE action = 'speak'")).rows[0].n).toBe(1);
    expect((await client.query("SELECT count(*)::int AS n FROM setup_links WHERE token_hash = 'v8key'")).rows[0].n).toBe(1);
    await client.query("INSERT INTO activity (customer_id, action) SELECT id, 'gmail' FROM customers");
    await client.query(
      "INSERT INTO setup_links (customer_id, token_hash, purpose, expires_at) SELECT id, 'v9gm', 'gmail', now() + interval '10 minutes' FROM customers",
    );
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema already applied (version 14).");
  });

  it("migrate brings a version 10 database up to version 14, keeping its rows", async () => {
    // A database as the live one is before the usage log: version 10, no ai_usage and no drive_link table.
    await run(["customer", "add", "acme", "Acme"]);
    await client.query("INSERT INTO activity (customer_id, action) SELECT id, 'ask' FROM customers");
    await client.query("DELETE FROM accounts_migrations WHERE version >= 11");
    await client.query("DROP TABLE IF EXISTS ai_usage, drive_link");
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema applied (version 14).");
    expect((await client.query("SELECT to_regclass('public.ai_usage') AS t")).rows[0].t).not.toBeNull();
    expect((await client.query("SELECT to_regclass('public.drive_link') AS t")).rows[0].t).not.toBeNull();
    expect((await client.query("SELECT count(*)::int AS n FROM activity WHERE action = 'ask'")).rows[0].n).toBe(1);
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema already applied (version 14).");
  });

  it("migrate brings a version 11 database up to version 14 only, keeping its usage rows", async () => {
    // A database as main leaves it: the usage log is there, Google Drive is not.
    await run(["customer", "add", "acme", "Acme"]);
    const used = (action: string) =>
      client.query(
        `INSERT INTO ai_usage (customer_id, action, model, key_source, calls, failed_calls, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, web_searches)
         SELECT id, $1, 'm', 'own', 1, 0, 1, 0, 0, 1, 0 FROM customers`,
        [action],
      );
    await used("ask");
    await client.query("DELETE FROM accounts_migrations WHERE version >= 12");
    await client.query("DROP TABLE drive_link");
    await client.query(
      `ALTER TABLE ai_usage DROP CONSTRAINT ai_usage_action_check,
         ADD CONSTRAINT ai_usage_action_check CHECK (action IN ('read', 'tidy', 'ask', 'research', 'todo_help', 'import_map', 'email_summary'))`,
    );
    await expect(used("rain_work")).rejects.toMatchObject({ code: "23514" });
    const applied = async () => (await client.query("SELECT * FROM accounts_migrations ORDER BY version")).rows;
    const before = await applied();
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema applied (version 14).");
    const after = await applied();
    expect(after.slice(0, 11)).toEqual(before);
    expect(after.map((v) => v.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect((await client.query("SELECT to_regclass('public.drive_link') AS t")).rows[0].t).not.toBeNull();
    expect((await client.query("SELECT count(*)::int AS n FROM ai_usage")).rows[0].n).toBe(1);
    await used("rain_work");
    expect(await run(["migrate"])).toBe(0);
    expect(text()).toBe("Schema already applied (version 14).");
    expect(await applied()).toEqual(after);
  });

  it("reset gives a passcode to a person who signed up with Google and had none", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    const cid = (await client.query("SELECT id FROM customers")).rows[0].id;
    await client.query("INSERT INTO people (customer_id, display_name, owner_key, google_sub) VALUES ($1, 'Gil', 'GI', '4001')", [cid]);
    expect(await run(["person", "reset", "acme", "GI"])).toBe(0);
    const passcode = lines.find((l) => /^[a-z]+(-[a-z]+){4}$/.test(l.trim()))?.trim();
    const { rows } = await client.query("SELECT passcode_hash, session_no FROM people");
    expect(await verifyPasscode(passcode!, rows[0].passcode_hash)).toBe(true);
    expect(rows[0].session_no).toBe(2);
    await run(["people", "acme"]);
    expect(text()).toContain("Gil | GI | active");
  });

  it("forget clears the Google link of that customer's people, with or without a passcode, and leaves another customer's alone", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "other", "Oz", "OZ"]);
    const cid = (await client.query("SELECT id FROM customers WHERE code = 'acme'")).rows[0].id;
    await client.query("INSERT INTO people (customer_id, display_name, owner_key, google_sub) VALUES ($1, 'Gil', 'GI', '4001')", [cid]);
    await client.query("UPDATE people SET google_sub = '4002' WHERE owner_key = 'AN'");
    await client.query("UPDATE people SET google_sub = '4003' WHERE owner_key = 'OZ'");

    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Google links cleared: 2.");
    expect(text()).not.toMatch(/400\d/);
    const people = await client.query("SELECT owner_key, google_sub, session_no FROM people ORDER BY owner_key");
    expect(people.rows).toEqual([
      { owner_key: "AN", google_sub: null, session_no: 2 },
      { owner_key: "GI", google_sub: null, session_no: 2 },
      { owner_key: "OZ", google_sub: "4003", session_no: 1 },
    ]);
    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Google links cleared: 0.");
  });

  it("forget blanks the email and name on that customer's sign-up requests, keeps the rows and their status, and says how many", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    const acme = (await client.query("SELECT id FROM customers WHERE code = 'acme'")).rows[0].id;
    const other = (await client.query("SELECT id FROM customers WHERE code = 'other'")).rows[0].id;
    // Ann linked her Google account after a stray Sign in with Google: her request is kept as linked.
    await client.query("UPDATE people SET google_sub = '4002' WHERE owner_key = 'AN'");
    await client.query(
      `INSERT INTO signups (google_sub, email, name, status, customer_id, address_hash) VALUES
         ('4001', 'gil@acme.example', 'Gil Hale', 'approved', $1, 'h1'),
         ('4002', 'ann@acme.example', 'Ann Acme', 'linked', NULL, 'h2'),
         ('4003', 'oz@other.example', 'Oz Other', 'approved', $2, 'h3'),
         ('4004', 'new@else.example', 'New Person', 'pending', NULL, 'h4')`,
      [acme, other],
    );

    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Sign-up requests blanked: 2.");
    expect(text()).not.toMatch(/acme\.example|Gil Hale|Ann Acme|400\d/);
    const rows = await client.query("SELECT google_sub, email, name, status, customer_id, address_hash FROM signups ORDER BY google_sub");
    expect(rows.rows).toEqual([
      { google_sub: "4001", email: "forgotten", name: "forgotten", status: "approved", customer_id: acme, address_hash: "h1" },
      { google_sub: "4002", email: "forgotten", name: "forgotten", status: "linked", customer_id: null, address_hash: "h2" },
      { google_sub: "4003", email: "oz@other.example", name: "Oz Other", status: "approved", customer_id: other, address_hash: "h3" },
      { google_sub: "4004", email: "new@else.example", name: "New Person", status: "pending", customer_id: null, address_hash: "h4" },
    ]);
    // Run again there is nothing left to blank, and nothing was removed.
    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Sign-up requests blanked: 0.");
    expect((await client.query("SELECT count(*)::int AS n FROM signups")).rows[0].n).toBe(4);
  });

  it("forget clears the Granola key of that customer's people and leaves another customer's alone", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "acme", "Bob", "BO"]);
    await run(["person", "add", "other", "Oz", "OZ"]);
    await client.query(
      "UPDATE people SET granola_key_enc = 'k1.ggg.hhh.iii', granola_status = 'ok', granola_checked_at = now(), granola_key_set_at = now() WHERE owner_key IN ('AN', 'OZ')",
    );

    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Granola keys cleared: 1.");
    expect(text()).not.toMatch(/k1\./);
    const people = await client.query(
      "SELECT owner_key, granola_key_enc, granola_status, granola_checked_at IS NULL AS no_check, granola_key_set_at IS NULL AS no_set FROM people ORDER BY owner_key",
    );
    expect(people.rows).toEqual([
      { owner_key: "AN", granola_key_enc: null, granola_status: null, no_check: true, no_set: true },
      { owner_key: "BO", granola_key_enc: null, granola_status: null, no_check: true, no_set: true },
      { owner_key: "OZ", granola_key_enc: "k1.ggg.hhh.iii", granola_status: "ok", no_check: false, no_set: false },
    ]);
    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Granola keys cleared: 0.");
  });

  it("forget blanks the user pages of that customer's people and leaves another customer's alone", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "acme", "Bob", "BO"]);
    await run(["person", "add", "other", "Oz", "OZ"]);
    for (const code of ["acme", "other"]) {
      await run(["pipeline", "add", code, "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    }
    await run(["pipeline", "add", "acme", "side", "Side", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    await client.query("UPDATE people SET phone = '+31 6 ' || owner_key, email = lower(owner_key) || '@example.com'");
    // Every person gets a work row and two notes in each pipeline of their own customer.
    await client.query(
      `INSERT INTO person_work (person_id, pipeline_id, company, website, role_objectives)
       SELECT p.id, l.id, 'Co', 'https://example.com', 'Sell more' FROM people p JOIN pipelines l ON l.customer_id = p.customer_id`,
    );
    await client.query(
      `INSERT INTO person_notes (person_id, pipeline_id, body)
       SELECT p.id, l.id, 'note ' || n FROM people p JOIN pipelines l ON l.customer_id = p.customer_id, generate_series(1, 2) n`,
    );

    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("User pages blanked: notes removed 8, work details removed 4, phone and email cleared for 2.");
    expect(text()).not.toMatch(/example\.com|\+31/);
    const left = async (table: string) =>
      (
        await client.query(
          `SELECT c.code, count(*)::int AS n FROM ${table} t JOIN people p ON p.id = t.person_id JOIN customers c ON c.id = p.customer_id GROUP BY c.code`,
        )
      ).rows;
    expect(await left("person_notes")).toEqual([{ code: "other", n: 2 }]);
    expect(await left("person_work")).toEqual([{ code: "other", n: 1 }]);
    const people = await client.query("SELECT owner_key, display_name, phone, email FROM people ORDER BY owner_key");
    expect(people.rows).toEqual([
      { owner_key: "AN", display_name: "Ann", phone: null, email: null },
      { owner_key: "BO", display_name: "Bob", phone: null, email: null },
      { owner_key: "OZ", display_name: "Oz", phone: "+31 6 OZ", email: "oz@example.com" },
    ]);
    // A second run finds nothing left to blank.
    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("User pages blanked: notes removed 0, work details removed 0, phone and email cleared for 0.");
  });

  it("ask-review counts questions, spoken answers, ratings and failures for 7 and 30 days, and skips older rows", async () => {
    await run(["customer", "add", "acme", "Acme Ltd"]);
    await run(["customer", "add", "quiet", "Quiet Ltd"]);
    const acme = (await client.query("SELECT id FROM customers WHERE code = 'acme'")).rows[0].id;
    const act = (action: string, days: number, n = 1) =>
      client.query(
        "INSERT INTO activity (customer_id, action, at) SELECT $1, $2, now() - make_interval(days => $3) FROM generate_series(1, $4)",
        [acme, action, days, n],
      );
    const fb = (kind: string, days: number, detail: string | null = null, n = 1) =>
      client.query(
        "INSERT INTO ask_feedback (customer_id, kind, mode, detail, at) SELECT $1, $2, 'voice', $3, now() - make_interval(days => $4) FROM generate_series(1, $5)",
        [acme, kind, detail, days, n],
      );
    await act("ask", 1, 3);
    await act("ask", 20, 2);
    await act("ask", 31, 9);
    await act("speak", 2, 2);
    await act("speak", 25);
    await fb("up", 1, null, 2);
    await fb("down", 10);
    await fb("no_speech", 3, "heard nothing; ua 1");
    await fb("no_speech", 4, "heard nothing; ua 2");
    await fb("no_speech", 5, "other");
    await fb("mic_blocked", 40, "old", 4);
    await fb("replay", 2, null, 2);
    await fb("stopped", 6);
    await fb("typed_instead", 12, null, 3);
    expect(await run(["ask-review"])).toBe(0);
    expect(lines[0]).toBe(
      "acme | last 7 days | questions 3 | spoken 2 | up 2 | down 0 | no_speech 3 | mic_blocked 0 | unsupported 0 | replay 2 | stopped 1 | typed_instead 0",
    );
    expect(lines[1]).toBe(
      "acme | last 30 days | questions 5 | spoken 3 | up 2 | down 1 | no_speech 3 | mic_blocked 0 | unsupported 0 | replay 2 | stopped 1 | typed_instead 3",
    );
    expect(lines[2]).toBe("acme | no_speech details | heard nothing x2 | other x1");
    expect(lines).toHaveLength(3);
  });

  it("ask-review prints no control characters from stored details", async () => {
    await run(["customer", "add", "acme", "Acme Ltd"]);
    const acme = (await client.query("SELECT id FROM customers WHERE code = 'acme'")).rows[0].id;
    await client.query("INSERT INTO ask_feedback (customer_id, kind, mode, detail) VALUES ($1, 'no_speech', 'voice', $2)", [acme, "\u001b[2Jheard\u0007 nothing"]);
    expect(await run(["ask-review"])).toBe(0);
    expect(text()).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(lines.some((l) => l.includes("[2Jheard nothing x1"))).toBe(true);
  });

  it("ask-review says so when nothing is in the window", async () => {
    await run(["customer", "add", "acme", "Acme Ltd"]);
    expect(await run(["ask-review"])).toBe(0);
    expect(text()).toBe("No Ask activity or feedback in the last 30 days.");
  });

  describe("usage", () => {
    type Seed = { action?: string; source?: string; calls?: number; failed?: number; searches?: number; cost?: number | null; daysAgo?: number };
    const seed = (code: string, o: Seed = {}) =>
      client.query(
        `INSERT INTO ai_usage (customer_id, at, action, model, key_source, calls, failed_calls, input_tokens, cache_write_tokens,
           cache_read_tokens, output_tokens, web_searches, cost_usd)
         SELECT id, now() - make_interval(days => $2), $3, 'claude-haiku-5-5', $4, $5, $6, 1, 0, 0, 1, $7, $8 FROM customers WHERE code = $1`,
        [code, o.daysAgo ?? 0, o.action ?? "ask", o.source ?? "own", o.calls ?? 1, o.failed ?? 0, o.searches ?? 0, o.cost === undefined ? 0.01 : o.cost],
      );
    beforeEach(async () => {
      await run(["customer", "add", "acme", "Acme"]);
      await run(["customer", "add", "beta", "Beta"]);
    });

    it("totals each action and customer", async () => {
      await seed("acme", { action: "ask", calls: 2, cost: 0.002 });
      await seed("acme", { action: "ask", calls: 3, cost: 0.004 });
      await seed("acme", { action: "research", searches: 4, cost: 0.05 });
      await seed("beta", { action: "read", source: "trial", cost: 0.51 });
      expect(await run(["usage"])).toBe(0);
      expect(lines).toEqual([
        "Last 30 days | all customers | estimated $0.57",
        "read | 1 runs | avg $0.5100 | total $0.51 | 1.0 calls per run",
        "research | 1 runs | avg $0.0500 | total $0.05 | 1.0 calls per run | searches avg 4.0 | runs by searches 0:0 1:0 2:0 3:0 4:1 5:0 6:0",
        "ask | 2 runs | avg $0.0030 | total $0.01 | 2.5 calls per run",
        "By customer",
        "beta | trial key | $0.51",
        "acme | own key | $0.06",
      ]);
    });

    it("lists the Make it Rain steps like any other action", async () => {
      await seed("acme", { action: "rain_plan", cost: 0.01 });
      await seed("acme", { action: "rain_work", calls: 3, cost: 0.03 });
      expect(await run(["usage"])).toBe(0);
      expect(lines.slice(1, 3)).toEqual([
        "rain_work | 1 runs | avg $0.0300 | total $0.03 | 3.0 calls per run",
        "rain_plan | 1 runs | avg $0.0100 | total $0.01 | 1.0 calls per run",
      ]);
    });

    it("shows how many searches research runs used, leaving out runs Claude never answered", async () => {
      for (const searches of [0, 3, 3, 6]) await seed("acme", { action: "research", searches });
      await seed("acme", { action: "research", failed: 1, cost: 0 });
      await run(["usage"]);
      expect(lines[1]).toContain("5 runs");
      expect(lines[1]).toContain("1 failed calls");
      expect(lines[1]).toContain("searches avg 3.0 | runs by searches 0:1 1:0 2:0 3:2 4:0 5:0 6:1");
    });

    it("for one customer leaves the others out", async () => {
      await seed("acme", { cost: 1 });
      await seed("beta", { cost: 2 });
      expect(await run(["usage", "acme"])).toBe(0);
      expect(lines[0]).toBe("Last 30 days | acme | estimated $1.00");
      expect(text()).not.toContain("beta");
    });

    it("ignores rows older than the window", async () => {
      await seed("acme", { cost: 1 });
      await seed("acme", { cost: 2, daysAgo: 31 });
      await run(["usage"]);
      expect(lines[0]).toBe("Last 30 days | all customers | estimated $1.00");
      await run(["usage", "--days", "40"]);
      expect(lines[0]).toBe("Last 40 days | all customers | estimated $3.00");
    });

    it("copes with failed calls and unpriced rows", async () => {
      await seed("acme", { action: "tidy", cost: null, calls: 2, failed: 2 });
      expect(await run(["usage"])).toBe(0);
      expect(lines).toEqual([
        "Last 30 days | all customers | estimated $0.00",
        "tidy | 1 runs | avg n/a | total n/a | 2.0 calls per run | 2 failed calls",
        "By customer",
        "acme | own key | n/a",
        "1 rows have no price on file.",
      ]);
    });

    it("averages cost over the runs Claude answered, so failures do not make an action look cheaper", async () => {
      await seed("acme", { action: "ask", cost: 0.02 });
      await seed("acme", { action: "ask", failed: 1, cost: 0 });
      await run(["usage"]);
      expect(lines[1]).toBe("ask | 2 runs | avg $0.0200 | total $0.02 | 1.0 calls per run | 1 failed calls");
    });

    it("a research action that never got an answer shows no search average", async () => {
      await seed("acme", { action: "research", failed: 1, cost: 0 });
      await run(["usage"]);
      expect(lines[1]).toContain("avg n/a | total $0.00");
      expect(lines[1]).toContain("searches avg n/a");
      expect(text()).not.toMatch(/NaN|null/);
    });

    it("says so when there is nothing", async () => {
      expect(await run(["usage"])).toBe(0);
      expect(lines).toEqual(["No AI usage in the last 30 days."]);
    });

    it("refuses a bad --days or an unknown customer", async () => {
      for (const days of ["0", "366", "x", "1.5"]) {
        expect(await run(["usage", "--days", days])).toBe(1);
        expect(lines).toHaveLength(1);
        expect(text()).toContain("--days must be a whole number from 1 to 365");
      }
      expect(await run(["usage", "nobody"])).toBe(1);
      expect(text()).toContain("no customer with code nobody");
    });
  });

  it("the first person keeps the Claude key until keyholder names another", async () => {
    await run(["customer", "add", "acme", "Acme Ltd"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "acme", "Bob", "BO"]);
    const holder = async () =>
      (await client.query("SELECT p.owner_key FROM customers c JOIN people p ON p.id = c.key_person_id WHERE c.code = 'acme'")).rows[0]?.owner_key;
    expect(await holder()).toBe("AN");
    expect(await run(["keyholder", "acme", "BO"])).toBe(0);
    expect(await holder()).toBe("BO");
    expect(await run(["keyholder", "acme", "ZZ"])).not.toBe(0);
    expect(await holder()).toBe("BO");
    await run(["status"]);
    expect(text()).toContain("key holder BO");
  });

  it("adds a customer and a person whose passcode verifies", async () => {
    expect(await run(["customer", "add", "acme", "Acme Ltd"])).toBe(0);
    expect(await run(["person", "add", "acme", "Ann", "AN"])).toBe(0);
    const passcode = lines.find((l) => /^[a-z]+(-[a-z]+){4}$/.test(l.trim()))?.trim();
    expect(passcode).toBeTruthy();
    expect(text()).toMatch(/cannot be shown again/i);
    const { rows } = await client.query("SELECT passcode_hash, session_no FROM people");
    expect(await verifyPasscode(passcode!, rows[0].passcode_hash)).toBe(true);
    expect(rows[0].session_no).toBe(1);
  });

  it("reset and suspend raise session_no; resume does not", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "reset", "acme", "AN"]);
    let r = await client.query("SELECT session_no, status FROM people");
    expect(r.rows[0].session_no).toBe(2);
    await run(["person", "suspend", "acme", "AN"]);
    r = await client.query("SELECT session_no, status FROM people");
    expect(r.rows[0]).toMatchObject({ session_no: 3, status: "suspended" });
    await run(["person", "resume", "acme", "AN"]);
    r = await client.query("SELECT session_no, status FROM people");
    expect(r.rows[0]).toMatchObject({ session_no: 3, status: "active" });
  });

  it("reset disconnects the person's Granola: a seat handed on does not carry the last holder's meetings", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "acme", "Bob", "BO"]);
    await client.query(
      "UPDATE people SET granola_key_enc = 'k1.ggg.hhh.iii', granola_status = 'ok', granola_checked_at = now(), granola_key_set_at = now()",
    );
    await run(["person", "reset", "acme", "AN"]);
    const r = await client.query(
      "SELECT owner_key, granola_key_enc, granola_status, granola_checked_at IS NULL AS no_check, granola_key_set_at IS NULL AS no_set FROM people ORDER BY owner_key",
    );
    expect(r.rows).toEqual([
      { owner_key: "AN", granola_key_enc: null, granola_status: null, no_check: true, no_set: true },
      { owner_key: "BO", granola_key_enc: "k1.ggg.hhh.iii", granola_status: "ok", no_check: false, no_set: false },
    ]);
  });

  it("reset unlinks the person's Google account: a seat handed on is not reachable by the last holder's Google", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "acme", "Bob", "BO"]);
    await client.query("UPDATE people SET google_sub = CASE owner_key WHEN 'AN' THEN '5001' ELSE '5002' END");
    await run(["person", "reset", "acme", "AN"]);
    const r = await client.query("SELECT owner_key, google_sub FROM people ORDER BY owner_key");
    expect(r.rows).toEqual([
      { owner_key: "AN", google_sub: null },
      { owner_key: "BO", google_sub: "5002" },
    ]);
  });

  it("passcode-from-env hashes without printing the value", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    const code = await run(["person", "add", "acme", "Vince", "VF", "--passcode-from-env", "MONSOON_PASSCODE"], {
      readFile: () => "# c\nOTHER=x\nMONSOON_PASSCODE=hunter2-secret\n",
    });
    expect(code).toBe(0);
    expect(text()).toContain("Passcode set from MONSOON_PASSCODE");
    expect(text()).not.toContain("hunter2");
    const { rows } = await client.query("SELECT passcode_hash FROM people");
    expect(await verifyPasscode("hunter2-secret", rows[0].passcode_hash)).toBe(true);
  });

  it("refuses the 51st person", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await client.query(
      `INSERT INTO people (customer_id, display_name, owner_key, passcode_hash)
       SELECT c.id, 'P' || g, 'A' || chr(65 + (g % 26)) || chr(65 + (g / 26)), 'x'
       FROM customers c, generate_series(1, 50) g`,
    );
    expect(await run(["person", "add", "acme", "Extra", "ZZ"])).toBe(1);
    expect(text()).toMatch(/50/);
  });

  it("validates codes and owner keys", async () => {
    expect(await run(["customer", "add", "A", "x"])).toBe(1);
    await run(["customer", "add", "acme", "Acme"]);
    expect(await run(["person", "add", "acme", "Ann", "a"])).toBe(1);
    expect(await run(["person", "add", "nope", "Ann", "AN"])).toBe(1);
  });

  it("adds a pipeline and prints a script", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    expect(
      await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]),
    ).toBe(0);
    const p = await client.query("SELECT position, vocab FROM pipelines");
    expect(p.rows[0].position).toBe(1);
    expect(p.rows[0].vocab.roles).toHaveLength(1);

    expect(await run(["script", "acme", "main"])).toBe(0);
    expect(text()).toContain("Ann");
    expect(await run(["script", "acme", "main", "--login-only"])).toBe(0);
    expect(text()).toContain("monsoon_app");
    expect(text()).not.toContain("Ann");
  });

  it("link makes a 7-day key link for the customer", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    expect(await run(["link", "acme"], { env: { MONSOON_PUBLIC_URL: "https://example.test" } })).toBe(0);
    const url = lines.find((l) => l.includes("/monsoon/setup/"))!.trim();
    expect(url.startsWith("https://example.test/monsoon/setup/")).toBe(true);
    const token = url.split("/").pop()!;
    const l = await client.query(
      "SELECT token_hash, purpose, pipeline_id, EXTRACT(EPOCH FROM (expires_at - now())) AS span FROM setup_links",
    );
    expect(l.rows[0].token_hash).toBe(hashToken(token));
    expect(l.rows[0].purpose).toBe("key");
    expect(l.rows[0].pipeline_id).toBeNull();
    expect(Number(l.rows[0].span)).toBeGreaterThan(6.99 * 86400);
    expect(Number(l.rows[0].span)).toBeLessThanOrEqual(7 * 86400);

    expect(await run(["link", "acme", "main"])).toBe(1);
    expect(await run(["link", "acme", "--replace"])).toBe(1);
    expect(lines).toEqual(["Error: unknown flag --replace"]);
    expect((await client.query("SELECT count(*)::int AS n FROM setup_links")).rows[0].n).toBe(1);
  });

  it("status prints no encrypted values", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    await client.query("UPDATE customers SET claude_key_enc = 'k1.aaa.bbb.ccc'");
    await client.query("UPDATE pipelines SET db_url_enc = 'k1.ddd.eee.fff', connected_at = now()");
    expect(await run(["status"])).toBe(0);
    expect(text()).not.toMatch(/k1\./);
    expect(text()).toContain("acme");
    expect(text()).toMatch(/main connected \d{4}-\d{2}-\d{2}/);
    expect(text()).toContain("set");
  });

  it("suspends and resumes a customer", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["suspend", "acme"]);
    expect((await client.query("SELECT status FROM customers")).rows[0].status).toBe("suspended");
    await run(["resume", "acme"]);
    expect((await client.query("SELECT status FROM customers")).rows[0].status).toBe("active");
  });

  it("rejects a flag the command does not accept, with a one-line error and exit 1", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    expect(await run(["link", "acme", "--replce"])).toBe(1);
    expect(lines).toEqual(["Error: unknown flag --replce"]);
    expect((await client.query("SELECT count(*)::int AS n FROM setup_links")).rows[0].n).toBe(0);
    expect(await run(["customer", "add", "beta", "Beta", "--modle", "x"])).toBe(1);
    expect(await run(["person", "reset", "acme", "AN", "--passcode-from-env", "X"])).toBe(1);
    expect(await run(["script", "acme", "main", "--replace"])).toBe(1);
    expect(await run(["suspend", "acme", "--now"])).toBe(1);
    expect(await run(["status", "--all"])).toBe(1);
    expect((await client.query("SELECT status FROM customers")).rows[0].status).toBe("active");
    expect(await run(["link", "acme"])).toBe(0);
  });

  describe("pipeline vocabulary", () => {
    beforeEach(async () => {
      await run(["customer", "add", "acme", "Acme"]);
    });
    const add = (stages: unknown, roles: unknown, role = "investor") =>
      run([
        "pipeline", "add", "acme", "main", "Main", "--default-role", role,
        "--stages", typeof stages === "string" ? stages : JSON.stringify(stages),
        "--roles", typeof roles === "string" ? roles : JSON.stringify(roles),
      ]);
    const stage = (key: string, ord: number, terminal = false, label = key) => ({ key, ord, label, terminal });
    const okRoles = [{ key: "investor", label: "Investor" }];

    it.each([
      ["empty stages", [], okRoles],
      ["a bad stage key", [stage("New Stage", 0)], okRoles],
      ["a stage key over 40 characters", [stage("a".repeat(41), 0)], okRoles],
      ["a non-integer ord", [stage("new", 1.5)], okRoles],
      ["an empty label", [stage("new", 0, false, "")], okRoles],
      ["a label over 60 characters", [stage("new", 0, false, "x".repeat(61))], okRoles],
      ["a non-boolean terminal", [{ key: "new", ord: 0, label: "New", terminal: "no" }], okRoles],
      ["duplicate stage keys", [stage("new", 0), stage("new", 1)], okRoles],
      ["duplicate ords", [stage("new", 0), stage("old", 0)], okRoles],
      ["empty roles", [stage("new", 0)], []],
      ["a role without a label", [stage("new", 0)], [{ key: "investor" }]],
      ["duplicate role keys", [stage("new", 0)], [...okRoles, ...okRoles]],
    ])("refuses %s and adds nothing", async (_label, stages, roles) => {
      expect(await add(stages, roles)).toBe(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Error: /);
      expect((await client.query("SELECT count(*)::int AS n FROM pipelines")).rows[0].n).toBe(0);
    });

    it("refuses a default role that is not one of the roles", async () => {
      expect(await add([stage("new", 0)], okRoles, "lp_prospect")).toBe(1);
      expect(text()).toMatch(/--default-role/);
    });

    it("accepts a valid vocabulary", async () => {
      expect(await add(STAGES, ROLES)).toBe(0);
    });
  });

  it("people lists display name, owner key and status, and no hashes", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "acme", "Bob", "BO"]);
    await run(["person", "suspend", "acme", "BO"]);
    expect(await run(["people", "acme"])).toBe(0);
    expect(text()).toContain("Ann | AN | active");
    expect(text()).toContain("Bob | BO | suspended");
    expect(text()).not.toMatch(/s1\./);
  });

  it("forget clears the stored secrets, suspends and signs everyone out, without removing rows", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "other", "Oz", "OZ"]);
    await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    await run(["pipeline", "add", "acme", "side", "Side", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    await run(["pipeline", "add", "other", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    await client.query("UPDATE customers SET claude_key_enc = 'k1.aaa.bbb.ccc'");
    await client.query("UPDATE pipelines SET db_url_enc = 'k1.ddd.eee.fff', connected_at = now()");
    // One of each customer's pipelines lives in the shared database.
    await client.query("UPDATE pipelines SET shared_schema = 'c_0b9d2a476a3e4c1f9d552f7a3c1e8b10' WHERE key = 'main'");

    await client.query(
      "INSERT INTO gmail_link (person_id, pipeline_key, refresh_token_enc, mailbox) SELECT id, 'zeroone', 'k1.ggg.hhh.iii', 'a@b.co' FROM people",
    );
    await client.query(
      "INSERT INTO gmail_link (person_id, pipeline_key, refresh_token_enc, mailbox) SELECT id, 'traxo', 'k1.jjj.kkk.lll', 'c@d.co' FROM people",
    );

    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).not.toMatch(/k1\./);
    expect(text()).toContain("Gmail: cleared.");
    const g = await client.query(
      "SELECT p.owner_key, g.pipeline_key, g.refresh_token_enc FROM gmail_link g JOIN people p ON p.id = g.person_id ORDER BY p.owner_key, g.pipeline_key",
    );
    expect(g.rows).toEqual([
      { owner_key: "AN", pipeline_key: "traxo", refresh_token_enc: null },
      { owner_key: "AN", pipeline_key: "zeroone", refresh_token_enc: null },
      { owner_key: "OZ", pipeline_key: "traxo", refresh_token_enc: "k1.jjj.kkk.lll" },
      { owner_key: "OZ", pipeline_key: "zeroone", refresh_token_enc: "k1.ggg.hhh.iii" },
    ]);
    expect(text()).toMatch(/Claude key/);
    expect(text()).toMatch(/main/);
    const c = await client.query("SELECT code, status, claude_key_enc FROM customers ORDER BY code");
    expect(c.rows).toEqual([
      { code: "acme", status: "suspended", claude_key_enc: null },
      { code: "other", status: "active", claude_key_enc: "k1.aaa.bbb.ccc" },
    ]);
    const p = await client.query(
      "SELECT c.code, p.key, p.db_url_enc, p.connected_at FROM pipelines p JOIN customers c ON c.id = p.customer_id ORDER BY c.code, p.key",
    );
    expect(p.rows.map((r) => [r.code, r.key, r.db_url_enc, r.connected_at === null])).toEqual([
      ["acme", "main", null, true],
      ["acme", "side", null, true],
      ["other", "main", "k1.ddd.eee.fff", false],
    ]);
    // With the address gone, nothing still says the pipeline is in the shared database.
    const shared = await client.query(
      "SELECT c.code, p.key, p.shared_schema FROM pipelines p JOIN customers c ON c.id = p.customer_id ORDER BY c.code, p.key",
    );
    expect(shared.rows.map((r) => [r.code, r.key, r.shared_schema])).toEqual([
      ["acme", "main", null],
      ["acme", "side", null],
      ["other", "main", "c_0b9d2a476a3e4c1f9d552f7a3c1e8b10"],
    ]);
    const people = await client.query("SELECT owner_key, session_no FROM people ORDER BY owner_key");
    expect(people.rows).toEqual([
      { owner_key: "AN", session_no: 2 },
      { owner_key: "OZ", session_no: 1 },
    ]);
  });

  it("forget removes the Drive links of that customer's people and leaves another customer's alone", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "other", "Oz", "OZ"]);
    for (const key of ["main", "side"]) {
      await client.query("INSERT INTO drive_link (person_id, pipeline_key, refresh_token_enc, account_email) SELECT id, $1, 'k1.ggg.hhh.iii', 'a@b.co' FROM people", [key]);
    }
    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Google Drive links removed: 2.");
    expect(text()).not.toMatch(/k1\.|a@b\.co/);
    const left = await client.query("SELECT p.owner_key, d.pipeline_key FROM drive_link d JOIN people p ON p.id = d.person_id ORDER BY 2");
    expect(left.rows).toEqual([
      { owner_key: "OZ", pipeline_key: "main" },
      { owner_key: "OZ", pipeline_key: "side" },
    ]);
    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Google Drive links removed: 0.");
  });

  it("reset removes the person's Drive links for every CRM, and nobody else's: a seat handed on does not carry the last holder's Drive", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["person", "add", "acme", "Bob", "BO"]);
    await run(["person", "add", "other", "Anya", "AN"]);
    for (const key of ["main", "side"]) {
      await client.query("INSERT INTO drive_link (person_id, pipeline_key, refresh_token_enc, account_email) SELECT id, $1, 'k1.ggg.hhh.iii', 'a@b.co' FROM people", [key]);
    }
    expect(await run(["person", "reset", "acme", "AN"])).toBe(0);
    expect(lines).toContain("Google Drive links removed: 2.");
    expect(text()).not.toMatch(/k1\.|a@b\.co/);
    const left = await client.query("SELECT p.display_name AS who, count(*)::int AS n FROM drive_link d JOIN people p ON p.id = d.person_id GROUP BY 1 ORDER BY 1");
    expect(left.rows).toEqual([
      { who: "Anya", n: 2 },
      { who: "Bob", n: 2 },
    ]);
  });

  it("on an accounts database still at version 11, reset and forget work without the Drive table, and only they skip it", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    const who = (await client.query('SELECT id AS "personId", customer_id AS "customerId" FROM people')).rows[0];
    await client.query("DROP TABLE drive_link");
    await client.query("DELETE FROM accounts_migrations WHERE version >= 12");
    expect(await run(["person", "reset", "acme", "AN"])).toBe(0);
    expect((await client.query("SELECT session_no FROM people")).rows[0].session_no).toBe(2);
    expect(await run(["forget", "acme"])).toBe(0);
    expect((await client.query("SELECT status FROM customers")).rows[0].status).toBe("suspended");
    expect((await client.query("SELECT session_no FROM people")).rows[0].session_no).toBe(3);
    await expect(loadDriveLink(client, who, "main")).rejects.toMatchObject({ code: "42P01" });
  });

  it.each([
    ["reset", ["person", "reset", "acme", "AN"]],
    ["forget", ["forget", "acme"]],
  ])("a %s that arrives while a Drive link is being saved waits for it, then removes it", async (_name, argv) => {
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    await run(["customer", "add", "acme", "Acme"]);
    await run(["person", "add", "acme", "Ann", "AN"]);
    await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    const who = (await client.query('SELECT id AS "personId", customer_id AS "customerId", session_no AS "sessionNo" FROM people')).rows[0];
    const saver = await db.connect();
    try {
      let command: Promise<number> | undefined;
      let finished = false;
      // Checked and locked, about to write: the command starts here, on the other connection.
      const slow = {
        async query(sql: string, params?: unknown[]) {
          if (sql.includes("INSERT INTO drive_link")) {
            command = run(argv).finally(() => (finished = true));
            await new Promise((r) => setTimeout(r, 1000));
            expect(finished).toBe(false);
          }
          return saver.query(sql, params);
        },
      } as unknown as Client;
      expect(await saveDriveLink(slow, who, "main", { refreshToken: "1//0gFAKE", accountEmail: "a@b.co" })).toBe(true);
      expect(await command).toBe(0);
      expect(text()).toContain("Google Drive links removed: 1.");
      expect((await client.query("SELECT 1 FROM drive_link")).rowCount).toBe(0);
    } finally {
      await saver.end();
      vi.unstubAllEnvs();
    }
  });

  it("forget says Gmail was not set when no token is on file", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    expect(await run(["forget", "acme"])).toBe(0);
    expect(text()).toContain("Gmail: was not set.");
  });

  it("suspend also expires the customer's unused setup links", async () => {
    await run(["customer", "add", "acme", "Acme"]);
    await run(["customer", "add", "other", "Other"]);
    await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    await run(["pipeline", "add", "other", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    await run(["link", "acme"]);
    await run(["link", "acme"]);
    await run(["link", "other"]);
    await client.query(
      "UPDATE setup_links SET used_at = now() - interval '1 day' WHERE id = (SELECT id FROM setup_links ORDER BY created_at LIMIT 1)",
    );
    expect(await run(["suspend", "acme"])).toBe(0);
    const r = await client.query(
      `SELECT c.code, l.used_at IS NOT NULL AS used, l.expires_at <= now() AS expired
         FROM setup_links l JOIN customers c ON c.id = l.customer_id ORDER BY l.created_at`,
    );
    expect(r.rows).toEqual([
      { code: "acme", used: true, expired: false },
      { code: "acme", used: false, expired: true },
      { code: "other", used: false, expired: false },
    ]);
  });

  describe("host", () => {
    const crm = makeTestDb("host");
    const role = `${testRoleName()}_host`;
    const REF = "abcdefghij0123456789";
    const POOLER = "aws-0-eu-west-1.pooler.supabase.com";
    const GENERATED = "Gx7_".repeat(10) + "abc";
    const OWNER_PW = "owner p@ss/word:with#odd?chars";
    const PUBLIC = "https://example.test";
    type Reply = { status: number; body: { ok?: boolean; error?: string; failure?: string } };
    let connects: string[];
    let posts: { url: string; body: Record<string, string> }[];
    let reply: () => Promise<Reply>;
    let owners: Client[];

    async function dropRole() {
      const c = await crm.connect();
      try {
        if ((await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rowCount) {
          await c.query(`DROP OWNED BY ${role}`);
          await c.query(`DROP ROLE ${role}`);
        }
      } finally {
        await c.end();
      }
    }
    const hostDeps = (env: Record<string, string> = {}) => ({
      env: { MONSOON_PUBLIC_URL: PUBLIC, OWNER_PW_VAR: OWNER_PW, ...env },
      appRole: role,
      randomPassword: () => GENERATED,
      connectOwner: async (url: string) => {
        connects.push(url);
        const c = await crm.connect();
        owners.push(c);
        return c;
      },
      post: async (url: string, body: Record<string, string>) => {
        posts.push({ url, body });
        return reply();
      },
    });
    const hostArgs = (ref = REF, pooler = POOLER) => ["host", "acme", "main", "--ref", ref, "--pooler", pooler, "--owner-password-from-env", "OWNER_PW_VAR"];
    const host = (extra: string[] = []) => run([...hostArgs(), ...extra], hostDeps());
    const noSecrets = () => {
      for (const l of lines) {
        expect(l).not.toContain(GENERATED);
        expect(l).not.toContain(OWNER_PW);
        expect(l).not.toContain(encodeURIComponent(OWNER_PW));
      }
    };

    beforeEach(async () => {
      connects = [];
      posts = [];
      owners = [];
      reply = async () => ({ status: 200, body: { ok: true } });
      await dropRole();
      const c = await crm.connect();
      await c.query("DROP SCHEMA IF EXISTS public CASCADE");
      await c.query("CREATE SCHEMA public");
      await c.end();
      await run(["customer", "add", "acme", "Acme"]);
      await run(["person", "add", "acme", "Ann", "AN"]);
      await run(["person", "add", "acme", "Bob", "BO"]);
      await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    });
    afterEach(async () => {
      for (const o of owners) await o.end().catch(() => undefined);
      await dropRole();
    });

    it("host builds the CRM, posts ref, pooler and generated password to the setup route on a host link, prints no secret", async () => {
      expect(await host()).toBe(0);
      expect(text()).toContain(`Pipeline main hosted on project ${REF}.`);
      noSecrets();

      expect(connects).toEqual([`postgresql://postgres.${REF}:${encodeURIComponent(OWNER_PW)}@${POOLER}:5432/postgres`]);
      const c = await crm.connect();
      try {
        const t = await c.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
        expect(t.rows[0].n).toBe(13);
        expect((await c.query("SELECT key FROM stages ORDER BY ord")).rows.map((r) => r.key)).toEqual(["new", "won"]);
        expect((await c.query("SELECT key FROM roles")).rows.map((r) => r.key)).toEqual(["investor"]);
        expect((await c.query("SELECT key, display_name FROM owners ORDER BY key")).rows).toEqual([
          { key: "AN", display_name: "Ann" },
          { key: "BO", display_name: "Bob" },
        ]);
      } finally {
        await c.end();
      }
      const url = new URL(crm.url());
      const login = new Client({ host: url.hostname, port: Number(url.port), database: url.pathname.slice(1), user: role, password: GENERATED });
      await login.connect();
      await login.end();

      expect(posts).toHaveLength(1);
      expect(posts[0].url).toBe(`${PUBLIC}/api/monsoon/setup`);
      expect(posts[0].body).toEqual({ token: expect.any(String), projectRef: REF, poolerHost: POOLER, password: GENERATED });
      const l = await client.query(
        `SELECT l.purpose, p.key, EXTRACT(EPOCH FROM (l.expires_at - now())) AS span
           FROM setup_links l JOIN pipelines p ON p.id = l.pipeline_id WHERE l.token_hash = $1`,
        [hashToken(posts[0].body.token)],
      );
      expect(l.rows).toHaveLength(1);
      expect(l.rows[0]).toMatchObject({ purpose: "host", key: "main" });
      expect(Number(l.rows[0].span)).toBeGreaterThan(0);
      expect(Number(l.rows[0].span)).toBeLessThanOrEqual(15 * 60);
    });

    it("refuses a project ref already used by a pipeline", async () => {
      await run(["pipeline", "add", "acme", "side", "Side", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
      await client.query("UPDATE pipelines SET project_ref = $1 WHERE key = 'side'", [REF]);
      expect(await host()).toBe(1);
      expect(text()).toContain("That project is already used by another pipeline.");
      expect(connects).toHaveLength(0);
      expect(posts).toHaveLength(0);
    });

    const OTHER_REF = "zyxwvutsrq9876543210";
    async function populateProject() {
      await crm.reset();
      const c = await crm.connect();
      await c.query("INSERT INTO people (name, name_key, source) VALUES ('Jane Tan', 'jane tan', 'test')");
      await c.end();
    }
    async function crmPeople(): Promise<number> {
      const c = await crm.connect();
      try {
        return (await c.query("SELECT count(*)::int AS n FROM people")).rows[0].n;
      } finally {
        await c.end();
      }
    }
    const hostLinks = async () =>
      (await client.query("SELECT count(*)::int AS n FROM setup_links WHERE purpose = 'host'")).rows[0].n as number;
    const markConnected = (ref: string) =>
      client.query("UPDATE pipelines SET db_url_enc = 'k1.ddd.eee.fff', connected_at = now(), project_ref = $1 WHERE key = 'main'", [ref]);

    it("refuses a project that already holds Monsoon people unless --replace", async () => {
      await populateProject();
      expect(await host()).toBe(1);
      expect(lines).toEqual(["Error: That project already holds Monsoon data. Check the project reference, or pass --replace."]);
      expect(posts).toHaveLength(0);
      expect(await hostLinks()).toBe(0);
    });

    it("--replace rebuilds over Monsoon people only in the project the pipeline already uses", async () => {
      await populateProject();
      await markConnected(REF);
      expect(await host(["--replace"])).toBe(0);
      expect(text()).toContain(`Pipeline main hosted on project ${REF}.`);
      expect(posts).toHaveLength(1);
      expect(await crmPeople()).toBe(1);
      noSecrets();
    });

    it("--replace refuses a populated project under a different, unrecorded ref and runs nothing", async () => {
      await populateProject();
      await markConnected(REF);
      expect(await run([...hostArgs(OTHER_REF), "--replace"], hostDeps())).toBe(1);
      expect(lines).toEqual(["Error: That project already holds Monsoon data. Check the project reference."]);
      expect(posts).toHaveLength(0);
      expect(await hostLinks()).toBe(0);
      expect(await crmPeople()).toBe(1);
      const r = await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role]);
      expect(r.rowCount).toBe(0);
    });

    it("--replace moves a connected pipeline onto an empty project with a new ref", async () => {
      await markConnected(REF);
      expect(await run([...hostArgs(OTHER_REF), "--replace"], hostDeps())).toBe(0);
      expect(text()).toContain(`Pipeline main hosted on project ${OTHER_REF}.`);
      expect(posts).toHaveLength(1);
      expect(posts[0].body.projectRef).toBe(OTHER_REF);
      noSecrets();
    });

    it.each([
      ["the server refuses", async (): Promise<Reply> => ({ status: 422, body: { failure: "can_delete", error: "The Monsoon login can remove rows." } })],
      [
        "the server cannot be reached",
        async (): Promise<Reply> => {
          throw new TypeError(`fetch failed for ${GENERATED}`);
        },
      ],
    ])("host --replace on a connected pipeline exits 1 and says it is not connected when %s", async (_label, fake) => {
      await markConnected(REF);
      reply = fake;
      expect(await host(["--replace"])).toBe(1);
      expect(lines).toContain("The pipeline is not connected until host runs again successfully.");
      expect(lines[lines.length - 1]).toBe("The pipeline is not connected until host runs again successfully.");
      expect(text()).not.toContain("hosted on project");
      expect(text()).not.toContain("fetch failed");
      noSecrets();
    });

    it("a failure after the script ran, such as the host link insert, also says the pipeline is not connected", async () => {
      const failing = Object.create(client) as Client;
      failing.query = ((text: unknown, ...rest: unknown[]) =>
        typeof text === "string" && text.includes("INSERT INTO setup_links")
          ? Promise.reject(Object.assign(new Error(`insert failed ${GENERATED}`), { code: "23505" }))
          : (client.query as (...a: unknown[]) => unknown)(text, ...rest)) as Client["query"];
      expect(await run(hostArgs(), { ...hostDeps(), db: failing })).toBe(1);
      expect(lines.slice(-2)).toEqual(["Error: Error (23505)", "The pipeline is not connected until host runs again successfully."]);
      expect(posts).toHaveLength(0);
      noSecrets();
    });

    it("an empty owner password variable fails before connecting", async () => {
      expect(await run(hostArgs(), hostDeps({ OWNER_PW_VAR: "" }))).toBe(1);
      expect(lines).toEqual(["Error: environment variable OWNER_PW_VAR is not set"]);
      expect(connects).toHaveLength(0);
    });

    it("refuses a MONSOON_PUBLIC_URL that is not https before connecting", async () => {
      expect(await run(hostArgs(), hostDeps({ MONSOON_PUBLIC_URL: "http://example.test" }))).toBe(1);
      expect(lines).toEqual(["Error: MONSOON_PUBLIC_URL must be an https address"]);
      expect(connects).toHaveLength(0);
      expect(posts).toHaveLength(0);
    });

    it("refuses a pipeline that is already connected unless --replace", async () => {
      await client.query("UPDATE pipelines SET db_url_enc = 'k1.ddd.eee.fff', connected_at = now(), project_ref = $1", [REF]);
      expect(await host()).toBe(1);
      expect(text()).toMatch(/already connected/);
      expect(text()).toContain("--replace");
      expect(connects).toHaveLength(0);
      expect(await host(["--replace"])).toBe(0);
      expect(posts).toHaveLength(1);
    });

    it("a server refusal after the script ran exits 1 and says to run host again", async () => {
      reply = async () => ({ status: 422, body: { failure: "can_delete", error: "The Monsoon login can remove rows." } });
      expect(await host()).toBe(1);
      expect(text()).toContain("The Monsoon login can remove rows.");
      expect(text()).toContain("The pipeline is not connected until host runs again successfully.");
      expect(text()).not.toContain("hosted on project");
      noSecrets();
    });

    it("an unreachable server exits 1 with the error class only and says to run host again", async () => {
      reply = async () => {
        throw new TypeError(`fetch failed for ${GENERATED}`);
      };
      expect(await host()).toBe(1);
      expect(text()).toContain("TypeError");
      expect(text()).toContain("The pipeline is not connected until host runs again successfully.");
      expect(text()).not.toContain("fetch failed");
      noSecrets();
    });

    it("a missing owner password variable fails before connecting", async () => {
      expect(await run(["host", "acme", "main", "--ref", REF, "--pooler", POOLER, "--owner-password-from-env", "X"], hostDeps())).toBe(1);
      expect(lines).toEqual(["Error: environment variable X is not set"]);
      expect(connects).toHaveLength(0);
    });

    it("refuses a malformed ref or a non-pooler host before connecting", async () => {
      const cases: [string, string][] = [
        ["ABCDEFGHIJ0123456789", POOLER],
        ["abc", POOLER],
        [`${REF}x`, POOLER],
        [REF, "db.abcdefghij0123456789.supabase.co"],
        [REF, "evil.example.com"],
        [REF, "x.pooler.supabase.com.evil.example"],
      ];
      for (const [ref, pooler] of cases) {
        expect(await run(hostArgs(ref, pooler), hostDeps())).toBe(1);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^Error: --(ref|pooler) /);
      }
      expect(await run(["host", "acme", "main", "--pooler", POOLER, "--owner-password-from-env", "OWNER_PW_VAR"], hostDeps())).toBe(1);
      expect(connects).toHaveLength(0);
      expect(posts).toHaveLength(0);
    });

    it("a driver error is reported by class and code only", async () => {
      const deps = {
        ...hostDeps(),
        connectOwner: async (): Promise<Client> => {
          throw Object.assign(new Error(`password authentication failed for ${OWNER_PW}`), { code: "28P01" });
        },
      };
      expect(await run(hostArgs(), deps)).toBe(1);
      expect(lines).toEqual(["Error: Error (28P01)"]);
    });
  });

  describe("gmail", () => {
    const TOKEN = "rt-secret-token-123";
    const SERVER = "https://monsoon.example.test";
    const ok = { status: 200, body: { ok: true } as { ok?: boolean; error?: string } };
    // The OAuth pair comes from the admin env (the monsoon-accounts.env file), not process.env.
    const OAUTH = { GMAIL_OAUTH_CLIENT_ID_ZEROONE: "cid", GMAIL_OAUTH_CLIENT_SECRET_ZEROONE: "csecret" };
    const connectDeps = (reply: { status: number; body: { ok?: boolean; error?: string } } = ok) => ({
      gmailConsent: vi.fn(async () => ({ refreshToken: TOKEN })),
      post: vi.fn(async () => reply),
      env: { ...OAUTH } as Record<string, string>,
    });
    const connectArgs = ["gmail", "connect", "zeroone", "--server", SERVER];
    const links = async () => (await client.query("SELECT purpose, expires_at, used_at, pipeline_id FROM setup_links")).rows;

    beforeEach(async () => {
      await run(["customer", "add", "quantcloud", "Quantcloud"]);
      await run(["person", "add", "quantcloud", "Vincent", "VF"]);
    });
    afterEach(() => vi.unstubAllEnvs());

    it("connect: consents, creates a 10-minute gmail link for quantcloud, posts to the live server, never prints the token", async () => {
      const deps = connectDeps();
      expect(await run(connectArgs, deps)).toBe(0);
      expect(text()).toBe("Gmail connected: vincent@01.co -> zeroone.");
      const [url, body] = deps.post.mock.calls[0] as unknown as [string, Record<string, string>];
      expect(url).toBe(`${SERVER}/api/monsoon/gmail/connect`);
      expect(body).toMatchObject({ pipelineKey: "zeroone", refreshToken: TOKEN });
      const l = await links();
      expect(l).toHaveLength(1);
      expect(l[0]).toMatchObject({ purpose: "gmail", used_at: null, pipeline_id: null });
      const minutes = (new Date(l[0].expires_at).getTime() - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(8);
      expect(minutes).toBeLessThanOrEqual(10.1);
      const owner = await client.query("SELECT count(*)::int AS n FROM setup_links l JOIN customers c ON c.id = l.customer_id WHERE c.code = 'quantcloud'");
      expect(owner.rows[0].n).toBe(1);
      expect(text()).not.toContain(TOKEN);
      expect((await client.query("SELECT count(*)::int AS n FROM gmail_link")).rows[0].n).toBe(0);
    });

    it("connect: prints the server's refusal and exits 1", async () => {
      const deps = connectDeps({ status: 422, body: { error: "Signed in as another account." } });
      expect(await run(connectArgs, deps)).toBe(1);
      expect(text()).toBe("Refused: Signed in as another account.");
      expect(text()).not.toContain(TOKEN);
    });

    it("connect: a network error shows only its class name", async () => {
      const deps = { gmailConsent: vi.fn(async () => ({ refreshToken: TOKEN })), post: vi.fn(async () => { throw new TypeError(`fetch failed ${TOKEN}`); }), env: OAUTH };
      expect(await run(connectArgs, deps)).toBe(1);
      expect(text()).toBe("Error: could not reach the server (TypeError).");
    });

    it("connect: refuses an unconfigured pipeline and a missing OAuth client before consent", async () => {
      const deps = connectDeps();
      expect(await run(["gmail", "connect", "traxo", "--server", SERVER], deps)).toBe(1);
      expect(text()).toBe("Refused: no mailbox configured for traxo.");
      expect(await run(connectArgs, { ...deps, env: { ...OAUTH, GMAIL_OAUTH_CLIENT_ID_ZEROONE: "" } })).toBe(1);
      expect(text()).toBe("Refused: no OAuth client configured for zeroone.");
      expect(deps.gmailConsent).not.toHaveBeenCalled();
      expect(await links()).toEqual([]);
    });

    it("connect: refuses a non-https server, before consent, creating no setup link", async () => {
      const deps = connectDeps();
      expect(await run(["gmail", "connect", "zeroone", "--server", "http://evil.test"], deps)).toBe(1);
      expect(text()).toBe("Error: the server address must be https");
      expect(deps.gmailConsent).not.toHaveBeenCalled();
      expect(deps.post).not.toHaveBeenCalled();
      expect(await links()).toEqual([]);
    });

    it("connect: an http MONSOON_PUBLIC_URL is refused; with none set the default is https://quantcloud.com", async () => {
      const refused = connectDeps();
      expect(await run(["gmail", "connect", "zeroone"], { ...refused, env: { ...OAUTH, MONSOON_PUBLIC_URL: "http://monsoon.example.test" } })).toBe(1);
      expect(refused.gmailConsent).not.toHaveBeenCalled();
      expect(await links()).toEqual([]);
      const dflt = connectDeps();
      expect(await run(["gmail", "connect", "zeroone"], dflt)).toBe(0);
      expect((dflt.post.mock.calls[0] as unknown as [string])[0]).toBe("https://quantcloud.com/api/monsoon/gmail/connect");
    });

    it("connect: the server address is normalised to its origin", async () => {
      const deps = connectDeps();
      expect(await run(["gmail", "connect", "zeroone", "--server", `${SERVER}/some/path/?x=1`], deps)).toBe(0);
      expect((deps.post.mock.calls[0] as unknown as [string])[0]).toBe(`${SERVER}/api/monsoon/gmail/connect`);
    });

    it("connect: a consent failure prints its safe message and creates no link", async () => {
      const deps = { gmailConsent: vi.fn(async () => { throw new ConsentError("consent timed out"); }), post: vi.fn(async () => ok), env: OAUTH };
      expect(await run(connectArgs, deps)).toBe(1);
      expect(text()).toBe("Error: consent timed out");
      expect(deps.post).not.toHaveBeenCalled();
      expect(await links()).toEqual([]);
    });

    it("status never shows a token; disconnect twice gives both messages", async () => {
      await run(["gmail", "status"]);
      expect(text()).toContain("zeroone | vincent@01.co | Not connected");
      const owner = (await client.query("SELECT id FROM people")).rows[0].id;
      await client.query("INSERT INTO gmail_link (person_id, pipeline_key, refresh_token_enc, mailbox) VALUES ($1, 'zeroone', 'k1.aaa.bbb.ccc', 'vincent@01.co')", [owner]);
      await run(["gmail", "status"]);
      expect(text()).toContain("zeroone | vincent@01.co | Connected");
      expect(text()).not.toMatch(/k1\./);
      expect(await run(["gmail", "disconnect", "zeroone"])).toBe(0);
      expect(text()).toBe("Gmail disconnected.");
      expect(await run(["gmail", "disconnect", "zeroone"])).toBe(0);
      expect(text()).toBe("Gmail was not connected.");
    });

    describe("sync", () => {
      const getDeps = (reply: { status: number; body: unknown }) => ({ get: vi.fn(async () => reply) });
      const env = { CRON_SECRET: "cron-s3cret" };

      it("validates --days before any request", async () => {
        const deps = getDeps({ status: 200, body: [] });
        for (const bad of ["120", "0", "x", "1.5"]) expect(await run(["gmail", "sync", "--days", bad, "--server", SERVER], { ...deps, env })).toBe(1);
        expect(deps.get).not.toHaveBeenCalled();
      });

      it("calls the live sync route with the bearer secret and prints one line per report", async () => {
        const deps = getDeps({
          status: 200,
          body: [
            { pipelineKey: "zeroone", scanned: 5, logged: 2, skipped: 3, stoppedEarly: false },
            { pipelineKey: "traxo", skipped: "busy" },
            { pipelineKey: "x", scanned: 0, logged: 0, skipped: 0, stoppedEarly: true, error: "token_rejected" },
          ],
        });
        expect(await run(["gmail", "sync", "--days", "7", "--server", SERVER], { ...deps, env })).toBe(0);
        expect(deps.get).toHaveBeenCalledWith(`${SERVER}/api/monsoon/gmail/sync?days=7`, { Authorization: "Bearer cron-s3cret" });
        expect(lines).toEqual([
          "zeroone | scanned 5 | logged 2 | skipped 3",
          "traxo | busy",
          "x | scanned 0 | logged 0 | skipped 0 | stopped early | error token_rejected",
        ]);
        expect(text()).not.toContain("cron-s3cret");
      });

      it("not_connected, a refusal and a missing secret", async () => {
        expect(await run(["gmail", "sync", "--server", SERVER], { ...getDeps({ status: 200, body: { skipped: "not_connected" } }), env })).toBe(0);
        expect(text()).toBe("Gmail not connected.");
        const deps = getDeps({ status: 401, body: {} });
        expect(await run(["gmail", "sync", "--server", SERVER], { ...deps, env })).toBe(1);
        expect(text()).toBe("Error: the server refused (status 401).");
        const none = getDeps({ status: 200, body: [] });
        expect(await run(["gmail", "sync", "--server", SERVER], none)).toBe(1);
        expect(none.get).not.toHaveBeenCalled();
      });
    });
  });

  describe("upgrade", () => {
    const crm = makeV1TestDb("upgrade");
    const role = `${testRoleName()}_up`;
    const REF = "abcdefghij0123456789";
    const POOLER = "aws-0-eu-west-1.pooler.supabase.com";
    const OWNER_PW = "owner p@ss/word:with#odd?chars";
    const SHARED_PW = "shared-admin-pw-9f3";
    const SHARED_URL = `postgresql://postgres.${REF}:${SHARED_PW}@${POOLER}:5432/postgres`;
    const LOGIN_PW = "restricted-login-pw-1234";
    let connects: string[];
    let owners: Client[];
    const schemas: string[] = [];

    const upDeps = (env: Record<string, string> = {}) => ({
      env: { OWNER_PW_VAR: OWNER_PW, ...env },
      appRole: role,
      connectOwner: async (url: string) => {
        connects.push(url);
        const c = await crm.connect();
        owners.push(c);
        return c;
      },
    });
    const upgrade = (argv: string[], env: Record<string, string> = {}) => run(["upgrade", ...argv], upDeps(env));
    const ownArgs = ["acme", "main", "--owner-password-from-env", "OWNER_PW_VAR", "--pooler", POOLER];
    const noSecrets = () => {
      for (const l of lines) {
        for (const s of [OWNER_PW, encodeURIComponent(OWNER_PW), SHARED_PW, LOGIN_PW]) expect(l).not.toContain(s);
        expect(l).not.toMatch(/postgres(ql)?:\/\//);
      }
    };

    async function dropRole(name: string) {
      const c = await crm.connect();
      try {
        if ((await c.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [name])).rowCount) {
          await c.query(`DROP OWNED BY ${name}`);
          await c.query(`DROP ROLE ${name}`);
        }
      } finally {
        await c.end();
      }
    }
    /** A version 1 CRM's restricted login: it can read, add and change every table that exists in the schema. */
    async function v1Login(c: Client, schema: string, name: string) {
      await c.query(`CREATE ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT PASSWORD '${LOGIN_PW}'`);
      await c.query(`GRANT USAGE ON SCHEMA ${schema} TO ${name}`);
      await c.query(`GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ${schema} TO ${name}`);
      const t = await c.query("SELECT tablename FROM pg_tables WHERE schemaname = $1", [schema]);
      for (const { tablename } of t.rows as { tablename: string }[]) {
        for (const [a, clause] of [["select", "USING (true)"], ["insert", "WITH CHECK (true)"], ["update", "USING (true) WITH CHECK (true)"]]) {
          await c.query(`CREATE POLICY ${name}_${a} ON ${schema}.${tablename} FOR ${a.toUpperCase()} TO ${name} ${clause}`);
        }
      }
    }
    async function seedMember(c: Client) {
      await c.query("INSERT INTO people (name, name_key, source) VALUES ('Pat', 'pat', 'test')");
      await c.query(
        `INSERT INTO members (person_id, role, stage, owner, source, next_action, next_action_date)
         SELECT id, 'investor', 'contacted', 'VF', 'test', 'Send deck', '2026-12-01' FROM people`,
      );
    }
    async function loginTo(schema: string, user: string): Promise<Client> {
      const url = new URL(crm.url());
      const l = new Client({ host: url.hostname, port: Number(url.port), database: url.pathname.slice(1), user, password: LOGIN_PW });
      await l.connect();
      await l.query(`SET search_path TO ${schema}`);
      return l;
    }
    async function expectUpgraded(schema: string, user: string) {
      const c = await crm.connect();
      try {
        await c.query(`SET search_path TO ${schema}`);
        expect((await c.query("SELECT max(version)::int AS v FROM schema_migrations")).rows[0].v).toBe(3);
        expect((await c.query("SELECT title, source, status FROM todos")).rows).toEqual([{ title: "Send deck", source: "migrated", status: "open" }]);
      } finally {
        await c.end();
      }
      const l = await loginTo(schema, user);
      try {
        await l.query("INSERT INTO todos (title, source) VALUES ('Call back', 'app')");
        // The login can read and switch the group settings, and sort a member, but not delete a switch.
        expect((await l.query("SELECT count(*)::int AS n FROM group_settings")).rows[0].n).toBe(12);
        await l.query("UPDATE group_settings SET enabled = true WHERE contact_group = 'intel' AND process = 'ask'");
        await l.query("UPDATE members SET contact_group = 'audience', group_checked_at = now()");
        await expect(l.query("DELETE FROM group_settings")).rejects.toMatchObject({ code: "42501" });
        await expect(l.query("DELETE FROM todos")).rejects.toMatchObject({ code: "42501" });
        expect((await l.query("SELECT count(*)::int AS n FROM todos")).rows[0].n).toBe(2);
      } finally {
        await l.end();
      }
    }
    async function count(schema: string): Promise<number> {
      const c = await crm.connect();
      try {
        await c.query(`SET search_path TO ${schema}`);
        return (await c.query("SELECT count(*)::int AS n FROM todos")).rows[0].n;
      } finally {
        await c.end();
      }
    }

    beforeEach(async () => {
      connects = [];
      owners = [];
      await dropRole(role);
      await crm.reset();
      const c = await crm.connect();
      for (const s of schemas.splice(0)) await c.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
      await c.end();
      await run(["customer", "add", "acme", "Acme"]);
      await run(["pipeline", "add", "acme", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
    });
    afterEach(async () => {
      for (const o of owners) await o.end().catch(() => undefined);
      const c = await crm.connect();
      for (const s of schemas.splice(0)) await c.query(`DROP SCHEMA IF EXISTS ${s} CASCADE`);
      await c.end();
      await dropRole(role);
    });

    /** Builds a version 1 CRM for a customer in the shared database's way: its own schema and login. */
    async function sharedV1(code: string, build = true): Promise<{ schema: string; login: string }> {
      const id = (await client.query("SELECT id FROM customers WHERE code = $1", [code])).rows[0].id as string;
      const { schema, role: login } = clientNames(id);
      schemas.push(schema);
      await client.query("UPDATE pipelines SET shared_schema = $2 WHERE customer_id = $1", [id, schema]);
      if (build) {
        const c = await crm.connect();
        try {
          await c.query(`CREATE SCHEMA ${schema}`);
          await c.query(`SET search_path TO ${schema}`);
          await c.query(readFileSync(join(process.cwd(), "src/lib/monsoon/testing/0001_init.sql"), "utf8"));
          await c.query("INSERT INTO schema_migrations (version) VALUES (1)");
          await c.query("INSERT INTO stages (key, ord, label, terminal) VALUES ('contacted', 1, 'Contacted', false)");
          await c.query("INSERT INTO roles (key, label) VALUES ('investor', 'Investor')");
          await c.query("INSERT INTO owners (key, display_name) VALUES ('VF', 'Vincent')");
          await seedMember(c);
          await v1Login(c, schema, login);
        } finally {
          await c.end();
        }
      }
      return { schema, login };
    }

    it("brings a version 1 CRM on its own project to version 3, migrates the next action, and the login cannot delete a to-do", async () => {
      const c = await crm.connect();
      await seedMember(c);
      await v1Login(c, "public", role);
      await c.end();
      await client.query("UPDATE pipelines SET project_ref = $1", [REF]);

      expect(await upgrade(ownArgs)).toBe(0);
      expect(lines).toEqual(["acme/main: 1 -> 3"]);
      noSecrets();
      expect(connects).toEqual([`postgresql://postgres.${REF}:${encodeURIComponent(OWNER_PW)}@${POOLER}:5432/postgres`]);
      await expectUpgraded("public", role);

      // The second run changes nothing.
      expect(await upgrade(ownArgs)).toBe(0);
      expect(lines).toEqual(["acme/main: already at 3"]);
      expect(await count("public")).toBe(2);
    });

    it("brings a shared CRM to version 3 through the shared admin address, applying only what is above its version", async () => {
      const { schema, login } = await sharedV1("acme");
      expect(await upgrade(["acme", "main"], { MONSOON_SHARED_DB_ADMIN_URL: SHARED_URL })).toBe(0);
      expect(lines).toEqual(["acme/main: 1 -> 3"]);
      noSecrets();
      expect(connects).toEqual([SHARED_URL]);
      await expectUpgraded(schema, login);
      const c = await crm.connect();
      try {
        // Nothing leaked into public, and version 1 was not applied again.
        expect((await c.query("SELECT to_regclass('public.todos') AS t")).rows[0].t).toBeNull();
        await c.query(`SET search_path TO ${schema}`);
        expect((await c.query("SELECT version FROM schema_migrations ORDER BY version")).rows.map((r) => r.version)).toEqual([1, 2, 3]);
      } finally {
        await c.end();
      }

      expect(await upgrade(["acme", "main"], { MONSOON_SHARED_DB_ADMIN_URL: SHARED_URL })).toBe(0);
      expect(lines).toEqual(["acme/main: already at 3"]);
      expect(await count(schema)).toBe(2);
    });

    it("a failed upgrade rolls back and leaves the CRM at version 1", async () => {
      const { schema } = await sharedV1("acme");
      const c = await crm.connect();
      await c.query(`SET search_path TO ${schema}`);
      // A to-do table that is not the one version 2 expects makes 0002 fail part way through.
      await c.query("CREATE TABLE todos (id int)");
      await c.end();
      expect(await upgrade(["acme", "main"], { MONSOON_SHARED_DB_ADMIN_URL: SHARED_URL })).toBe(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^acme\/main: failed \(\w+ \(\w{5}\)\)$/);
      noSecrets();
      const d = await crm.connect();
      try {
        await d.query(`SET search_path TO ${schema}`);
        expect((await d.query("SELECT max(version)::int AS v FROM schema_migrations")).rows[0].v).toBe(1);
        expect((await d.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'nudge_after'", [schema])).rows[0].n).toBe(0);
      } finally {
        await d.end();
      }
    });

    it("refuses, changing nothing, when the schema files on disk stop short of the newest version", async () => {
      const { schema } = await sharedV1("acme");
      // A checkout that only has 0001: the run must not print 1 -> 2 or record anything.
      const stale = mkdtempSync(join(tmpdir(), "monsoon-upgrade-"));
      try {
        mkdirSync(join(stale, "src", "lib", "monsoon", "testing"), { recursive: true });
        copyFileSync(join(process.cwd(), "src/lib/monsoon/testing/0001_init.sql"), join(stale, "src/lib/monsoon/testing/0001_init.sql"));
        vi.spyOn(process, "cwd").mockReturnValue(stale);
        expect(await upgrade(["acme", "main"], { MONSOON_SHARED_DB_ADMIN_URL: SHARED_URL })).toBe(1);
      } finally {
        vi.restoreAllMocks();
        rmSync(stale, { recursive: true, force: true });
      }
      expect(lines).toEqual(["acme/main: failed (the schema file for version 2 is missing; run this from the app checkout root)"]);
      const d = await crm.connect();
      try {
        await d.query(`SET search_path TO ${schema}`);
        expect((await d.query("SELECT max(version)::int AS v FROM schema_migrations")).rows[0].v).toBe(1);
      } finally {
        await d.end();
      }
    });

    it("--all-shared upgrades every shared CRM, reports a failed one, tries the rest and exits 1", async () => {
      await sharedV1("acme");
      await run(["customer", "add", "other", "Other"]);
      await run(["pipeline", "add", "other", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
      await sharedV1("other", false);
      await run(["customer", "add", "zeta", "Zeta"]);
      await run(["pipeline", "add", "zeta", "main", "Main", "--default-role", "investor", "--stages", STAGES, "--roles", ROLES]);
      await sharedV1("zeta");

      expect(await upgrade(["--all-shared"], { MONSOON_SHARED_DB_ADMIN_URL: SHARED_URL })).toBe(1);
      expect(lines).toHaveLength(3);
      expect(lines[0]).toBe("acme/main: 1 -> 3");
      expect(lines[1]).toMatch(/^other\/main: failed \(/);
      expect(lines[2]).toBe("zeta/main: 1 -> 3");
      noSecrets();
      expect(connects).toEqual([SHARED_URL]);
      for (const code of ["acme", "zeta"]) {
        const id = (await client.query("SELECT id FROM customers WHERE code = $1", [code])).rows[0].id as string;
        expect(await count(clientNames(id).schema)).toBe(1);
      }
    });

    it("a pipeline with its own database needs --owner-password-from-env", async () => {
      await client.query("UPDATE pipelines SET project_ref = $1", [REF]);
      expect(await upgrade(["acme", "main"])).toBe(1);
      expect(lines).toEqual(["Error: This pipeline has its own database: pass --owner-password-from-env."]);
      expect(connects).toHaveLength(0);
    });

    it("refuses a CRM that is neither shared nor on a project on file", async () => {
      expect(await upgrade(["acme", "main", "--owner-password-from-env", "OWNER_PW_VAR"])).toBe(1);
      expect(lines).toEqual(["Error: This CRM is upgraded by the Quantcloud core, not here."]);
      expect(connects).toHaveLength(0);
    });

    it("fails before connecting when the owner password variable, the pooler or the shared address is missing", async () => {
      await client.query("UPDATE pipelines SET project_ref = $1", [REF]);
      expect(await upgrade(["acme", "main", "--owner-password-from-env", "NOPE", "--pooler", POOLER])).toBe(1);
      expect(lines).toEqual(["Error: environment variable NOPE is not set"]);
      expect(await upgrade(["acme", "main", "--owner-password-from-env", "OWNER_PW_VAR"])).toBe(1);
      expect(lines[0]).toMatch(/^Error: --pooler is required/);
      expect(await upgrade(["acme", "main", "--owner-password-from-env", "OWNER_PW_VAR", "--pooler", "evil.example.com"])).toBe(1);
      expect(lines[0]).toMatch(/^Error: --pooler must be/);
      await client.query("UPDATE pipelines SET project_ref = NULL");
      await sharedV1("acme", false);
      expect(await upgrade(["acme", "main"])).toBe(1);
      expect(lines).toEqual(["Error: MONSOON_SHARED_DB_ADMIN_URL is not set"]);
      expect(connects).toHaveLength(0);
    });

    it("never passes a schema that is not the customer's own", async () => {
      await client.query("UPDATE pipelines SET shared_schema = 'c_0b9d2a476a3e4c1f9d552f7a3c1e8b10'");
      expect(await upgrade(["acme", "main"], { MONSOON_SHARED_DB_ADMIN_URL: SHARED_URL })).toBe(1);
      expect(lines).toEqual(["Error: The stored schema is not this customer's."]);
      expect(connects).toHaveLength(0);
    });
  });

  describe("connector", () => {
    let ann: { id: string; customer_id: string; session_no: number };

    /** A live grant, for Ann unless another person is named, as the consent page and token exchange would leave it. */
    const grant = async (app: string, lastUsed: string | null = null, who = ann): Promise<void> => {
      const c = await client.query(
        "INSERT INTO connector_clients (id, name, redirect_uris) VALUES (gen_random_uuid(), $1, '{}') RETURNING id",
        [app],
      );
      await client.query(
        `INSERT INTO connector_grants (id, customer_id, person_id, client_id, session_no, access_hash, refresh_hash, last_used_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)`,
        [who.customer_id, who.id, c.rows[0].id, who.session_no, `ah-secret-${app}`, `rh-secret-${app}`, lastUsed],
      );
    };
    const revoked = async () =>
      (await client.query("SELECT count(*)::int AS n FROM connector_grants WHERE revoked_at IS NOT NULL")).rows[0].n;

    beforeEach(async () => {
      // The admin tool must use its own connection, never the app's accounts address.
      vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://nobody:x@127.0.0.1:1/monsoon_test_none");
      await run(["customer", "add", "acme", "Acme"]);
      await run(["person", "add", "acme", "Ann", "AN"]);
      await run(["person", "add", "acme", "Bob", "BO"]);
      ann = (await client.query("SELECT id, customer_id, session_no FROM people WHERE owner_key = 'AN'")).rows[0];
    });
    afterEach(() => vi.unstubAllEnvs());

    it("connector on then list shows the person", async () => {
      expect(await run(["connector", "list", "acme"])).toBe(0);
      expect(text()).toBe("No one in acme has the connector.");
      expect(await run(["connector", "on", "acme", "AN"])).toBe(0);
      expect(text()).toBe("Connector on for Ann (AN) at Acme (acme).");
      expect(await run(["connector", "list", "acme"])).toBe(0);
      expect(text()).toBe("AN | Ann | no apps connected");
    });

    it("connector list shows each live grant's app and last-used date, and no hashes", async () => {
      await run(["connector", "on", "acme", "AN"]);
      await run(["connector", "on", "acme", "BO"]);
      await grant("ChatGPT");
      await grant("Claude\u001b[2J", "2026-12-20T10:00:00Z");
      await grant("Old");
      await client.query("UPDATE connector_grants SET revoked_at = now() WHERE access_hash = 'ah-secret-Old'");
      expect(await run(["connector", "list", "acme"])).toBe(0);
      expect(lines).toEqual([
        "AN | Ann | ChatGPT | never used",
        "AN | Ann | Claude[2J | last used 2026-12-20",
        "BO | Bob | no apps connected",
      ]);
    });

    it("a grant that a suspension has ended is not listed or counted", async () => {
      await run(["connector", "on", "acme", "AN"]);
      await grant("Claude");
      await run(["person", "suspend", "acme", "AN"]);
      await run(["connector", "list", "acme"]);
      expect(text()).toBe("AN | Ann | no apps connected");
      await run(["status"]);
      expect(text()).toContain("connector: 1 people, 0 apps");
    });

    it("status counts the people and apps of each customer", async () => {
      await run(["customer", "add", "other", "Other"]);
      await run(["connector", "on", "acme", "AN"]);
      await run(["connector", "on", "acme", "BO"]);
      await grant("Claude");
      expect(await run(["status"])).toBe(0);
      expect(lines[0]).toMatch(/^acme \| .* \| connector: 2 people, 1 apps$/);
      expect(lines[1]).toMatch(/^other \| .* \| connector: 0 people, 0 apps$/);
      expect(text()).not.toContain("secret");
    });

    it("connector off revokes a live grant", async () => {
      await run(["connector", "on", "acme", "AN"]);
      await grant("Claude");
      expect(await run(["connector", "off", "acme", "AN"])).toBe(0);
      expect(text()).toBe("Connector off for Ann (AN) at Acme (acme); apps disconnected: 1.");
      expect(await revoked()).toBe(1);
      expect((await client.query("SELECT enabled FROM connector_access")).rows).toEqual([{ enabled: false }]);
      await run(["connector", "list", "acme"]);
      expect(text()).toBe("No one in acme has the connector.");
    });

    it("off says when access was already off, whether it was never given or already taken away", async () => {
      const already = "Connector was already off for Ann (AN) at Acme (acme).";
      expect(await run(["connector", "off", "acme", "AN"])).toBe(0);
      expect(text()).toBe(already);
      await run(["connector", "on", "acme", "AN"]);
      await run(["connector", "off", "acme", "AN"]);
      expect(text()).toBe("Connector off for Ann (AN) at Acme (acme); apps disconnected: 0.");
      await run(["connector", "off", "acme", "AN"]);
      expect(text()).toBe(already);
    });

    /** A second customer with its own AN. */
    const otherAnn = async (): Promise<typeof ann> => {
      await run(["customer", "add", "other", "Other"]);
      await run(["person", "add", "other", "Anya", "AN"]);
      return (await client.query("SELECT id, customer_id, session_no FROM people WHERE display_name = 'Anya'")).rows[0];
    };
    const state = async (who: typeof ann) => ({
      access: (await client.query("SELECT enabled FROM connector_access WHERE person_id = $1", [who.id])).rows,
      live: (await client.query("SELECT count(*)::int AS n FROM connector_grants WHERE person_id = $1 AND revoked_at IS NULL", [who.id]))
        .rows[0].n,
    });

    it("the same owner key in another customer is left alone by on, off and list", async () => {
      const anya = await otherAnn();
      // Both directions, so that a lookup that ignored the company could not pass by picking the right row.
      for (const [code, mine, theirs, line] of [
        ["acme", ann, anya, "AN | Ann | no apps connected"],
        ["other", anya, ann, "AN | Anya | no apps connected"],
      ] as const) {
        await run(["connector", "on", code, "AN"]);
        expect(await state(mine)).toMatchObject({ access: [{ enabled: true }] });
        await run(["connector", "list", code]);
        expect(lines, code).toContain(line);
        expect(lines, code).toHaveLength(1);
        await client.query("UPDATE connector_access SET enabled = false");
        expect((await state(theirs)).access.every((a: { enabled: boolean }) => !a.enabled)).toBe(true);
      }
      await run(["connector", "on", "acme", "AN"]);
      await run(["connector", "on", "other", "AN"]);
      await grant("Claude");
      await grant("ChatGPT", null, anya);
      await run(["connector", "list", "acme"]);
      expect(lines).toEqual(["AN | Ann | Claude | never used"]);
      await run(["connector", "off", "acme", "AN"]);
      expect(await state(ann)).toEqual({ access: [{ enabled: false }], live: 0 });
      expect(await state(anya)).toEqual({ access: [{ enabled: true }], live: 1 });
      await run(["connector", "on", "acme", "AN"]);
      await grant("Claude again");
      await run(["connector", "off", "other", "AN"]);
      expect(await state(anya)).toEqual({ access: [{ enabled: false }], live: 0 });
      expect(await state(ann)).toEqual({ access: [{ enabled: true }], live: 1 });
    });

    it("person reset switches access off and revokes the person's grant, and nobody else's", async () => {
      const anya = await otherAnn();
      await run(["connector", "on", "acme", "AN"]);
      await run(["connector", "on", "other", "AN"]);
      await grant("Claude");
      await grant("ChatGPT", null, anya);
      expect(await run(["person", "reset", "acme", "AN"])).toBe(0);
      expect(await state(ann)).toEqual({ access: [{ enabled: false }], live: 0 });
      expect(await state(anya)).toEqual({ access: [{ enabled: true }], live: 1 });
    });

    it("forget switches access off and revokes grants for that customer's people only", async () => {
      const anya = await otherAnn();
      const bob = (await client.query("SELECT id, customer_id, session_no FROM people WHERE owner_key = 'BO'")).rows[0];
      await run(["connector", "on", "acme", "AN"]);
      await run(["connector", "on", "acme", "BO"]);
      await run(["connector", "on", "other", "AN"]);
      await grant("Claude");
      await grant("Claude for Bob", null, bob);
      await grant("ChatGPT", null, anya);
      expect(await run(["forget", "acme"])).toBe(0);
      expect(lines).toContain("Connector access switched off: 2.");
      expect(await state(ann)).toEqual({ access: [{ enabled: false }], live: 0 });
      expect(await state(bob)).toEqual({ access: [{ enabled: false }], live: 0 });
      expect(await state(anya)).toEqual({ access: [{ enabled: true }], live: 1 });
      await run(["forget", "acme"]);
      expect(lines).toContain("Connector access switched off: 0.");
    });

    it("an unknown person exits 1 and changes nothing", async () => {
      await run(["connector", "on", "acme", "AN"]);
      await grant("Claude");
      for (const sub of ["on", "off"]) {
        expect(await run(["connector", sub, "acme", "ZZ"])).toBe(1);
        expect(text()).toBe("Error: no person ZZ for acme");
      }
      expect(await run(["connector", "off", "nope", "AN"])).toBe(1);
      expect(text()).toBe("Error: no customer with code nope");
      expect((await client.query("SELECT person_id, enabled FROM connector_access")).rows).toEqual([{ person_id: ann.id, enabled: true }]);
      expect(await revoked()).toBe(0);
    });

    it("refuses a missing or extra argument and an unknown subcommand", async () => {
      expect(await run(["connector", "on", "acme"])).toBe(1);
      expect(text()).toBe("Error: missing arguments");
      expect(await run(["connector", "on", "acme", "AN", "BO"])).toBe(1);
      expect(await run(["connector", "list", "acme", "AN"])).toBe(1);
      expect(await run(["connector", "bogus"])).toBe(1);
      expect(text()).toMatch(/usage/i);
      expect((await client.query("SELECT count(*)::int AS n FROM connector_access")).rows[0].n).toBe(0);
    });
  });

  it("unknown command prints usage and exits 1", async () => {
    expect(await run(["bogus"])).toBe(1);
    expect(text()).toMatch(/usage/i);
  });

  it("the CLI source never mentions the master key, and deletes only the user pages in forget", () => {
    // forget blanks the user pages of a customer's people (the user page spec, 2026-11-24). Those two
    // statements, exactly as written and once each, are the only deletes the tool may hold.
    const pageDeletes = ["person_notes", "person_work"].map(
      (t) => `"DELETE FROM ${t} WHERE person_id IN (SELECT id FROM people WHERE customer_id = $1)"`,
    );
    for (const f of ["admin.ts", "admin-commands.ts"]) {
      let src = readFileSync(join(__dirname, f), "utf8");
      expect(src).not.toContain("MONSOON_MASTER_KEY");
      if (f === "admin-commands.ts") {
        for (const stmt of pageDeletes) {
          expect(src.split(stmt).length - 1, stmt).toBe(1);
          src = src.replace(stmt, " ");
        }
      }
      expect(src).not.toMatch(/\bDELETE\b/i);
    }
  });
});

describe("gmail consent helpers", () => {
  it("builds a consent URL with both scopes, offline access, the hint, state and PKCE", () => {
    const u = new URL(
      buildConsentUrl({ clientId: "cid", redirectUri: "http://127.0.0.1:5555/callback", loginHint: "vincent@01.co", state: "st", codeChallenge: "ch" }),
    );
    expect(u.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose",
    );
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("login_hint")).toBe("vincent@01.co");
    expect(u.searchParams.get("state")).toBe("st");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:5555/callback");
  });

  it("accepts only a callback whose state matches and that carries a code", () => {
    expect(checkCallback(new URLSearchParams("state=abc&code=c1"), "abc")).toEqual({ code: "c1" });
    expect(checkCallback(new URLSearchParams("state=abd&code=c1"), "abc")).toHaveProperty("error");
    expect(checkCallback(new URLSearchParams("code=c1"), "abc")).toHaveProperty("error");
    expect(checkCallback(new URLSearchParams("state=abc&error=access_denied"), "abc")).toHaveProperty("error");
    expect(checkCallback(new URLSearchParams("state=abc"), "abc")).toHaveProperty("error");
  });
});
