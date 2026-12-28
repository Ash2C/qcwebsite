# Monsoon Connector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only remote MCP server at `/api/mcp`, with Monsoon as its own OAuth login provider, so a person can ask ChatGPT or Claude about their own Monsoon CRMs.

**Architecture:** Everything lives in the existing Next.js app. A new folder `src/lib/monsoon/connector/` holds the OAuth pieces, the grant store (accounts database, schema version 10), the per-request account check and the tool wrappers; thin routes under `src/app/api/` call into it. Tools reuse Ask's `runTool` through a fixed allowlist with a `connector` flag on the tool context that hides Gmail-written timeline text. The MCP endpoint is stateless JSON-RPC over POST, written by hand (five methods), with no new dependency.

**Tech Stack:** Next.js 15 (Node runtime), TypeScript, `pg`, Vitest, `node:crypto`. No new packages.

**Spec:** `docs/superpowers/specs/2026-12-26-monsoon-connector-design.md`

## Global Constraints

- Work in a new worktree `.worktrees/monsoon-connector` on branch `monsoon-connector` cut from `main`. Do not deploy, do not run `monsoon:admin migrate` against any real database, do not push. Deploy and the live schema change wait for Vincent's explicit yes.
- Read-only: no code path reachable from `/api/mcp` may write to a CRM database. Only these Ask tool names are callable: `find_contacts`, `get_contact`, `get_person`, `list_pipeline`, `pipeline_summary`, `chase_list`, `search_notes`, `recent_activity`, `list_todos`, `list_added_todos`. `list_pipelines` is the connector's own.
- Never send email. No Gmail or Granola tool, and no subject, summary or Gmail link from a timeline line that contains `[gm:`.
- Off by default twice: env `MONSOON_CONNECTOR=on` (else every connector address answers 404), and a row in `connector_access` for the person (else 401).
- Public addresses are built from env `MONSOON_CONNECTOR_ORIGIN` (default `https://quantcloud.com`), never from `request.url`.
- Tokens and codes: 32 random bytes, base64url, stored only as SHA-256 hex. Access token life 3600 s, code life 60 s, pending-request cookie life 600 s. PKCE `S256` required.
- Limits per person: 60 tool calls per minute, 2,000 per 24 hours.
- Every CRM read goes through `readOnly` (transaction-level). Never a session-level `SET` on a pooled connection.
- Logs carry tool name, pipeline key and app name only: never arguments, results, tokens or error messages.
- On-screen words on the consent page and settings line are drafts for Vincent to approve; keep them to the lines given in Task 5 and Task 9. Monsoon look: existing Tailwind classes and `MonsoonLogo`; no new colours.
- Tests sit beside the source (`*.test.ts`, `*.db.test.ts`). Database tests need the local Docker Postgres on `127.0.0.1:55433` and skip without it; say so in the task report if they skipped.
- Each task ends with `npm test -- <its files>` green and a commit on the branch.

## Deviations from the spec (update the spec in Task 1)

- The per-person switch is a table `connector_access(person_id)`, not a column on `people`. Reason: `PERSON_COLUMNS` is read on every sign-in, so a new column would break the live app if code and schema were deployed in the wrong order.
- The pending sign-in request is carried in a signed cookie `monsoon_connect`, not a `req` query value, so `/monsoon/connect` has no query and nothing to forge.
- `/monsoon/connect` has its own small sign-in form (company code and passcode, plus a Google link); the form in `MonsoonApp.tsx` is not extracted.
- The grant row is created at consent with no tokens; tokens are filled at the code exchange.

## Review Focus

1. A chat app retries the code exchange or refresh after a network failure: the second call must fail cleanly (`invalid_grant`), and a refresh retried with the *previous* token revokes the grant. Test in Task 4.
2. The person has several CRMs and the model leaves out `pipeline`, or names one that is not connected or is below the to-do schema: a plain message listing the keys or saying what is missing, never a 500. Test in Task 7.
3. A CRM that is slow or unreachable: the tool answers an error result within the route's time limit and the endpoint still answers JSON-RPC. Test in Task 8.
4. A person is suspended, has their passcode reset, or loses `connector_access` between two calls: the very next call is 401 with the `WWW-Authenticate` header (no 60-second cache). Test in Task 6.
5. A request body that is not JSON, a JSON-RPC batch array, an unknown method, or a `tools/call` for `propose_note`: JSON-RPC errors (`-32700`, `-32600`, `-32601`) or an error result, never a write and never a stack trace. Test in Task 8.

---

### Task 1: Confirm the chat apps' requirements and fix the constants

**Files:**
- Create: `src/lib/monsoon/connector/config.ts`
- Test: `src/lib/monsoon/connector/config.test.ts`
- Modify: `docs/superpowers/specs/2026-12-26-monsoon-connector-design.md` (deviations above, and a dated "Requirements checked" note with the page addresses)

**Interfaces:**
- Produces:
  - `connectorOn(): boolean` — `process.env.MONSOON_CONNECTOR === "on"` and `accountsConfigured()`.
  - `ORIGIN(): string` — env `MONSOON_CONNECTOR_ORIGIN` or `"https://quantcloud.com"`, no trailing slash.
  - `RESOURCE(): string` — `${ORIGIN()}/api/mcp`.
  - `ALLOWED_REDIRECTS: readonly string[]` — exact https callback addresses.
  - `redirectAllowed(uri: string): boolean` — true for an exact member of `ALLOWED_REDIRECTS`, or `http://localhost[:port]/…` / `http://127.0.0.1[:port]/…` with no userinfo and no fragment.
  - `PROTOCOL_VERSIONS: readonly string[]`, newest first.
  - `ACCESS_SECONDS = 3600`, `CODE_SECONDS = 60`, `PENDING_SECONDS = 600`, `PER_MINUTE = 60`, `PER_DAY = 2000`.

- [ ] **Step 1: Read the official pages** (web-fetch agent; official `claude.com`/`support.claude.com`, `modelcontextprotocol.io` and `platform.openai.com`/`help.openai.com` pages only). Record: the OAuth callback addresses Claude and ChatGPT use; whether dynamic client registration is still accepted by both; the MCP protocol versions to answer; which plans may add a custom connector; anything in either provider's terms that restricts a third-party connector of this kind. If a value cannot be confirmed from an official page, leave it out of `ALLOWED_REDIRECTS` and list it in the task report as unconfirmed. Starting values to confirm: `https://claude.ai/api/mcp/auth_callback`, `https://claude.com/api/mcp/auth_callback`, `https://chatgpt.com/connector_platform_oauth_redirect`; protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`.
- [ ] **Step 2: Write the failing test**

```ts
it("accepts only listed or loopback redirects", () => {
  expect(redirectAllowed(ALLOWED_REDIRECTS[0])).toBe(true);
  expect(redirectAllowed("http://localhost:6274/oauth/callback")).toBe(true);
  expect(redirectAllowed("http://127.0.0.1:33418/cb")).toBe(true);
  expect(redirectAllowed("https://claude.ai.evil.example/api/mcp/auth_callback")).toBe(false);
  expect(redirectAllowed("https://localhost/cb")).toBe(false);
  expect(redirectAllowed("http://user@localhost/cb")).toBe(false);
  expect(redirectAllowed("http://localhost.evil.example/cb")).toBe(false);
  expect(redirectAllowed("not a url")).toBe(false);
});
it("is off unless the switch says on", () => {
  vi.stubEnv("MONSOON_CONNECTOR", ""); expect(connectorOn()).toBe(false);
});
it("builds addresses from configuration", () => {
  vi.stubEnv("MONSOON_CONNECTOR_ORIGIN", "https://example.test/");
  expect(RESOURCE()).toBe("https://example.test/api/mcp");
});
```

- [ ] **Step 3: Run** `npm test -- src/lib/monsoon/connector/config.test.ts` — expected FAIL (module missing).
- [ ] **Step 4: Implement `config.ts`** with the confirmed values; update the spec.
- [ ] **Step 5: Run the test** — expected PASS. Commit: `feat(connector): configuration and confirmed chat-app requirements`.

### Task 2: Schema version 10 and the grant store

**Files:**
- Modify: `src/lib/monsoon/accounts/schema.sql` (new block after version 9; add the three actions to **every** `activity` action list in the file, as the version 9 comment explains)
- Modify: `src/lib/monsoon/accounts/store.ts` (`ActivityAction` gains `"connector" | "connector_connect" | "connector_disconnect"`)
- Modify: `src/lib/monsoon/accounts/schema.db.test.ts` (expects version 10)
- Create: `src/lib/monsoon/connector/store.ts`
- Test: `src/lib/monsoon/connector/store.db.test.ts`

**Schema (version 10), all with `ENABLE ROW LEVEL SECURITY`, all `CREATE … IF NOT EXISTS`:**

```sql
connector_access   (person_id UUID PRIMARY KEY REFERENCES people(id), enabled_at TIMESTAMPTZ NOT NULL DEFAULT now())
connector_clients  (id UUID PRIMARY KEY, name TEXT NOT NULL CHECK (length(name) <= 100),
                    redirect_uris TEXT[] NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())
connector_grants   (id UUID PRIMARY KEY, customer_id UUID NOT NULL REFERENCES customers(id),
                    person_id UUID NOT NULL REFERENCES people(id), client_id UUID NOT NULL REFERENCES connector_clients(id),
                    session_no INTEGER NOT NULL, time_zone TEXT NULL,
                    access_hash TEXT NULL UNIQUE, access_expires TIMESTAMPTZ NULL, refresh_hash TEXT NULL UNIQUE,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_used_at TIMESTAMPTZ NULL, revoked_at TIMESTAMPTZ NULL)
connector_old_refresh (hash TEXT PRIMARY KEY, grant_id UUID NOT NULL REFERENCES connector_grants(id))
connector_codes    (code_hash TEXT PRIMARY KEY, grant_id UUID NOT NULL REFERENCES connector_grants(id),
                    challenge TEXT NOT NULL, redirect_uri TEXT NOT NULL,
                    expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ NULL)
ALTER TABLE activity ADD COLUMN IF NOT EXISTS tool TEXT NULL, ADD COLUMN IF NOT EXISTS app TEXT NULL;
INSERT INTO accounts_migrations (version) VALUES (10) ON CONFLICT DO NOTHING;
```

**Interfaces (all in `connector/store.ts`, all use `withAccountsQuick` for single statements and `withAccountsDb` for the two multi-statement ones):**
- `type Grant = { id: string; customerId: string; personId: string; clientId: string; clientName: string; sessionNo: number; timeZone: string | null; createdAt: Date; lastUsedAt: Date | null }`
- `registerClient(name: string, redirectUris: string[]): Promise<{ id: string }>`
- `findClient(id: string): Promise<{ id: string; name: string; redirectUris: string[] } | null>` (null for a non-UUID)
- `hasAccess(personId: string): Promise<boolean>`; `setAccess(personId: string, on: boolean): Promise<void>` (off also revokes that person's grants)
- `createGrant(a: { customerId; personId; clientId; sessionNo: number; timeZone: string | null; codeHash: string; challenge: string; redirectUri: string }): Promise<void>` — one transaction: revoke the person's earlier live grants for the same client, insert the grant, insert the code expiring in `CODE_SECONDS`.
- `redeemCode(codeHash: string, tokens: { accessHash: string; refreshHash: string }): Promise<{ challenge: string; redirectUri: string; clientId: string } | null>` — one statement marks the code used only if unused and unexpired and the grant is not revoked, and sets the grant's hashes and `access_expires`; null otherwise. A second redeem of the same code returns null **and revokes the grant**.
- `rotate(refreshHash: string, next: { accessHash: string; refreshHash: string }): Promise<{ clientId: string } | "reused" | null>` — current refresh hash: move it to `connector_old_refresh`, set the new hashes; a hash found in `connector_old_refresh`: revoke that grant and return `"reused"`; unknown: null.
- `grantForAccess(accessHash: string): Promise<Grant | null>` — live, unexpired, not revoked.
- `touchGrant(id: string): Promise<void>`; `listGrants(personId: string): Promise<Grant[]>` (live, with tokens, newest first); `revokeGrant(id: string, personId: string): Promise<boolean>`.
- `recordCall(a: { customerId; personId; pipelineKey: string | null; action: "connector" | "connector_connect" | "connector_disconnect"; tool: string | null; app: string | null }): Promise<void>` — never throws.
- `callsSince(personId: string, seconds: number): Promise<number>` — `connector` rows only (uses the existing `activity_person_action_at` index).

- [ ] **Step 1: Write the failing tests** in `store.db.test.ts` (pattern: `makeAccountsTestDb()`, `describe.skipIf(!accounts.available)`, env stubs as in `src/app/api/monsoon/session/route.test.ts`). One test per bullet:
  - `schema is at version 10 and re-runs cleanly` (apply `schema.sql` twice; `max(version) = 10`).
  - `a code redeems once` — second `redeemCode` returns null and `grantForAccess` then returns null.
  - `an expired code does not redeem` (set `expires_at` in the past by SQL).
  - `rotate moves on, and the old token revokes` — `rotate(r1)` ok; `rotate(r1)` again → `"reused"`; `grantForAccess(a2)` → null.
  - `a new grant for the same person and client revokes the earlier one`.
  - `setAccess(false) revokes grants`; `revokeGrant` refuses another person's grant (false).
  - `recordCall writes tool and app` and `callsSince` counts only `connector` rows.
- [ ] **Step 2: Run** `npm test -- src/lib/monsoon/connector/store.db.test.ts src/lib/monsoon/accounts/schema.db.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** the schema block and `store.ts`.
- [ ] **Step 4: Run again** — expected PASS (or SKIPPED without Docker; report which).
- [ ] **Step 5: Commit** `feat(connector): accounts schema version 10 and grant store`.

### Task 3: OAuth primitives

**Files:**
- Create: `src/lib/monsoon/connector/oauth.ts`
- Test: `src/lib/monsoon/connector/oauth.test.ts`

**Interfaces:**
- `newSecret(): string` (32 bytes, base64url); `hashSecret(s: string): string` (SHA-256 hex).
- `pkceMatches(verifier: string, challenge: string): boolean` — verifier 43–128 chars of `[A-Za-z0-9._~-]`; base64url(SHA-256(verifier)) equals challenge, compared with `timingSafeEqual`.
- `type Pending = { clientId: string; redirectUri: string; state: string | null; challenge: string }`
- `signPending(p: Pending, nowMs?: number): string` / `verifyPending(value: string | undefined, nowMs?: number): Pending | null` — HMAC-SHA256 with `MONSOON_SESSION_SECRET` and the fixed prefix `connect.v1.`, valid `PENDING_SECONDS`. Same construction as `signState` in `src/lib/monsoon/google.ts`.
- `PENDING_COOKIE = "monsoon_connect"`; `setPendingCookie(response: NextResponse, value: string): void` and `clearPendingCookie(response)` — httpOnly, secure, `sameSite: "lax"`, path `/`, maxAge `PENDING_SECONDS`.
- `validZone(tz: unknown): string | null` — a string `Intl.DateTimeFormat` accepts, at most 64 chars.
- `todayIn(zone: string | null, nowMs: number): { today: string; offsetMinutes: number }` — the `YYYY-MM-DD` date and minutes ahead of UTC in that zone; UTC and 0 for null.
- `oauthError(error: string, status?: number): Response` — `{ error }` JSON, `Cache-Control: no-store`.
- `bearer(request: Request): string | null`.

- [ ] **Step 1: Write the failing tests**

```ts
it("matches the RFC 7636 example", () => {
  expect(pkceMatches("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")).toBe(true);
  expect(pkceMatches("short", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")).toBe(false);
});
it("a pending request survives 599 s and not 601 s, and not a changed byte", …);
it("todayIn uses the zone", () => {
  const t = Date.parse("2026-12-27T20:30:00Z");
  expect(todayIn("Asia/Taipei", t)).toEqual({ today: "2026-12-28", offsetMinutes: 480 });
  expect(todayIn("America/New_York", t)).toEqual({ today: "2026-12-27", offsetMinutes: -300 });
  expect(todayIn(null, t)).toEqual({ today: "2026-12-27", offsetMinutes: 0 });
});
it("validZone refuses junk", () => { expect(validZone("Mars/Base")).toBeNull(); expect(validZone("Asia/Taipei")).toBe("Asia/Taipei"); });
it("bearer reads only a Bearer header", …);
```

- [ ] **Step 2: Run** `npm test -- src/lib/monsoon/connector/oauth.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS. **Step 5: Commit** `feat(connector): OAuth primitives`.

### Task 4: Discovery, registration and token routes

**Files:**
- Create: `src/app/.well-known/oauth-protected-resource/route.ts` and `src/app/.well-known/oauth-protected-resource/api/mcp/route.ts` (same handler)
- Create: `src/app/.well-known/oauth-authorization-server/route.ts`
- Create: `src/app/api/monsoon/connector/register/route.ts`
- Create: `src/app/api/monsoon/connector/token/route.ts`
- Test: `src/app/api/monsoon/connector/token/route.db.test.ts`, `src/app/api/monsoon/connector/register/route.db.test.ts`, `src/app/.well-known/well-known.test.ts`

**Behaviour:**
- Every route: `runtime = "nodejs"`, `dynamic = "force-dynamic"`; 404 when `!connectorOn()`.
- Protected resource: `{ resource: RESOURCE(), authorization_servers: [ORIGIN()], bearer_methods_supported: ["header"] }`.
- Authorization server: `issuer: ORIGIN()`, `authorization_endpoint: ORIGIN()/api/monsoon/connector/authorize`, `token_endpoint: …/token`, `registration_endpoint: …/register`, `response_types_supported: ["code"]`, `grant_types_supported: ["authorization_code","refresh_token"]`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`.
- Register (`POST`, JSON): needs `redirect_uris` (1–5 strings, each `redirectAllowed`) else 400 `invalid_redirect_uri`; `client_name` trimmed to 100 chars, default `"Chat app"`; answers 201 `{ client_id, client_name, redirect_uris, token_endpoint_auth_method: "none", grant_types, response_types }`. Per-address limit: at most 20 registrations an hour, counted with the existing `sign_in_attempts` helpers (`hashAddress(networkAddress(request))`, code value `"connector:register"`); 429 beyond.
- Token (`POST`, `application/x-www-form-urlencoded`):
  - `grant_type=authorization_code`: needs `code`, `code_verifier`, `client_id`, `redirect_uri`. Mint tokens, `redeemCode(hashSecret(code), …)`; then require the returned `clientId` and `redirectUri` to equal the request's and `pkceMatches`; any mismatch → revoke the grant and 400 `invalid_grant`.
  - `grant_type=refresh_token`: needs `refresh_token`, `client_id`. `rotate`; `"reused"` or null or a different client → 400 `invalid_grant`.
  - Success: `{ access_token, token_type: "Bearer", expires_in: 3600, refresh_token }`, `Cache-Control: no-store`.
  - Anything else: 400 `unsupported_grant_type` / `invalid_request`.

- [ ] **Step 1: Write the failing tests** (seed a client and grant with `createGrant` from Task 2):
  - `exchanges a code once` → 200 with both tokens; the same request again → 400 `invalid_grant`, and the first access token no longer resolves with `grantForAccess`.
  - `refuses a wrong verifier`, `refuses another client's code`, `refuses a different redirect_uri` → 400 `invalid_grant`.
  - `refresh rotates; the previous refresh token revokes the grant` (Review Focus 1).
  - `register refuses https://evil.example/cb` → 400; `register accepts the first allowed redirect` → 201 and `findClient` returns it.
  - `every address answers 404 when the switch is off`.
  - `the metadata names the configured origin` with `MONSOON_CONNECTOR_ORIGIN=https://example.test`.
- [ ] **Step 2: Run** the three test files — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(connector): discovery, registration and token endpoints`.

### Task 5: Authorize, consent page and sign-in

**Files:**
- Create: `src/app/api/monsoon/connector/authorize/route.ts`
- Create: `src/app/api/monsoon/connector/approve/route.ts`
- Create: `src/app/monsoon/connect/page.tsx` (server component) and `src/components/monsoon/ConnectPanel.tsx` (client component)
- Modify: `src/lib/monsoon/google.ts` (`GoogleState` gains `connect?: true`)
- Modify: `src/app/api/monsoon/google/start/route.ts` (`?connect=1` sets it)
- Modify: `src/app/api/monsoon/google/callback/route.ts` (`TARGETS.connect = "/monsoon/connect"`, used on a successful sign-in when `state.connect`)
- Test: `src/app/api/monsoon/connector/authorize/route.db.test.ts`, `src/app/api/monsoon/connector/approve/route.db.test.ts`, `src/components/monsoon/ConnectPanel.test.tsx`, additions to `src/app/api/monsoon/google/callback/route.test.ts`

**Behaviour:**
- `GET authorize`: params `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, optional `state`, optional `resource`. Unknown client, or a `redirect_uri` not exactly one of the client's registered ones → 400 plain page, **no redirect**. Other faults (`response_type`, missing challenge, method not `S256`, `resource` present and not `RESOURCE()`) → redirect to `redirect_uri` with `error=invalid_request` and `state`. Otherwise answer a 200 HTML page with a meta refresh to `/monsoon/connect` (copy the `page()` helper pattern in the Google callback) and set the pending cookie.
- `/monsoon/connect` (server): no valid pending cookie → the one line "This link has expired. Start again from your chat app." Otherwise renders `ConnectPanel` with `{ appName, appHost, signedIn, pipelines: string[] (labels), allowed: boolean }` where `signedIn` comes from `requireAccount`-style cookie check (use `verifySession` + `loadAccountRows`), and `allowed` from `hasAccess`.
- `ConnectPanel`:
  - not signed in: company code and passcode fields posting to the existing `POST /api/monsoon/session`, then `router.refresh()`; and a link "Sign in with Google" to `/api/monsoon/google/start?connect=1`.
  - signed in, not allowed: "The connector is not switched on for your account yet." No button.
  - signed in and allowed, exactly these words (drafts, flagged to Vincent): heading `Connect {appName} to Monsoon?`; lines `{appName} will be able to read your contacts, notes and to-dos in:` / the pipeline labels joined with ` · ` / `It cannot change anything.` / `What it reads is sent to {appName}.`; small line `{appHost}`; buttons `Connect` and `Cancel`.
  - `Connect` posts JSON `{ decision: "allow", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }` to `approve` and then `window.location.assign(body.redirect)`; `Cancel` posts `{ decision: "deny" }`.
- `POST approve`: needs a valid pending cookie and `requireAccount`; `Origin` header must equal `ORIGIN()` (or the request's own origin under test) else 403. `deny` → `{ redirect: redirectUri + "?error=access_denied&state=…" }`. `allow` → 403 unless `hasAccess`; mint a code, `createGrant({ …, sessionNo: person's current, timeZone: validZone(body.timeZone) })`, `recordCall(connector_connect, app = client name)`, answer `{ redirect: redirectUri + "?code=…&state=…" }`. Both clear the pending cookie. Build the redirect with `URL` so an existing query on `redirect_uri` is kept.

- [ ] **Step 1: Write the failing tests**
  - authorize: `unknown client → 400 and no Location`; `unregistered redirect → 400 and no Location`; `method plain → redirect with error=invalid_request and the state`; `valid → 200, sets monsoon_connect, body points at /monsoon/connect`.
  - approve: `no session → 401`; `no pending cookie → 400`; `allow without connector_access → 403`; `allow → redirect carries code and state, grant exists with the person's session_no and time zone "Asia/Taipei"`; `time zone "Mars/Base" is stored as null`; `deny → error=access_denied`; `a foreign Origin → 403`.
  - Google callback: `state.connect sends a signed-in person to /monsoon/connect`; `without it, to /monsoon as before`.
  - ConnectPanel: `shows the app name, host and pipeline labels`; `shows no Connect button when not allowed`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(connector): sign-in and consent`.

### Task 6: The per-request account check

**Files:**
- Create: `src/lib/monsoon/connector/access.ts`
- Test: `src/lib/monsoon/connector/access.db.test.ts`

**Interfaces:**
- Consumes: `bearer`, `hashSecret`, `todayIn` (Task 3); `grantForAccess`, `hasAccess`, `callsSince`, `touchGrant` (Task 2); `evictAccount`, `loadAccountRows` (`accounts/store.ts`); `buildAccount` (`accounts/account.ts`).
- Produces:
  - `type ConnectorCaller = { account: Account; grant: Grant; today: string; offsetMinutes: number; nowMs: number }`
  - `requireConnector(request: Request): Promise<{ ok: true; caller: ConnectorCaller } | { ok: false; response: Response }>`
  - `unauthorized(): Response` — 401, header `WWW-Authenticate: Bearer resource_metadata="${ORIGIN()}/.well-known/oauth-protected-resource"`.
  - `overLimit(personId: string): Promise<boolean>` — true at `PER_MINUTE` calls in 60 s or `PER_DAY` in 86,400 s.

`requireConnector`: 404 when `!connectorOn()`; no or unknown token → `unauthorized()`; then `evictAccount` + `loadAccountRows` (always fresh); refuse with `unauthorized()` unless customer and person are `active`, `person.sessionNo === grant.sessionNo` and `hasAccess(person.id)`; accounts database failure → 502 as `requireAccount` does. On success `touchGrant` is sent without waiting.

- [ ] **Step 1: Write the failing tests** (Review Focus 4): `a live token gives the account and Taipei's date`; then one test each, calling `requireConnector` twice with a change in between and no cache clear: `session_no bumped → 401`, `person suspended → 401`, `customer suspended → 401`, `connector_access removed → 401`, `grant revoked → 401`, `access token expired → 401`; `switch off → 404`; `the 401 carries the resource_metadata header`; `overLimit is true at 60 calls in the last minute`.
- [ ] **Step 2: Run** `npm test -- src/lib/monsoon/connector/access.db.test.ts` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(connector): per-request account check`.

### Task 7: The tools

**Files:**
- Create: `src/lib/monsoon/connector/tools.ts`
- Modify: `src/lib/monsoon/ask/tools.ts` (`ToolContext` gains `connector?: true`; pass it on)
- Modify: `src/lib/monsoon/ask/queries.ts` (`QueryOptions` gains `hideGmail?: boolean`)
- Test: `src/lib/monsoon/connector/tools.db.test.ts`, `src/lib/monsoon/connector/tools.test.ts`

**Interfaces:**
- Consumes: `ConnectorCaller` (Task 6); `runTool`, `TOOLS`, `TODO_TOOLS`, `ToolDef`, `MAX_RESULT_CHARS` (`ask/tools.ts`); `vocabulary` (`ask/queries.ts`); `todosReady`, `listTodos` (`todos.ts`); `groupsReady`, `readSwitches` (`groups.ts`).
- Produces:
  - `READ_NAMES: ReadonlySet<string>` — the ten names in Global Constraints.
  - `type McpTool = { name: string; description: string; inputSchema: object; annotations: { readOnlyHint: true; openWorldHint: false } }`
  - `listTools(account: Account): McpTool[]` — `list_pipelines` first, then the ten, each built from its `ToolDef` in `TOOLS`/`TODO_TOOLS` plus a `pipeline` string property whose description lists the person's connected pipeline keys and labels. Every description ends with: `Read-only. Ids come from earlier results.`
  - `callTool(caller: ConnectorCaller, name: string, args: unknown, remainingMs: () => number): Promise<{ text: string; isError: boolean; pipelineKey: string | null }>`

**Rules:**
- `list_pipelines`: for each connected pipeline, key, label, and (inside one `withDb`) stage labels and group names from `vocabulary`. A pipeline that fails is listed with `"unavailable"`.
- Any other name not in `READ_NAMES` → `{ text: "Unknown tool.", isError: true }` without touching a database.
- `pipeline`: the only connected one when there is one; otherwise required. Missing or unknown → error text `Say which pipeline: zeroone (Zero One), traxo (Traxo), …` built from the account. Not connected → `That pipeline is not connected.`
- Context passed to `runTool`: `db`, `customerId`, `estate: key`, `defaultRole`, `today`, `nowMs`, `offsetMinutes` from the caller, `remainingMs`, `todos` only when `todosReady(db)`, `switches` only when `groupsReady(db)`, `connector: true`; never `granola`, `gmail` or `show`. A to-do tool on a CRM without the table → `This pipeline has no to-dos.`
- Result text: `JSON.stringify(outcome.result)`; over `MAX_RESULT_CHARS` → error text `Too much to return. Narrow the question.` `isError` when the result has an `error` key. `proposal`, `research`, `view`, `bulk` and `refs` are dropped.
- With `connector: true`:
  - `get_contact` adds `openTodos` (id, title, dueDate, due) for that member when the to-do table exists;
  - `list_todos` adds `recentlyDone` (id, title, doneOn; at most 20) from `listTodos`'s `done`;
  - Gmail-written lines: in `queries.ts`, when `hideGmail` is set, any touch whose summary contains `[gm:` is returned with `summary` replaced by `Email in` or `Email out` (from its `Email in: ` / `Email out: ` prefix; `Email` otherwise), in `getContact`, `getPerson`, `recentActivity` and anywhere else a touch summary is returned (check `actionTouches`, `pipelineRows`, `membersByIds`, `chaseList`, `listPipeline`); `searchNotes` adds `AND position('[gm:' in t.summary) = 0` to its timeline query so such lines neither match nor count. `dispatch` passes `hideGmail: ctx.connector === true` in the options of every query call.

- [ ] **Step 1: Write the failing tests**
  - unit: `listTools names exactly list_pipelines plus the ten`; `no listed name starts with propose_, show_ or search_meeting`; `every tool is marked readOnlyHint`.
  - db (CRM test database via `makeTestDb("connector")`, seeded with one member that has a hand note `Lunch, talked about the March numbers`, a hand-logged email touch `Sent the deck`, and a Gmail-job touch made with `touchSummary({ direction: "in", subject: "Secret subject", line: "Private summary line", threadId: "t1", messageId: "m1", mailbox: "v@example.com" })`):
    - `no Gmail-written text leaves`: call every tool in `READ_NAMES` plus `list_pipelines` with broad arguments; the joined text contains none of `Secret subject`, `Private summary line`, `mail.google.com`, `[gm:`; `get_contact` text contains `Email in`, `Sent the deck` and `March numbers`.
    - `search_notes for "Secret" finds nothing and totals 0`; `search_notes for "deck" finds the hand-logged email`.
    - `propose_note, propose_todo, search_meetings and an invented name answer Unknown tool. and the touches and todos row counts are unchanged`.
    - `two pipelines and no pipeline argument lists both keys` ; `an unknown pipeline lists both keys`; `a pipeline with no stored address says it is not connected` (Review Focus 2).
    - `list_todos on a CRM without the to-do table` (`makeV1TestDb`) → `This pipeline has no to-dos.`
    - `get_contact includes the contact's open to-do`; `list_todos includes a to-do completed today under recentlyDone`.
    - `every statement a tool runs is inside a read-only transaction`: run `get_contact` with a `db` wrapper that records statements; the first is `BEGIN TRANSACTION READ ONLY…` and none starts with `INSERT`, `UPDATE` or `DELETE`.
    - `Ask is unchanged`: `runTool` without `connector` still returns the full Gmail summary for the same contact.
- [ ] **Step 2: Run** `npm test -- src/lib/monsoon/connector/tools` — FAIL. **Step 3: Implement.**
- [ ] **Step 4: Run** those and `npm test -- src/lib/monsoon/ask` — PASS (Ask's own tests untouched and green).
- [ ] **Step 5: Commit** `feat(connector): read-only tools with Gmail-written text hidden`.

### Task 8: The MCP endpoint

**Files:**
- Create: `src/lib/monsoon/connector/rpc.ts` (pure JSON-RPC handling) and `src/app/api/mcp/route.ts`
- Test: `src/lib/monsoon/connector/rpc.test.ts`, `src/app/api/mcp/route.db.test.ts`

**Interfaces:**
- Consumes: `requireConnector`, `overLimit` (Task 6); `listTools`, `callTool` (Task 7); `recordCall` (Task 2); `PROTOCOL_VERSIONS` (Task 1).
- Produces: `handleRpc(body: unknown, deps: { listTools(): McpTool[]; callTool(name: string, args: unknown): Promise<{ text: string; isError: boolean }> }): Promise<{ status: number; json?: unknown }>`

**Behaviour:**
- `route.ts`: `runtime = "nodejs"`, `dynamic = "force-dynamic"`, `maxDuration = 60`. `POST` only; `GET` and `DELETE` → 405 with `Allow: POST`. An `Origin` header, when present, must be `ORIGIN()` or the origin of an `ALLOWED_REDIRECTS` entry, else 403. Then `requireConnector`. Body over 100,000 bytes → 413.
- `handleRpc`: not JSON → `-32700`; an array, or not `{ jsonrpc: "2.0", method: string }` → `-32600`; a message without `id` (a notification) → status 202, no body. Methods:
  - `initialize` → `{ protocolVersion: the client's if in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "monsoon", version: "1.0.0" }, instructions: "Read-only access to the signed-in person's Monsoon CRM. Call list_pipelines first." }`
  - `ping` → `{}`
  - `tools/list` → `{ tools }`
  - `tools/call` with `params.name` (string) and `params.arguments` → `{ content: [{ type: "text", text }], isError }`; bad params → `-32602`
  - anything else → `-32601`
- In the route, `callTool` first checks `overLimit` (→ error result `Too many requests. Try again shortly.`), gives the tool `remainingMs` = 50,000 ms from the request start, catches any throw (→ error result `Monsoon could not answer. Try again.`, logging the tool name and error class only), and records `recordCall({ action: "connector", tool: name, app: grant.clientName, pipelineKey })` for every call, failed or not.

- [ ] **Step 1: Write the failing tests**
  - rpc (Review Focus 5): `"not json"` → `-32700`; `[]` → `-32600`; `{jsonrpc:"2.0",id:1,method:"resources/list"}` → `-32601`; `notifications/initialized` → 202 and no body; `initialize with 2025-06-18 echoes it`; `initialize with 1999-01-01 answers the newest`; `tools/call without a name` → `-32602`; `ping` → `{}`.
  - route: `no token → 401 with WWW-Authenticate`; `GET → 405`; `Origin https://evil.example → 403`; `tools/list returns eleven tools`; `tools/call find_contacts returns text and writes one activity row with tool and app and no arguments`; `tools/call propose_note → isError and no touches row added`; `a tool that throws still answers a JSON-RPC result with isError` (mock `callTool` to throw; Review Focus 3); `the 61st call in a minute is refused with the limit message`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(connector): MCP endpoint`.

### Task 9: Connected apps in Your page

**Files:**
- Create: `src/app/api/monsoon/connector/grants/route.ts` (`GET` list, `DELETE` with JSON `{ id }`)
- Modify: `src/components/monsoon/UserPanel.tsx` (Connections section, after Granola)
- Test: `src/app/api/monsoon/connector/grants/route.db.test.ts`, addition to the existing `UserPanel` test file

**Behaviour:**
- `GET` (needs `requireAccount`): `{ enabled: boolean, address: "quantcloud.com/api/mcp" (ORIGIN() without scheme + path), apps: [{ id, name, connectedOn: "YYYY-MM-DD" }] }`; `enabled` is `connectorOn() && hasAccess`. When not enabled, `apps` is `[]`.
- `DELETE`: `revokeGrant(id, person.id)`; `recordCall(connector_disconnect)`; `{ ok: true }` or 404.
- `UserPanel`: fetch on open; render nothing when not enabled. Otherwise, in the same card and row styles (`rowLook`, `rowState`): a row `Chat apps` with the address and a `Copy` button; one row per app with its name, `connected {d MMM}` and a `Disconnect` button that asks `window.confirm("Disconnect {name}?")`. No other text.

- [ ] **Step 1: Write the failing tests**: `GET is empty and not enabled without connector_access`; `GET lists the person's live grant and not another person's`; `DELETE revokes it and the access token stops resolving`; `DELETE of another person's grant → 404`; UserPanel `shows no Chat apps row when not enabled` and `shows the app and removes it after Disconnect`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(connector): connected apps in Your page`.

### Task 10: Admin commands

**Files:**
- Modify: `scripts/monsoon/admin-commands.ts` (new `case "connector"`, lines in `status`, usage text)
- Test: `scripts/monsoon/admin.db.test.ts`

**Behaviour:** `connector on <code> <owner-key>`, `connector off <code> <owner-key>` (uses `setAccess`), `connector list <code>` (people with access, and each live grant's app name and last-used date). `status` adds per customer `connector: N people, M apps`. Follow the argument checks (`checkCode`, `checkOwner`, `need`) and output style of `case "gmail"`.

- [ ] **Step 1: Write the failing tests**: `connector on then list shows the person`; `connector off revokes a live grant`; `an unknown person exits 1 and changes nothing`.
- [ ] **Step 2: Run** `npm test -- scripts/monsoon/admin.db.test.ts` — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(connector): admin commands`.

### Task 11: Whole-branch check and a local run

- [ ] **Step 1:** `npm test` (whole suite), `npm run lint`, `npx tsc --noEmit`, `npm run build`. All clean. Report the counts, and how many database tests ran versus skipped.
- [ ] **Step 2:** Local run against the Docker test databases only: apply `schema.sql` to the test accounts database, seed one customer, one person and one CRM (reuse the helpers in `src/lib/monsoon/testing/`), set `MONSOON_CONNECTOR=on` and `MONSOON_CONNECTOR_ORIGIN=http://localhost:3000`, `npm run dev`, then walk the whole flow with a script in the scratchpad (register → authorize → sign in → approve → token → `initialize` → `tools/list` → `tools/call list_pipelines` and `chase_list` → refresh → disconnect → 401). Report each step's status code. If the MCP Inspector (`npx @modelcontextprotocol/inspector`) can be run, connect it to `http://localhost:3000/api/mcp` and report what it showed. Stop the dev server afterwards.
- [ ] **Step 3:** Write `docs/monsoon-connector.md`: how to switch it on (the env switch, `monsoon:admin migrate`, `connector on`), how a person adds it in Claude and in ChatGPT, how to switch it off. No secrets.
- [ ] **Step 4:** Commit `docs(connector): how to switch on and add the connector`. Do not merge, push or deploy.

## After the plan (needs Vincent, not the builder)

1. His yes to: merge to `main`, `monsoon:admin migrate` on the live accounts database (before the deploy), set `MONSOON_CONNECTOR=on` in Vercel, deploy.
2. `connector on` for his own person only; he adds it in Claude, then ChatGPT, and tries real questions across his three CRMs.
3. He approves or rewrites the consent-page words.
4. He checks the Alpha Access and Data Use Agreement before any alpha user is switched on.
