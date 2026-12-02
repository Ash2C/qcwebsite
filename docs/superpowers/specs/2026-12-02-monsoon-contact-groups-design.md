# Monsoon contact groups: design

Status: draft for Vincent's approval, 2026-12-02.

## Intent

After the legacy import, the Zero One CRM holds about 6,600 people. Most of them are not
relationships. They are research Vincent compiled (fund managers at firms that hold listed stocks)
or people who receive his content (old Mailchimp newsletter subscribers). Vincent wants the system
to "be efficient when considering a sub-universe of our mega contacts database, so that it isn't
always scanning all 7000 contacts' data". He asked for "a screen for type of contact, and we
exclude types from certain processes".

The Zero One CRM is also a test case. A Monsoon CRM should be able to hold a very large contact
database without the everyday work getting slower, noisier or more expensive.

## The three groups (fixed)

Every member (pipeline row) is in exactly one group:

| Group | Meaning |
|---|---|
| `relationship` | Anyone Vincent has actually dealt with. The default for every new contact. |
| `intel` | Researched, no two-way contact yet: Apollo and Bloomberg holder lists, fund research, Companies House. |
| `audience` | Receives Vincent's content: newsletter subscribers, readers. |

Vincent chose fixed groups. Groups he creates himself, such as a deal list, are a separate later
feature (see Non-goals).

Group is independent of priority, role and stage. The legacy intel and audience contacts were set
to priority `low` on import; that stays as it is.

## Goals

1. Each member carries a group, visible and changeable on the contact's page and through Ask.
2. A **Groups screen** per estate (pipeline) shows each group's count and a switch per process,
   saying whether that process looks at the group by default.
3. Processes switched off for a group skip its members in SQL, not after loading them.
4. Search always covers every group, so nobody is ever unfindable.
5. An intel or audience contact who shows real engagement is flagged for Vincent to move up to
   relationship with one tap.

## Non-goals

- Groups Vincent creates himself (deal lists). Later, as their own feature.
- Changing priority, stage or the nudge rules themselves.
- Teaching the Quantcloud core's Python CRM tools (`crm_list`, `crm_status`, the MCP server) to
  honour groups. They keep reading everything; a follow-up can add it. The core migration must still
  carry the new SQL file, because the core applies estate migrations.
- Moving people between groups automatically. The system only flags; Vincent decides.

## Anti-goals (a failure even if it works)

- A contact who becomes unfindable because of their group.
- An email from an intel or audience contact that goes unlogged by default, since that email is
  exactly the signal that they should move up.
- The Contacts list or Ask quietly mixing 6,000 background contacts back into everyday answers.

## Approaches considered

1. **A new group field on each member (chosen by Vincent).** A `contact_group` column, filtered in
   SQL with an index. One group per member by construction. Cost: CRM schema version 3, applied to
   every estate's CRM and customer database.
2. **Reuse the existing `tags` and `member_tags` rows.** No schema change, but the app login cannot
   write tags today, so customer databases need new grants anyway. A member could hold both tags, so
   every query needs a tie-break rule, and each filter is an extra join.
3. **Use priority (`low` = background).** Rejected: it conflates importance with kind. A subscriber
   could never be marked important without leaving the background.

## Storage

### CRM schema version 3 (`0003_groups.sql`)

Canonical file in `core/quantcloud/crm/schema/0003_groups.sql`, copied verbatim to
`QCwebsite/src/lib/monsoon/testing/0003_groups.sql`. Safe to run twice and names no schema, like
0002. It contains:

- `members.contact_group TEXT NOT NULL DEFAULT 'relationship' CHECK (contact_group IN
  ('relationship','intel','audience'))`. The column name avoids the reserved word `group`.
- `members.group_checked_at TIMESTAMPTZ NULL`: when Vincent last confirmed or dismissed a move-up
  flag for this member (see Move-up flags).
- An index on `(contact_group)`, plus whatever composite index the builder finds the Contacts list
  and nudge queries need.
- A small table `group_settings (contact_group TEXT PRIMARY KEY, process TEXT, enabled BOOLEAN)`
  holding the switches (exact shape left to the builder). It lives in the CRM database so that the
  core's tools can honour it later without reaching into Monsoon's accounts database. **This is my
  call, and it differs from what I told Vincent** ("saved in Monsoon's accounts database"). The
  effect is the same, settings per estate, and it keeps a CRM's behaviour with the CRM.
- A backfill, inside the migration: members with a `member_tags` row `intel` become `intel`, and
  `audience` become `audience`. If both, `intel` wins. Tag rows are left in place, but the column is
  the source of truth from then on.
  - **Live state, checked 2026-12-02.** The Zero One CRM has the tag keys `intel` (4,292 members)
    and `audience` (1,898 members) in `member_tags`, and both keys exist in `tags`. No member holds
    both. Traxo and Qforce have neither tag, so everyone there backfills to relationship.
  - After migrating Zero One, verify the column counts match those tag counts.
- The migration also inserts the default switches.
- `INSERT INTO schema_migrations (version) VALUES (3) ON CONFLICT DO NOTHING`.

The app login needs SELECT, INSERT and UPDATE on `group_settings`, and UPDATE on the two new member
columns, through the existing setup-script grant list.

Rollout follows the repo's existing path:

- run `node scripts/monsoon/gen_setup_schema.mjs`;
- update the tests that pin version 2;
- apply with `py -3.13 -m quantcloud.crm <estate> migrate` for zeroone, traxo and qforce;
- use the admin `upgrade` command for customer databases, including the shared-schema one.

**Settings scope.** A CRM database, or one customer's shared schema (`c_<customer id>`), serves
exactly one pipeline. So `group_settings` needs no pipeline column: the schema it lives in is the
scope.

**Rollout in two phases (my call).**
1. Vincent's own estates: Zero One first, then Traxo and Qforce.
2. Customer databases (`danger123`, and the shared-schema customer), only after Vincent says so.

Monsoon must keep working against a version-2 CRM until it is upgraded. With no column, every member
counts as relationship and the Groups screen says the CRM needs an upgrade. This is the same pattern
the to-do table used (`todosReady`).

## Processes and default switches

| Process | What "off" means | Relationship | Intel | Audience |
|---|---|---|---|---|
| **Contacts list** | Hidden from the default list; still reachable with the Group picker and search | on | off | off |
| **Nudges** (no next step, gone quiet) | Never nudged | on | off | off |
| **Ask: pipeline answers** (`pipeline_summary`, `chase_list`, and `list_pipeline` when no group is named) | Left out unless the question names the group | on | off | off |
| **Email log** (Gmail sync) | Their emails are not logged | on | on | on |

These are always on for every group and are not on the screen:

- contact search (`contacts.ts`, Ask `find_contacts`, `search_notes`);
- the contact's own page;
- recent activity;
- duplicate and same-person checks on capture and import;
- the to-do list. A to-do exists only because someone made one.

A process reads the switches once per request, not per row. If the settings table is missing or
empty, defaults apply.

**Edge rules (my calls):**
- If every group is switched off for Contacts, the default list shows all groups with a one-line
  note, rather than an empty list.
- A Contacts link or request with no group parameter means Default.
- Turning the Email log off for a group shows a warning on the screen: move-up flags for that group
  stop, because they are built from logged email.

## The Groups screen

One per estate, reached from the desktop header and from the phone's menu, in the same places as
the other per-estate panels. It follows the Monsoon brand (Marigold on night blue) and the existing
panel styles.

```
Groups — Zero One                                      

                     Contacts   Nudges   Ask answers   Email log
Relationships  (442)    [on]     [on]       [on]          [on]
Intel        (4,292)    [off]    [off]      [off]         [on]
Audience     (1,898)    [off]    [off]      [off]         [on]

Move up?  3 contacts in intel or audience are emailing back and forth with you
  John Ho          intel     5 emails, last 1 Dec     [Make relationship] [Not now]
  Karin Xiao       audience  3 emails, last 1 Dec     [Make relationship] [Not now]
  ...
```

- Counts are live per group.
- Switches save immediately, with the existing undo bar.
- Relationship's switches can be turned off too. Nothing stops it, but the screen says that it
  hides your relationships.
- On the phone, the grid becomes one card per group with its four switches.

## Group elsewhere in the app

- **Contact page:** a Group picker beside priority (`ProfileActions`). It shows a small group chip
  on the header for intel and audience contacts. Changing the group writes a timeline touch, the
  same way a stage change does, so the history says when someone moved up.
- **Contacts list:** a Group select beside Stage. The choices are "Default" (the groups switched on
  for Contacts), each group, and "All". Rows for intel and audience show a group chip. Search ignores
  the Group select unless the user picked a group, and its 30-per-source cap must apply after the
  group filter, not before. (Today's high and stage filters are applied after the cap; see
  `contacts/route.ts:53-54`. Fix that for the group filter, and the builder may fix it for the
  others.)
- **Ask:** `list_pipeline`, `pipeline_summary` and `chase_list` take an optional `group` (a single
  group, or `all`). With no group given they use the Ask switches. Ask can change a contact's group
  through the existing single and bulk change cards (`actions.ts`, `bulk.ts`), always confirmed by
  the user, like priority today.
  - Updating the tool schemas, the system prompt and the Ask test snapshots is in scope.
  - Whenever a pipeline answer left groups out, the tool result says so ("left out: intel 4,292,
    audience 1,898"), and Ask must mention it. Otherwise it would report 442 contacts as if that
    were everyone.
- **Capture and typed contacts:** these default to relationship. No picker is added to the capture
  card; the user changes the group afterwards on the contact's page.
- **Import:** the import panel gets a Group choice for the whole file, defaulting to relationship.
  It applies only to members the import creates. A row matching an existing member never changes
  that member's group.

## Move-up flags

An intel or audience member is flagged when, after `group_checked_at` (or ever, if null), they have
any of:

- at least one inbound and one outbound email touch within 30 days of each other;
- any `meeting` touch;
- any hand-logged `email` or `call` touch, since Vincent logged it himself.

**Telling direction (my call).** `touches` has no direction column, and none is added. The Gmail log
writes every summary starting `Email in: ` or `Email out: `, ending with a `[gm:<id>]` marker. Its
`oneLine` helper defuses marker look-alikes, so the prefix of a touch carrying that marker is
reliable. Outbound Gmail touches also carry `by_whom` = the owner key; inbound ones have it null.

Flags show on the Groups screen and as a line on the contact's page.

- **Make relationship** sets the group to relationship and stamps `group_checked_at`.
- **Not now** only stamps `group_checked_at`, so the flag returns only on new activity.

Flags are computed on request from touches, and only over intel and audience members who have
touches. They need no background job.

## Constraints

- **Monsoon never sends email.** Nothing in this design touches Gmail beyond the existing sync
  reading what to log.
- **Pooler safety.** The Zero One CRM is reached through Supabase's transaction pooler. Never use a
  session-level `SET`; use `BEGIN READ ONLY` for read-only checks.
- **Phone layout.** Phone changes are small and reversible, and Vincent tests them on his iPhone
  home-screen app.
- **Customer isolation.** All existing rules on customer and pipeline isolation apply unchanged.

## Left to the builder

- The exact shape of `group_settings`, and any composite indexes.
- Where the Groups entry sits in the header and menu, within the existing pattern.
- Copy wording, apart from the three group names and their one-line meanings above.
- Whether to also fix the search-cap ordering for the existing high and stage filters.
