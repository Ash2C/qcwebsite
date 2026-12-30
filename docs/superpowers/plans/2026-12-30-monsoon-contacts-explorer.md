# Monsoon Contacts Explorer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** the desktop list side of Contacts becomes stage tiles, combined filters and rows that open in place with actions.

**Architecture:** one read (`explore=1`) returns every shown member in short; `explore-rules.ts` (pure) does regions, counts, filters and order in the browser; `ContactsExplorer.tsx` draws it and saves through the existing routes. `ContactsPanel` shows it when given `explorer` (desktop only).

**Spec:** `docs/superpowers/specs/2026-12-30-monsoon-contacts-explorer-design.md`

## Global Constraints
- Phone markup unchanged: `MonsoonApp.phone.test.tsx` passes without `-u`. No database change, no new write route.
- `ms-*` colour names only, no hex. Sentence case. Route files export handlers only.
- Writes report busy (`usePageWrite`) and wait while `askBusy`.

## Review Focus
- An "Added by hand" entry is not contact: that person is never "gone quiet". A date-only entry keeps its date in every time zone.
- A person changed in place stays where they are; a person added elsewhere appears after a re-read.
- Changing CRM while a read or a save is in flight never shows or writes the other CRM's contact.
- A failed save keeps the note; Undo after the row was closed still works.
- A CRM without groups, to-dos, `uncontacted` or countries.

## Tasks
- [ ] **1. Server read.** `src/lib/monsoon/explore.ts`: `listExplore(db, { today, groups?, memberId? }) -> { rows: ExploreRow[], stages, total }`; route branch `explore=1[&member=<uuid>]`; `loadExplore` in `api.ts`. Tests: `explore.db.test.ts`, route.
- [ ] **2. Rules.** `src/lib/monsoon/explore-rules.ts`: `regionOf`, `tilesOf(stages)`, `fits`, `facets(rows, filters, stages, today)`, `arrange(...)`, `keepPlaces(...)`, `isQuiet`. Tests: `explore-rules.test.ts`.
- [ ] **3. Screen.** `ContactsExplorer.tsx`, wired in `ContactsPanel` and `MonsoonApp`. Tests: `ContactsExplorer.test.tsx`; desktop and phone suites pass.
- [ ] **4. Verify.** All tests, `next build`, live data in a local preview at 1024 and 1440 px, both themes; one fresh reviewer; Vincent tries it.
