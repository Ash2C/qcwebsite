-- Copied from quantcloud core by scripts/monsoon/gen_rule_fixtures.py. Do not edit.
-- Canonical CRM schema, version 3: contact groups. Every member sits in one group, relationship
-- (the default: people Vincent works with), intel (sources to read) or audience (people to
-- reach). group_settings holds which processes run for which group. Existing members are sorted
-- by their intel and audience tags, once. Everything here is safe to run twice and names no schema.

SET LOCAL lock_timeout = '5s';

ALTER TABLE members ADD COLUMN IF NOT EXISTS contact_group TEXT NOT NULL DEFAULT 'relationship'
    CHECK (contact_group IN ('relationship', 'intel', 'audience'));
-- When the group's move-up flag was last confirmed or dismissed for this member.
ALTER TABLE members ADD COLUMN IF NOT EXISTS group_checked_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_members_contact_group ON members (contact_group);

CREATE TABLE IF NOT EXISTS group_settings (
    contact_group TEXT NOT NULL CHECK (contact_group IN ('relationship', 'intel', 'audience')),
    process       TEXT NOT NULL CHECK (process IN ('contacts', 'nudges', 'ask', 'email_log')),
    enabled       BOOLEAN NOT NULL,
    PRIMARY KEY (contact_group, process)
);

ALTER TABLE group_settings ENABLE ROW LEVEL SECURITY;

-- Default switches: a relationship takes part in everything; intel and audience contacts only
-- have their email logged. A row that is already there keeps its value.
INSERT INTO group_settings (contact_group, process, enabled)
SELECT g.contact_group, p.process, (g.contact_group = 'relationship' OR p.process = 'email_log')
  FROM (VALUES ('relationship'), ('intel'), ('audience')) AS g(contact_group)
 CROSS JOIN (VALUES ('contacts'), ('nudges'), ('ask'), ('email_log')) AS p(process)
ON CONFLICT DO NOTHING;

-- Backfill, intel winning over audience. Only members still in the default group move. Re-running
-- the migration re-applies the tags to members still in relationship, so a member moved back to
-- relationship by hand who still has an intel or audience tag would be moved again if 0003 were
-- re-run by hand. No tag rows match on a CRM without these tags, and then nothing changes. The
-- backfill does not count as an edit: the updated_at trigger is off while it runs.
ALTER TABLE members DISABLE TRIGGER trg_members_updated;

UPDATE members m SET contact_group = 'intel'
 WHERE m.contact_group = 'relationship'
   AND EXISTS (SELECT 1 FROM member_tags t WHERE t.member_id = m.id AND t.tag_key = 'intel');

UPDATE members m SET contact_group = 'audience'
 WHERE m.contact_group = 'relationship'
   AND EXISTS (SELECT 1 FROM member_tags t WHERE t.member_id = m.id AND t.tag_key = 'audience');

ALTER TABLE members ENABLE TRIGGER trg_members_updated;
