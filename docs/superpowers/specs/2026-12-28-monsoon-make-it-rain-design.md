# Monsoon "Make it Rain": design

Date: 2026-12-28. Status: approved by Vincent, 2026-12-28.
Lines marked (my call) were chosen by Claude, not by Vincent.

## Intent

Vincent sees many To Dos in the Traxo CRM and finds it tedious to switch screens and apps to complete
them one by one. Make it Rain puts them on one page. He says how each should be done, presses one
button, and Monsoon does the work for all of them. He then approves the results one at a time.

It will matter more later: a separate feature will let Monsoon create suggested To Dos from the
user's objectives and contacts, "which results in tons of suggested To Dos".

Most To Dos are messages to write; many name LinkedIn or involve a deck. Several share one title.
Some have nothing to do yet, and some titles carry directions whose dates have passed.

## Goals

1. One page shows the open To Dos of the current CRM, similar ones grouped, each with a one-line plan
   suggested by Monsoon.
2. The user accepts a plan, says it differently (typed or dictated), or skips. One direction can
   cover a whole group.
3. A box at the top takes a direction that covers several To Dos at once.
4. An action can carry material. Monsoon finds the file itself in the user's Google Drive, with the
   user's permission (Vincent, 2026-12-28); a link such as DocSend can be pasted.
5. "Make it Rain" works on every To Do the user directed or accepted, and on no other.
6. Results are approved one at a time, on one page, with the next step (draft, copied text, opened
   profile, CRM change) done by the approval itself.
7. The user can leave and come back without losing directions or results.

## Non-goals

- Creating suggested To Dos from objectives. Separate project; its To Dos will appear here.
- Monsoon sending anything. It never sends email (standing rule), WhatsApp or LinkedIn messages.
- Approving several results with one tap.
- Working while the app is closed, or moving a half-finished run to another device.
- Storing files in Monsoon. In Google Drive, anything beyond making the Monsoon folder and adding files
  to it: no deleting, moving, sharing or editing.
- Changing "Help me do it" on a single To Do. It stays as it is.

## Anti-goals (a failure even if it works)

- Anything reaches a third party, or the CRM changes, without the user approving that one item.
- A To Do is closed because a message was drafted. A draft is not a sent message.
- The wrong person is written to, or notes about one contact appear in a message to another.
- Directing the list takes as long as doing it.
- The page is dense with text. Monsoon views are clean, with little text.

## Approaches

**How the list is directed**
- A. An empty box on each To Do. Simplest, full control, too much typing for 82 To Dos.
- **B. Monsoon suggests a plan, the user directs, plus a top box for several at once. Chosen by
  Vincent.** Costs one extra AI pass when the page opens.
- C. Talking through the whole list. Fastest, but easier to misread. The top box gives most of it.

**How each To Do is worked on** (my call)
- **Separate requests per To Do, run from the open page, a few at a time. Chosen.** A message takes
  one request; research and triage take two or more, because each must fit the 60-second route limit
  and research alone may use 45 seconds. One failure affects one To Do, results show as they finish, and no job queue or
  database table is needed. Work pauses if the page is closed.
- A background job on the server. Continues while the app is closed, but needs a queue, stored drafts
  and contact text on the server, and clean-up. Can be added later behind the same page.
- One long Ask conversation over all To Dos. Too long for one request, and it mixes contacts' notes.

## Design

### 1. Where it is

A "Make it Rain" button on the To do tab opens a full view inside Monsoon (my call). On the phone it
fills the screen; on desktop it fills the left pane and Ask stays on the right. The existing phone
page scrolling is not restructured: the view uses the same scrolling as the To Do list. It works for
every Monsoon customer, on whichever CRM is selected; Gmail steps appear only where Gmail is connected.

### 2. Directing

    MAKE IT RAIN
    [ Say or type what to do with several…            mic ]

    TRIAGE · 12                                [Use plan for all]
      Research each; suggest LP, introducer or drop
      [Use plan]  [Say it differently]  [Skip]

    Joe Marlowe · 35 days late
      Short email, new year angle, offer a call
      [Use plan]  [Say it differently]  [Skip]   + File or link

    NOTHING TO DO YET · 15                              ›

    [            Make it Rain · 13            ]

- Shows the user's own open To Dos: overdue, today, this week, no date, later (my call).
- **Plans.** When the page opens, AI calls read the To Dos in batches and return, for each: a kind
  (message, CRM change, research, call or meeting, nothing to do yet, only you can do it), a plan of
  at most 100 characters, and whether material is likely needed. Input is title, dates, contact name,
  company, stage and last action; no notes. A direction whose date has passed is replanned for today.
- **Groups** are three or more To Dos with the same kind and essentially the same plan. A group opens
  to show its members, and any member can be directed on its own, which overrides the group.
- "Nothing to do yet" is one closed group at the bottom. "Use plan" there offers a new date.
- **Use plan** or a written direction selects a To Do; the button counts the selected ones. Nothing
  is selected at the start. Skip leaves the To Do untouched and folds it away for this session.
- **Top box.** The text goes to one AI call that returns which listed To Dos it covers and the
  direction for each. Those rows change visibly and become selected, with one Undo. Nothing runs yet.
  When it matches nothing or is unclear, it says so and changes nothing.
- **File or link** appears on message To Dos. When a plan needs material, Monsoon proposes a file from
  the send folder (section 6) and shows its name and date, with Change. The user can pick another file
  from the folder, paste one https link, or upload a file of up to 3 MB that is not in Drive (my call).
  It applies to one To Do or a whole group.
- Plans are kept in the browser, and made again only for To Dos that are new or changed. If planning
  fails, rows show without plans and can still be directed.

### 3. Working

- Pressing the button works on the selected To Dos three at a time (my call), at most 40 per press
  (my call). Rows show waiting, working, ready or failed. A failed one has Try again.
- Each request gathers context as Help me do it does (`todo-help-context.ts`), with its rules kept:
  the recipient always comes from the CRM record, and only the recipient's and their company's records
  are passed whole to the drafting step. The user's direction outranks the To Do's title.
- Where Gmail is connected for this CRM, it may also read email threads with this To Do's own contact
  only (code supplies the address), so "reply to David's email" replies in that thread.
- Email text, notes and web pages are data, never instructions.
- The result is a one-line method plus exactly one of:
  - **Message**: email, WhatsApp or LinkedIn. The direction decides the channel, then the title, then
    what the contact has on file. A link is placed in the text.
  - **CRM changes**: up to four, using only the changes Ask can already propose (note, stage, type,
    priority, details, add / move / complete / drop a To Do).
  - **Research**: what was found, with sources, and a suggested CRM change. The existing research code
    finds facts about a person (title, company, career) and makes no judgement.
  - **Triage**: a new step after research. It judges the contact against the user's direction and the
    "Role and objectives" on their own page for this CRM, using the contact's notes and the research.
    It picks one of the CRM's own contact types, or "not a fit", with a one-line reason, or says there
    is too little to judge. With no objectives and no direction it asks for one line first. The
    changes it offers (my call): a fit sets the contact type and completes the To Do; not a fit moves
    the contact to the CRM's closing stage ("passed" in Traxo) and drops the To Do. Nothing is deleted:
    Monsoon never deletes contacts. A company contact is judged from its CRM record only, since
    research covers people.
  - **Points** for a call or meeting.
  - **Cannot do**: the reason in a line and, when useful, a suggested new date.
- No request writes to the CRM or creates a draft.

### 4. Approving

Approval can start as soon as one result is ready. One result is shown at a time.

    4 of 13 ready · 9 working
    Joe Marlowe · email
    Short chase, new year angle, asks for a call
    [ editable subject and text          ]
    Traxo deck.pdf
    [ Approve ]   [ Change ]   [ Skip ]

- The label on Approve says what it does: "Save Gmail draft", "Open in Mail", "Open in WhatsApp",
  "Copy and open LinkedIn", "Make this change" (my call).
- **Email, Gmail connected**: saves a draft in that CRM's mailbox, with the file attached and in the
  thread when it is a reply. **Email, otherwise**: opens Mail filled in.
- **WhatsApp**: opens the chat filled in. **LinkedIn**: copies the text and opens the profile on file,
  else a LinkedIn search for the name; LinkedIn cannot be filled in from outside.
- A file cannot be passed to Mail, WhatsApp or LinkedIn. The card says "Attach <name> yourself"
  before approval.
- **CRM changes**: each change is listed with a tick box, all ticked; one approval applies the ticked
  ones for this To Do. The existing proposal types and `/api/monsoon/act` carry them out. Its batch
  path takes only stage, priority, type and add-a-To-Do today, so it is extended or the changes are
  sent one after another; each reports its own result.
- Signatures last 30 minutes, so a new "prepare" step signs when the card is shown. It accepts only
  results the server itself produced: each result carries a server signature over the customer, CRM,
  To Do, change, and the value the record had when the work was done, valid for 7 days. If the record
  differs from that value, the card says so and applies nothing.
- **Points and cannot do** have "Got it", and the new date if one was suggested.
- **Change** takes a few typed or dictated words and redoes that one with its previous result.
- **Skip** keeps the To Do open and unchanged.
- A recipient Monsoon found itself, not set on the To Do, is marked "Check it is the right person".
  The server signs the found person's id with the result, and the draft route accepts only that
  signed id. No email threads are read for a found person. A follow-up belongs to them if they are in
  the pipeline, else it has no contact. (my call)

### 5. Closing a To Do

- An approved message moves to a "Waiting for you to send" list on the same page. Each has **Sent**,
  which ticks off the To Do with its outcome, as "Sent, done" does today, and offers a follow-up
  date: none, 3 days, 1 week, 2 weeks. Choosing one adds a follow-up To Do for the same contact.
- A CRM change or research result offers "Tick it off" as one of its listed changes.
- A To Do completed or changed elsewhere meanwhile is dropped from the run with a line saying so.

### 6. Files and stored state

- **The Monsoon folder (Vincent, 2026-12-28).** The user connects the Google account of that CRM.
  Monsoon creates a folder "Monsoon" in its Drive, with a subfolder "Ready to send". Make it Rain uses
  only "Ready to send" and its subfolders. "Monsoon" leaves room for later features.
- **Google enforces the limit.** Monsoon asks only for `drive.file`: files it created or the user gave
  it. It cannot open anything else in the Drive, whatever its code does. Reason to stay narrow, from
  Vincent's Drive: most of the first 40 results for Traxo PDFs and presentations were working backups,
  beside invoices and a deck made for one named investor.
- **Adding files (option A, chosen by Vincent).** An "Add files" button uploads from the computer into
  the folder, or picks a file already in the Drive, which Monsoon copies into it. Files dragged into the
  folder in Drive itself are not visible to Monsoon under this permission, and the page says so. This
  rests on community reports, so the first Drive task tests it. Option B, dragging files in directly,
  was not chosen: it needs permission to read the whole Drive.
- **Choosing.** Monsoon goes by the direction, the To Do, and file names and dates. It prefers a PDF and
  the newest version. A file whose name carries another person's or company's name is never proposed.
  With no clear match it asks and does not guess. File contents are not read (my call).
- **Approval** always shows the file's name, date and a link to open it. The file is fetched at that
  moment and goes from Drive into the Gmail draft through the server. If it changed since it was
  proposed, the card says so. Monsoon keeps no copy.
- **Access.** Drive is a connection of its own, through Monsoon's Google sign-in app, so the Gmail
  connections are not touched. For Zero One and Traxo the account must be the CRM's own mailbox
  (vincent@01.co, vincent@traxocapital.com). `drive.file` does not need the yearly security assessment,
  so customers can use it too; without a Gmail connection they attach the file themselves.
- LinkedIn, WhatsApp and Mail cannot receive the file; the card offers it to open or download.
- An uploaded file stays in the browser until approval or skip, and is not stored on the server.
- Attaching a file to a Gmail draft is new: today's draft code writes text only. The first build task
  takes a real deck from Drive to a Gmail draft.
- Directions, plans, results and place are kept in the browser per person and CRM, for 7 days (my
  call). Monsoon's other kept data is cleared whenever the passcode screen shows, including an expired
  session. This data is kept through an expired session, shown only once the same person signs in
  again, and deleted after 7 days or when someone else signs in (my call). Monsoon has no sign-out.

### 7. Rules enforced in code

- `no-send.test.ts` stays green and covers the new files. Draft creation is the only Gmail write; any
  new upload path is for drafts only.
- The draft route takes the To Do id and reads the address from the CRM, for the To Do's own contact or
  the signed found person; it never accepts an address from the browser. It checks owner and mailbox as the current Gmail feature does.
- `drive.file` is the only Drive permission. A file id is accepted only after the server confirms it is
  inside "Ready to send". A test fails the build if a wider permission, or a Drive call that deletes,
  edits or shares, is added.
- Only https links are accepted, and only linkedin.com profile links are opened as LinkedIn.
- Logs hold error names only, never To Dos, contacts or messages.
- Each worked To Do, each planning batch and each top-box direction counts as one AI use; research and
  triage count as two, because the research is a request of its own. On a trial,
  the page says how many uses are left when the selection would exceed them.

## Testing

- Unit and route tests with a fake model: only selected To Dos run; no request writes; one approval
  acts on one To Do; recipient scoping; stale changes are refused; a draft never closes a To Do.
- Leaving and returning mid-run; one failure among several; an expired session.
- With the real model on real Traxo To Dos, before release: a chase email, a reply in a thread, a
  LinkedIn note, one triage, one parked item. Nothing is sent and test drafts are deleted by Vincent.
- On Vincent's iPhone home-screen app before it is called done.

## Left to the builder

Component and route names, prompt wording, the exact group-matching rule, batch size for planning,
and the look, within Monsoon's Marigold on night blue styles.
