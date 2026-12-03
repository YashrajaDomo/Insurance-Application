-- AI claim intake and assessment (AC-CLM-09..16). The claim state machine is unchanged: a guided intake is a
-- separate draft that becomes an ordinary `submitted` claim, and the AI assessment is advisory data beside it.

-- Product name/line for tailored required documents (PolicyActivated.productLine, optional). Coverages also keep
-- deductibleMinor from now on (stored inside the existing jsonb).
ALTER TABLE policy_projection ADD COLUMN product_name text;
ALTER TABLE policy_projection ADD COLUMN product_line text
  CHECK (product_line IS NULL OR product_line IN ('auto', 'home', 'travel', 'life', 'health'));

-- Client names from CustomerUpdated (name match against documents in the assessment).
CREATE TABLE customer_projection (
  client_id text PRIMARY KEY,
  full_name text NOT NULL,
  profile_complete boolean NOT NULL,
  source_version bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- AI-read facts of claim evidence (ClaimDocumentAnalyzed). Kept apart from document_projection so the two
-- events can arrive in any order. Never returned to clients except type/status/issues.
CREATE TABLE document_analysis (
  document_id uuid PRIMARY KEY,
  owner_client_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('analyzed', 'unreadable', 'not_analyzed', 'failed')),
  document_type text NOT NULL,
  facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence numeric(4, 3),
  model text,
  analyzed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE claim_intakes (
  id uuid PRIMARY KEY,
  client_id text NOT NULL,
  created_by text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'abandoned')),
  policy_id uuid,
  coverage_code text CHECK (coverage_code IS NULL OR char_length(coverage_code) BETWEEN 1 AND 32),
  incident_date date,
  description text CHECK (description IS NULL OR char_length(description) BETWEEN 1 AND 5000),
  claimed_amount_minor bigint CHECK (claimed_amount_minor IS NULL OR claimed_amount_minor > 0),
  personal_info_confirmed_at timestamptz,
  policy_reviewed_at timestamptz,
  -- 'none' | 'related' (claimed for this incident before) | 'unrelated' (other past claims), plus free text
  prior_claims_answer text CHECK (prior_claims_answer IS NULL OR prior_claims_answer IN ('none', 'related', 'unrelated')),
  prior_claims_note text CHECK (prior_claims_note IS NULL OR char_length(prior_claims_note) <= 1000),
  -- AI follow-up questions asked by the readiness check and the client's answers: [{question, answer}]
  follow_ups jsonb NOT NULL DEFAULT '[]'::jsonb,
  claim_id uuid REFERENCES claims (id),
  submitted_at timestamptz,
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'submitted') = (claim_id IS NOT NULL))
);
CREATE INDEX claim_intakes_client_idx ON claim_intakes (client_id, created_at DESC);
CREATE INDEX claim_intakes_status_idx ON claim_intakes (status, updated_at DESC);

CREATE TABLE claim_intake_documents (
  intake_id uuid NOT NULL REFERENCES claim_intakes (id),
  document_id uuid NOT NULL,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (intake_id, document_id)
);

-- Which intake a claim came from (null for claims filed with the plain form).
ALTER TABLE claims ADD COLUMN intake_id uuid;

-- Advisory AI assessment of a submitted claim (AC-CLM-12). One row per claim; a re-run overwrites it.
CREATE TABLE claim_assessments (
  claim_id uuid PRIMARY KEY REFERENCES claims (id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'unavailable', 'failed')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  processing_started_at timestamptz,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 500),
  recommendation text CHECK (recommendation IS NULL OR recommendation IN ('approve', 'reject', 'needs_more_info')),
  confidence numeric(4, 3),
  suggested_amount_minor bigint CHECK (suggested_amount_minor IS NULL OR suggested_amount_minor >= 0),
  summary text,
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  concerns jsonb NOT NULL DEFAULT '[]'::jsonb,
  checks jsonb NOT NULL DEFAULT '[]'::jsonb,
  documents jsonb NOT NULL DEFAULT '[]'::jsonb,
  history jsonb NOT NULL DEFAULT '{}'::jsonb,
  model text,
  requested_by text NOT NULL,
  -- When the current run was requested (submit or re-run): the assessor waits for document reading from here.
  requested_at timestamptz NOT NULL DEFAULT now(),
  -- Completed runs; the version of the ClaimAssessed event.
  runs int NOT NULL DEFAULT 0,
  assessed_at timestamptz,
  -- Filled by the admin decision (AC-CLM-15).
  admin_decision text CHECK (admin_decision IS NULL OR admin_decision IN ('approve', 'reject')),
  followed_ai boolean,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX claim_assessments_due_idx ON claim_assessments (status, next_attempt_at);
