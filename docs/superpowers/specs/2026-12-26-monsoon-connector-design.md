# Monsoon connector for ChatGPT and Claude: design

Date: 2026-12-26
Status: design approved in conversation by Vincent on 2026-12-26; this document awaits his approval before a build plan is written.

## Intent

An alpha user such as Brett adds Monsoon to their own ChatGPT or Claude, signs in to Monsoon once, and then asks questions about their own pipeline in that chat app: "who should I chase this week?", "what did I last discuss with Sarah?". Monsoon becomes reachable from the tools people already have open, without Monsoon paying for the model that does the thinking.

## Goals

- A remote MCP server (a "connector") at `https://quantcloud.com/api/mcp` that both Claude and ChatGPT can add as a custom connector.
- The person signs in with their existing Monsoon sign-in (company code and passcode, or Google). No new account, no secret link.
- Read-only: the same lookups Ask already runs, over the person's own CRMs only.
- The person can see which chat apps are connected and disconnect any of them from inside Monsoon.
- Off by default. Vincent's account first, then alpha users one by one.

## Non-goals (version 1)

- Any change to data from chat: no notes, stage moves, contact edits or to-dos. These come second, each change shown for approval before it is saved.
- Gmail and Granola lookups. Email and meeting content stay out of the connector.
- Research, voice, capture, import, Help me do it.
- A listing in Claude's or ChatGPT's public connector directories. People add it by address.
- Any use of Monsoon's or the customer's Claude key. The chat app's own model does the reasoning; Monsoon only answers lookups.

## Anti-goals

- One person's connector ever returning another customer's data, or another person's private view within the same customer beyond what the Monsoon app itself shows them.
- A connector that keeps working after the person is suspended, offboarded or has had their passcode reset.
- A connector that can write, even by accident (for example by exposing one of Ask's `propose_*` tools).
- Anything that sends email. Monsoon never sends email.

## Decisions Vincent made

- Audience: alpha users like Brett, from ChatGPT or Claude.
- Read-only first; writes later with approval shown before saving.
- His own account first, then alpha users.
- Note text and timelines may leave Monsoon through the connector (they are needed for "what did I last discuss with Sarah?"). Gmail stays out.
- Endpoint inside the existing app; Monsoon is the login provider for the connector; a "connected apps" control in Monsoon; a log of connector calls; tested in Claude first, then ChatGPT.

## Constraints

- The app is Next.js 15 on Vercel (region `hnd1`, Node runtime, 60 s route limit). There is no middleware and no rewrite that touches `/api/mcp` or `/.well-known/*`.
- The accounts system is live: customers, people and pipelines are rows in the accounts database (`MONSOON_ACCOUNTS_DATABASE_URL`, `src/lib/monsoon/accounts/schema.sql`, currently at version 9). Each pipeline is one CRM, in its own database or a shared schema.
- The Monsoon session cookie is `SameSite=Strict`, so it is not sent when the chat app first sends the browser to Monsoon. The sign-in step must allow for that (see Sign-in).
- A person's access ends when `people.session_no` is bumped (passcode reset, suspend, offboarding) or the person or customer is not `active`. The connector must honour the same checks.
- Ask's read queries each run inside a read-only transaction with a statement timeout (`ask/queries.ts` `readOnly`). Never set session-level read-only on a pooled connection.
- Chat-app requirements were read on 2026-12-26 from Claude's connector documentation and from third-party articles about ChatGPT. They change. The first build step is to re-read the official Claude and OpenAI pages and adjust (transport, sign-in rules, redirect addresses, which plans allow custom connectors).

## Approaches considered

1. **Endpoint inside the Monsoon app, Monsoon as its own login provider (chosen).** The route lives beside the Ask route, reuses the accounts code and Ask's read queries, and deploys with the app. One codebase, one place where "who is this and what may they see" is decided. Cost: Monsoon has to implement the small OAuth server that connectors require.
2. **A separate hosted service** (for example the existing Python `quantcloud` MCP server put online). Keeps the web app untouched, but duplicates account lookup, pipeline decryption and the read queries in a second language, and adds a second thing to host and secure.
3. **An outside login provider (Auth0, WorkOS, Clerk) in front of the endpoint.** Saves writing the OAuth endpoints, but Monsoon's identities are its own (passcodes, Google `sub`), so a mapping layer and a new vendor holding customer identities would be needed.
4. **A secret link per user, no sign-in.** Simplest, but a leaked link exposes a whole CRM and cannot be tied to a named app. Ruled out.

Vincent approved approach 1.

## How it works

### Addresses

| Address | Purpose |
|---|---|
| `POST /api/mcp` | The MCP endpoint (Streamable HTTP). Stateless: each request carries a bearer token and gets a JSON answer. `GET` answers 405 (no server-pushed stream in version 1). |
| `GET /.well-known/oauth-protected-resource` (and the `/api/mcp` suffixed form) | Tells the chat app which login server protects the endpoint. |
| `GET /.well-known/oauth-authorization-server` | Describes Monsoon's login endpoints. |
| `POST /api/monsoon/connector/register` | Dynamic client registration: the chat app registers itself and gets a client id. |
| `GET /api/monsoon/connector/authorize` | Start of sign-in and consent. |
| `POST /api/monsoon/connector/token` | Exchanges a code for tokens, and refreshes them. |
| `/monsoon/connect` | The consent page the person sees. |

An unauthenticated call to `/api/mcp` answers 401 with a `WWW-Authenticate` header that points to the protected-resource document, which is how both chat apps discover the sign-in.

### Sign-in and consent

1. The chat app registers (once per app installation) and sends the person's browser to `authorize` with a PKCE challenge (S256 required), its redirect address, a `state` and the resource address.
2. `authorize` checks the client id and that the redirect address exactly matches one registered, stores the request under a short-lived signed token, and answers with a 200 HTML page that immediately moves the browser to `/monsoon/connect?req=…`. That second hop is same-site, so the strict session cookie is sent.
3. `/monsoon/connect` requires a Monsoon session. If the person is not signed in, it shows the normal Monsoon sign-in and returns to the same page afterwards.
4. Consent page, in the Monsoon look (night blue, marigold button, little text). Sketch:

```
        Monsoon

   Connect Claude to Monsoon?

   Claude will be able to read your contacts,
   notes and to-dos in:
     Zero One · Traxo · Qforce
   It cannot change anything.
   What it reads is sent to Claude.

   [ Connect ]        Cancel
```

   The app name is taken from the registration and shown with the host of its redirect address, so a look-alike cannot pass as Claude. The on-screen words here are the builder's draft; Vincent has not written them.
5. On Connect, Monsoon creates a grant for this person and this app, issues a single-use code (valid 60 seconds) and sends the browser back to the chat app. Cancel returns `access_denied`.
6. The chat app exchanges the code (with its PKCE verifier) for an access token (1 hour) and a refresh token (rotated on every use; reuse of an old refresh token revokes the grant).

Redirect addresses accepted at registration are limited to a short allowlist: Claude's and ChatGPT's published callback addresses, plus `http://localhost` and `http://127.0.0.1` on any port for desktop tools and the MCP Inspector. The exact addresses are confirmed from the official pages in the first build step. An unknown address is refused, which closes the main phishing route.

### Stored data (accounts database, schema version 10)

- `connector_clients`: client id, name, redirect addresses, created.
- `connector_grants`: id, customer id, person id, client id, the person's `session_no` when granted, SHA-256 of the current access token and its expiry, SHA-256 of the current refresh token, created, last used, revoked at.
- `connector_codes`: SHA-256 of the code, grant id, PKCE challenge, redirect address, expiry, used at.
- `people.connector_enabled boolean not null default false`: the per-person switch.

Tokens are random 32-byte values, shown once and stored only as hashes.

### Every MCP request

1. Read the bearer token, hash it, find a grant that is not revoked or expired.
2. Load the account with `loadAccountRows(customerId, personId)` and `buildAccount(rows)`. Refuse (401) unless the customer and person are active, `session_no` still equals the value stored on the grant, and `connector_enabled` is true. A global switch, env `MONSOON_CONNECTOR=on`, must also be set or the endpoint answers 404.
3. Handle the MCP method: `initialize`, `ping`, `tools/list`, `tools/call`, and the `notifications/initialized` notice. Nothing else is offered (no resources, prompts or sampling).
4. Record the call and update the grant's last-used time.

### Tools

All are read-only and marked so (`readOnlyHint: true`). They are thin wrappers over what Ask already has; descriptions are rewritten for an outside model that has not seen Ask's system prompt.

| Tool | What it answers | Source |
|---|---|---|
| `list_pipelines` | Which CRMs this person has, with their stage names and group names | `Account.pipelines`, `vocabulary` |
| `find_contacts` | Find people or companies by name | `findContacts` |
| `get_contact` | One contact's full record: details, stage, notes, timeline, open to-dos | `getContact` |
| `get_person` | One person across companies | `getPerson` |
| `list_pipeline` | Contacts filtered by stage, role, owner, due, priority, quiet days, group | `listPipeline` |
| `pipeline_summary` | Counts by stage | `pipelineSummary` |
| `chase_list` | Who to chase now | `chaseList` |
| `search_notes` | Notes containing some text | `searchNotes` |
| `recent_activity` | What changed in the last N days | `recentActivity` |
| `list_todos` | Open and recently done to-dos, optionally by due date or contact | `listTodos` |
| `list_added_todos` | To-dos added in a date range | `listAddedTodos` |

Every tool except `list_pipelines` takes a `pipeline` key. If the person has one CRM it may be left out; if they have several and it is missing, the tool answers with the list of keys so the model can ask or choose. To-do tools answer "this CRM has no to-dos" where the to-do table is absent.

The connector calls these through a fixed allowlist of names. Ask's `propose_*`, Granola, Gmail, show and bulk tools are neither listed nor callable; a test asserts this. What the person may see follows the same viewer rules as the app (`Account.viewer`, default role, contact group switches).

**Email lines on timelines (Vincent's decision, 2026-12-27).** Leaving out the Gmail tools does not keep all email content out. The hourly Gmail job writes each matched email onto the contact's timeline as a line holding the subject, a one-line summary of the body and a Gmail link (`src/lib/monsoon/gmail/log.ts`), and `get_contact`, `search_notes` and `recent_activity` return timeline lines. For lines written by the Gmail job, the connector sends only that an email happened, its date and its direction if known: no subject, no summary, no link. `search_notes` does not match on the hidden text of those lines, and its totals do not count such matches. Emails and meetings the person logged by hand go out in full. A test asserts that no subject, summary or Gmail link from a job-written line appears in any connector result.

Results are plain text in the shape Ask's tools already return, capped at the existing 24,000 characters, with contact ids included so follow-up calls can use them.

### Control in Monsoon

In "Your page" (`UserPanel.tsx`), section Connections, beside Google and Granola, shown only when `connector_enabled` is true:

```
  Chat apps
  Address   quantcloud.com/api/mcp        Copy
  Claude    connected 26 Dec              Disconnect
```

Disconnect revokes the grant at once. No other text.

Admin commands (`npm run monsoon:admin`): `connector on <person>`, `connector off <person>` (off also revokes that person's grants), and connector lines in `status`.

### Log

One row in the existing `activity` table per tool call: action `connector`, the tool name, the pipeline key and the app name. No questions, arguments or results are stored. Sign-in to a new app records `connector_connect`; disconnect records `connector_disconnect`.

### Limits

Per grant: 60 tool calls a minute and 2,000 a day, answered with a clear "try again shortly" error beyond that. Registration and token endpoints are rate-limited per IP with the existing sign-in attempt approach.

## Rollout

1. Re-read the official Claude and OpenAI connector pages; fix the redirect allowlist and any transport or sign-in detail that has changed. Recheck the terms point noted on 2026-12-11.
2. Build behind `MONSOON_CONNECTOR`, with `connector_enabled` false for everyone.
3. Test locally with the MCP Inspector, then on a preview deployment.
4. Deploy to quantcloud.com only after Vincent's explicit yes. Turn it on for Vincent only. He adds it in Claude and tries real questions across his three CRMs.
5. Add it in ChatGPT; confirm which ChatGPT plans can add a custom connector.
6. Before turning it on for any alpha user: Vincent checks whether the Alpha Access and Data Use Agreement covers data going to the user's own chat provider, and decides whether a line needs adding. Then enable per person, starting with Brett, with a short how-to.

## Testing

- Unit and database tests beside the code (Vitest, the existing accounts and CRM test databases).
- Sign-in flow: registration refuses unknown redirect addresses; a code works once, only with the right PKCE verifier and redirect; refresh rotates; reuse of an old refresh token revokes.
- Access: a token for person A never reads customer B's CRM; a bumped `session_no`, a suspended person, `connector_enabled` false or the global switch off each give 401 or 404.
- Tools: only the allowlisted names are listed and callable; each tool runs inside a read-only transaction; the multi-CRM `pipeline` rule behaves as described.
- A manual run in Claude and in ChatGPT with Vincent's account before anyone else is enabled.

## Points settled after the builder check (the author's calls, not Vincent's, unless marked)

- **Today's date.** Due, overdue, quiet and chase answers depend on the person's local date, and an MCP request carries none. The consent page saves the browser's time zone on the grant (`connector_grants.time_zone`), and each request works out "today" from it. If it is missing, the server's UTC date is used.
- **Database change and testing.** Version 10 only adds tables and one column with a default, so it is safe to apply before the code. Applying it to the live accounts database is a production change and waits for Vincent's yes, given together with the deploy; it is applied before the deploy, because account loading reads the new column. Testing before that is local (test databases and the MCP Inspector). A preview deployment is used only if it has its own accounts database; the builder checks this and never points a preview at live data.
- **Google sign-in return.** The Google callback only returns to fixed addresses and always lands on `/monsoon`. Add a signed, restricted return target so a sign-in started from `/monsoon/connect` comes back to it. No open redirect: the only extra target allowed is `/monsoon/connect` with a valid pending request.
- **Sign-in screen.** The sign-in form is inline in `MonsoonApp.tsx`; extract it into a component that both the app and `/monsoon/connect` use.
- **Activity log columns.** The `activity` table has no place for a tool or app name. Add two nullable columns and add the three new actions to every action check in `schema.sql`.
- **To-dos in answers.** `get_contact` adds that contact's open to-dos with a `listTodos` call, and `list_todos` returns open and recently done items (the query already returns both).
- **Refresh-token reuse.** Keep the hashes of earlier refresh tokens for a grant (or a token family id) so reuse of an old one is detected and revokes the grant.
- **Immediate cut-off.** The connector reads the account rows fresh on each request instead of using the 60-second cache, so suspension and passcode reset take effect at once.
- **Email lines on timelines.** Decided by Vincent: date only for lines the Gmail job wrote. See the note under Tools.

## Left to the builder

- Whether to use the official MCP TypeScript package for the endpoint or handle the five JSON-RPC methods directly (the surface is small; either is acceptable if stateless and tested).
- Exact table and column names, token formats, and how the pending authorize request is carried between the two hops.
- Tool descriptions and input schemas, within the table above.
- The rate-limit mechanism.
- The consent page and Connections line layout, within the brand and the "clean, less text" rule.

## Deviations agreed in the build plan

- The per-person switch is a table `connector_access(person_id)`, not a column on `people`. Reason: `PERSON_COLUMNS` is read on every sign-in, so a new column would break the live app if code and schema were deployed in the wrong order.
- The pending sign-in request is carried in a signed cookie `monsoon_connect`, not a `req` query value, so `/monsoon/connect` has no query and nothing to forge.
- `/monsoon/connect` has its own small sign-in form (company code and passcode, plus a Google link); the form in `MonsoonApp.tsx` is not extracted.
- The grant row is created at consent with no tokens; tokens are filled at the code exchange.
- The token endpoint is not rate-limited per address. Tokens are 256-bit secrets, so the only exposure is load.
- The reason given for running `migrate` before the deploy ("account loading reads the new column") no longer applies: access lives in the `connector_access` table, so the app with the switch off never touches the new tables. `migrate` still goes first, for the admin commands.

## Requirements checked (2026-12-27)

Read from official pages only. Nothing was tried against a live chat app.

### Confirmed

- Claude on the web, Desktop, mobile and Cowork uses the callback `https://claude.ai/api/mcp/auth_callback`. Claude Code uses `http://localhost` or `http://127.0.0.1` on any port. (https://claude.com/docs/connectors/building/authentication.md)
- ChatGPT uses `https://chatgpt.com/connector_platform_oauth_redirect` **only if** the login server meets its issuer-identification rule: metadata has `authorization_response_iss_parameter_supported: true`, `issuer` matches the `authorization_servers` entry, and every successful and error authorization response returns `iss` equal to it. Otherwise it uses `https://chatgpt.com/connector/oauth/{callback_id}`, which differs per connection and is not on our list. So the build must return `iss`. (https://developers.openai.com/plugins/build/auth.md)
- Dynamic client registration is still accepted by both. Both also support Client ID Metadata Documents. Claude picks them only when the metadata advertises them; ChatGPT prefers them when available, though the person adding the server can choose registration. (both pages above)
- PKCE `S256` is required by both, and the metadata must list it. (both pages above)
- ChatGPT sends a `resource` parameter on the authorization and token requests. (https://developers.openai.com/plugins/build/auth.md)
- Claude follows the 2025-03-26, 2025-06-18 and 2025-11-25 authorization specifications. (https://claude.com/docs/connectors/building.md)
- The current MCP protocol version is 2026-07-28, which drops the `initialize` handshake. A client that speaks both falls back to `initialize` after a `400` whose body is not one of the new protocol errors. (https://modelcontextprotocol.io/specification/versioning, https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
- In 2025-11-25, a `GET` may be answered 405, an invalid `Origin` must get 403, an unsupported `MCP-Protocol-Version` header must get 400, and a missing one is taken as 2025-03-26. (https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- Claude: custom connectors on Free (one only), Pro, Max, Ultra, Team and Enterprise; on Team and Enterprise an Owner adds them (Enterprise also allows a custom role). (https://support.claude.com/en/articles/11175166-custom-connectors)
- ChatGPT: the help article names only Business and Enterprise/Edu, on the web, with admins or owners in control. (https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt)
- Terms: OpenAI's App Developer Terms also cover unpublished custom connectors. They require a privacy notice shown before personal data is processed, the person's authorisation, no more personal data than needed, reasonable security, and reporting of breaches; they ban payment card data and HIPAA health data, and give OpenAI a licence to use what the connector returns. (https://openai.com/policies/developer-apps-terms/)
- Terms: Anthropic's Software Directory Policy is written for directory listings; the page does not say it covers custom connectors. No rule found that forbids a read-only connector of this kind. (https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy)

### Not confirmed

- `https://claude.com/api/mcp/auth_callback`: not found on any official page read. Left off the allowed list.
- Whether ChatGPT Plus or Pro can add a custom MCP server: the help article does not mention them, and neither does https://developers.openai.com/plugins/deploy/connect-chatgpt.
- That ChatGPT speaks the 2025 protocol versions: its pages cite the 2025-11-25 and 2026-07-28 authorization specifications but state no supported protocol versions.
