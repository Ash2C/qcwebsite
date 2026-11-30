-- Monsoon accounts database: customers, people, pipelines, setup links, sign-in attempts, activity.
-- Holds no contact data. Idempotent. RLS is enabled with no policies: only the owner role reads it.

CREATE TABLE IF NOT EXISTS accounts_migrations (
  version INT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9-]{3,32}$'),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  claude_key_enc TEXT NULL,
  model TEXT NOT NULL DEFAULT 'claude-haiku-5-5',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS people (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id),
  display_name TEXT NOT NULL,
  owner_key TEXT NOT NULL CHECK (owner_key ~ '^[A-Z]{2,4}$'),
  passcode_hash TEXT NOT NULL,
  session_no INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (customer_id, owner_key)
);

CREATE TABLE IF NOT EXISTS pipelines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id),
  key TEXT NOT NULL CHECK (key ~ '^[a-z0-9-]{2,32}$'),
  label TEXT NOT NULL,
  default_role TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0,
  -- { stages, roles } as entered by Vincent; used to generate the customer's setup script
  vocab JSONB NOT NULL DEFAULT '{}',
  db_url_enc TEXT NULL,
  connected_at TIMESTAMPTZ NULL,
  UNIQUE (customer_id, key)
);

CREATE TABLE IF NOT EXISTS setup_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id),
  pipeline_id UUID NULL REFERENCES pipelines(id),
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('connect', 'replace')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sign_in_attempts (
  id BIGSERIAL PRIMARY KEY,
  code TEXT NOT NULL,
  person_id UUID NULL,
  address_hash TEXT NOT NULL,
  -- true signed in, false failed, NULL refused while locked (not counted as a failure)
  ok BOOLEAN NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE sign_in_attempts ALTER COLUMN ok DROP NOT NULL;
CREATE INDEX IF NOT EXISTS sign_in_attempts_code_at ON sign_in_attempts (code, at);
CREATE INDEX IF NOT EXISTS sign_in_attempts_code_address_at ON sign_in_attempts (code, address_hash, at);

CREATE TABLE IF NOT EXISTS activity (
  id BIGSERIAL PRIMARY KEY,
  customer_id UUID NOT NULL REFERENCES customers(id),
  person_id UUID NULL,
  pipeline_key TEXT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'sign_in', 'capture', 'batch_save', 'tidy', 'ask', 'act_note', 'act_stage',
    'act_details', 'act_research', 'research', 'setup', 'replace'
  )),
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE accounts_migrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE people ENABLE ROW LEVEL SECURITY;
ALTER TABLE pipelines ENABLE ROW LEVEL SECURITY;
ALTER TABLE setup_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE sign_in_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity ENABLE ROW LEVEL SECURITY;

INSERT INTO accounts_migrations (version) VALUES (1) ON CONFLICT DO NOTHING;

-- Version 2: hosted databases. Setup links for host and key, pipelines remember their Supabase project.
ALTER TABLE setup_links DROP CONSTRAINT IF EXISTS setup_links_purpose_check,
  ADD CONSTRAINT setup_links_purpose_check CHECK (purpose IN ('connect', 'replace', 'host', 'key'));
ALTER TABLE activity DROP CONSTRAINT IF EXISTS activity_action_check,
  ADD CONSTRAINT activity_action_check CHECK (action IN (
    'sign_in', 'capture', 'batch_save', 'tidy', 'ask', 'act_note', 'act_stage',
    'act_details', 'act_research', 'research', 'setup', 'replace', 'host', 'key'
  ));
ALTER TABLE pipelines ADD COLUMN IF NOT EXISTS project_ref TEXT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pipelines_project_ref_key ON pipelines (project_ref);

INSERT INTO accounts_migrations (version) VALUES (2) ON CONFLICT DO NOTHING;

-- Version 3: the Claude key in the app. One named person per customer may change the key; the
-- status is the result of the last real Claude call (NULL with a key on file: tested when it was saved).
ALTER TABLE customers ADD COLUMN IF NOT EXISTS key_person_id UUID NULL REFERENCES people(id);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS claude_status TEXT NULL;
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_claude_status_check,
  ADD CONSTRAINT customers_claude_status_check CHECK (claude_status IN ('ok', 'key_rejected', 'no_credit'));
ALTER TABLE customers ADD COLUMN IF NOT EXISTS claude_checked_at TIMESTAMPTZ NULL;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS claude_key_set_at TIMESTAMPTZ NULL;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS claude_key_set_by UUID NULL REFERENCES people(id);
-- A customer with nobody named yet: its earliest person keeps the key.
UPDATE customers c
   SET key_person_id = (SELECT p.id FROM people p WHERE p.customer_id = c.id ORDER BY p.created_at, p.id LIMIT 1)
 WHERE c.key_person_id IS NULL;

INSERT INTO accounts_migrations (version) VALUES (3) ON CONFLICT DO NOTHING;

-- Version 4: the Gmail link. One row per person and pipeline holds the encrypted refresh token and sync state.
-- Monsoon reads mail and saves drafts only; nothing here sends.
CREATE TABLE IF NOT EXISTS gmail_link (
  person_id UUID NOT NULL REFERENCES people(id),
  pipeline_key TEXT NOT NULL,
  refresh_token_enc TEXT NULL,
  mailbox TEXT NOT NULL,
  history_id TEXT NULL,
  sync_after TIMESTAMPTZ NULL,
  lease_until TIMESTAMPTZ NULL,
  last_run_at TIMESTAMPTZ NULL,
  last_ok_at TIMESTAMPTZ NULL,
  last_error TEXT NULL CHECK (last_error IN ('token_rejected', 'busy', 'failed')),
  set_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (person_id, pipeline_key)
);
ALTER TABLE gmail_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity DROP CONSTRAINT IF EXISTS activity_action_check,
  ADD CONSTRAINT activity_action_check CHECK (action IN (
    'sign_in', 'capture', 'batch_save', 'tidy', 'ask', 'act_note', 'act_stage',
    'act_details', 'act_research', 'research', 'setup', 'replace', 'host', 'key', 'gmail'
  ));

ALTER TABLE setup_links DROP CONSTRAINT IF EXISTS setup_links_purpose_check,
  ADD CONSTRAINT setup_links_purpose_check CHECK (purpose IN ('connect', 'replace', 'host', 'key', 'gmail'));

INSERT INTO accounts_migrations (version) VALUES (4) ON CONFLICT DO NOTHING;
