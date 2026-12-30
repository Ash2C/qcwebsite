# Monsoon Desktop Catch-up Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Monsoon desktop layout the header view switch, one Add button, and the to-do dots view with the picked to-do's card under the dots.

**Architecture:** All work is in `src/components/monsoon/`. The phone's view-switch button is lifted into its own component and drawn by both layouts. `DesktopHeader` gains the switch and an Add button with a menu. `TodoMonsoon`, `TodoCard` and `TodoPanel` each gain a desktop ("inline") way of working beside their phone one. `MonsoonApp` wires it and changes the desktop start screen.

**Tech Stack:** Next.js 15, React, TypeScript, Tailwind, Vitest + Testing Library (`npm test -- <files>`), `npx tsc --noEmit`. No lint.

**Spec:** `docs/superpowers/specs/2026-12-29-monsoon-desktop-catch-up-design.md`

## Global Constraints

- The phone layout must not change. `npm test -- src/components/monsoon/MonsoonApp.phone.test.tsx` passes without rewriting its snapshot; `git diff --ignore-cr-at-eol -- src/components/monsoon/__snapshots__` is empty at the end of every task.
- Desktop = `useWide()` true (1024px and wider). No other breakpoint is added.
- No new on-screen wording. Visible words reused: "Add", "New contact", "New to-do", "Done", "Later", "Help me do it", "Edit", "Tomorrow", "Next week", "Pick a date", "Move", "Cancel". The switch keeps `aria-label="Monsoon view"`.
- Brand: flat colour, pills, marigold the only accent in dark (blue in light), no glow or gradients; clean with little text. Use the existing `ms-*` colour classes and `styles.ts` helpers.
- No new package. No server, API or database change.
- Nothing a desktop user can do today is lost: photo capture and batch review, nudges, the done list, Ask showing a set of to-dos, Add to-do from a contact or an Ask list row.
- Work on a branch in a worktree; do not merge, push or deploy.
- Commit trailer: `Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>` (or the model that made the commit).

## Review Focus

- Left / Right / Escape while the cursor is in the Ask box, the to-do form, a date box or a select: the keys must type or move the cursor, never step or close the card (test in Task 3).
- Done on the last open to-do: the card closes and the dots show the empty state, no crash (test in Task 3).
- A to-do set shown by Ask (`focus`) while the dots view or a card is open: the list view shows with the rows highlighted (test in Task 3).
- A CRM without to-dos: no switch on To do, and Add goes straight to the capture screen with no menu (tests in Tasks 1 and 4).
- Narrowing below 1024px with a card open, and widening again: no crash, the same to-do stays open in each layout's own card (test in Task 4).

---

### Task 1: View switch component and the header's switch and Add button

**Files:**
- Create: `src/components/monsoon/ViewSwitch.tsx`
- Modify: `src/components/monsoon/DesktopHeader.tsx`, `src/components/monsoon/MonsoonApp.tsx` (only the phone top row's switch button, lines ~1480-1503, replaced by `<ViewSwitch>`)
- Test: `src/components/monsoon/DesktopHeader.test.tsx`

**Interfaces:**
- Produces: `ViewSwitch({ on, onToggle, size }: { on: boolean; onToggle(): void; size: string })` — the phone's button moved as it is (`aria-label="Monsoon view"`, `aria-pressed`, the same svg and colour classes); `size` is the size classes (`"h-11 w-11"` on the phone, `"h-10 w-10"` in the header). The phone's rendered markup must be identical to before.
- Produces: `DesktopHeader` changes:
  - `export type Mode = "todo" | "contacts"`; the tab group has two columns. `mode: Mode | null` is null also while the capture screen shows.
  - `viewSwitch?: { on: boolean; toggle(): void } | null` — drawn after the tabs when given.
  - `add: { disabled: boolean; choices: { label: string; disabled: boolean; onSelect(): void }[] }` — a filled button with a plus sign and the word "Add" (`aria-label="Add"`), after the switch. One choice: a click runs it. Two or more: `aria-haspopup="menu"`, `aria-expanded`, and a `role="menu"` `aria-label="Add"` under the button with a `menuitem` per choice. Escape closes it and returns focus to the button; a click outside closes it; choosing closes it. Empty `choices`: no button.

- [ ] **Step 1: Write failing tests in `DesktopHeader.test.tsx`**: two tabs only (no "Capture"); with `viewSwitch` a button named "Monsoon view" shows `aria-pressed` and a click calls `toggle`; without it no such button; `add` with two choices opens a menu with "New contact" and "New to-do", choosing one calls its `onSelect` and closes the menu; Escape closes it; a disabled choice cannot be chosen; `add` with one choice calls it on click and renders no menu; `add.disabled` disables the button. Update existing tests that pass `mode="capture"` or expect three tabs.
- [ ] **Step 2: Run** `npm test -- src/components/monsoon/DesktopHeader.test.tsx` — expected: the new tests fail.
- [ ] **Step 3: Create `ViewSwitch.tsx`** and use it in the phone top row of `MonsoonApp.tsx` (the done-this-week span stays where it is).
- [ ] **Step 4: Change `DesktopHeader.tsx`** to the interface above. In `MonsoonApp.tsx` make only the smallest change that compiles: pass `mode` as null for capture, an `add` with the single choice `{ label: "New contact", disabled: <the old capture tab's disabled rule>, onSelect: () => onMode-equivalent for capture }`, and no `viewSwitch`. Task 4 does the real wiring.
- [ ] **Step 5: Run** `npm test -- src/components/monsoon/DesktopHeader.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx` and `npx tsc --noEmit` — expected: pass, phone snapshot unchanged. `MonsoonApp.desktop.test.tsx` tests that click the "Capture" tab may fail until Task 4; list them in the report.
- [ ] **Step 6: Commit** `feat(monsoon): header view switch and Add button for the desktop layout`

### Task 2: The dots view and the to-do card in their desktop form

**Files:**
- Modify: `src/components/monsoon/TodoMonsoon.tsx`, `src/components/monsoon/TodoCard.tsx`
- Test: `src/components/monsoon/TodoCard.test.tsx`; create `src/components/monsoon/TodoMonsoon.test.tsx` if none covers it

**Interfaces:**
- Produces: `TodoMonsoon` new optional props `direct?: boolean`, `openId?: string | null`, `onClose?(): void`. With `direct`: a click on a dot calls `onOpen(id)`, or `onClose()` when it is `openId`; `aria-pressed` is true for `openId` only; the floating name button is not drawn; the page swipe is off (`usePageSwipe(..., false)`); the root has no `min-h-[55dvh]`. Without `direct` everything is as now.
- Produces: `TodoCard` new optional prop `inline?: boolean`. With `inline`: the root is a `<section data-todo-card>` using the `card` style in the page flow (not `fixed`, no `data-full-bleed`, no swipe handlers, no `max-w-md`), no `RunBar`, the title at `text-[22px]`, action buttons at ordinary size (not the 60px ones), the Ask button never drawn, and beside "n of total" two buttons `aria-label="Previous to-do"` and `aria-label="Next to-do"` calling `onPrev` / `onNext`, disabled at the first / last (`index === 0`, `index === total - 1`). The close button keeps its label "Back to To do". Everything else (due line, contact link, `TodoHelp`, Done / "Sent, done", Later with its options and Move, Edit, `notices`, `undo`, `children`) behaves as on the phone. Without `inline` the markup is unchanged.

- [ ] **Step 1: Write failing tests.** TodoMonsoon direct: a dot click calls `onOpen` with its id and draws no "Open: …" button; a click on the `openId` dot calls `onClose`; only that dot is pressed. TodoCard inline: no element with `data-full-bleed`; Previous disabled at index 0, Next disabled at the last, each calls its handler otherwise; no "Ask Monsoon" button even with `onAsk`; Done, Later → Tomorrow, Help me do it and Edit call what they call on the phone.
- [ ] **Step 2: Run** `npm test -- src/components/monsoon/TodoCard.test.tsx src/components/monsoon/TodoMonsoon.test.tsx` — expected: new tests fail.
- [ ] **Step 3: Implement both.** Share the card's body between the two forms so the phone's classes are not touched.
- [ ] **Step 4: Run** the same tests plus `src/components/monsoon/MonsoonApp.phone.test.tsx` and `npx tsc --noEmit` — expected: pass.
- [ ] **Step 5: Commit** `feat(monsoon): to-do dots and card in an in-page form`

### Task 3: The To do panel on desktop

**Files:**
- Modify: `src/components/monsoon/TodoPanel.tsx`
- Test: `src/components/monsoon/TodoPanelView.test.tsx`

**Interfaces:**
- Consumes: Task 2's `TodoMonsoon` (`direct`, `openId`, `onClose`) and `TodoCard` (`inline`).
- Produces: `TodoPanel` new optional prop `inline?: boolean` (the desktop passes it with `monsoon`). With `monsoon && inline` and the Monsoon view on:
  - The panel draws `TodoMonsoon` (`direct`, `openId={view.card ?? null}`, `onClose` clears the card) and, when a card is open, `TodoCard inline` directly under it, then the usual bars. It does not return the card alone.
  - Card handlers are the phone's, except `onPrev` at the first card does nothing and no `onAsk` is passed. No slide animation (`from={null}`).
  - While a card is open, a `keydown` listener on `document`: ArrowLeft → previous, ArrowRight → next, Escape → close. It does nothing when the event target is an `input`, `textarea`, `select` or `contenteditable`, when a modifier key is held, or while the tick sheet is open.
  - A new `focus.nonce` while the view is Monsoon sets `view: "list", card: null`, so the highlighted rows show.
  - Done / Later go to the next card as on the phone; after the last one the card closes.
- The Add button at the top of the list stays behind `monsoon === false` as now (the desktop will pass `monsoon`, so it no longer shows there).

- [ ] **Step 1: Write failing tests in `TodoPanelView.test.tsx`** (render with `monsoon inline`): the dots and no card at first; a dot click shows the card under the dots with the dots still on screen; clicking the same dot closes it; Next / ArrowRight step forward, ArrowLeft back, Escape closes; ArrowRight typed in a text box inside the page does not step; Done on a card ticks it and shows the next card; Done on the only open to-do closes the card and shows the empty words; a new `focus` nonce switches to the list with `data-highlight="true"` rows; Edit opens the form and saving returns to the dots.
- [ ] **Step 2: Run** `npm test -- src/components/monsoon/TodoPanelView.test.tsx` — expected: new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- src/components/monsoon/TodoPanelView.test.tsx src/components/monsoon/TodoPanel.test.tsx src/components/monsoon/MonsoonApp.phone.test.tsx` and `npx tsc --noEmit` — expected: pass.
- [ ] **Step 5: Commit** `feat(monsoon): to-do dots with the card under them on the desktop layout`

### Task 4: Wire the desktop layout in MonsoonApp

**Files:**
- Modify: `src/components/monsoon/MonsoonApp.tsx`, `src/components/monsoon/ContactsPanel.tsx` (only if needed to stop drawing its own chip)
- Test: `src/components/monsoon/MonsoonApp.desktop.test.tsx`

**Interfaces:**
- Consumes: Task 1's `DesktopHeader` props and `ViewSwitch`; Task 3's `TodoPanel inline`.
- Changes in `MonsoonApp.tsx`:
  - `viewSwitch` is worked out for both layouts. On desktop the To do case does not require `!todos.card`. The phone's conditions are unchanged. The header gets `{ on, toggle }`.
  - `TodoPanel`: `monsoon` always, `inline={wide}`, `onAsk` only on the phone.
  - `ContactsPanel`: `viewSwitchOutside` true on both layouts (its own "Monsoon view" chip is no longer drawn on desktop); `searchOnDemand` and `fullBleed` stay phone only.
  - Header `add`: disabled as the phone's Add (`addLocked`, plus `pageWriting`); choices "New contact" (`newContact`, disabled by `addLocked`) and, when `estate?.todos`, "New to-do" (`newTodo`, disabled by `tabLocked`). No estate: the single "New contact" choice.
  - Header `mode`: null when a page is open or the mode is capture.
  - Start screen: the first CRM pick sets To do on both layouts when `pick.available && pick.todos` (drop the desktop exception and any import it leaves unused).
- [ ] **Step 1: Update and add tests in `MonsoonApp.desktop.test.tsx`**: the app opens on To do with the dots for a CRM with to-dos, and on the capture screen for one without; Add → "New contact" shows "Snap or choose a photo" with no tab pressed, and a tab leaves it; Add → "New to-do" opens the to-do form; a CRM without to-dos has Add going straight to capture and no "Monsoon view" switch on To do; the header switch toggles Contacts between the Monsoon view and the list and To do between dots and list; exactly one "Monsoon view" button exists on desktop Contacts; a dot click opens the card inside `desktop-left` with the Ask pane still present; narrowing below 1024px with a card open and widening again keeps that to-do open without error; existing tests that used the Capture tab, the capture start screen or the Contacts chip are changed to the new routes (the `toList` helper keeps working through the header switch). "a to-do view opens To do with the rows highlighted" still passes.
- [ ] **Step 2: Run** `npm test -- src/components/monsoon/MonsoonApp.desktop.test.tsx` — expected: new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- src/components/monsoon` and `npx tsc --noEmit`, then `npm run build` — expected: all pass apart from failures that also fail on `main` (name each in the report with the proof); phone snapshot unchanged.
- [ ] **Step 5: Commit** `feat(monsoon): desktop opens on To do with the view switch and Add in the header`
