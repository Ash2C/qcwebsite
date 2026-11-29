# Monsoon desktop workspace: design

Date: 2026-11-29. Status: awaiting Vincent's approval.

## Intent

On a computer, Monsoon today is the phone app in a narrow column, with Ask in a floating window.
Vincent wants a desktop view that is convenient to work in: his CRM always visible on the left, and a
roomy chat with Monsoon on the right, where he can ask questions and give instructions in plain
language while seeing what he is talking about. The model is Cursor's chat panel beside the editor.

What he will do there first (his words, condensed):

- see who needs a follow-up next, and who is missing a to-do;
- ask for the people most relevant to a set of criteria, to decide who to engage, re-engage or follow up;
- organise and sift the contacts so the pipeline is tidy and the priority people stand out.

## Goals

1. A two-pane desktop layout under a header bar: work on the left (about two thirds), Ask on the right (about one third), always open.
2. The left pane follows the conversation: when Monsoon finds people or to-dos, it shows them on the left.
3. Small action notes in the chat say what Monsoon did on the left ("Opened To do · Overdue on the left").
4. Asking for people by criteria, including quiet for N days, priority, and no open to-do.
5. Changing several contacts in one go: one card listing them all, each with a tick box, one Confirm.
6. Monsoon branding throughout: its logo, Sora, the cyan accent, the phone app's cards, buttons and rows, in both the light and the dark theme.

## Non-goals (this project)

- Resizable or collapsible panes, saved lists or segments, a kanban board.
- Several conversations or a conversation history list.
- Voice on desktop beyond what the Ask box already offers (the voice pill stays phone-only).
- Sending email or any other outside action. Monsoon never sends anything.
- Any change to the phone layout.

## Anti-goals (a failure even if it works)

- The phone app looks or scrolls differently. On 2026-11-29 two layout changes broke the iPhone home-screen app; the phone layout's markup and scrolling must be left exactly as they are.
- The left pane changes because a name was mentioned in passing. It changes only when Monsoon chose to show something.
- An action note that describes something that did not happen.
- Any write without the user's Confirm.
- Unsaved typing on the left lost because the chat moved the pane.

## Constraints and what exists

- One app. `src/components/monsoon/MonsoonApp.tsx` holds all state (mode, contacts, todos, ask) and renders the panels; the desktop layout is the same app arranged differently, reusing `TodoPanel`, `ContactsPanel`, the capture form and `AskPanel`. No second code path for data.
- Ask today (`src/lib/monsoon/ask/`): a tool loop (`loop.ts`, `tools.ts`) with read tools (`find_contacts`, `get_contact`, `list_pipeline`, `chase_list`, `search_notes`, `recent_activity`, `list_todos`, `list_nudges`, meeting tools) and `propose_*` tools. A proposal is signed on the server (`proposal.ts`), shown as a card (`useCardConfirm.ts`, `ChangeCard`), and applied by `/api/monsoon/act` only on Confirm, with a 30-minute life and a staleness check. At most 4 proposals per answer.
- `AskResult` already returns `refs` (contacts the conversation named). The client is told which profile is open (`Viewing`). A change confirmed in Ask already re-reads the profile and the To do list (`profileReload`).
- The Ask conversation (`ask` state and `useAsk`) already lives in `MonsoonApp`, not in the floating window, so it carries over when the layout changes with the window width; nothing needs lifting.
- `AskPageContext` makes a page write and an Ask write wait for each other. It stays.
- `ContactsState`, `TodosState` and the capture form live in `MonsoonApp`, so they survive tab switches.
- Branding values: `tailwind.config.ts` and the classes in `src/components/monsoon/styles.ts`. Light: canvas `#f2f2f7`, white cards, accent `#0E7FA6`. Dark: canvas `#07090C`, cards `#0E1822`, accent `#6AE6FF` with `#04121A` text on it.
- Route files export only handlers; shared constants go in lib modules. `next build` must pass before release.

## Approaches considered

**A. Monsoon gets "show" tools (chosen by Vincent).** New tools let the model show contacts, open a contact, or show to-dos on the left. The reply carries what it did; the left pane acts on it; the same record is the action note. Notes are truthful by construction, each move is testable, and the pane changes only when the model decided to show something.

**B. The screen infers from the answer.** Whenever an answer mentions contacts, show them. Cheaper, but a passing mention replaces the list, it cannot switch to To do or filter, and notes would be guesses.

**C. General control of the screen.** The model can click anything. Flexible, but far harder to make safe and predictable, and more than finding, sorting and organising people needs.

## Design

### 1. Layout

- Two panes from the `lg` breakpoint (1024px and wider). Narrower screens get today's layout, untouched. Which one shows is decided by screen width (a `matchMedia` hook); until the width is known, render the phone layout. (My call: 1024px.)
- The desktop layout is a new wrapper used only when wide. The phone branch keeps its current markup byte for byte where possible; the desktop branch is added beside it, not woven into it.
- Header bar, full width: Monsoon logo; the Capture / To do / Contacts switch (same segmented style as the phone); then at the right the CRM switcher (shown as a menu when there is more than one), the Claude status chip, and the person's name, which opens a small menu: Your page, Import contacts, Claude key. (My call on the menu items; they are today's destinations.) Your page and Claude key open in the left pane as they do today.
- Left pane: the current panel for the mode, in a wider column (my call: up to about 760px of content, centred in the pane). It scrolls on its own.
- Right pane: Ask, always open. A title row ("Ask Monsoon", the Ctrl K hint), the conversation, suggestion chips, and the question box at the bottom. It scrolls on its own; the box stays at the bottom. No floating window, no pill, no minimise on desktop.
- Ctrl+K (Cmd+K on a Mac) focuses the question box. Escape in the box does not close anything.
- Theme follows the computer's light/dark setting, as the phone app does. (My call; Vincent was asked and did not choose. He asked to see the dark theme and has also said dense dark pages are hard to read, so both must be good.)

### 2. Ask pane style

- Chat bubbles (Vincent's choice): the user's messages right-aligned on the accent colour; Monsoon's left-aligned on a quiet surface. Change cards and buttons sit inside Monsoon's bubble area as today.
- Action notes: between the question and the answer, one small accent-coloured line per thing Monsoon did on the left, with a chevron. Examples: "Opened To do · Overdue on the left", "Showed 5 people in Contacts on the left", "Opened Jane Tan on the left".
- Suggestion chips above the box start with his first uses: "Who should I follow up with this week?", "Who's missing a to-do?", "Summarise the pipeline".
- The phone's Ask window keeps its current look. (My call: restyling the phone is out of scope.)

### 3. Show tools (the left pane follows the conversation)

New tools, offered to the model only when the request says it comes from the desktop layout (a `surface: "desktop"` field on the Ask request). On the phone nothing changes.

- `show_contacts`: member ids from earlier tool results (at most 25), a short title for the list, and an optional one-line reason per contact (at most 120 characters). The left pane switches to Contacts and lists exactly those contacts, in the order given, under a bar "From Ask: <title> · <count>" with a close button that returns to the full list.
- `show_contact`: one member or person id. The left pane opens that profile.
- `show_todos`: an optional due bucket (overdue, today, week, later, undated) and optional to-do ids to highlight. The left pane switches to To do, scrolls to the bucket, and highlights the rows. Highlighting is a new optional input to `TodoPanel` that the phone never passes. One contact's to-dos are shown with `show_contact` (the profile already lists them), so there is no contact filter on the To do tab. (My call.)

Rules:

- The server resolves every id against this customer's CRM before anything is returned; an unknown id is dropped and the model is told. Names, companies, stages and last-touch dates on the left come from the database, never from the model's text. Only the title and the reasons are the model's words; both are length-limited and shown as plain text.
- `AskResult` gains `views`: the ordered list of what was shown, each with the note text, which the server writes from the resolved data. The client stores them on the answer turn, renders them as action notes, and applies the last one to the left pane. If a show tool was refused or resolved to nothing, there is no view and no note.
- Each row of an Ask list has Open (the profile) and Add to-do (the existing add form, with the contact filled in). Rows show name, company, stage, last touch, and the reason.
- The Ask list is a snapshot from that answer. It is kept in `ContactsState` and survives tab switches; closing it, or a new `show_contacts`, replaces it. After a confirmed change, rows are re-read so stage and priority are current. (Left to the builder: re-read by ids or patch from the result.)
- Pane transitions (my calls): `show_contacts` and `show_todos` close an open profile that has no draft. Opening a row of the Ask list and going Back returns to the Ask list. Closing the Ask list returns to the full contact list.
- A view is applied once, when its answer arrives. The conversation lives in memory only (it is not stored), so nothing is replayed on reload; scrolling back to an older answer does not move the pane.
- A CRM without to-dos (below CRM version 2): `show_todos` and the `no_todo` filter are not offered to the model, as the to-do tools are not today, and the "Who's missing a to-do?" chip is not shown.
- Unsaved typing is never lost. "Unsaved" means `ContactsState.draft` is set (the profile's existing draft); no new dirty tracking. If the left pane has an unsaved profile draft for another contact, `show_contact` and `show_contacts` do not move the pane; the note reads "Ready on the left: <what>" with a Show button that the user taps when ready. Capture and To do forms already survive a tab switch, so switching away from them is allowed.
- The system prompt tells the model: show a list when the user asks who, which or how many people or to-dos; do not show for a passing mention; say in the answer what is on the left rather than repeating the whole list.
- Ask is told what the left pane shows (tab, open profile as today, and the title and ids of the Ask list on screen), so "who of these has no to-do" works.

### 4. Finding people by criteria

- `list_pipeline` gains filters: `priority` (high, medium, low, none), `quiet_days` (no note, email, call or meeting in at least N days), and `no_todo` (no open to-do; only when the CRM has to-dos). Its rows gain priority and last-touch date so the model can rank and explain.
- Text criteria ("met at the Taipei forum", "interested in semis") keep using `search_notes`.
- Limits stay: 50 rows per call; `show_contacts` takes at most 25.

### 5. Changing several contacts in one go

- New tool `propose_bulk`: one kind of change applied to up to 25 members: set stage, set priority, set role, or add a to-do (same title and due date for each). The server builds one ordinary signed proposal per member, exactly as the single tools do, and returns them as one group with a title ("Set priority to high for 5 contacts").
- The card lists every contact with a tick box (all ticked), the from → to for each, and one Confirm and one Cancel. Unticking removes that contact from the change. (Vincent's choice.)
- Confirm sends the ticked proposals to `/api/monsoon/act` in one request (a new batch form of the existing body). Each is verified and applied on its own, in its own transaction, with today's staleness rules; one failing does not undo the others. The card then shows the outcome per contact (saved, already changed, expired, failed) and a count.
- A group counts as one proposal towards the 4-per-answer limit; at most one group per answer.
- The kinds map to existing single proposals (`move_stage`, `set_priority`, `set_role`, `add_todo`). Confirming is not an AI call, so it counts against no daily limit; the batch request is one request, capped at 25 items. (My call.)
- Each applied change writes the same timeline entry and activity record as a single change does.
- After Confirm, the left pane's list and the To do list are re-read, as after any Ask change.

### 6. Safety and limits

- Show tools are read-only and bound to the signed-in customer and CRM like every other tool.
- No new secrets, no new outside calls. The existing daily limits and the request time limit (60 seconds) stand; a bulk proposal for 25 members must fit within it (left to the builder: build the proposals in one query per kind, not 25 round trips; the CRM is on another continent from the server).
- Free text from the model shown on the left (title, reasons) is stripped of control characters and length-limited.

## Build order

Three steps, each releasable on its own:

1. **Layout.** Header, two panes, Ask pane with bubbles, Ctrl+K, both themes. Ask behaves exactly as today inside the pane. Phone untouched.
2. **Follow the conversation.** Show tools, action notes, the Ask list on the left, the "Ready on the left" rule.
3. **Criteria and bulk.** The new `list_pipeline` filters and `propose_bulk` with its card and the batch act request.

## Testing

- Unit tests as today (vitest) for each new tool, the view handling, the bulk card and the batch act path; database tests for the new filters and for bulk apply (partial failure, stale rows, expiry).
- A test that the phone branch's rendered markup is unchanged below the breakpoint.
- `tsc`, the Monsoon test suite and `next build` before each release.
- Each step is checked by Vincent in a desktop browser after release, and on his iPhone home-screen app to confirm nothing moved there.

## Left to the builder

- Component split for the desktop wrapper and header; how `MonsoonApp` (about 1,300 lines) is kept from growing.
- Exact widths, spacing and motion, within the mockups' look (`.superpowers/brainstorm/1688-1795992646/content/ask-pane-b-dark.html` and `triage-dark.html` in the QCwebsite root checkout).
- How views are carried in the conversation sent back to the model (for example a bracketed line, as refs are today).
- Wording of action notes and suggestion chips, in Monsoon's plain style.
