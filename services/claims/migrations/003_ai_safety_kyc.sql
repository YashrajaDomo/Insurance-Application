-- AI safety, KYC and recommendation evidence (AC-SAF-02/03/05/06).

-- Keyed one-way fingerprint of the registered date of birth (from CustomerUpdated); used only for KYC.
-- The date itself never reaches this service.
ALTER TABLE customer_projection ADD COLUMN date_of_birth_fp text CHECK (date_of_birth_fp IS NULL OR date_of_birth_fp LIKE 'fp:%');

-- The document reader found text addressed to an AI or reviewer inside the document (AC-SAF-04).
ALTER TABLE document_analysis ADD COLUMN embedded_instructions boolean NOT NULL DEFAULT false;

ALTER TABLE claim_assessments
  -- Structured recommendation (AC-SAF-02): what it relies on and what is missing.
  ADD COLUMN evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN missing_information jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Problems found when validating the AI's answer (AC-SAF-06), e.g. ["no_evidence", "low_confidence"].
  ADD COLUMN validation jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- KYC (AC-SAF-05): computed with every assessment run; an admin override is kept across re-runs.
  ADD COLUMN kyc_status text CHECK (kyc_status IS NULL OR kyc_status IN ('verified', 'failed', 'needs_manual_review')),
  ADD COLUMN kyc_checks jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN kyc_document_id uuid,
  ADD COLUMN kyc_override_status text
    CHECK (kyc_override_status IS NULL OR kyc_override_status IN ('verified', 'failed', 'needs_manual_review')),
  ADD COLUMN kyc_override_reason text CHECK (kyc_override_reason IS NULL OR char_length(kyc_override_reason) <= 500),
  ADD COLUMN kyc_overridden_by text,
  ADD COLUMN kyc_overridden_at timestamptz;
