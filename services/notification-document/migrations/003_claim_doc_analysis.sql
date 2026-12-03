-- AI reading of claim evidence (AC-CLM-11). One job per claim_evidence document, queued in the upload
-- transaction and processed by the background analyser (src/claims-ai/doc-analyzer.ts). The structured result
-- is published as ClaimDocumentAnalyzed; it is also kept here for operations (never returned to clients).
CREATE TABLE doc_analysis_jobs (
  document_id uuid PRIMARY KEY REFERENCES documents (id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  processing_started_at timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 500),
  result_status text CHECK (result_status IN ('analyzed', 'unreadable', 'not_analyzed', 'failed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX doc_analysis_jobs_due_idx ON doc_analysis_jobs (status, next_attempt_at);
