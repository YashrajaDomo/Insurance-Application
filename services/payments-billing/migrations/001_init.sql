-- payments-billing schema (docs/domain-model.md §5). Kit tables (outbox, processed_events, audit_log,
-- idempotency_keys, agent_assignments, account_status) are created by the service kit.

CREATE SEQUENCE IF NOT EXISTS invoice_number_seq START 1;

CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY,
  invoice_number text NOT NULL UNIQUE CHECK (invoice_number ~ '^INV-[0-9]{4}-[0-9]{6,}$'),
  client_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  policy_number text,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  due_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('open', 'paid', 'void')),
  paid_at timestamptz,
  voided_at timestamptz,
  void_reason text,
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL)),
  CHECK ((status = 'void') = (voided_at IS NOT NULL))
);
-- AC-PAY-01: a policy is approved at most once, so it gets at most one invoice ever (also after voiding).
-- Duplicate/redelivered PolicyApproved events therefore can never create a second invoice.
CREATE UNIQUE INDEX IF NOT EXISTS invoices_one_per_policy ON invoices (policy_id);
CREATE INDEX IF NOT EXISTS invoices_client_idx ON invoices (client_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('premium', 'claim_payout')),
  client_id uuid NOT NULL,
  invoice_id uuid REFERENCES invoices (id),
  policy_id uuid,
  claim_id uuid,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0,
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded')),
  provider_ref text,
  failure_code text,
  idempotency_key text NOT NULL,
  created_by text NOT NULL,
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- AC-PAY-06: sum of refunds can never exceed the paid amount.
  CHECK (refunded_minor >= 0 AND refunded_minor <= amount_minor),
  CHECK (
    (kind = 'premium' AND invoice_id IS NOT NULL AND claim_id IS NULL)
    OR (kind = 'claim_payout' AND claim_id IS NOT NULL AND invoice_id IS NULL)
  ),
  CHECK (status <> 'failed' OR failure_code IS NOT NULL),
  CHECK (status NOT IN ('refunded', 'partially_refunded') OR kind = 'premium')
);
-- AC-PAY-03: at most one successful premium payment per invoice (refund states still count as "was paid").
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_success_per_invoice ON payments (invoice_id)
  WHERE kind = 'premium' AND status IN ('succeeded', 'refunded', 'partially_refunded');
-- Claim payout idempotency: exactly one payout per claim (key claim-payout-<claimId>).
CREATE UNIQUE INDEX IF NOT EXISTS payments_one_payout_per_claim ON payments (claim_id) WHERE kind = 'claim_payout';
CREATE INDEX IF NOT EXISTS payments_client_idx ON payments (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS payments_policy_idx ON payments (policy_id);

CREATE TABLE IF NOT EXISTS refunds (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments (id),
  client_id uuid NOT NULL,
  policy_id uuid,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
  compensation boolean NOT NULL DEFAULT false,
  provider_ref text,
  failure_code text,
  idempotency_key text NOT NULL,
  created_by text NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'failed' OR failure_code IS NOT NULL)
);
-- Compensation (saga) refunds happen at most once per payment.
CREATE UNIQUE INDEX IF NOT EXISTS refunds_one_compensation_per_payment ON refunds (payment_id) WHERE compensation;
CREATE INDEX IF NOT EXISTS refunds_payment_idx ON refunds (payment_id);
CREATE INDEX IF NOT EXISTS refunds_client_idx ON refunds (client_id, created_at DESC);

-- Out-of-order safety: a PolicyApproved that arrives after PolicyCancelled must not issue an invoice.
CREATE TABLE IF NOT EXISTS policy_cancellations (
  policy_id uuid PRIMARY KEY,
  was_active boolean NOT NULL,
  cancellation_reason text NOT NULL,
  cancelled_at timestamptz NOT NULL DEFAULT now()
);
