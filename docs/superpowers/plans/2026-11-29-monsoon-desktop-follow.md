# Monsoon Desktop: the left pane follows the conversation (step 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the desktop layout, Ask can show a list of contacts, open one contact, or show To do with rows highlighted in the left pane, and says what it did with a small action note in the chat.

**Architecture:** Three new "show" tools are offered to the model only when the Ask request says `surface: "desktop"`. A show tool resolves its ids against the CRM and returns a `View`; the loop keeps the last one and returns it as `AskResult.view`. The client stores it on the answer turn, `MonsoonApp` applies it to the left pane once (or holds it when that would lose unsaved typing), and `AskPanel` renders the note. The phone sends no `surface`, so it gets no tools, no view and no change.

**Tech Stack:** Next.js 15, React 19, TypeScript, Tailwind 3.4, `pg`, vitest (+ jsdom for components; database tests through `src/lib/monsoon/testing/db.ts`).

**Spec:** `docs/superpowers/specs/2026-11-29-monsoon-desktop-design.md`, section 3 (and the action-note part of section 2). Sections 4 and 5 are step 3.

**Worktree:** `C:\Dev\Quantcloud\QCwebsite\.worktrees\monsoon-desktop`, branch `monsoon-desktop` (at `origin/main`).

**Database tests:** Docker (`monsoon-test`) is not running on this PC. Run them against the local Postgres 16 by setting `MONSOON_TEST_DB=postgresql://postgres:<password from ~/.quantcloud/pg16/.superuser-pw, URL-encoded>@127.0.0.1:54330/postgres` and `MONSOON_ALLOW_LOCAL_DB=1`. The harness only ever creates and resets databases named `monsoon_*test*`.

## Global Constraints

- Phone unchanged: `MonsoonApp.phone.test.tsx` snapshots must pass without being updated. With no `surface` in the request, the tool list, the system prompt and the response body are byte-for-byte what they are today.
- The left pane changes only through a view the server returned. No view, no change, no note.
- A note never describes something that did not happen: the note text is written by the server from resolved data and shown only for a view that was applied; a held view shows "Ready on the left: <label>" instead.
- Names, companies, stages and dates on the left come from the database. Only the list title and the per-contact reasons are the model's words: control characters removed, title at most 80 characters, reason at most 120, rendered as plain text.
- At most 25 contacts in a list; at most 25 to-do ids.
- Show tools are read-only and run inside the existing `readOnly` transaction helper with the request's remaining-time statement timeout.
- Unsaved typing is never lost: a view is held, not applied, when the Claude key page is open, when `ContactsState.draft` is set (for views that would leave that profile), or when a To do form is open (for a to-do view).
- No change to `AskWindow.tsx`, `VoicePill.tsx`, `globals.css`. `TodoPanel.tsx` and `ContactsPanel.tsx` change only by optional inputs the phone never passes.
- Stage files by path; commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. No push without Vincent's go-ahead.
- Copy is plain, no em dashes. Route files export only handlers.

## Decisions that narrow the spec (rulings, recorded up front)

1. **One view per answer.** The spec says `views` (a list, last one applied). Earlier views in the same answer would carry notes for things the user never saw, so the loop keeps only the last successful show call and returns `view` (singular).
2. **The Ask list is not re-read after a change.** The spec asks for it; there is no endpoint that reads contacts by id, and bulk changes (step 3) are where it matters. In step 2 the list is a snapshot until the next show. Step 3 adds the re-read.
3. **What was shown is not echoed back into the conversation history.** The current screen is sent with each question instead (`screen`), which is what "who of these" needs.

## Review Focus

1. Unsaved profile edits, an open To do form or the Claude key page when a view arrives: nothing is lost, the chat says "Ready on the left" with a Show button, and Show asks before discarding. (Task 6 tests.)
2. The model passes ids that are not in this CRM, duplicates, more than 25, or nothing usable: unknown ids are dropped and reported to the model; an empty result returns an error and no view. (Task 1 tests.)
3. A title or reason with control characters, line breaks or 5,000 characters: cleaned and clipped; nothing but plain text reaches the left pane. (Task 1 tests.)
4. A phone request (no `surface`) naming a show tool anyway: "Unknown tool.", no view. A CRM without to-dos: `show_todos` is not offered and not runnable. (Task 1 and 2 tests.)
5. A view arriving for a different CRM than the one now on screen (the user switched while Ask was answering): dropped. A second answer's view replaces the first list. (Task 6 tests.)

---

### Task 1: The show tools on the server

**Files:**
- Create: `src/lib/monsoon/ask/show.ts`, `src/lib/monsoon/ask/show.test.ts`, `src/lib/monsoon/ask/show.db.test.ts`
- Modify: `src/lib/monsoon/ask/queries.ts` (add `membersByIds`), `src/lib/monsoon/ask/tools.ts` (`ToolContext.show`, `ToolOutcome.view`, `toolsFor`, `runTool`)

**Interfaces:**
- Produces (in `show.ts`):

```ts
export type ShownContact = { ref: Ref; stage: string; lastActionAt: string | null; reason: string | null };
export type View =
  | { kind: "contacts"; note: string; label: string; title: string; contacts: ShownContact[] }
  | { kind: "contact"; note: string; label: string; ref: Ref }
  | { kind: "todos"; note: string; label: string; bucket: "overdue" | "today" | "week" | "later" | "undated" | null; todoIds: string[] };
export const MAX_SHOWN = 25; export const MAX_TITLE = 80; export const MAX_REASON = 120;
export const SHOW_TOOLS: AnyToolDef[];        // show_contacts, show_contact
export const SHOW_TODO_TOOLS: AnyToolDef[];   // show_todos
export const SHOW_NAMES: Set<string>;
export function cleanText(text: unknown, max: number): string;   // control chars and line breaks to spaces, collapsed, trimmed, clipped
export function runShowTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolOutcome>;
```

- `queries.ts`: `export function membersByIds(db: ClientBase, ids: string[], today: string, opts?: QueryOptions): Promise<PipelineRow[]>` : rows for the member ids that exist, in the order given, built with `MEMBER_COLUMNS`/`MEMBER_FROM` and the existing `pipelineRows`; ids that are not UUIDs are ignored before the query.
- `tools.ts`: `ToolContext.show?: boolean`; `ToolOutcome.view?: View`; `toolsFor(granola: boolean, todos?: boolean, show?: boolean)` appends `SHOW_TOOLS` (and `SHOW_TODO_TOOLS` when `todos`) only when `show`; with `show` false or absent it returns the very arrays it returns today. `runTool`: a name in `SHOW_NAMES` goes to `runShowTool` when `ctx.show` (and `ctx.todos` for `show_todos`), else `fail("Unknown tool.")`. The existing `validate` is not used for show tools (their inputs hold arrays).

**Tool definitions (exact):**
- `show_contacts`: description "Show a list of contacts in the left pane of the user's screen. Use it when the user asks who, which or how many people or companies, after you have looked them up. Give the member ids from earlier tool results in the order to show, a short title for the list, and for each contact a one-line reason it is on the list." Input: `title` (string, required), `contacts` (array, required, 1 to 25 items of `{ member_id: string (required), reason: string }`).
- `show_contact`: "Open one contact's profile in the left pane. Use it when the user asks to see or open one contact." Input: `member_id`, `person_id` (strings; at least one).
- `show_todos`: "Show the To do list in the left pane, optionally one due bucket, with the given to-dos highlighted. Use it when the user asks what they have to do or which to-dos match something." Input: `due` (enum overdue, today, week, later, undated), `todo_ids` (array of strings, at most 25).

**Behaviour (exact):**
- `show_contacts`: title cleaned to 80 (blank after cleaning: error "title must not be empty."); ids de-duplicated keeping first; more than 25: error "At most 25 contacts."; `membersByIds`; none found: `fail("None of those contacts are in this CRM.")`. Result to the model: `{ status: "shown on the left", shown: <n>, notFound: [ids] }` (`notFound` omitted when empty). View: `note` = `Showed ${n} ${n === 1 ? "contact" : "contacts"} in Contacts on the left`; `label` = `${n} ${n === 1 ? "contact" : "contacts"} · ${title}`. Each `ShownContact.ref` is built as `extractRefs` builds one from a pipeline row; `stage` is the stage key; `reason` cleaned to 120 or null.
- `show_contact`: resolved with the existing `resolve(db, target)` from `actions.ts`; failure returns its reason. View `note` = `Opened ${name} on the left`, `label` = name; `ref` carries `personId` when the target was a person. Result: `{ status: "opened on the left", name }`.
- `show_todos`: `listTodos` for the viewer; `todoIds` kept only if they are open to-dos of the viewer, in the order given; unknown ones reported as `notFound`. With `due` given and no to-do in that bucket, still a view (the list shows the empty state). `note` = `Opened To do · ${heading} on the left` with headings Overdue, Today, This week, Later, No date; without `due`: `Opened To do on the left`. `label` = `To do · ${heading}` or `To do`. Result: `{ status: "shown on the left", highlighted: <n>, notFound? }`.
- `refs` on every show outcome: the refs of the contacts shown (so chips and later questions can use them); none for `show_todos`.

- [ ] **Step 1: Write failing unit tests** in `show.test.ts` (no database: `cleanText`, tool list, gating):
  - `cleanText("a\nb\u0000c\u2028d  e", 80)` is `"a b c d e"`; a 5,000-character string is clipped to the max; a non-string is `""`.
  - `toolsFor(false, false)` and `toolsFor(true, true)` return the same arrays (`toBe`) as `toolsFor(false, false, false)` / `toolsFor(true, true, false)`.
  - `toolsFor(false, false, true)` names include `show_contacts`, `show_contact` and not `show_todos`; `toolsFor(false, true, true)` includes all three.
  - `runTool` with a ctx without `show`, name `show_contacts`: result `{ error: "Unknown tool." }`, no `view`. With `show: true` and no `todos`, `show_todos`: the same.
  - `runShowTool` input validation, with `db` never reached (a `db` whose `query` throws): missing title; `contacts` not an array; an item without `member_id`; 26 contacts ("At most 25 contacts."); each returns an error and no view.
- [ ] **Step 2: Write failing database tests** in `show.db.test.ts` (pattern and seeding helpers as in `queries.db.test.ts` / `todo-actions.db.test.ts`; `describe.skipIf(!testDb.available)`):
  - `membersByIds` returns rows in the order asked, skips an unknown UUID and a non-UUID, and returns `[]` for none.
  - `show_contacts` with two real members and one unknown: view has 2 contacts in order, each with name, company, stage key, `lastActionAt` from a seeded note touch, reason cleaned; `notFound` lists the unknown id; note `"Showed 2 contacts in Contacts on the left"`; label `"2 contacts · <title>"`; one contact gives `"Showed 1 contact in Contacts on the left"`.
  - `show_contacts` with only unknown ids: error, no view. Duplicated ids appear once.
  - `show_contact` by member id and by person id: note `"Opened <name> on the left"`; unknown id: error, no view.
  - `show_todos` with `due: "overdue"` and one real, one unknown to-do id: `todoIds` has the real one, `notFound` the other, note `"Opened To do · Overdue on the left"`; no arguments: `"Opened To do on the left"`, bucket null; a to-do owned by another viewer is not highlighted.
  - Nothing is written: row counts of `members`, `touches` and `todos` are the same before and after each call.
- [ ] **Step 3: Run** `npx vitest run src/lib/monsoon/ask/show.test.ts src/lib/monsoon/ask/show.db.test.ts` with the database environment set. Expected: FAIL (module not found).
- [ ] **Step 4: Implement** `membersByIds`, `show.ts`, and the `tools.ts` changes.
- [ ] **Step 5: Run** the two new files plus `npx vitest run src/lib/monsoon/ask` (database environment set). Expected: all pass, including the existing `tools.test.ts` unchanged. `npx tsc --noEmit -p .` clean.
- [ ] **Step 6: Commit**: `feat(monsoon): show tools let Ask put contacts, a profile or to-dos on the left`.

### Task 2: The loop and the route carry the view

**Files:**
- Modify: `src/lib/monsoon/ask/loop.ts`, `src/app/api/monsoon/ask/route.ts`
- Test: `src/lib/monsoon/ask/loop.test.ts`, `src/app/api/monsoon/ask/route.test.ts`

**Interfaces:**
- Consumes: `View`, `toolsFor(_, _, show)`, `ToolContext.show`, `ToolOutcome.view` (Task 1).
- Produces:
  - `AskResult.view?: View` (present only when a show tool succeeded; the last one wins).
  - `runAsk` deps gain `show?: boolean` and `screen?: Screen`, with `export type Screen = { tab: "capture" | "todo" | "contacts"; listTitle?: string; listMemberIds?: string[] }`.
  - `export const SHOW_RULES` (exact text below) appended to the system prompt, after the to-do rules and before the about block, only when `show`. With `screen`, one more line after the viewing line: `The left pane of the user's screen shows the <Capture|To do|Contacts> tab.` and, with a list, ` It lists "<title>" (member ids: <ids joined by ", ">). "These" or "this list" means them.` (title through the loop's `oneLine`).
  - Route: `surface` counts only as the literal string `"desktop"`; `screen` is cleaned by a new `cleanScreen(value): Screen | undefined` (tab must be one of the three; `listTitle` a string cut to 80; `listMemberIds` at most 25 strings matching the route's UUID pattern; anything else dropped) and passed only with `surface`.

```
SHOW_RULES = `The user's screen has two panes: this conversation on the right and their CRM on the left. You can change what the left pane shows with show_contacts, show_contact and show_todos. When the user asks who, which or how many people, companies or to-dos, look them up and then show them on the left; when they ask to see or open one contact, open it. Do not show anything for a passing mention. Show at most one thing per answer; the last show is the one the user sees. After showing, say in a sentence or two what is on the left and what stands out; do not repeat the whole list in your answer.`
```

- [ ] **Step 1: Write failing tests.**
  - `loop.test.ts` (uses the file's fake model client and fake tools pattern): with `show: true`, the tools sent to the model include `show_contacts`; without it they do not, and the system prompt does not contain "two panes". A fake reply calling `show_contact` (tool runner stubbed to return a view) yields `result.view` equal to it; two show calls in one answer yield the second; a show call that errors yields no `view` key at all (`"view" in result` is false). With `screen: { tab: "contacts", listTitle: 'Qu"iet\npeople', listMemberIds: ["a", "b"] }` the system prompt has the line with `Qu'iet people` and `member ids: a, b`.
  - `route.test.ts`: a body with `surface: "desktop"` and a valid `screen` calls `runAsk` with `show: true` and the cleaned screen; `surface: "phone"`, `surface: true` or none: `show` absent and `screen` absent; a `screen` with a bad tab, a 200-character title and 30 ids (5 not UUIDs) is cleaned (no screen for the bad tab; title 80; valid ids only, at most 25).
- [ ] **Step 2: Run** both files. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/lib/monsoon/ask src/app/api/monsoon/ask` (database environment set). Expected: all pass. `tsc` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): Ask returns what it showed, and is told what the left pane shows`.

### Task 3: The client carries the view

**Files:**
- Modify: `src/components/monsoon/api.ts` (the `askCrm` body type), `src/components/monsoon/useAsk.ts`, `src/components/monsoon/AskPanel.tsx` (the `AskTurn` type only)
- Test: `src/components/monsoon/useAsk.test.tsx`

**Interfaces:**
- Consumes: `View`, `Screen`, `AskResult.view` (Tasks 1, 2).
- Produces:
  - `askCrm` body: `surface?: "desktop"`, `screen?: Screen`.
  - `AskTurn.view?: View` and `AskTurn.viewState?: "applied" | "held"`.
  - `useAsk` options: `surface?: "desktop"`, `screen?: () => Screen | undefined` (read at send time), `onView?: (view: View, estateKey: string) => "applied" | "held" | "dropped"`. When the reply has a `view` and `onView` is given, it is called once, before the turn is stored; `"applied"`/`"held"` are stored as `viewState` with the view; `"dropped"` stores neither. Without `onView` the view is ignored.

- [ ] **Step 1: Write failing tests** in `useAsk.test.tsx`:
  - `"sends surface and the screen at send time"`: options `surface: "desktop"`, `screen: () => ({ tab: "todo" })`; `askCrm` called with both. Without `surface`: neither key is in the body.
  - `"stores an applied view on the answer turn"`: reply with a contact view, `onView` returns "applied": the stored turn has `view` and `viewState: "applied"`; `onView` was called once with the view and the estate key the question was sent for.
  - `"stores a held view as held"`; `"a dropped view is not stored"`; `"a reply without a view calls nothing"`.
- [ ] **Step 2: Run** the file. Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/components/monsoon/useAsk.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx`: pass. `tsc` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): the Ask client sends its surface and keeps the view an answer returns`.

### Task 4: Action notes in the chat

**Files:**
- Modify: `src/components/monsoon/AskPanel.tsx`
- Test: `src/components/monsoon/AskPanel.test.tsx` (a `describe("action notes")`)

**Interfaces:**
- Consumes: `AskTurn.view`, `AskTurn.viewState` (Task 3).
- Produces: `AskPanel` prop `onShowView?: (turnId: string) => void`.

**Rendering (exact):**
- For an assistant turn with `view` and `viewState === "applied"`: above its bubble, one line: a small chevron icon and `view.note`, classes `flex items-center gap-1.5 px-1 text-[13px] font-medium text-[#0E7FA6] dark:text-[#6AE6FF]`, `data-testid="action-note"`.
- With `viewState === "held"`: the same line reading `Ready on the left: ${view.label}` followed by a small button "Show" (`secondaryButton` look, `!min-h-[36px] !w-auto px-3`), disabled when `busy || blocked`, calling `onShowView(turn.id)`.
- No view, or no `viewState`: nothing.

- [ ] **Step 1: Write failing tests** (turns passed in through the harness's `initial`):
  - `"an applied view shows its note above the answer"` (`getByTestId("action-note")` has the note text and comes before the answer bubble in document order).
  - `"a held view says Ready on the left with a Show button that reports the turn"`.
  - `"Show is disabled while blocked"`.
  - `"a turn without a view shows no note"`.
- [ ] **Step 2: Run** `-t "action notes"`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/components/monsoon/AskPanel.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx`: pass.
- [ ] **Step 5: Commit**: `feat(monsoon): action notes in Ask say what was shown on the left`.

### Task 5: The Ask list in Contacts and highlights in To do

**Files:**
- Create: `src/components/monsoon/AskList.tsx`, `src/components/monsoon/AskList.test.tsx`
- Modify: `src/components/monsoon/ContactsPanel.tsx` (state type, one render branch, one prop), `src/components/monsoon/TodoPanel.tsx` (one optional prop)
- Test: `src/components/monsoon/ContactsPanel.test.tsx`, `src/components/monsoon/TodoPanel.test.tsx`

**Interfaces:**
- Consumes: `ShownContact` (Task 1), `refTarget` from `AskPanel.tsx`, `stageLabel` from `labels.ts`, `shortDay` from `ContactsPanel.tsx`.
- Produces:
  - `ContactsState.askList?: { title: string; contacts: ShownContact[] } | null`.
  - `AskList({ title, contacts, onOpen, onAddTodo, onClose, disabled })` with `onOpen(target: ContactTarget)`, `onAddTodo?: (c: ShownContact) => void`.
  - `ContactsPanel` prop `onAddTodo?: (c: ShownContact) => void`. When `state.askList` is set and no profile is open, the panel renders `<AskList>` in place of the search box, filters and results, and does not call `searchContacts`. Closing sets `askList: null`. Opening a row uses the panel's existing open path, so Back returns to the Ask list.
  - `TodoPanel` prop `focus?: { bucket: TodoBucket | null; ids: string[]; nonce: number }`. Rows whose id is in `ids` get `data-highlight="true"` and classes `bg-[#0E7FA6]/10 shadow-[inset_4px_0_0_#0E7FA6] dark:bg-[#6AE6FF]/10 dark:shadow-[inset_4px_0_0_#6AE6FF]`. When `nonce` changes and the list is on screen, the first highlighted row, else the bucket's section, is scrolled into view (`scrollIntoView?.({ block: "start", behavior: "smooth" })`). Each bucket `<section>` gets `data-bucket={bucket}`. Without `focus` the markup is exactly today's apart from that attribute. (The phone snapshot's To do tab is empty, so it has no section; if a snapshot does change, drop `data-bucket` and find the section by its heading instead.)

**AskList rendering:** a bar (`role="status"`) reading `From Ask: ${title} · ${contacts.length}` with a button `aria-label="Back to all contacts"` (×); then one `card` list. Each row: name (17px semibold) with the stage label as a small pill; second line company (or "Company" for a company ref) and `last touch ${shortDay(lastActionAt)}` or `no touch yet`, joined by " · "; third line the reason when there is one (13px, muted); at the right two small buttons: "Add to-do" (only with `onAddTodo`) and "Open". `disabled` disables the buttons.

- [ ] **Step 1: Write failing tests.**
  - `AskList.test.tsx`: `"shows the title with the count, and each contact with stage, last touch and reason"`; `"Open reports the person when the ref has one, else the member"`; `"Add to-do reports the contact; without the handler there is no button"`; `"the close button reports"`; `"disabled disables the row buttons"`; `"a reason is rendered as text"` (a reason of `<b>x</b>` appears literally and there is no `b` element).
  - `ContactsPanel.test.tsx`: `"with an Ask list the list replaces search and nothing is searched"`; `"closing the Ask list returns to search"` (state change reported with `askList: null`); `"opening a row and going Back returns to the Ask list"`.
  - `TodoPanel.test.tsx`: `"focus highlights the given rows only"`; `"a new nonce scrolls the first highlighted row into view"` (spy on `Element.prototype.scrollIntoView`); `"without focus nothing is highlighted"`.
- [ ] **Step 2: Run** the three files. Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/components/monsoon/AskList.test.tsx src/components/monsoon/ContactsPanel.test.tsx src/components/monsoon/TodoPanel.test.tsx src/components/monsoon/TodoPanelTick.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx`: pass, snapshots unchanged. `tsc` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): the Ask list in Contacts and highlighted rows in To do`.

### Task 6: `MonsoonApp` applies the view

**Files:**
- Modify: `src/components/monsoon/MonsoonApp.tsx`
- Test: `src/components/monsoon/MonsoonApp.desktop.test.tsx` (a `describe("the left pane follows the conversation")`)

**Interfaces:**
- Consumes: everything above.

**The decisions:**
- `useAsk` gets, only when `wide`: `surface: "desktop"`, `screen: () => ({ tab: mode, ...(mode === "contacts" && !contacts.open && contacts.askList ? { listTitle: contacts.askList.title, listMemberIds: contacts.askList.contacts.map((c) => c.ref.memberId) } : {}) })` (read through refs so it is current at send time), and `onView: applyView`. When not wide none of the three is passed.
- `applyView(view, estateKey, force = false): "applied" | "held" | "dropped"`, reading current state through refs:
  - `estateKey !== ` the estate now on screen, or not `wide`: `"dropped"`.
  - Held (unless `force`): the Claude key page is open; or `view.kind` is `"contacts"` or `"contact"` and `contacts.draft` is set (for `"contact"`, only when the view's target is not the profile already open); or `view.kind === "todos"` and `todos.form` is not null.
  - `"contacts"`: close the key page and Your page; `setContacts((c) => ({ ...withOpen(c, null), query: c.query, askList: { title, contacts } }))`; `setMode("contacts")`.
  - `"contact"`: close both pages; `setContacts((c) => withOpen(c, refTarget(view.ref)))` (the Ask list, if any, stays underneath); `setMode("contacts")`.
  - `"todos"`: close both pages; an open profile with no draft is closed; `setTodos((t) => ({ ...t, form: null }))` only when forced; `setTodoFocus({ bucket, ids, nonce: n + 1 })`; `setMode("todo")`.
  - Returns `"applied"`.
- `onShowView(turnId)`: finds the turn's held view. If applying would discard typing (the same conditions as "held"), `window.confirm("Discard your unsaved edits and show this?")`; on no, nothing. On yes or when nothing is in the way: `applyView(view, estateKey, true)` and the turn's `viewState` becomes `"applied"`. Passed to `AskPanel` on both layouts (the phone never has a held view).
- `TodoPanel` gets `focus={wide ? todoFocus : undefined}`; `ContactsPanel` gets `onAddTodo` (only when `estate.todos`): `setTodos` form `{ kind: "add", contact: { target: c.ref.personId ? { personId: c.ref.personId } : { memberId: c.ref.memberId }, name: c.ref.name } }` for this estate, then `setMode("todo")`.
- A CRM switch already resets `contacts` and `todos`; it also clears `todoFocus`.

- [ ] **Step 1: Write failing tests** (desktop width; `askCrm` mocked to return `{ answer, refs: [], proposals: [], view }`):
  - `"a contacts view opens Contacts with the Ask list, and the chat shows the note"`: ask from the Capture tab; the header's Contacts tab is pressed; the left pane has `From Ask: Quiet investors · 2` and both names; the pane has the action note `Showed 2 contacts in Contacts on the left`.
  - `"the question carries surface and the screen"`: first call has `surface: "desktop"` and `screen: { tab: "capture" }`; a second question asked with the list on screen has `screen.tab === "contacts"`, the title and the two member ids.
  - `"a contact view opens that profile; Back returns to the Ask list"` (`loadProfile` mocked).
  - `"a to-do view opens To do with the rows highlighted"` (`loadTodos` returns two rows; the view names one; that row has `data-highlight="true"`, the other not).
  - `"a second contacts view replaces the first list"`.
  - `"with unsaved profile edits the view is held: nothing moves, the chat says Ready on the left, and Show asks before discarding"`: open a profile, type in a profile field so a draft exists (use the field the existing profile-draft tests use), ask; the profile is still open with the typed text; the note reads `Ready on the left: 2 contacts · Quiet investors`; click Show with `window.confirm` stubbed false: still held; stubbed true: the Ask list shows and the note becomes the applied note.
  - `"a view for a CRM that is no longer on screen is dropped"`: `askCrm` resolves after the CRM select is changed (resolve the promise manually); no list, no note. (If the select is disabled while Ask is busy, assert that instead and name the test `"the CRM cannot be switched while Ask is answering, so a view always matches the screen"`.)
  - `"Add to-do on an Ask list row opens the add form for that contact"`.
  - `"on the phone layout nothing is sent and a view in the reply is ignored"`: width narrow; `askCrm` body has no `surface`; a reply carrying a view changes nothing and shows no note.
- [ ] **Step 2: Run** `npx vitest run src/components/monsoon/MonsoonApp.desktop.test.tsx -t "follows the conversation"`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run src/components/monsoon src/app/monsoon` (a 5-second timeout under load is re-run alone before it is believed). Expected: all pass, phone snapshots unchanged. `tsc` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): the left pane follows the conversation on the desktop layout`.

### Task 7: Verify and release

- [ ] **Step 1:** `npx tsc --noEmit -p .`; `npx vitest run src/components/monsoon src/app/monsoon src/lib/monsoon src/app/api/monsoon` with the database environment set (so the database tests run); `npx next build`.
- [ ] **Step 2:** `git diff origin/main --stat` lists only files named in this plan; `AskWindow.tsx`, `VoicePill.tsx`, `globals.css` untouched.
- [ ] **Step 3:** Whole-branch review by a fresh reviewer, then one fix pass (each fix with a test that failed first).
- [ ] **Step 4:** Ask Vincent for the go-ahead to release, saying what was and was not checked (the model's own use of the new tools can only be judged live). On yes: push to `main`, wait for the Vercel deployment.
- [ ] **Step 5:** Vincent tries, on desktop: "Who should I follow up with this week?", "Who's missing a to-do?", "Open <a contact>", "What's overdue?"; and checks the iPhone app is unchanged. Record the session with `wrap_up`.
