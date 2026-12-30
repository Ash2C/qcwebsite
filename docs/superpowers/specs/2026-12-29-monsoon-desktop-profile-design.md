# Monsoon desktop, next steps: done count, return to where you came from, two-column contact

Date: 2026-12-29. Status: draft for Vincent's approval. Follows `2026-12-29-monsoon-desktop-catch-up-design.md` (live on `main` `5f90070`).

## Why

Three desktop steps were set aside in the catch-up: the done-this-week count, returning to the tab a contact was opened from, and the contact profile, which on desktop is one long page while the phone has it in three pages.

## Goals

1. The done-this-week count shows in the desktop header.
2. Closing a contact returns to where it was opened from.
3. The contact profile uses two columns on a wide desktop window: what you act on at the left, the timeline at the right.

## Not in this change

- Any change to the phone layout (the phone snapshot test passes unchanged).
- Any change to what a profile contains, to its edit form, or to the Ask pane.
- New wording, apart from the back link naming the place it returns to.

## Would make this a failure

- The phone layout changing.
- Anything on the profile becoming unreachable or harder to reach on desktop.
- Text typed in the profile (notes, a to-do being added) being lost when the layout changes between one and two columns.

## Approaches considered for the profile

- **A. Two columns (chosen by Vincent, 2026-12-29).** Acting at the left, timeline always visible at the right.
- B. The phone's three tabs. Consistent, but hides the timeline behind a click.
- C. The long page with jump links. Smallest change, least gain.

## Design

### 1. Done-this-week count

The phone's count (`✓N`, with its existing tooltip "N done in the last 7 days") is drawn in the desktop header on To do while the Monsoon view is on and N is above 0, the phone's rule. It sits just after the Add button, so nothing in the header moves when it appears or goes.

### 2. Return to where you came from

- The app already remembers, on the phone, the tab a contact was opened from. Desktop does the same: a contact opened while on To do (a card's or a row's contact, a name in an Ask answer) or on the capture screen (batch review, the match line, the save line) closes back to that screen.
- State there is as it was left: the to-do card that was open is still open; the capture form keeps what was typed.
- The back link at the top of the profile names the place: "‹ To do" from To do, "‹ Back" from the capture screen, "‹ Contacts" otherwise (as now).
- Choosing a tab in the header forgets the origin, as on the phone.
- A contact opened from the Ask list in Contacts is unchanged (Back returns to that list).

### 3. Two-column contact

On a window 1280px wide or more, the open contact is laid out in two columns inside the left pane:

```
‹ Contacts                                   ‹ ›
┌ Name · company ───────────┬ Timeline ────────────┐
│ type · stage · priority   │ 23 Dec · Call · …    │
│ nudge                     │ 18 Dec · Email out   │
│ To do                     │ …                    │
│ actions                   │ Show all N           │
│ Details · Notes · People  │                      │
└───────────────────────────┴──────────────────────┘
```

- **Left column:** everything the page has today except the timeline, in today's order: name and chips, the nudge, to-dos, the action buttons, details, notes, people.
- **Right column:** the timeline, with its "Show all" button. It stays in view while the left column is scrolled (it sticks to the top of the pane and scrolls on its own when it is taller than the pane).
- **Width:** while a contact is open on such a window, the pane's column widens from 768px to about 1024px so both columns have room. The contact list and every other screen keep their width.
- **Below 1280px** the profile is the single long page it is today, unchanged.
- **The edit form and the loading and failed states** stay single column.
- Nothing is remounted when the window crosses 1280px: the switch is by CSS only, so typed text is kept.

## Left to the builder

- The CSS for the two columns and the sticky timeline (Tailwind 3.4; the `xl:` breakpoint is 1280px; no container-query plugin is installed and none is added).
- The exact column proportions (roughly even, the left no narrower than its buttons need).

## Notes

- The paused branch `monsoon-rain` does not touch `ProfileView.tsx`; it does touch `MonsoonApp.tsx` near `goTo`, where this change adds nothing.
- On-screen words: "‹ To do" and "‹ Back" are new uses of existing words; Vincent to confirm.
