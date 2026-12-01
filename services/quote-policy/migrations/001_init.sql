-- quote-policy schema: projections (products, customers), quotes, policies, policy status history,
-- underwriting rules. Kit tables (outbox, processed_events, audit_log, idempotency, access) are added by the kit.

-- Latest full product snapshot per product, from ProductUpdated (guarded by source_version).
CREATE TABLE products (
  product_id uuid PRIMARY KEY,
  code text NOT NULL,
  name text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'active', 'retired')),
  pricing_version int NOT NULL,
  snapshot jsonb NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Client display data, from CustomerUpdated.
CREATE TABLE customers (
  client_id uuid PRIMARY KEY,
  email text NOT NULL,
  full_name text NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE quotes (
  id uuid PRIMARY KEY,
  client_id uuid NOT NULL,
  product_id uuid NOT NULL,
  product_code text NOT NULL,
  product_name text NOT NULL,
  pricing_version int NOT NULL,
  engine_version text NOT NULL,
  product_snapshot jsonb NOT NULL,
  product_snapshot_hash text NOT NULL CHECK (product_snapshot_hash ~ '^[0-9a-f]{64}$'),
  inputs jsonb NOT NULL,
  coverage_codes jsonb NOT NULL,
  coverages jsonb NOT NULL,
  breakdown jsonb NOT NULL,
  total_premium_minor int NOT NULL CHECK (total_premium_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- 'expired' is derived on read (quoted and valid_until < today); stored status is quoted|converted.
  status text NOT NULL CHECK (status IN ('quoted', 'converted', 'expired')),
  valid_until date NOT NULL,
  created_by uuid NOT NULL,
  policy_id uuid,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'converted') = (policy_id IS NOT NULL))
);
CREATE INDEX quotes_client_idx ON quotes (client_id);
CREATE INDEX quotes_created_idx ON quotes (created_at DESC);

CREATE SEQUENCE policy_number_seq START 1;

CREATE TABLE policies (
  id uuid PRIMARY KEY,
  policy_number text NOT NULL UNIQUE CHECK (policy_number ~ '^POL-[0-9]{4}-[0-9]{6}$'),
  client_id uuid NOT NULL,
  quote_id uuid NOT NULL UNIQUE REFERENCES quotes (id), -- a quote converts at most once
  product_id uuid NOT NULL,
  product_name text NOT NULL,
  coverages jsonb NOT NULL,
  inputs jsonb NOT NULL,
  premium_minor int NOT NULL CHECK (premium_minor >= 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  term_months int NOT NULL CHECK (term_months BETWEEN 1 AND 60),
  status text NOT NULL CHECK (status IN ('draft', 'under_review', 'approved', 'active', 'cancelled', 'expired')),
  effective_date date,
  expiry_date date,
  renewal_date date,
  underwriting_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  decision_reason text,
  cancellation_reason text CHECK (cancellation_reason IN ('UNDERWRITING_REJECTED', 'CLIENT_REQUEST', 'ADMIN_ACTION', 'NON_PAYMENT')),
  cancellation_note text,
  payment_id uuid,
  submitted_at timestamptz,
  approved_at timestamptz,
  activated_at timestamptz,
  cancelled_at timestamptz,
  expired_at timestamptz,
  created_by uuid NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'cancelled') = (cancellation_reason IS NOT NULL)),
  CHECK (status NOT IN ('active', 'expired') OR (effective_date IS NOT NULL AND expiry_date IS NOT NULL AND renewal_date IS NOT NULL))
);
CREATE INDEX policies_client_idx ON policies (client_id);
CREATE INDEX policies_active_expiry_idx ON policies (expiry_date) WHERE status = 'active';

CREATE TABLE policy_status_history (
  id uuid PRIMARY KEY,
  policy_id uuid NOT NULL REFERENCES policies (id),
  from_status text,
  to_status text NOT NULL,
  actor_id text NOT NULL,
  actor_role text NOT NULL,
  reason text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX policy_status_history_policy_idx ON policy_status_history (policy_id, occurred_at);

CREATE TABLE underwriting_rules (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE,
  description text NOT NULL,
  type text NOT NULL CHECK (type IN ('max_total_premium', 'max_coverage_limit', 'input_range')),
  params jsonb NOT NULL,
  action text NOT NULL DEFAULT 'flag' CHECK (action = 'flag'),
  enabled boolean NOT NULL DEFAULT true,
  version int NOT NULL DEFAULT 1,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
