-- ai-agents: local read models (projected from other services' events; never their databases) and the
-- results of the three LangGraph agents. Projections keep the highest aggregate version they applied so
-- duplicate or out-of-order events are harmless.

CREATE TABLE IF NOT EXISTS clients (
  client_id text PRIMARY KEY,
  full_name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  profile_complete boolean NOT NULL DEFAULT false,
  source_version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS products (
  product_id text PRIMARY KEY,
  code text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  line text NOT NULL,
  status text NOT NULL,
  currency text NOT NULL,
  base_premium_minor bigint NOT NULL,
  term_months int NOT NULL,
  coverages jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS policies (
  policy_id text PRIMARY KEY,
  policy_number text NOT NULL,
  client_id text NOT NULL,
  product_id text,
  product_name text NOT NULL DEFAULT '',
  product_line text,
  status text NOT NULL,
  premium_minor bigint,
  currency text,
  underwriting_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  coverages jsonb NOT NULL DEFAULT '[]'::jsonb,
  effective_date date,
  expiry_date date,
  cancellation_reason text,
  submitted_at timestamptz,
  source_version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS policies_client_idx ON policies (client_id);
CREATE UNIQUE INDEX IF NOT EXISTS policies_number_idx ON policies (policy_number);

CREATE TABLE IF NOT EXISTS claims (
  claim_id text PRIMARY KEY,
  claim_number text NOT NULL,
  client_id text NOT NULL,
  policy_id text NOT NULL,
  policy_number text NOT NULL,
  intake_id text,
  coverage_code text NOT NULL,
  incident_date date NOT NULL,
  claimed_amount_minor bigint NOT NULL,
  approved_amount_minor bigint,
  currency text NOT NULL,
  status text NOT NULL,
  reason text,
  submitted_at timestamptz NOT NULL,
  source_version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claims_client_idx ON claims (client_id);
CREATE UNIQUE INDEX IF NOT EXISTS claims_number_idx ON claims (claim_number);

CREATE TABLE IF NOT EXISTS invoices (
  invoice_id text PRIMARY KEY,
  invoice_number text NOT NULL,
  client_id text NOT NULL,
  policy_id text NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'open',
  issued_at timestamptz NOT NULL,
  paid_at timestamptz
);
CREATE INDEX IF NOT EXISTS invoices_client_idx ON invoices (client_id);

CREATE TABLE IF NOT EXISTS payments (
  payment_id text PRIMARY KEY,
  kind text NOT NULL,
  client_id text NOT NULL,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  invoice_id text,
  policy_id text,
  claim_id text,
  status text NOT NULL,
  failure_code text,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_client_idx ON payments (client_id);

CREATE TABLE IF NOT EXISTS claim_documents (
  document_id text PRIMARY KEY,
  owner_client_id text NOT NULL,
  related_id text,
  kind text NOT NULL DEFAULT 'claim_evidence',
  file_name text NOT NULL DEFAULT '',
  sha256 text,
  analysis_status text,
  document_type text,
  facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  embedded_instructions boolean NOT NULL DEFAULT false,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS claim_documents_related_idx ON claim_documents (related_id);
CREATE INDEX IF NOT EXISTS claim_documents_sha_idx ON claim_documents (sha256);

-- Policy Approval agent (AC-AGT-01..04): one advisory review per submitted policy.
CREATE TABLE IF NOT EXISTS policy_reviews (
  policy_id text PRIMARY KEY,
  client_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'unavailable')),
  attempts int NOT NULL DEFAULT 0,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  recommendation text CHECK (recommendation IN ('approve', 'reject', 'needs_more_info')),
  confidence numeric(4, 3),
  summary text,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  concerns jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing_information jsonb NOT NULL DEFAULT '[]'::jsonb,
  checks jsonb NOT NULL DEFAULT '[]'::jsonb,
  corrections jsonb NOT NULL DEFAULT '[]'::jsonb,
  model text,
  ai_error text,
  admin_decision text CHECK (admin_decision IN ('approved', 'rejected')),
  followed_ai boolean,
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS policy_reviews_queue_idx ON policy_reviews (status, next_run_at);

-- Fraud Check agent (AC-AGT-05..08): one advisory risk check per submitted claim, refreshed as evidence arrives.
CREATE TABLE IF NOT EXISTS fraud_checks (
  claim_id text PRIMARY KEY,
  client_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'unavailable')),
  attempts int NOT NULL DEFAULT 0,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  risk_level text CHECK (risk_level IN ('low', 'medium', 'high')),
  score int,
  summary text,
  signals jsonb NOT NULL DEFAULT '[]'::jsonb,
  concerns jsonb NOT NULL DEFAULT '[]'::jsonb,
  recommended_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  corrections jsonb NOT NULL DEFAULT '[]'::jsonb,
  model text,
  ai_error text,
  admin_decision text CHECK (admin_decision IN ('approved', 'rejected')),
  runs int NOT NULL DEFAULT 0,
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS fraud_checks_queue_idx ON fraud_checks (status, next_run_at);
