-- notification-document schema: user directory, notifications, preferences, templates, settings, documents.

-- Projection of IdentityChanged (identity-access is the system of record).
CREATE TABLE user_directory (
  user_id text PRIMARY KEY,
  email text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('client', 'agent', 'admin')),
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'deactivated')),
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Projection of CustomerUpdated (contact name/email of clients).
CREATE TABLE customer_contacts (
  client_id text PRIMARY KEY,
  email text NOT NULL,
  full_name text NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'in_app')),
  category text NOT NULL CHECK (category IN ('account', 'quote', 'policy', 'claim', 'payment')),
  template_key text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  recipient_email text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  sent_at timestamptz,
  source_event_id uuid NOT NULL,
  source_event_type text NOT NULL,
  correlation_id text NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_source_unique UNIQUE (source_event_id, user_id, channel)
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_pending_idx ON notifications (next_attempt_at) WHERE status = 'pending';

-- Absent row = defaults (all channels on).
CREATE TABLE notification_preferences (
  user_id text NOT NULL,
  category text NOT NULL CHECK (category IN ('account', 'quote', 'policy', 'claim', 'payment')),
  email boolean NOT NULL,
  in_app boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, category),
  -- account security emails can never be disabled
  CHECK (category <> 'account' OR email = true)
);

-- Rows are inserted at boot from the defaults in src/domain/templates.ts (insert-if-missing).
CREATE TABLE notification_templates (
  template_key text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'in_app')),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  version int NOT NULL DEFAULT 1,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_key, channel)
);

-- Single-row operational settings.
CREATE TABLE notification_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  email_enabled boolean NOT NULL,
  in_app_enabled boolean NOT NULL,
  sender_address text NOT NULL,
  quiet_start text CHECK (quiet_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  quiet_end text CHECK (quiet_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((quiet_start IS NULL) = (quiet_end IS NULL))
);
INSERT INTO notification_settings (id, email_enabled, in_app_enabled, sender_address)
VALUES (1, true, true, 'no-reply@insure.local');

CREATE TABLE documents (
  id uuid PRIMARY KEY,
  owner_client_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('policy_document', 'claim_evidence', 'claim_document', 'other')),
  related_id uuid,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes int NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  storage_key text NOT NULL UNIQUE,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_owner_idx ON documents (owner_client_id, created_at DESC);
-- one generated policy document per policy
CREATE UNIQUE INDEX documents_policy_doc_unique ON documents (kind, related_id) WHERE kind = 'policy_document';
