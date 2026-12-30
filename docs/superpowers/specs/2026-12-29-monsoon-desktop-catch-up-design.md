# Monsoon desktop catch-up: view switch, one Add button, to-do card

Date: 2026-12-29. Status: draft for Vincent's approval.

## Why

The phone layout was upgraded (Monsoon view for to-dos, full-screen to-do card with Help me do it, one Add button) after the desktop layout was built. The desktop layout (screens 1024px and wider) left those pieces out on purpose at the time and has fallen behind. Vincent used the desktop on 2026-12-28 and missed two things: the switch between the Monsoon view and the normal view on To do and Contacts, and a single Add button for a new contact or a new to-do.

## Goals

1. The same Monsoon view / list switch for To do and Contacts, in one place in the desktop header.
2. One Add button in the desktop header offering New contact and New to-do.
3. The to-do Monsoon view (dots) on desktop, with the picked to-do opening as a card under the dots, carrying Done, Later, Help me do it and Edit.

## Not in this change

- Contact profile tabs (Now / History / Details), the done-this-week count, returning to the tab a contact was opened from, the CRM name for a single CRM. These are later steps.
- Any change to the phone layout. The phone snapshot test must pass unchanged.
- Any change to the Ask pane, the list view of to-dos, or the Contacts Monsoon view itself.

## Would make this a failure

- The phone layout changing in any way.
- A desktop user losing something they can do today (photo capture, batch review, nudges, the done list, Ask showing a set of to-dos).
- The to-do card covering the dots or the Ask pane.

## Approaches considered for the card

- **A. Card under the dots (chosen by Vincent, 2026-12-29).** The dots stay in view; the card opens below them in the same column. Works at any width.
- B. Card beside the dots. Best overview on a large monitor, but three columns with Ask and cramped at 1024px.
- C. Card replaces the dots, as on the phone. Simplest, but loses the overview and wastes the wide screen.

## Design

### Header

```
[Monsoon]  [ To do | Contacts ]  [view switch]  [+ Add]      [CRM] [theme] [Claude] [Name ▾]
```

- **Tabs:** To do and Contacts only. Capture is no longer a tab.
- **View switch:** the phone's top-row switch (same control, same `aria-label="Monsoon view"`), placed after the tabs. Shown on Contacts while no contact is open, and on To do while the to-do form is not open and the CRM has to-dos. Unlike the phone, it stays while a to-do card is open, since the card does not cover the view. Otherwise it is not drawn.
- **Add:** the one filled button in the header (blue in light, marigold in dark, as the app's primary buttons). With to-dos in the CRM it opens a small menu under itself: "New contact", "New to-do" (the phone's existing words). Without to-dos it goes straight to the capture screen. Escape and a click outside close the menu. It is disabled under the same conditions as the phone's Add.
- **New contact** shows the capture screen (photo, form, batch review) in the left pane, as the Capture tab does today. No tab is pressed while it shows; a tab leaves it.
- **New to-do** opens the to-do form, as the phone's does.
- The Add button at the top of the desktop to-do list is removed.
- **Start screen:** desktop opens on To do when the CRM is available and has to-dos (the phone's rule), else on the capture screen.

### Contacts

The desktop uses the header switch, so the "Monsoon view" chip in the Contacts filter row is no longer drawn on desktop. Nothing else in Contacts changes.

### To do, Monsoon view on desktop

- The dots view (`TodoMonsoon`) is turned on for desktop and is the default view, as on the phone. The list view is unchanged and one click away.
- **Clicking a dot opens its card directly** under the dots (the dot's title already shows on hover). The phone's two-step (tap names it, tap again or swipe opens it) stays phone only. The open card's dot is marked as picked. Clicking it again closes the card.
- **The card** is the phone's `TodoCard` content in an in-page form: a card in the column under the dots, not a layer over the page. It shows the due line, the title (smaller than the phone's 34px), the contact (opens the profile), Help me do it and its answer, Done, Later (Tomorrow, Next week, Pick a date with Move), Edit, "n of total", previous and next arrows, and a close cross. It has no Ask button, since the Ask pane is open beside it. No swipe.
- **Keyboard:** while a card is open and the focus is not in a text box, date box or select, Left and Right step to the previous and next to-do and Escape closes the card.
- **After Done or Later** the next to-do's card takes its place (the phone's existing rule), with the Undo bar inside the card and "Add what happened" on it, as on the phone. The dots update at once.
- **Edit** opens the to-do form in the pane as it does now and comes back to the dots.
- **Ask showing a set of to-dos** (the desktop's focus from Ask): the panel shows the list view, where the focus is marked today.
- Nudges and the done list stay in the list view only, as on the phone.

## Left to the builder

- How the in-page card shares code with the phone's full-screen card (a variant of `TodoCard` or a shared body), as long as the phone's markup and classes do not change.
- Button sizes and spacing of the in-page card, within the brand rules (flat colour, pills, marigold as the only accent, clean with little text).
- Whether the header Add menu reuses the header's existing menu code.

## Risks and notes

- The paused branch `monsoon-rain` also changes `TodoPanel.tsx` (58 lines) and `MonsoonApp.tsx` (10 lines). Whichever merges second will have conflicts to resolve there.
- `MonsoonApp.desktop.test.tsx` asserts the Capture tab, the Contacts chip and the capture start screen; those tests change with this design.
- On-screen words: all reused from the phone. No new wording.
