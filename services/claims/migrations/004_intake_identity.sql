-- Identity verification is the first step of the guided claim (KYC, AC-SAF-05): each attached document records
-- whether it is the claimant's photo ID or supporting evidence.
ALTER TABLE claim_intake_documents
  ADD COLUMN purpose text NOT NULL DEFAULT 'evidence' CHECK (purpose IN ('identity', 'evidence'));
