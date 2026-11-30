# Monsoon Desktop: finding by criteria and changing several contacts at once (step 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ask can list pipeline contacts by priority, by how long they have been quiet and by having no open to-do, and can prepare one change for up to 25 contacts as a single card with a tick box per contact and one Confirm.

**Architecture:** `list_pipeline` gains three filters and its rows gain priority. A new `propose_bulk` tool (desktop layout only, like the show tools) builds one ordinary signed proposal per contact from a single lookup and returns them as a group; the loop returns the group as `AskResult.bulk`. The client shows it as one `BulkCard`; Confirm posts the ticked proposals to `/api/monsoon/act` as a batch, where each is verified and applied on its own with today's staleness rules, and the card shows the outcome per contact.

**Tech Stack:** Next.js 15, React 19, TypeScript, Tailwind 3.4 (colours by the `ms-*` names only), `pg`, vitest.

**Spec:** `docs/superpowers/specs/2026-11-29-monsoon-desktop-design.md`, sections 4, 5 and 6.

**Worktree:** `C:\Dev\Quantcloud\QCwebsite\.worktrees\monsoon-desktop`, branch `monsoon-desktop`, at `origin/main` (`a30f272`, the rebrand).

## Global Constraints

- Nothing is written without the user's Confirm. A bulk group is signed proposals only; the batch route verifies every one (signature, expiry, customer, pipeline) exactly as the single route does.
- At most 25 contacts in a group; one group per answer; a group counts as one proposal towards the 4-per-answer limit.
- Bulk kinds: `move_stage`, `set_priority`, `set_role`, `add_todo` only. The batch route refuses any other kind.
- One failing contact does not undo the others; each gets its own outcome.
- A bulk proposal for 25 contacts is built from one member lookup, not 25 (the CRM is on another continent).
- Phone layout unchanged: `MonsoonApp.phone.test.tsx` snapshots pass without being updated. `propose_bulk` is offered only with `surface: "desktop"` (ruling: the spec does not say; this keeps the phone's tool list as it is).
- Brand: new markup uses `ms-*` colour names and existing classes from `styles.ts`; no hex values; labels in sentence case; `dark:` classes as elsewhere.
- Stage files by path; commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`; no push without Vincent's go-ahead.
- Tests on this PC: `--testTimeout=60000`; database tests one folder at a time against the local Postgres (`MONSOON_TEST_DB`, `MONSOON_ALLOW_LOCAL_DB=1`); `ContactsPanel.test.tsx` uses fake timers. The line-separator escapes must not be written with the Write tool.

## Rulings made up front

1. `propose_bulk` is desktop-only (above). The three `list_pipeline` filters are on both layouts: they are read-only and useful on the phone too.
2. "No open to-do" means no open to-do filed under that pipeline entry, whoever owns it.
3. The "From Ask" list is brought up to date after a change by patching the changed rows' stage from the confirmed proposal, not by a new read endpoint. Stage is the only changeable thing the list shows.
4. Activity is recorded once per kind in a batch, not once per contact.

## Review Focus

1. A batch where some proposals are expired, tampered with, for another customer or pipeline, or of a kind that is not allowed: those are refused one by one, the good ones still apply, and the card says which. (Task 3 tests.)
2. Contacts changed by someone else between the card and Confirm (already in that stage, removed from the pipeline): each reports its own outcome; nothing else is affected. (Task 3 database tests.)
3. Confirm tapped twice, or the page busy, or Ask asking: one batch request only. (Task 4 tests.)
4. Everything unticked: Confirm is disabled. A failed request leaves the card open with the ticks as they were. (Task 4 tests.)
5. Ids not in this CRM, duplicates, 26 ids, contacts already at the target: dropped and reported to the model; nobody left to change returns an error and no card. (Task 2 tests.)

---

### Task 1: `list_pipeline` filters

**Files:** Modify `src/lib/monsoon/ask/queries.ts`, `src/lib/monsoon/ask/tools.ts`. Tests: `src/lib/monsoon/ask/queries.db.test.ts`, `src/lib/monsoon/ask/tools.test.ts`.

**Interfaces (produces):**
- `PipelineRow.priority: string | null` (from `m.priority`, added to `MEMBER_COLUMNS` and `MemberRow`).
- `listPipeline(db, filter, today, opts)` filter gains `priority?: "high" | "medium" | "low" | "none"`, `quietDays?: number` (no note, email, call or meeting in at least that many days, counting never-touched as quiet; 1 to 3650), `noTodo?: boolean` (no open to-do filed under the member; the caller passes it only when the CRM has the to-do table). `total` counts after all filters. Touches are read for every member that passed the SQL filters (one query), filtered, then cut to `LIST_MAX`.
- Tool `list_pipeline` gains inputs `priority` (enum high, medium, low, none), `quiet_days` (integer), and, only in the to-do tool list, `no_todo` (enum "yes"). Its description gains: "Use priority, quiet_days and no_todo to find who needs attention." Because the base tool definition is shared, `no_todo` is added by a second definition used in `WITH_TODOS`/`WITH_BOTH` (same name, extended properties); without to-dos an attempt to pass it is ignored.

- [ ] **Step 1: failing database tests** (`queries.db.test.ts`, existing seeding helpers): priority high returns only high; `none` only those without; `quietDays: 30` returns a member last touched 40 days ago and one never touched, not one touched 5 days ago; `noTodo` leaves out a member with an open to-do and keeps one whose only to-do is done; filters combine with `stage`; rows carry `priority`; `total` reflects the filters.
- [ ] **Step 2: failing tool tests** (`tools.test.ts`): `list_pipeline` with `priority: "urgent"` is a validation error; `quiet_days: 0` and `4000` are errors; `quiet_days: 30, priority: "high"` calls `listPipeline` with `{ priority: "high", quietDays: 30 }`; `no_todo: "yes"` with `ctx.todos` passes `noTodo: true`, without it does not.
- [ ] **Step 3: run** both (database env set). Expected: FAIL.
- [ ] **Step 4: implement.**
- [ ] **Step 5: run** `npx vitest run src/lib/monsoon/ask --testTimeout=60000 --hookTimeout=120000`: all pass. `tsc` clean.
- [ ] **Step 6: commit** `feat(monsoon): Ask can list contacts by priority, by how long they have been quiet and by missing to-dos`.

### Task 2: `propose_bulk` on the server

**Files:** Create `src/lib/monsoon/ask/bulk.ts`, `bulk.test.ts`, `bulk.db.test.ts`. Modify `src/lib/monsoon/ask/actions.ts` (export `resolveMany` and `signFor`), `src/lib/monsoon/ask/todo-actions.ts` (export `signAddTodo`), `tools.ts`, `loop.ts`. Tests also in `loop.test.ts`.

**Interfaces (produces):**
- `actions.ts`: `export async function resolveMany(db, memberIds: string[], opts?): Promise<Map<string, Resolved>>` (one read-only query, UUID-shaped ids only, keys lower-case); `export function signFor(member: Resolved, bind: Binding, nowMs: number, extra): SignedProposal` (today's private `sign`, exported under this name).
- `todo-actions.ts`: `export function signAddTodo(member: Resolved, bind: Binding, title: string, dueDate: string | null, nowMs: number): SignedProposal` (the member branch of `proposeAddTodo`, which now calls it).
- `bulk.ts`:

```ts
export const MAX_BULK = 25;
export type BulkGroup = { title: string; proposals: SignedProposal[] };
export const BULK_TOOLS: AnyToolDef[];            // propose_bulk (stage, priority, role)
export const BULK_TODO_TOOLS: AnyToolDef[];       // propose_bulk with the to-do change added
export function runBulkTool(ctx: ToolContext, input: unknown): Promise<ToolOutcome>;
```

- `tools.ts`: `ToolOutcome.bulk?: BulkGroup`; `toolsFor(..., show)` adds `propose_bulk` only with `show` (the to-do variant when `todos`); `runTool` routes `propose_bulk` to `runBulkTool` only when `ctx.show`, else "Unknown tool.".
- `loop.ts`: `AskResult.bulk?: BulkGroup`; the first group of an answer is kept, a second `propose_bulk` in the same answer gets `{ error: "One group of changes per answer." }`; a group counts as one towards `MAX_PROPOSALS`; `BULK_RULES` appended after `SHOW_RULES` when `show`.

**Tool (exact):** `propose_bulk`: "Prepare the same change for several contacts at once, for the user to confirm on one card. Nothing changes until the user confirms. Use it only when the user asks in their current message to change several contacts. Give the member ids from earlier tool results and one change." Inputs: `member_ids` (array of strings, 1 to 25, required), `change` (required; enum `stage`, `priority`, `role`, and `todo` in the to-do variant), `stage` (a stage key), `priority` (enum high, medium, low, none), `role` (a role key), `title` and `due_date` (for `todo`; `due_date` YYYY-MM-DD or left out).

**Behaviour (exact):** ids de-duplicated; more than 25: "At most 25 contacts."; the value for the change is required and validated against the CRM's vocabulary (stage, role) with the same messages the single tools use; `resolveMany` once; per contact: not found → skipped "not in this CRM"; already at the target → skipped "already <target>"; else a signed proposal built by `signFor`/`signAddTodo`. No proposal at all: `fail("None of those contacts can be changed: <first reason>.")`. Title: `Move ${n} contacts to ${stageLabel}` / `Set priority to ${p} for ${n} contacts` (`Clear the priority of ${n} contacts` for none) / `Set ${n} contacts to ${roleLabel}` / `Add a to-do for ${n} contacts: ${title}` (singular "contact" for 1). Result to the model: `{ status: "shown to the user for confirmation; not done yet", change: title, skipped?: [{ name?: string, memberId?: string, reason }] }`. `refs`: none.

```
BULK_RULES = `To make the same change to several contacts, use propose_bulk once with all of them (at most 25) instead of one proposal each. Only when the user asks for the change in their current message. The user sees one card listing every contact, can untick any, and confirms once; say how many are on the card and that nothing has changed yet.`
```

- [ ] **Step 1: failing unit tests** (`bulk.test.ts`, no database): input validation (not an object; `member_ids` not a list, empty, 26 ids; unknown `change`; `change: "stage"` without `stage`; `change: "todo"` when `ctx.todos` is absent is "Unknown change."; a bad `due_date`); gating (`runTool` without `show`: "Unknown tool."); `toolsFor(false,false,false)` unchanged identity, `toolsFor(false,false,true)` has `propose_bulk` without `todo` in its `change` enum, `toolsFor(false,true,true)` with it.
- [ ] **Step 2: failing database tests** (`bulk.db.test.ts`): stage change for two members and one unknown id: two signed `move_stage` proposals that pass `verifyProposal`, each with its own `fromStage`; `skipped` names the unknown id; title `Move 2 contacts to Engaged`; a member already there is skipped with "already Engaged"; all already there: error, no group; unknown stage: the single tool's message; priority high and none; role; to-do: `add_todo` proposals with the title and date; nothing is written (row counts equal before and after); exactly one member lookup query is issued for 25 ids (count queries through a wrapped `db.query`).
- [ ] **Step 3: failing loop tests** (`loop.test.ts`): `bulk` from a tool outcome is returned on the result; a second group in one answer is refused with the error and the first kept; with 4 proposals already, `propose_bulk` gets `TOO_MANY`; with a group and 3 proposals, a fourth proposal gets `TOO_MANY`; `BULK_RULES` in the system prompt only with `show`; `"bulk" in result` false when none.
- [ ] **Step 4: run** the three files. Expected: FAIL.
- [ ] **Step 5: implement.**
- [ ] **Step 6: run** `npx vitest run src/lib/monsoon/ask --testTimeout=60000 --hookTimeout=120000`: pass. `tsc` clean.
- [ ] **Step 7: commit** `feat(monsoon): propose_bulk prepares one change for up to 25 contacts`.

### Task 3: the batch Confirm route

**Files:** Modify `src/app/api/monsoon/act/route.ts`. Tests: `src/app/api/monsoon/act/route.test.ts`, and a database test beside the existing act database tests (`bulk.db.test.ts` in the same folder).

**Interfaces (produces):** `POST /api/monsoon/act` also accepts `{ estate, batch: [{ proposal, signature }] }` (1 to 25 items; with `batch` present the single-proposal fields are not read). Response `200 { results: [{ status, message }] }`, one per item in order. An item that fails verification, belongs to another customer or pipeline, or is not one of the four bulk kinds: `{ status: "refused", message: "This change has expired. Ask again." }`. An item whose apply throws: `{ status: "failed", message: "Could not save this one." }`; the rest carry on. `batch` not an array, empty or over 25: `400`. Activity is recorded once per distinct kind applied.

**Structure:** the body of today's `withDb` callback after `ensureOwner` moves into a non-exported `applyOne(db, proposal, extra, owner, account)` returning `{ status, message }`; the single path calls it unchanged; the batch path calls it per valid item inside one `withDb`. Route file still exports only `POST` and its config constants.

- [ ] **Step 1: failing route tests** (the file's existing mocks): a batch of two valid stage proposals returns two results and opens one connection; an expired one and one for another customer are `refused` while the valid one applies; a `add_note` proposal in a batch is `refused`; an apply that throws gives `failed` for that item and results for the others; 0 and 26 items are 400; activity recorded once for two stage changes, twice for a stage and a to-do; the single-proposal path's existing tests pass untouched.
- [ ] **Step 2: failing database tests:** three members, one moved by someone else after the card (its result is "already"/"changed" per the single path's wording), one removed from the pipeline ("missing"), one fine ("moved"): the fine one is written with its timeline entry, the others untouched.
- [ ] **Step 3: run.** Expected: FAIL.
- [ ] **Step 4: implement.**
- [ ] **Step 5: run** `npx vitest run src/app/api/monsoon/act --testTimeout=60000 --hookTimeout=120000` (database env set): pass. `tsc` clean.
- [ ] **Step 6: commit** `feat(monsoon): Confirm can apply a batch of changes, each on its own`.

### Task 4: the bulk card in Ask

**Files:** Create `src/components/monsoon/BulkCard.tsx`, `BulkCard.test.tsx`. Modify `src/components/monsoon/api.ts` (`actOnCrmBatch`), `useAsk.ts` (store the group), `AskPanel.tsx` (`AskTurn.bulk`, render, confirm, busy). Tests: `useAsk.test.tsx`, `AskPanel.test.tsx`.

**Interfaces (produces):**
- `api.ts`: `actOnCrmBatch(body: { estate: string; batch: { proposal; signature }[] }): Promise<ApiResult<{ results: { status: string; message: string }[] } | { error: string }>>`.
- `AskPanel.tsx`: `export type BulkItem = { signed: SignedProposal; checked: boolean; result?: { status: string; message: string } }`; `export type AskBulk = { id: string; title: string; items: BulkItem[]; state: "open" | "working" | "done" | "cancelled" | "failed"; message?: string }`; `AskTurn.bulk?: AskBulk`. `AskPanel` prop `onBulkDone?: (applied: SignedProposal[]) => void` (the proposals whose result was a success status), called beside the existing `onChanged`.
- `useAsk.ts`: a reply with `bulk` stores `{ id, title, items: proposals.map((signed) => ({ signed, checked: true })), state: "open" }` on the answer turn. `working` (already computed from cards) is also true while a bulk is `working`.
- `BulkCard({ bulk, onToggle(index), onConfirm(), onCancel(), blocked })`: the title; one row per item: a checkbox labelled with the contact's name (the person's name for one filed under a company), the company, and the change as "from → to" (stage and role by label via `stageLabel`/`roleLabel` fallbacks, priority as words, a to-do as its title and date); below, `Confirm ${n}` (primary; disabled when `n === 0`, `blocked` or not `open`) and `Cancel`. `working`: both disabled, "Saving...". `done`: each row shows its result message with a tick or a dash, boxes gone, and a summary line `${ok} of ${sent} saved`. `failed`: the expired message. `cancelled`: "Cancelled." Success statuses: `moved`, `set`, `ok`, `added`.
- Confirm in `AskPanel`: guarded like `useCardConfirm` (an in-flight ref, the bulk's state, the generation); sends only the checked items; `200` with `results` → `done` with results placed on the sent items, then `onChanged()` and `onBulkDone(applied)` when at least one succeeded; `401` → back to `open` and `onUnauthorized()`; `403` → `failed` with the expired message; anything else → `open` with `SAVE_FAILURE`, ticks kept.

- [ ] **Step 1: failing tests.** `BulkCard.test.tsx`: lists every contact ticked with its from → to; unticking reports the index and the button count follows; nothing ticked disables Confirm; blocked disables Confirm; working shows Saving and disables both; done shows each result and the summary; cancelled and failed states. `useAsk.test.tsx`: a reply with `bulk` is stored with every item ticked; asking is refused while a bulk is working. `AskPanel.test.tsx` (`describe("bulk card")`): Confirm sends only the ticked proposals once (a double click sends one request); results land on the right rows and `onChanged` and `onBulkDone` are called with the applied ones; a 500 leaves the card open with the same ticks and the failure text; a 403 marks it failed; Cancel sends nothing; the send button is disabled while it is working.
- [ ] **Step 2: run.** Expected: FAIL.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run** `npx vitest run src/components/monsoon/BulkCard.test.tsx src/components/monsoon/useAsk.test.tsx src/components/monsoon/AskPanel.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx --testTimeout=60000`: pass, snapshots unchanged. `tsc` clean.
- [ ] **Step 5: commit** `feat(monsoon): one card to change several contacts, with a tick box each`.

### Task 5: the app after a bulk change

**Files:** Modify `src/components/monsoon/MonsoonApp.tsx`. Test: `src/components/monsoon/MonsoonApp.desktop.test.tsx`.

**The decisions:** `AskPanel` gets `onBulkDone`: for each applied `move_stage` proposal, the row of the "From Ask" list with that `memberId` gets the new stage (`setContacts` patch; nothing else on the row changes). `onChanged` already re-reads the open profile and the To do list. The same patch runs for a single stage card confirmed in Ask (through a new optional `onStageMoved?: (memberId, toStage) => void` on `AskPanel`, called from the existing card confirm's done path).

- [ ] **Step 1: failing desktop tests:** with a "From Ask" list on screen and a bulk card for both contacts, unticking one and confirming sends one batch with one proposal; the confirmed contact's row shows the new stage label, the other row its old one; the To do list is re-read (`loadTodos` called again); on the phone layout a reply carrying `bulk` still renders the card (the card itself is shared) but no request carries `surface`.
- [ ] **Step 2: run.** Expected: FAIL.
- [ ] **Step 3: implement.**
- [ ] **Step 4: run** `npx vitest run src/components/monsoon src/app/monsoon --testTimeout=60000`: pass, phone snapshots unchanged. `tsc` clean.
- [ ] **Step 5: commit** `feat(monsoon): the From Ask list follows a confirmed change`.

### Task 6: verify, review, release

- [ ] `npx tsc --noEmit -p .`; the four test folders without a database (`--testTimeout=60000`); `src/lib/monsoon/ask` and `src/app/api/monsoon/act` with the database; `npx next build`.
- [ ] Whole-branch review by a fresh reviewer; one fix pass, each fix with a test that failed first.
- [ ] Ask Vincent for the go-ahead; on yes push to `main` and wait for the deployment.
- [ ] Record the session with `wrap_up`; update the pause memory note (the desktop work is no longer paused).
