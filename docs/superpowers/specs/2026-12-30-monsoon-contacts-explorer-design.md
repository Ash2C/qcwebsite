# Monsoon contacts explorer: design

Date: 2026-12-30. Status: awaiting Vincent's approval. Mockup: https://claude.ai/artifact/HwMBW87WevUpRCmVReMQeA (made-up people).

## Intent

On the computer, the list side of Contacts becomes a place to see where everyone is, slice the
contacts, and decide who to work on next, acting on them without leaving the list. The model is the
stage-tile view of the Traxo CRM View (`traxocrm/view/page.js`, 2026-12-29), which Vincent likes.

## Goals

1. Big stage tiles with counts, type buttons with counts, search, region, High priority. Every count follows the other filters.
2. Two filters for finding the next person: Gone quiet and No next action.
3. A row opens in place with recent history and the actions. The place in the list is kept.
4. Works for every CRM with that CRM's own stages and types.

## Not in this project

- The phone layout, the dots view, the header and the Ask pane: unchanged. The header keeps its order: logo, To do / Contacts, the dots or lines icon, + Add, then the CRM drop-down, theme, Claude chip, name.
- A shortlist of ticked people (the next step, after this is in use), saved filters, new stored data. No database change.

## A failure even if it works

- The phone app changes in any way.
- A person vanishes from the list because Vincent just changed their stage or priority.
- Typing in an open row is lost because something else re-read the list.
- A CRM's contacts are cut off without saying so.

## Approaches

How a row is acted on: buttons on every row (cluttered), **the row opens in place (chosen)**, or a side panel (no room beside Ask).

How it filters: asking the server on each press (scales, but every press waits and counts need many queries), or **one compact read, then filtering in the browser (chosen)**. Vincent's everyday lists are 328 to 1,005 contacts. Zero One's Intel (4,292) and Audience (1,898) are read only when that group is chosen.

## Design

**Top section.** Type buttons (All, then the CRM's own types). Stage tiles, most advanced first; Uncontacted is the dashed "Still to approach" tile; Parked and Passed are small links under the list. A second press on a tile clears it. With no tile chosen the list shows the stages between Contacted and the most advanced. Zero tiles are dimmed.

**Filters.** They combine.
- Search: name or firm, every stage. Starting a search clears the chosen tile.
- Region: grouped by region, then country, with counts, and "No country set". The person's own country, else the firm's. The country list is the one in the Traxo CRM View.
- High priority.
- Gone quiet: the newest call, meeting, email or note is more than 30 days old. Never contacted does not count. Ask's `quiet_days` does include never contacted; its wording stays as it is.
- No next action.
- A small More menu holds what the list has today: order (default, next action, last action, recent), the reverse, the group, and imports. A choice in it shows as a removable chip, so nothing is filtered unseen.

**Rows.** Name, star if high priority, firm, country, type when it is not the CRM's most common one; Last (date, kind, what was said); Next (date in red when overdue, text). Groups by stage, eight each, then 100 more at a time. Order: high priority, soonest next action, name.

**Open row.** One at a time. The three newest entries, then Add to-do, Add note, stage, High priority, Open profile, Ask about them.
- Stage, priority and note save at once through the signed route the profile uses (`/api/monsoon/propose`, then `/act`). A to-do saves through `/api/monsoon/todos`. No new write path.
- Undo for stage and priority puts the old value back with a second ordinary change, so the timeline shows both.
- A failed save says so in the row and keeps what was typed. While Ask or another save is running, the actions wait, as on a profile.
- After a change the row and the counts update; who is listed, and in what order, does not change until a filter is touched.
- Open profile goes to today's profile; Back returns to the same filters, row and scroll place.
- Ask about them points the Ask pane at that person (the existing `viewing` input) and focuses its box.
- A CRM without to-dos shows no Add to-do.

**From Ask.** When Ask shows a list on the left, that list still takes the pane, and closing it returns here.

**Data.** A new read on `/api/monsoon/contacts` (`explore=1`), signed in and per CRM like the rest: the shown groups' members with name, firm, country, type, stage, priority, next action and date, and the newest entry's kind, date and first 160 characters. No email, phone or notes. The three newest entries are read when a row opens. Limit 10,000 rows, and the page says so if it is reached. Contacts on file but not on the pipeline are not listed; a search that finds nobody offers "Search everyone on file", which runs today's search.

**Loading.** The last list shows dimmed while the fresh one arrives, from memory only: it is not added to what is kept in the browser. States: loading, none match, could not load with Retry.

## Checks before release

Unit tests for the counts, filters, order and regions; database tests for the read on a CRM with and without groups and to-dos; the phone snapshots pass unchanged; `next build`; then Vincent's own data in a preview at 1024px and 1440px, light and dark. Vincent says yes before it goes live.
