# Monsoon Desktop Layout (step 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On screens 1024px and wider, Monsoon shows a header bar, the current panel in a left pane and Ask always open in a right pane; narrower screens render exactly what they render today.

**Architecture:** `MonsoonApp` keeps all state. A `useWide()` hook picks the layout. When wide, `MonsoonApp` renders the same panel elements inside a new `DesktopShell` (header slot, left pane, right pane) and the same `AskPanel` inside a new `AskPane` instead of `AskWindow`. The phone branch's JSX output does not change; a snapshot test written first guards it.

**Tech Stack:** Next.js 15 App Router, React 19, TypeScript, Tailwind 3.4, vitest + @testing-library/react (jsdom, `// @vitest-environment jsdom` on line 1 of every component test).

**Spec:** `docs/superpowers/specs/2026-11-29-monsoon-desktop-design.md` (sections 1 and 2; sections 3 to 5 are later steps and out of scope here).

**Worktree:** `C:\Dev\Quantcloud\QCwebsite\.worktrees\monsoon-desktop`, branch `monsoon-desktop`. All paths below are relative to it. `node_modules` is not installed there: before the first task, create a junction to `..\monsoon-ask-float\node_modules` (PowerShell `New-Item -ItemType Junction`).

## Global Constraints

- Two panes from 1024px (`(min-width: 1024px)`); below it the phone layout, untouched. Until the width is known, render the phone layout.
- The phone branch's rendered markup must not change. Never update `MonsoonApp.phone.test.tsx` snapshots after Task 1; a snapshot diff is a bug in the change.
- No change to `AskWindow.tsx`, `VoicePill.tsx`, `TodoPanel.tsx`, `ContactsPanel.tsx`, `ProfileView.tsx`, `globals.css`, or any file under `src/lib` or `src/app/api`.
- Branding from existing values only: canvas `bg-[#f2f2f7] dark:bg-[#07090C]`, cards via `card` from `styles.ts`, accent `#0E7FA6` / dark `#6AE6FF` with `#04121A` text, lines `border-black/10 dark:border-white/10`. Theme follows `prefers-color-scheme` (Tailwind `dark:`), as today.
- Stage files by path; never `git add -A`. Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Do not push; release is Task 7 and needs Vincent's go-ahead.
- Route files export only handlers (none are touched here). `npx tsc --noEmit -p .` and `npx next build` must pass before release.
- Copy is plain and British-neutral, no em dashes.

## Review Focus

1. Resizing across 1024px mid-conversation: the Ask conversation, the typed draft and the capture form's text are all still there in the other layout. (Task 6 test.)
2. Enter in the Ask box sends on desktop; Shift+Enter makes a new line; Enter that ends an input-method composition does not send; on the phone Enter still only makes a new line. (Task 5 tests.)
3. Ask busy or the page busy: header tabs, CRM switcher and menu items are disabled under the same conditions as the phone's controls, so two writes never run at once. (Task 6 test.)
4. No usable CRM (`estate` undefined or unavailable): no Ask pane, the left pane takes the full width, nothing throws. (Task 6 test.)
5. Ctrl+K / Cmd+K with the cursor in a left-pane field that has text: focus moves to the Ask box and the field keeps its text; with a menu open it still works. (Task 3 and Task 6 tests.)

---

### Task 1: Guard the phone layout with snapshots

**Files:**
- Create: `src/components/monsoon/MonsoonApp.phone.test.tsx`
- Created by the run: `src/components/monsoon/__snapshots__/MonsoonApp.phone.test.tsx.snap`

**Interfaces:**
- Produces: the snapshot file every later task must leave passing unchanged.

- [ ] **Step 1: Write the test.** Copy the `vi.mock("./api")`, `vi.mock("./image")`, `vi.mock("./askDevice")` blocks, `ESTATES`, `signedIn`, `ready`, `memoryStorage`, `beforeEach` and `afterEach` from `MonsoonApp.test.tsx` (same values). `loadTodos` resolves `{ status: 200, body: { ready: true, open: [], done: [] } }`; the contacts list mock resolves an empty list (use the same resolved value `MonsoonApp.test.tsx` uses for an empty Contacts tab). No `matchMedia` stub (jsdom has none, so the layout is the phone's). Four tests, each ending `expect(container.innerHTML).toMatchSnapshot()`:
  - `"capture screen"`: render, `await ready()`.
  - `"to do tab"`: click "To do", wait for `/Nothing to do yet/`.
  - `"contacts tab"`: click "Contacts", wait for its search box.
  - `"ask window open"`: click "Ask Monsoon", wait for the text "Try asking".

- [ ] **Step 2: Run it twice.** `npx vitest run src/components/monsoon/MonsoonApp.phone.test.tsx` . Expected: first run writes 4 snapshots and passes; second run passes with `4 passed` and writes nothing. If the second run differs, find the unstable value (an id or a date) and make the test's data fix it; do not loosen the assertion.

- [ ] **Step 3: Commit** the test and the `.snap` file: `test(monsoon): snapshot the phone layout before the desktop work`.

### Task 2: `useWide` and the "pane" footprint

**Files:**
- Create: `src/components/monsoon/useWide.ts`, `src/components/monsoon/useWide.test.tsx`
- Modify: `src/components/monsoon/UndoBar.tsx` (the `AskFootprint` type and `ABOVE`), `src/components/monsoon/MonsoonApp.tsx` (`ROOM_FOR_ASK` only)

**Interfaces:**
- Produces: `export const WIDE_QUERY = "(min-width: 1024px)"`; `export function useWide(): boolean` (false until known, false where `window.matchMedia` is missing, follows `change` events, removes its listener on unmount). `AskFootprint = "pill" | "bar" | "window" | "pane"`; `ABOVE.pane = "bottom-4"`; `ROOM_FOR_ASK.pane = "pb-6"`.

- [ ] **Step 1: Write failing tests** in `useWide.test.tsx` with a fake `matchMedia` (an object with `matches`, `addEventListener`, `removeEventListener`, and a helper that flips `matches` and calls the listeners):
  - `"is false when matchMedia is missing"`.
  - `"is true when the query matches"`: stub `matches: true`; assert the stub was called with `"(min-width: 1024px)"`.
  - `"follows a change"`: start false, flip to true inside `act`, expect true; flip back, expect false.
  - `"removes its listener on unmount"`.
- [ ] **Step 2: Run** `npx vitest run src/components/monsoon/useWide.test.tsx`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `useWide`**, add `"pane"` to `AskFootprint`, `ABOVE` and `ROOM_FOR_ASK`.
- [ ] **Step 4: Run** the new test, `UndoBar` tests and the phone snapshots: `npx vitest run src/components/monsoon/useWide.test.tsx src/components/monsoon/TodoPanel.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx`. Expected: all pass. `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): useWide and a pane footprint for the desktop layout`.

### Task 3: `DesktopShell` and `AskPane`

**Files:**
- Create: `src/components/monsoon/DesktopShell.tsx`, `src/components/monsoon/AskPane.tsx`, `src/components/monsoon/DesktopShell.test.tsx`, `src/components/monsoon/AskPane.test.tsx`

**Interfaces:**
- Produces:
  - `DesktopShell({ header, ask, children, style }: { header: React.ReactNode; ask: React.ReactNode | null; children: React.ReactNode; style?: React.CSSProperties })`.
  - `AskPane({ looking, children }: { looking: string | null; children: React.ReactNode })`.
  - `export const ASK_INPUT_ID = "ask-input"` in `AskPane.tsx` (the id `AskPanel`'s textarea already has).

**Structure (the decisions):**
- `DesktopShell` root: `flex h-dvh flex-col overflow-hidden` on the canvas colours and text colours `Shell` uses. First child `<UpdateBanner />`, then `header`, then a grid that fills the rest (`min-h-0 flex-1`): with `ask`, columns `minmax(0,2fr) minmax(320px,1fr)`; with `ask === null`, one column.
- Left pane: an outer `div` with `data-testid="desktop-left"` and classes `relative min-h-0 overflow-hidden transform-gpu`, containing a scroller `div` (`h-full overflow-y-auto`) that holds `children`. The `transform-gpu` is deliberate: it makes the outer div the containing block for `position: fixed` descendants (the Undo bar, the tick sheet), so they sit inside the left pane and do not scroll with it. Say so in a comment. The scroller must not itself be positioned or transformed.
- Right pane: `aside` with `aria-label="Ask Monsoon"`, `min-h-0 border-l` line colour, holding `ask`.
- `AskPane`: a column filling the aside. A title row: `<h2>` "Ask Monsoon" (15px semibold) and, right-aligned, the hint text `Ctrl K` (`⌘K` when `navigator.platform` starts with "Mac"); under it `looking` as a 13px muted line when not null. Then a scroller (`min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-2`, `flex flex-col`) holding `children`, the same classes `AskWindow` gives its body, so `AskPanel`'s sticky question bar and `-mx-4` line up.
- `AskPane` listens on `document` for `keydown` with `(e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k"`: `preventDefault()`, then `document.getElementById(ASK_INPUT_ID)?.focus()`. Listener removed on unmount.

- [ ] **Step 1: Write failing tests.**
  - `DesktopShell.test.tsx`: `"renders header, children in the left pane and ask in an aside named Ask Monsoon"`; `"with ask null there is no aside"`; `"the left pane is the containing block for fixed children"` (`getByTestId("desktop-left")` has class `transform-gpu` and its only child has `overflow-y-auto` and no `relative`/`transform` class).
  - `AskPane.test.tsx`: `"shows the title and the looking line"`; `"no looking line when null"`; `"Ctrl+K focuses the question box"` (render a `<textarea id="ask-input" />` as child and an `<input aria-label="Name" defaultValue="Jane" />` beside the pane; focus Name, fire `keydown` `{ key: "k", ctrlKey: true }` on `document`; expect the textarea focused, Name's value still "Jane", and the event's default prevented); `"Cmd+K works too"`; `"plain k does nothing"`; `"stops listening when unmounted"`.
- [ ] **Step 2: Run** both test files. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement** both components.
- [ ] **Step 4: Run** both test files: pass. `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): DesktopShell and AskPane, the two-pane frame`.

### Task 4: `DesktopHeader`

**Files:**
- Create: `src/components/monsoon/DesktopHeader.tsx`, `src/components/monsoon/DesktopHeader.test.tsx`

**Interfaces:**
- Produces:

```ts
export type Mode = "capture" | "todo" | "contacts";
export default function DesktopHeader(props: {
  mode: Mode | null;                       // null: no tab pressed (Your page or Claude key is open)
  onMode(m: Mode): void;
  modeDisabled(m: Mode): boolean;
  estates: { key: string; label: string; available: boolean }[];
  estateKey: string | undefined;
  onEstate(key: string): void;
  estateDisabled: boolean;
  chip: React.ReactNode;                   // the ClaudeChip element, built by MonsoonApp
  personName: string | null;
  menu: { label: string; onSelect(): void }[];   // empty: the name is plain text
  menuDisabled: boolean;
}): React.JSX.Element
```

**Structure:**
- `<header>` row: `MonsoonLogo` (`h-7`), then the Mode group with the phone's exact markup and classes (`role="group"`, `aria-label="Mode"`, three buttons with `aria-pressed`, labels "Capture", "To do", "Contacts") but `inline-grid` with each button `px-5`; a spacer; then the CRM switcher, `chip`, and the name.
- CRM switcher: rendered only when `estates.length > 1`. A native `<select aria-label="CRM">`, value `estateKey`, one `<option>` per estate; an unavailable estate's option is `disabled` and labelled `"<label> (unavailable)"`. `disabled={estateDisabled}`. `onChange` calls `onEstate(key)`.
- Name: with `menu.length === 0`, plain text. Otherwise a button (`aria-haspopup="menu"`, `aria-expanded`, label `personName`, disabled by `menuDisabled`) opening a `role="menu"` list of `role="menuitem"` buttons. Selecting an item closes the menu and calls `onSelect`. Escape and a pointer-down outside close it; Escape returns focus to the name button. `personName === null` renders no name and no menu.

- [ ] **Step 1: Write failing tests:**
  - `"shows the three tabs and marks the current one"` (`mode="todo"`: To do `aria-pressed="true"`, the others false).
  - `"no tab is pressed when mode is null"`.
  - `"a tab click reports the mode; a disabled tab does not"` (`modeDisabled: m => m === "contacts"`).
  - `"one CRM shows no switcher"`; `"several CRMs show a select named CRM with the current one chosen"`; `"choosing another CRM reports its key"`; `"an unavailable CRM is a disabled option labelled (unavailable)"`; `"estateDisabled disables the select"`.
  - `"the name opens a menu of the given items; choosing one calls it and closes the menu"`.
  - `"Escape closes the menu and returns focus to the name"`; `"a click outside closes the menu"`.
  - `"menuDisabled disables the name button"`; `"with no menu items the name is plain text"`; `"no name, no menu"`.
  - `"renders the chip it is given"`.
- [ ] **Step 2: Run** the test file. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `DesktopHeader`.
- [ ] **Step 4: Run** the test file: pass. `tsc` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): DesktopHeader with tabs, CRM switcher and the name menu`.

### Task 5: `AskPanel` options for the desktop

**Files:**
- Modify: `src/components/monsoon/AskPanel.tsx`
- Test: `src/components/monsoon/AskPanel.test.tsx` (add a `describe("desktop options")`)

**Interfaces:**
- Produces: two optional props on `AskPanel`, both absent on the phone:
  - `enterSends?: boolean`: Enter in the question box sends (same path and same guards as the Ask button: not when `busy`, `blocked` or the draft is blank); Shift+Enter inserts a new line; an Enter with `e.nativeEvent.isComposing` true, or `e.keyCode === 229`, does nothing special.
  - `starters?: string[]`: replaces the built-in `SUGGESTIONS` list in the "Try asking" block (the viewing and `suggested` entries still come first, de-duplicated as today).
- Exports from `AskPanel.tsx`: `export const DESKTOP_STARTERS = ["Who should I follow up with this week?", "Who's missing a to-do?", "Summarise the pipeline", "Tell me about "]` and `export const DESKTOP_STARTERS_NO_TODOS` (the same without the to-do line).

- [ ] **Step 1: Write failing tests** (use the file's existing render helper):
  - `"with enterSends, Enter sends the question"` (type "Who is warm?", press Enter, expect the ask mock called with that text and the box empty).
  - `"with enterSends, Shift+Enter makes a new line and sends nothing"`.
  - `"with enterSends, Enter during composition sends nothing"` (`fireEvent.keyDown(box, { key: "Enter", isComposing: true })`).
  - `"with enterSends, Enter on a blank box or while blocked sends nothing"`.
  - `"without enterSends, Enter sends nothing"`.
  - `"starters replace the built-in suggestions"` (pass `["Who's missing a to-do?"]`; that button shows, "Who should I chase this week?" does not).
  - `"without starters the built-in suggestions show"`.
- [ ] **Step 2: Run** `npx vitest run src/components/monsoon/AskPanel.test.tsx -t "desktop options"`. Expected: FAIL.
- [ ] **Step 3: Implement** the two props. No other change to `AskPanel`'s markup.
- [ ] **Step 4: Run** `npx vitest run src/components/monsoon/AskPanel.test.tsx src/components/monsoon/AskPanel.guard.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx`. Expected: all pass, snapshots unchanged.
- [ ] **Step 5: Commit**: `feat(monsoon): Ask box can send on Enter and take its own starter questions`.

### Task 6: Wire the desktop layout into `MonsoonApp`

**Files:**
- Modify: `src/components/monsoon/MonsoonApp.tsx`
- Create: `src/components/monsoon/MonsoonApp.desktop.test.tsx`

**Interfaces:**
- Consumes: `useWide` (Task 2); `DesktopShell`, `AskPane` (Task 3); `DesktopHeader`, `Mode` (Task 4); `enterSends`, `starters`, `DESKTOP_STARTERS`, `DESKTOP_STARTERS_NO_TODOS` (Task 5); footprint `"pane"` (Task 2).

**The decisions:**
- `const wide = useWide()` beside the other hooks. `const paned = wide && !!estate` (the Ask pane exists only with a CRM, as the Ask button does today).
- Footprint: `paned ? "pane" : <today's expression>`. `roomForAsk` follows from `ROOM_FOR_ASK`.
- `askExpanded` (the rule that withdraws a "Run research" request when Ask covers Contacts) becomes `!wide && askOpen && !askCollapsed`: a pane covers nothing.
- When `wide`: do not render `askWindow` or `askButton`. Build the same `<AskPanel …/>` element as today with `minimised={false}`, `enterSends`, `starters={estate.todos ? DESKTOP_STARTERS : DESKTOP_STARTERS_NO_TODOS}` and `focusOnOpen={focusAsk}`; wrap it in `<AskPane looking={lookingLine(prepared ?? viewing)}>`. `openAsk`, `closeAsk`, `prepare`, `askAbout` and the rest are unchanged; on desktop `askOpen` simply has no visible effect. Pass `windowOpen: wide || askOpen` to `useAskVoiceWiring`.
- `frame(main)` when `wide`: the same `AskPageContext.Provider` (with `above: "pane"` when paned), then `<DesktopShell header={<DesktopHeader …/>} ask={paned ? askPane : null}>{main}</DesktopShell>`. When not wide: exactly today's JSX.
- `main`'s class, in all three places it is built (Claude key page, Your page, the main screen): when `wide` it is `"mx-auto flex min-h-full w-full max-w-3xl flex-col gap-4 px-4 pb-6 pt-6"`; otherwise today's string, character for character. Keep `px-4`: the capture Save bar's `-mx-4` depends on it.
- On the main screen, the three top blocks (logo and Claude chip row; name and estates row; the Mode group) render only when `!wide`. The header shows them on desktop.
- `DesktopHeader` props:
  - `mode`: `keyOpen || userOpen ? null : mode`.
  - `onMode(m)`: `setKeyOpen(false); setUserOpen(false);` then exactly what the phone's tab `onClick` does (including "Contacts tapped while a contact is open goes back to the list").
  - `modeDisabled(m)`: the phone tab's `disabled` expression for `m`.
  - `estates`, `estateKey`, `onEstate(key)` → `chooseEstate` with that estate; `estateDisabled`: the phone estate button's `disabled` expression without its `!e.available` part.
  - `chip`: the same `<ClaudeChip …/>` element the phone builds.
  - `personName`; `menu`: when `estate?.available`, `[{ label: "Your page", onSelect: () => { setKeyOpen(false); setUserOpen(true); } }, { label: "Import contacts", onSelect: open Your page and start an import the way `UserPanel`'s own import button does (the handler that sets a new `ImportJob`) }, { label: "Claude key", onSelect: () => { setUserOpen(false); setKeyOpen(true); } }]`; otherwise `[{ label: "Claude key", … }]`.
  - `menuDisabled`: the phone name button's `disabled` expression.
- The loading, failed and locked screens are unchanged in both layouts (they still use `Shell`).

- [ ] **Step 1: Write failing tests** in `MonsoonApp.desktop.test.tsx`. Same mocks and helpers as Task 1, plus a `matchMedia` stub whose `matches` starts true and can be flipped (the helper from Task 2's test). Tests:
  - `"shows the header, the panel on the left and Ask open on the right"`: after `ready()`, a `banner` (the `<header>`) holds the Mode group; `getByRole("complementary", { name: "Ask Monsoon" })` holds the text "Try asking" and the question box; there is no button named "Ask Monsoon" (the floating button) and no dialog named "Ask".
  - `"the desktop starters show, and the to-do one only for a CRM with to-dos"`.
  - `"a tab in the header switches the left pane"` (click "To do" in the header; `/Nothing to do yet/` appears inside `getByTestId("desktop-left")`).
  - `"Enter in the Ask box sends the question"` (the ask mock is called).
  - `"Ctrl+K moves the cursor to the Ask box and the Name field keeps its text"` (type "Jane" in Name first).
  - `"the name menu opens Your page and Claude key in the left pane; a tab returns to the panel"`.
  - `"while Ask is answering, header tabs other than the current one, the CRM select and the name menu are disabled"` (ask mock returns a never-settling promise).
  - `"with no usable CRM there is no Ask pane"` (estates all `available: false`): no `complementary` region; the left pane still renders.
  - `"narrowing below 1024px keeps the conversation, the Ask draft and the capture form"`: on desktop ask a question (mock answers "Jane is warm."), type "next q" in the Ask box, type "Jane Tan" in Name; flip `matchMedia` to false inside `act`; expect Name still "Jane Tan", and after clicking the "Ask Monsoon" button the dialog shows "Jane is warm." and the box holds "next q". Then flip back to true and expect the same in the pane.
  - `"the Undo bar sits inside the left pane"`: on To do with one open to-do (no contact), tick it; the `status` element holding "Undo" is inside `getByTestId("desktop-left")` and has class `bottom-4`.
- [ ] **Step 2: Run** `npx vitest run src/components/monsoon/MonsoonApp.desktop.test.tsx`. Expected: FAIL (no header, no complementary region).
- [ ] **Step 3: Implement** the wiring in `MonsoonApp.tsx`.
- [ ] **Step 4: Run** `npx vitest run src/components/monsoon src/app/monsoon`. Expected: every file passes, including `MonsoonApp.phone.test.tsx` with its snapshots unchanged (if vitest reports a snapshot as "obsolete" or "written", something is wrong: stop and fix). `npx tsc --noEmit -p .` clean.
- [ ] **Step 5: Commit**: `feat(monsoon): the two-pane desktop layout with Ask always open on the right`.

### Task 7: Verify and release

- [ ] **Step 1: Full check.** `npx tsc --noEmit -p .`; `npx vitest run src/components/monsoon src/app/monsoon src/lib/monsoon src/app/api/monsoon` (all pass; one timeout under load is re-run alone before it is believed); `npx next build` (compiles).
- [ ] **Step 2: Look at it.** `git diff origin/main --stat` lists only the files named in this plan. Confirm `git diff origin/main -- src/components/monsoon/AskWindow.tsx src/components/monsoon/VoicePill.tsx src/components/monsoon/TodoPanel.tsx src/components/monsoon/ContactsPanel.tsx src/app/globals.css` is empty.
- [ ] **Step 3: Ask Vincent for the go-ahead to release**, saying what was and was not checked (no real-browser check has been run). On yes: `git fetch`, rebase onto `origin/main` if it moved and re-run Step 1, then `git push origin HEAD:main`, wait for the Vercel production deployment to be Ready.
- [ ] **Step 4: Vincent checks** in a desktop browser (both themes, a window dragged narrower and wider than 1024px) and on his iPhone home-screen app (To do scrolls to the end, Ask button and voice pill as before). A phone regression is reverted at once with `git revert`.
- [ ] **Step 5: Record** the session with the `wrap_up` tool (project `monsoon`).
