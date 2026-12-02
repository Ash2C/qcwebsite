# Monsoon Contact Groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every CRM member one fixed group (relationship, intel, audience), a per-estate Groups screen with per-process switches, SQL-level exclusion in the Contacts list, nudges, Ask pipeline answers and the Gmail log, and move-up flags.

**Architecture:**
- **Schema:** CRM schema v3 adds `members.contact_group`, `members.group_checked_at` and a `group_settings` table. It backfills from the existing intel and audience tags.
- **Logic:** one new module, `src/lib/monsoon/groups.ts`, owns readiness, the switches, counts, group changes and move-up flags. Every process asks it which groups are on and filters in SQL.
- **v2 safety:** a v2 CRM keeps working. With no column, everyone counts as relationship.

**Tech Stack:** Next.js (app router), TypeScript, `pg`, vitest (`*.db.test.ts` against `MONSOON_TEST_DB`), React. The core is Python 3.13 (`quantcloud.crm migrate`, pytest).

**Spec:** `docs/superpowers/specs/2026-12-02-monsoon-contact-groups-design.md`

## Global Constraints

- **Groups:** exactly `relationship`, `intel`, `audience`. The default is `relationship`. The column is `contact_group` (never `group`).
- **Processes:** `contacts`, `nudges`, `ask`, `email_log`. Defaults: relationship on for all four; intel and audience on only for `email_log`.
- **Always all groups:** contact search, Ask `find_contacts` and `search_notes`, the contact page, recent activity, capture and import duplicate checks, and to-dos.
- **Schema v3 SQL:** safe to run twice and names no schema. The canonical file is `core/quantcloud/crm/schema/0003_groups.sql`, copied byte-identical to `QCwebsite/src/lib/monsoon/testing/0003_groups.sql`.
- **Backfill:** tag `intel` becomes `intel` and tag `audience` becomes `audience`; if a member has both, `intel` wins. Tag rows stay.
- **Group change touch:** `INSERT ... kind 'system'`, summary `Group: <from> → <to>`, `by_whom` = the owner. This is the same shape as `setPriority` (`src/lib/monsoon/ask/actions.ts:322`).
- **v2 CRMs:** every query that names `contact_group` or `group_settings` runs only when `groupsReady(db)` is true. Otherwise behave as today, with everyone counted as relationship.
- **Move-up rule:** the member is intel or audience, and after `group_checked_at` (or ever) has any of:
  - a Gmail touch whose summary starts `Email in: ` and another starting `Email out: `, both carrying `[gm:`, within 30 days of each other;
  - any `meeting` touch;
  - any `email` or `call` touch without `[gm:`.
- **Ask disclosure:** when a pipeline answer left groups out, the tool result carries `leftOut: [{ group, count }]`, and the system prompt tells Ask to mention it.
- **Import:** the file's group applies only to members the import creates.
- **Database access:** never use session-level `SET` against a pooler URL. Use `BEGIN READ ONLY` for checks.
- **Email:** Monsoon never sends email. Nothing here adds Gmail calls.
- **Phone:** phone UI changes are small and reversible.

## Review Focus

1. **A v2 CRM** (customer databases are upgraded later): the Contacts list, nudges, Ask, the Gmail log, import and the profile all still work, and the Groups screen says the CRM needs an upgrade. Tests: Tasks 2, 5, 6 and 7 each run one case on a v2 database (`makeV2TestDb`).
2. **A search for an intel contact whose name matches more than 30 people:** the group filter is applied in SQL before the cap, so a group-filtered search still finds them. Test: Task 5.
3. **A person whose membership is their company's** (`memberOf: "company"`): their group is the company member's group. Test: Task 5.
4. **A stale proposal** (the group changed between proposing and confirming): the result is "changed", with nothing written. Test: Task 3.
5. **Re-importing a file that names an existing relationship with group audience:** the group is unchanged. Test: Task 7.

---

### Task 1: CRM schema version 3

**Files:**
- Create: `core/quantcloud/crm/schema/0003_groups.sql`
- Create: `QCwebsite/src/lib/monsoon/testing/0003_groups.sql` (a byte copy)
- Modify: `QCwebsite/src/lib/monsoon/accounts/setup-script.ts` (grants)
- Modify: `QCwebsite/src/lib/monsoon/testing/db.ts` (add `makeV2TestDb`)
- Regenerate: `QCwebsite/src/lib/monsoon/accounts/crm-schema.generated.ts` (via `node scripts/monsoon/gen_setup_schema.mjs`)
- Tests: `core/tests/crm/test_migrate.py`, `core/tests/crm/test_db_members.py:123`, `QCwebsite/src/lib/monsoon/accounts/setup-script.db.test.ts:47`, `setup-check.db.test.ts:70`, and a new `QCwebsite/src/lib/monsoon/groups-schema.db.test.ts`

**Interfaces:**
- Produces, as SQL:
  - `members.contact_group TEXT NOT NULL DEFAULT 'relationship' CHECK (contact_group IN ('relationship','intel','audience'))`
  - `members.group_checked_at TIMESTAMPTZ NULL`
  - `idx_members_contact_group ON members (contact_group)`
  - `group_settings (contact_group TEXT NOT NULL CHECK (...three...), process TEXT NOT NULL CHECK (process IN ('contacts','nudges','ask','email_log')), enabled BOOLEAN NOT NULL, PRIMARY KEY (contact_group, process))`, with RLS enabled like the other tables, the 12 default rows inserted `ON CONFLICT DO NOTHING`, and `schema_migrations` version 3.
- Produces, in TypeScript: `export const GROUP_SETTINGS_TABLE = "group_settings"` and `export function groupGrantStatements(roleName: string, schema: string): string` in `setup-script.ts`. These mirror `todoGrantStatements` and grant SELECT, INSERT and UPDATE on `group_settings` with policies. `MONSOON_TABLES_V3 = [...MONSOON_TABLES_V2, GROUP_SETTINGS_TABLE]` becomes `ALL_TABLES`.
- Produces: `makeV2TestDb(name: string): TestDb` in `testing/db.ts`, which applies only `0001` and `0002`.

- [ ] **Step 1: Write the failing tests.**
  - In `groups-schema.db.test.ts`:
    - `"backfills intel and audience from tags, intel winning"`: seed members tagged intel, audience, both and none, apply 0003, and expect `intel`, `audience`, `intel`, `relationship`.
    - `"runs twice"`: applying 0003 again changes nothing and raises no error.
    - `"seeds default switches"`: 12 rows, with `enabled` true only for relationship×all and intel/audience×email_log.
    - `"rejects an unknown group"`: `UPDATE members SET contact_group='vip'` throws 23514.
  - Bump the version pins to 3 in the four pinned tests.
  - Add a core pytest in `test_migrate.py` asserting `latest_version() == 3` and that 0003 is byte-identical to `QCwebsite/src/lib/monsoon/testing/0003_groups.sql` when that path exists (skip otherwise).
- [ ] **Step 2: Run the tests and confirm they fail.**
  - Run: `cd QCwebsite && MONSOON_TEST_DB=postgresql://postgres:test@127.0.0.1:54433/postgres npx vitest run src/lib/monsoon/groups-schema.db.test.ts src/lib/monsoon/accounts/setup-script.db.test.ts src/lib/monsoon/accounts/setup-check.db.test.ts`
  - Expected: FAIL (no 0003 file; version 2).
- [ ] **Step 3: Write `0003_groups.sql`, copy it, add the grants and `makeV2TestDb`, and run the generator.**
- [ ] **Step 4: Run the Step 2 command, then `cd core && py -3.13 -m pytest tests/crm -q`.** Expected: PASS.
- [ ] **Step 5: Commit both repos.**
  - QCwebsite: `feat(monsoon): CRM schema v3 contact groups`.
  - core: `feat(crm): schema v3 contact groups`.

### Task 2: The groups module

**Files:**
- Create: `QCwebsite/src/lib/monsoon/groups.ts`
- Test: `QCwebsite/src/lib/monsoon/groups.db.test.ts`

**Interfaces:**
- Consumes: Task 1 schema; `transaction` and `readOnly` (`src/lib/monsoon/ask/queries.ts:128`, and the `transaction` helper used by `setPriority`).
- Produces:
  ```ts
  export const GROUPS = ["relationship", "intel", "audience"] as const;
  export type ContactGroup = (typeof GROUPS)[number];
  export const PROCESSES = ["contacts", "nudges", "ask", "email_log"] as const;
  export type GroupProcess = (typeof PROCESSES)[number];
  export type GroupSwitches = Record<ContactGroup, Record<GroupProcess, boolean>>;
  export const DEFAULT_SWITCHES: GroupSwitches;
  export function groupsReady(db: ClientBase): Promise<boolean>;            // schema_migrations max >= 3; 42P01 → false
  export function readSwitches(db: ClientBase): Promise<GroupSwitches>;     // defaults for missing rows; DEFAULT_SWITCHES on v2
  export function groupsOn(s: GroupSwitches, p: GroupProcess): ContactGroup[];
  export function setSwitch(db: ClientBase, g: ContactGroup, p: GroupProcess, enabled: boolean): Promise<void>; // upsert
  export function groupCounts(db: ClientBase): Promise<Record<ContactGroup, number>>; // v2: all members under relationship
  export type GroupResult = { status: "set" | "already" | "changed" | "missing"; group: ContactGroup | null };
  export function setGroup(db: ClientBase, memberId: string, from: ContactGroup, to: ContactGroup, owner: string): Promise<GroupResult>;
  export type MoveUp = { memberId: string; name: string; company: string | null; group: Exclude<ContactGroup, "relationship">;
                         reason: "two_way_email" | "meeting" | "logged"; emails: number; lastAt: string };
  export function listMoveUps(db: ClientBase, limit?: number): Promise<{ rows: MoveUp[]; total: number }>; // default 20; newest lastAt first
  export function moveUpFor(db: ClientBase, memberId: string): Promise<MoveUp | null>;
  export function dismissMoveUp(db: ClientBase, memberId: string): Promise<{ status: "ok" | "missing" }>; // stamps group_checked_at = now()
  ```
- `setGroup` locks the row the way `setPriority` does, writes the `Group: a → b` touch, and also stamps `group_checked_at = now()`.

- [ ] **Step 1: Write the failing tests** in `groups.db.test.ts`:
  - `"readSwitches returns defaults on an empty table"`.
  - `"setSwitch persists and groupsOn reflects it"`.
  - `"groupCounts counts per group"`.
  - `"setGroup writes the touch and stamps group_checked_at"`: summary exactly `Group: intel → relationship`.
  - `"setGroup reports changed when from is stale"`: no touch is written.
  - `"flags two-way gmail email within 30 days"` (and `"not when 31 days apart"`, `"not when only inbound"`).
  - `"flags any meeting touch"`, `"flags a hand-logged email"`.
  - `"ignores touches before group_checked_at"`.
  - `"never flags relationships"`.
  - `"v2 CRM: groupsReady false, readSwitches defaults, groupCounts all relationship"` (uses `makeV2TestDb`).
- [ ] **Step 2: Run them and confirm they fail.**
  - Run: `MONSOON_TEST_DB=... npx vitest run src/lib/monsoon/groups.db.test.ts`
  - Expected: FAIL (module missing).
- [ ] **Step 3: Implement `groups.ts`.** The move-up rule is one SQL query over touches joined to intel and audience members, filtered by `group_checked_at`, per Global Constraints.
- [ ] **Step 4: Run the Step 2 command.** Expected: PASS.
- [ ] **Step 5: Commit:** `feat(monsoon): groups module (switches, counts, setGroup, move-up flags)`.

### Task 3: `set_group` change through propose and act

**Files:**
- Modify:
  - `src/lib/monsoon/ask/proposal.ts` (new kind, field list, validation);
  - `src/lib/monsoon/ask/actions.ts` (propose builder, `proposeGroup`);
  - `src/app/api/monsoon/propose/route.ts` (accept `kind: "set_group"`, `group`);
  - `src/app/api/monsoon/act/route.ts` (apply via `setGroup`; activity kind `act_details`);
  - `src/lib/monsoon/ask/tools.ts:413` (card wording).
- Test: `src/lib/monsoon/ask/proposal.test.ts`, `src/lib/monsoon/ask/actions.db.test.ts`

**Interfaces:**
- Consumes: `setGroup`, `ContactGroup` and `GROUPS` (Task 2).
- Produces: the proposal kind `{ kind: "set_group"; ...COMMON; fromGroup: ContactGroup; toGroup: ContactGroup }`.
  - The card text is exactly `Move <who><via> from <fromGroup> to <toGroup>`.
  - The act messages are `<who> is now in <group>.`, `already: <who> is already in <group>; nothing changed.` and `changed: <who> is now in <group>; nothing changed.`
  - On a v2 CRM the propose route answers 409 `{ error: "This CRM needs an upgrade before groups can be changed" }`.

- [ ] **Step 1: Write the failing tests:**
  - `"set_group proposal validates groups and rejects from === to"`.
  - `"act applies set_group and writes the touch"`.
  - `"act reports changed when the group moved since proposing"`.
  - `"propose set_group on a v2 CRM is refused"`.
- [ ] **Step 2: Run them and confirm they fail.**
  - Run: `MONSOON_TEST_DB=... npx vitest run src/lib/monsoon/ask/proposal.test.ts src/lib/monsoon/ask/actions.db.test.ts`
- [ ] **Step 3: Implement**, mirroring `set_priority` at every site above.
- [ ] **Step 4: Run the Step 2 command.** Expected: PASS.
- [ ] **Step 5: Commit:** `feat(monsoon): set_group change card`.

### Task 4: Groups API

**Files:**
- Create: `src/app/api/monsoon/groups/route.ts`
- Modify: `src/components/monsoon/api.ts` (client functions)
- Test: `src/app/api/monsoon/groups/route.db.test.ts` (follow the pattern of the nearest existing route test)

**Interfaces:**
- Consumes: Task 2.
- Produces:
  - `GET /api/monsoon/groups?estate=<key>` returns `{ ready: boolean, counts, switches, moveUps: MoveUp[], moveUpTotal }`. When `ready: false`, counts are from `groupCounts`, switches are `DEFAULT_SWITCHES` and moveUps is `[]`.
  - `POST /api/monsoon/groups?estate=<key>` takes a body of one of:
    - `{ action: "switch", group, process, enabled }` → `{ ok: true }`;
    - `{ action: "dismiss", memberId }` → `{ status }`.
    - It answers 409 on a v2 CRM and 400 on a bad group or process.
  - Auth and estate resolution are exactly as in `contacts/route.ts` (`requireAccount`, `account.pipeline`, `account.withDb`).
  - Client: `fetchGroups(estate: string)`, `setGroupSwitch(estate, group, process, enabled)` and `dismissMoveUp(estate, memberId)` in `api.ts`.

- [ ] **Step 1: Write the failing tests:**
  - `"GET returns counts, switches and move-ups"`.
  - `"POST switch persists"`.
  - `"POST rejects an unknown process"`.
  - `"GET on a v2 CRM says ready false"`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit:** `feat(monsoon): groups API`.

### Task 5: Contacts list, search and nudges honour groups

**Files:**
- Modify:
  - `src/lib/monsoon/contacts.ts` (`searchContacts`, `recentContacts`, `getProfile`);
  - `src/lib/monsoon/sift.ts` (`listMembers`, `listImported`, `withWork`);
  - `src/app/api/monsoon/contacts/route.ts`;
  - `src/lib/monsoon/nudges.ts` (`listNudges`).
- Test: `src/lib/monsoon/contacts.db.test.ts`, `src/lib/monsoon/sift-many.db.test.ts`, `src/lib/monsoon/nudges.db.test.ts`

**Interfaces:**
- Consumes: `groupsReady`, `readSwitches`, `groupsOn` and `ContactGroup` (Task 2).
- Produces:
  - `MemberRef` gains `group?: ContactGroup`. It is present when ready and is the group of the membership shown, own or company.
  - `searchContacts(db, q, opts?: QueryOptions & { groups?: ContactGroup[] })`: the groups filter goes into the SQL `WHERE`, before `LIMIT`.
  - `recentContacts`, `listMembers` and `listImported` take the same optional `groups`.
  - `listNudges(db, viewer, today, opts?: QueryOptions & { limit?: number; groups?: ContactGroup[] })`.
  - `Profile` gains `group: ContactGroup | null` and `moveUp: MoveUp | null`.
  - Contacts route parameter `group`:
    - `default` or missing → `groupsOn(switches, "contacts")`; if that is empty, all groups, and the body adds `allShown: true`;
    - `all` → no filter;
    - a group name → that group;
    - search (`q`) ignores the group filter unless `group` names a group or `all` was sent explicitly.
  - The body gains `groupFilter: ContactGroup[] | null`.
  - Nudge callers (`todos/route.ts:91`, `ask/tools.ts:651`) pass `groupsOn(switches, "nudges")`.

- [ ] **Step 1: Write the failing tests:**
  - `"default list hides intel and audience"`, `"group=intel lists only intel"`, `"group=all lists everyone"`.
  - `"all groups switched off shows everyone with allShown"`.
  - `"search finds an intel contact beyond 30 same-name relationships when group=intel"` (Review Focus 2).
  - `"company membership carries the company member's group"` (Review Focus 3).
  - `"nudges skip intel members past the first stage"`.
  - `"v2 CRM: list, search and nudges unchanged"`.
- [ ] **Step 2: Run them and confirm they fail.**
  - Run: `MONSOON_TEST_DB=... npx vitest run src/lib/monsoon/contacts.db.test.ts src/lib/monsoon/sift-many.db.test.ts src/lib/monsoon/nudges.db.test.ts`
- [ ] **Step 3: Implement.** Also move the existing `high` and `stage` search filters into SQL before the cap, as the spec allows.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit:** `feat(monsoon): contacts, search and nudges honour groups`.

### Task 6: Ask honours groups

**Files:**
- Modify:
  - `src/lib/monsoon/ask/queries.ts` (`PipelineFilter`, `listPipeline`, `pipelineSummary`, `chaseList`);
  - `src/lib/monsoon/ask/tools.ts` (schemas, inputs, bulk `change: "group"`);
  - `src/lib/monsoon/ask/bulk.ts` (group proposals);
  - the Ask system prompt (in `src/lib/monsoon/ask/loop.ts` or wherever the prompt lives);
  - `src/app/api/monsoon/ask/route.ts` (read switches once per request into the tool context).
- Test: `src/lib/monsoon/ask/queries.db.test.ts`, `src/lib/monsoon/ask/bulk.db.test.ts`, `src/lib/monsoon/ask/tools.test.ts`, and snapshot updates in `src/lib/monsoon/ask/__snapshots__/`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces:
  - `PipelineFilter.groups?: ContactGroup[]`; `pipelineSummary(db, today, opts?: QueryOptions & { groups?: ContactGroup[] })`; `chaseList(db, filter: { owner?: string; groups?: ContactGroup[] }, today, opts?)`.
  - `Summary`, `ChaseResult` and the list result gain `leftOut: { group: ContactGroup; count: number }[]`. It is empty when nothing was left out.
  - Tools `list_pipeline`, `pipeline_summary` and `chase_list` gain an optional input `group` with enum `["relationship","intel","audience","all"]`. With it absent, `groupsOn(switches, "ask")` applies.
  - `bulk_change` gains `change: "group"` with input `group` (the three groups). It produces `set_group` proposals and skips members already in the group with the reason `already in <group>`.
  - The single-contact change tool gains the same `group` option.
  - The system prompt gains exactly this sentence: `Pipeline answers cover only the groups switched on for Ask; when a result lists leftOut, say which groups and how many contacts were left out, and that the user can ask for them by name.`
  - `find_contacts`, `search_notes` and `recent_activity` are unchanged.

- [ ] **Step 1: Write the failing tests:**
  - `"pipelineSummary leaves out intel and audience and reports leftOut"`.
  - `"group all includes everyone with empty leftOut"`.
  - `"chaseList honours groups"`.
  - `"bulk group change proposes set_group and skips already-in"`.
  - `"tool schemas list the group enum"`.
  - `"v2 CRM: summary unchanged with empty leftOut"`.
- [ ] **Step 2: Run them and confirm they fail.**
  - Run: `MONSOON_TEST_DB=... npx vitest run src/lib/monsoon/ask`
- [ ] **Step 3: Implement, then update the snapshots** with `npx vitest run src/lib/monsoon/ask -u` after checking that each snapshot diff is only the new schema and prompt text.
- [ ] **Step 4: Run the Step 2 command.** Expected: PASS.
- [ ] **Step 5: Commit:** `feat(monsoon): Ask pipeline answers honour groups and say what was left out`.

### Task 7: Gmail log switch and import group

**Files:**
- Modify:
  - `src/lib/monsoon/gmail/log.ts` (`findTargets`) and `src/lib/monsoon/gmail/sync.ts` (read the switches once per run);
  - `src/lib/monsoon/import/save.ts` (`SaveImportInput.group`);
  - the import API route under `src/app/api/monsoon/import/`;
  - `src/components/monsoon/ImportPanel.tsx`.
- Test: `src/lib/monsoon/gmail/log.db.test.ts` (or the existing sync db test), `src/lib/monsoon/import/save.db.test.ts`, `src/components/monsoon/ImportPanel.test.tsx`

**Interfaces:**
- Consumes: Task 2.
- Produces:
  - `findTargets(db, emails, groups?: ContactGroup[])`: when given, it keeps only members whose `contact_group` is in `groups`. The sync passes `groupsOn(switches, "email_log")` when ready, and nothing on v2.
  - `SaveImportInput.group?: ContactGroup` (default `relationship`). It is set only on members the import inserts.
  - The ImportPanel gets a Group select labelled `Group for this file`, with the options Relationships, Intel and Audience; the default is Relationships. It is hidden when the estate is not ready (the Task 4 GET `ready`).

- [ ] **Step 1: Write the failing tests:**
  - `"findTargets skips members whose group has the email log off"`.
  - `"import sets the group on new members"`.
  - `"re-import never changes an existing member's group"` (Review Focus 5).
  - `"v2 CRM: import ignores group"`.
  - `"ImportPanel sends the chosen group"`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit:** `feat(monsoon): email log switch and import group`.

### Task 8: The Groups screen

**Files:**
- Create: `src/components/monsoon/GroupsPanel.tsx` and `src/components/monsoon/GroupsPanel.test.tsx`
- Modify: `src/components/monsoon/MonsoonApp.tsx`:
  - a `groupsOpen` state;
  - a menu item `{ label: "Groups", ... }` beside "Your page" at about line 1135;
  - a full-screen render block like the `userOpen` one at about line 1189;
  - plus the desktop header entry, wherever "Your page" is reachable (about line 1238).

**Interfaces:**
- Consumes: the Task 4 client functions; `setGroup` via the Task 3 propose and act flow for "Make relationship"; the existing undo bar and panel styles.
- Produces the screen per the spec sketch:
  - **Title:** `Groups — <estate label>`.
  - **Grid:** rows Relationships, Intel and Audience, each with its live count; columns Contacts, Nudges, Ask answers and Email log, as switches that save immediately.
  - **Phone:** the grid becomes one card per group (use `useWide`).
  - **Warnings:**
    - Turning off Relationships for any process shows `This hides your relationships from <process>.`
    - Turning off the Email log for intel or audience shows `Move-up flags for <group> stop while its emails are not logged.`
  - **Move up section**, when moveUps is non-empty:
    - heading `Move up?  <n> contacts in intel or audience are engaging with you`;
    - each row shows name, group and `<emails> emails, last <date>` (or `meeting` or `logged contact`), plus the buttons `Make relationship` and `Not now`.
  - **Not ready:** shows `This CRM needs an upgrade before groups can be used.` and no switches.

- [ ] **Step 1: Write the failing tests:**
  - `"renders counts and switches from the API"`.
  - `"toggling a switch posts it"`.
  - `"relationship off shows the warning"`.
  - `"email log off for intel shows the flag warning"`.
  - `"Make relationship proposes set_group"`.
  - `"Not now dismisses"`.
  - `"not ready shows the upgrade line"`.
  - `"menu item opens the screen"` (in a MonsoonApp test).
- [ ] **Step 2: Run them and confirm they fail.**
  - Run: `npx vitest run src/components/monsoon/GroupsPanel.test.tsx src/components/monsoon/MonsoonApp.test.tsx`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit:** `feat(monsoon): Groups screen`.

### Task 9: Group on the contact page and in the Contacts list

**Files:**
- Modify:
  - `src/components/monsoon/ProfileActions.tsx` (Group chooser beside priority);
  - `src/components/monsoon/ProfileView.tsx` (group chip, move-up line);
  - `src/components/monsoon/ContactsPanel.tsx` (Group select beside Stage, row chips, `allShown` note);
  - `src/components/monsoon/ChangeCard.tsx` and `BulkCard.tsx` (`set_group` wording);
  - `src/components/monsoon/api.ts` (`group` parameter on the contacts fetch).
- Test: the matching `*.test.tsx` files

**Interfaces:**
- Consumes: Tasks 3, 4 and 5.
- Produces:
  - **Contact page:**
    - The chooser options are `Relationship`, `Intel` and `Audience`. Choosing the current group sends nothing; otherwise it proposes `set_group`.
    - The header chip shows only for intel and audience.
    - When `profile.moveUp` is set, the line reads `Engaging with you: <reason text>. Move to relationships?` with the same two buttons as the Groups screen.
  - **Contacts list:**
    - The Group select has the options `Default`, `Relationships`, `Intel`, `Audience` and `All`.
    - Rows for intel and audience show a chip.
    - When `allShown` is true, the note reads `Every group is switched off for Contacts, so all are shown.`
  - **v2 CRM:** none of these controls render.

- [ ] **Step 1: Write the failing tests:**
  - `"chooser proposes set_group"`, `"choosing the current group sends nothing"`.
  - `"chip only for intel and audience"`, `"move-up line with buttons"`.
  - `"Group select sends group param"`, `"allShown note"`.
  - `"set_group card wording"`.
  - `"no group controls on a v2 CRM"`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite:** `MONSOON_TEST_DB=... npx vitest run`, then `npx tsc --noEmit` and `npm run lint`. Expected: all pass.
- [ ] **Step 5: Commit:** `feat(monsoon): group on contact page and Contacts list`.

### Task 10: Rollout, phase 1 (done by the controller, not a subagent)

- [ ] **Step 1:** Push the core commit, then run `py -3.13 -m quantcloud.crm zeroone migrate`.
- [ ] **Step 2:** Verify read-only with `BEGIN READ ONLY`. Expected `contact_group` counts: intel 4,292, audience 1,898, relationship 6,632 − 6,190 = 442 (allow for contacts added since). Also expect 12 `group_settings` rows.
- [ ] **Step 3:** Run `py -3.13 -m quantcloud.crm traxo migrate` and `py -3.13 -m quantcloud.crm qforce migrate`. Verify all members are relationship.
- [ ] **Step 4:** Merge the feature branch, push, and wait for the Vercel production deploy to show Ready.
- [ ] **Step 5:** Smoke check on production as Vincent's account:
  - `GET /api/monsoon/groups?estate=zeroone` returns `ready: true` and the counts above;
  - the Contacts default list shows no intel row.
  - Customer databases are not touched (phase 2 waits for Vincent).
