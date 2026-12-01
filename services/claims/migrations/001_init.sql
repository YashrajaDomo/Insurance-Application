-- Claims service schema (docs/domain-model.md §4). Kit tables (outbox, processed_events, audit_log,
-- idempotency_keys, agent_assignments, account_status) are created by the service-kit first.

-- Read model of policies, projected from PolicyActivated / PolicyCancelled / PolicyExpired.
-- A cancel/expire that arrives before the activation inserts a stub so the stale activation is ignored.
CREATE TABLE policy_projection (
  policy_id uuid PRIMARY KEY,
  policy_number text NOT NULL,
  client_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'cancelled', 'expired')),
  effective_date date,
  expiry_date date,
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  coverages jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX policy_projection_client_idx ON policy_projection (client_id);

-- Read model of documents (metadata only), projected from DocumentUploaded.
CREATE TABLE document_projection (
  document_id uuid PRIMARY KEY,
  owner_client_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('policy_document', 'claim_evidence', 'claim_document', 'other')),
  related_id uuid,
  file_name text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Minimal user directory (role + status) from IdentityChanged; used to validate assessors.
CREATE TABLE user_projection (
  user_id text PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('client', 'agent', 'admin')),
  status text NOT NULL CHECK (status IN ('active', 'suspended', 'deactivated')),
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Per-year counter for human-readable claim numbers CLM-YYYY-NNNNNN.
CREATE TABLE claim_number_seq (
  year int PRIMARY KEY,
  last_value int NOT NULL CHECK (last_value BETWEEN 1 AND 999999)
);

CREATE TABLE claims (
  id uuid PRIMARY KEY,
  claim_number text NOT NULL UNIQUE CHECK (claim_number ~ '^CLM-[0-9]{4}-[0-9]{6}$'),
  client_id text NOT NULL,
  policy_id uuid NOT NULL,
  policy_number text NOT NULL,
  coverage_code text NOT NULL,
  coverage_limit_minor bigint NOT NULL CHECK (coverage_limit_minor >= 0),
  incident_date date NOT NULL,
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 5000),
  claimed_amount_minor bigint NOT NULL CHECK (claimed_amount_minor > 0 AND claimed_amount_minor <= coverage_limit_minor),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL CHECK (status IN ('submitted', 'under_review', 'approved', 'rejected', 'paid')),
  assessor_id text,
  approved_amount_minor bigint CHECK (
    approved_amount_minor IS NULL
    OR (approved_amount_minor >= 0 AND approved_amount_minor <= claimed_amount_minor AND approved_amount_minor <= coverage_limit_minor)
  ),
  decision_reason text CHECK (decision_reason IS NULL OR char_length(decision_reason) <= 1000),
  payment_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  CHECK (status = 'submitted' OR assessor_id IS NOT NULL),
  CHECK (status NOT IN ('approved', 'paid') OR approved_amount_minor IS NOT NULL),
  CHECK (status <> 'rejected' OR decision_reason IS NOT NULL),
  CHECK ((status = 'paid') = (payment_id IS NOT NULL))
);
CREATE INDEX claims_client_idx ON claims (client_id);
CREATE INDEX claims_policy_idx ON claims (policy_id);
CREATE INDEX claims_status_idx ON claims (status);
CREATE INDEX claims_created_idx ON claims (created_at DESC, id DESC);

CREATE TABLE claim_evidence (
  claim_id uuid NOT NULL REFERENCES claims (id),
  document_id uuid NOT NULL,
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes bigint NOT NULL,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (claim_id, document_id)
);

CREATE TABLE claim_notes (
  id uuid PRIMARY KEY,
  claim_id uuid NOT NULL REFERENCES claims (id),
  author_id text NOT NULL,
  author_role text NOT NULL CHECK (author_role IN ('agent', 'admin')),
  message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX claim_notes_claim_idx ON claim_notes (claim_id, created_at);

CREATE TABLE claim_history (
  id uuid PRIMARY KEY,
  claim_id uuid NOT NULL REFERENCES claims (id),
  seq int NOT NULL,
  from_status text CHECK (from_status IN ('submitted', 'under_review', 'approved', 'rejected', 'paid')),
  to_status text NOT NULL CHECK (to_status IN ('submitted', 'under_review', 'approved', 'rejected', 'paid')),
  actor_id text NOT NULL,
  actor_role text NOT NULL CHECK (actor_role IN ('client', 'agent', 'admin', 'system')),
  reason text,
  correlation_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (claim_id, seq)
);

-- At most one transition into each state per claim (state machine is acyclic).
CREATE UNIQUE INDEX claim_history_once_idx ON claim_history (claim_id, to_status);
