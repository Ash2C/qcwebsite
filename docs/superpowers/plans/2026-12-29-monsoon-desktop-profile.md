# Monsoon Desktop Profile Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Monsoon desktop layout: show the done-this-week count in the header, close a contact back to where it was opened from, and lay the open contact out in two columns on wide windows.

**Architecture:** All work is in `src/components/monsoon/`. `MonsoonApp` already tracks `contactFrom` for the phone; desktop starts using it and passes a back label down through `ContactsPanel` to `ProfileView`. `DesktopHeader` gains a count. `ProfileView` gains a `columns` form that is CSS only (Tailwind `xl:`), so nothing remounts when the window crosses 1280px.

**Tech Stack:** Next.js 15, React 19, TypeScript, Tailwind 3.4 (no container-query plugin), Vitest + Testing Library (`npm test -- <files>`), `npx tsc --noEmit`. No lint.

**Spec:** `docs/superpowers/specs/2026-12-29-monsoon-desktop-profile-design.md`

## Global Constraints

- The phone layout must not change. `npm test -- src/components/monsoon/MonsoonApp.phone.test.tsx` passes without rewriting its snapshot (never run vitest with `-u`); `git diff --ignore-cr-at-eol -- src/components/monsoon/__snapshots__` is empty at the end of every task.
- Desktop = `useWide()` true (1024px and wider). Two columns only from Tailwind's `xl:` breakpoint (1280px). No other breakpoint, no new package.
- On-screen words: the count is `✓N` with the tooltip `N done in the last 7 days` (the phone's). Back links are exactly `‹ Contacts`, `‹ To do`, `‹ Back`. No other new wording.
- Brand: flat colour, pills, marigold the only accent in dark (blue in light), no glow or gradients. Use existing `ms-*` classes and `styles.ts` helpers.
- No server, API or database change.
- Nothing on the profile becomes unreachable on desktop. Its edit form, loading and failed states stay single column.
- Work on a branch in a worktree; do not merge, push or deploy. Never run `scripts/monsoon/admin.ts` (it connects to the live accounts database even for `help`).
- Commit trailer: `Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>` (or the model that made the commit).

## Review Focus

- A contact opened from To do with a card open, then closed: To do shows with the same card still open (test in Task 1).
- A contact opened from the capture screen with text typed in the form, then closed: the capture screen shows with the text kept (test in Task 1).
- A header tab chosen while a contact opened from To do is showing: the origin is forgotten, and a later Back goes to the Contacts list (test in Task 1).
- A contact opened from another contact's People list, after coming from To do: Back still returns to To do, not to a dead end (test in Task 1).
- The profile's edit form and its loading / failed states with `columns`: single column, nothing lost (test in Task 2).

---

### Task 1: Done count in the header; closing a contact returns to where it was opened from

**Files:**
- Modify: `src/components/monsoon/DesktopHeader.tsx`, `src/components/monsoon/MonsoonApp.tsx`, `src/components/monsoon/ContactsPanel.tsx`, `src/components/monsoon/ProfileView.tsx`
- Test: `src/components/monsoon/DesktopHeader.test.tsx`, `src/components/monsoon/MonsoonApp.desktop.test.tsx`, `src/components/monsoon/ProfileView.test.tsx`

**Interfaces:**
- Produces: `DesktopHeader` new optional prop `doneWeek?: number`. When above 0, a `<span data-done-week title="N done in the last 7 days">✓N</span>` (the phone's classes) is drawn directly after the Add button. Nothing before it in the header moves.
- Produces: `ProfileView` new optional prop `backLabel?: string`, default `"‹ Contacts"`: the text of the desktop back link (the non-`fullBleed` one). The phone's close button is untouched.
- Produces: `ContactsPanel` new optional prop `backLabel?: string`, passed to `ProfileView`.
- Changes in `MonsoonApp.tsx`:
  - The header gets `doneWeek` = the existing `viewSwitch.done` (To do, Monsoon view on), else 0.
  - `openContact` records `contactFrom` on both layouts when `mode !== "contacts"` (today only when `!wide`). `onClosed` already returns to it; `goTo` already forgets it.
  - On desktop only, `ContactsPanel` gets `backLabel`: `"‹ To do"` when `contactFrom === "todo"`, `"‹ Back"` when `contactFrom === "capture"`, otherwise nothing (the default shows).

- [ ] **Step 1: Write failing tests.** `DesktopHeader.test.tsx`: `doneWeek={3}` shows `✓3` with its title after the Add button; 0 or absent shows none. `ProfileView.test.tsx`: the back link reads `backLabel` when given, `‹ Contacts` otherwise. `MonsoonApp.desktop.test.tsx`: the count shows on To do in the Monsoon view with done to-dos in the last 7 days and not in the list view or on Contacts; the four Review Focus cases for Task 1; a contact opened from the Contacts list still shows `‹ Contacts` and Back shows the list.
- [ ] **Step 2: Run** `npm test -- src/components/monsoon/DesktopHeader.test.tsx src/components/monsoon/ProfileView.test.tsx src/components/monsoon/MonsoonApp.desktop.test.tsx` — expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- src/components/monsoon` and `npx tsc --noEmit` — expected: pass (one known unhandled timer error from `ContactsPanel.tsx:316` predates this work); phone snapshot unchanged.
- [ ] **Step 5: Commit** `feat(monsoon): done count in the desktop header; a contact closes back to where it was opened`

### Task 2: Two-column contact on wide windows

**Files:**
- Modify: `src/components/monsoon/ProfileView.tsx`, `src/components/monsoon/ContactsPanel.tsx`, `src/components/monsoon/MonsoonApp.tsx`
- Test: `src/components/monsoon/ProfileView.test.tsx`, `src/components/monsoon/MonsoonApp.desktop.test.tsx`

**Interfaces:**
- Consumes: Task 1's `backLabel` (unchanged by this task).
- Produces: `ProfileView` new optional prop `columns?: boolean`. `ContactsPanel` passes `columns={!fullBleed}`. With `columns`, on the loaded read view only:
  - The root carries `data-columns`. From `xl:` the page is two columns: the back row spans both; the left column (`data-profile-main`) holds everything the page has today except the timeline, in today's order (name and chips, nudge, to-dos, actions, details, notes, people); the right column (`data-profile-side`) holds the timeline section with its "Show all" button.
  - From `xl:` the right column sticks to the top of the scrolling pane and scrolls on its own when taller than the pane (`sticky`, a max height from the viewport, `overflow-y-auto`).
  - Below `xl:` the rendered page looks as it does today (single column, timeline between the actions and the details).
  - The same elements are used at every width (CSS only): nothing is remounted or duplicated, and each section appears once in the DOM.
  - The edit form, loading and failed states are unchanged.
- Without `columns` (the phone's `fullBleed`) the markup is character-identical to before this task.
- `MonsoonApp.tsx`: the desktop `mainClass` uses `xl:max-w-5xl` in place of `max-w-3xl` while Contacts shows an open contact and no page (key, Your page, Groups) is open. Every other screen keeps `max-w-3xl`.

- [ ] **Step 1: Write failing tests.** `ProfileView.test.tsx`: with `columns`, `data-columns` is on the root, the timeline heading is inside `data-profile-side`, the name, the To do section, the action buttons, details, notes and people are inside `data-profile-main`, each heading appears exactly once, and "Show all N" still expands the timeline; with `columns` the edit form and the loading and failed states have no `data-profile-side`; with `fullBleed` there is no `data-columns`. `MonsoonApp.desktop.test.tsx`: `<main>` has `xl:max-w-5xl` with a contact open and `max-w-3xl` on the contact list, on To do, and with Your page open over a contact.
- [ ] **Step 2: Run** `npm test -- src/components/monsoon/ProfileView.test.tsx src/components/monsoon/MonsoonApp.desktop.test.tsx` — expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test -- src/components/monsoon`, `npx tsc --noEmit` and `npm run build` — expected: pass; phone snapshot unchanged.
- [ ] **Step 5: Commit** `feat(monsoon): the open contact in two columns on wide desktop windows`
