-- Knowledge base for the AI assistant: original files live in object storage (Azure Blob), metadata and
-- chunk embeddings live here (PostgreSQL + pgvector, notification database only).
-- vector(1536) = text-embedding-3-small; EMBEDDING_DIMENSIONS is checked against this column at boot.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE kb_documents (
  id uuid PRIMARY KEY,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description text CHECK (length(description) <= 1000),
  -- health | life | motor | general (claims, billing, cross-product guides)
  category text NOT NULL CHECK (category IN ('health', 'life', 'motor', 'general')),
  -- public: every signed-in user; internal: admins only; client: one client (+ assigned agents, admins)
  visibility text NOT NULL CHECK (visibility IN ('public', 'internal', 'client')),
  owner_client_id text,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (content_type IN (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain')),
  size_bytes int NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  storage_provider text NOT NULL CHECK (storage_provider IN ('azure_blob', 'local')),
  storage_container text,
  storage_key text NOT NULL UNIQUE,
  -- Increments whenever the file is replaced or a re-index is requested; chunks carry the version they came from.
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  status text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'processing', 'indexed', 'failed')),
  attempts int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  processing_started_at timestamptz,
  chunk_count int NOT NULL DEFAULT 0,
  extracted_chars int,
  page_count int,
  embedding_model text,
  extract_ms int,
  embed_ms int,
  embeddings_reused int,
  indexed_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((visibility = 'client') = (owner_client_id IS NOT NULL))
);
-- Duplicate detection: the same bytes can only be in the knowledge base once.
CREATE UNIQUE INDEX kb_documents_sha256_unique ON kb_documents (sha256);
CREATE INDEX kb_documents_work_idx ON kb_documents (next_attempt_at) WHERE status IN ('uploaded', 'failed', 'processing');

CREATE TABLE kb_chunks (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES kb_documents (id) ON DELETE CASCADE,
  document_version int NOT NULL,
  chunk_index int NOT NULL CHECK (chunk_index >= 0),
  content text NOT NULL CHECK (length(content) > 0),
  content_sha256 text NOT NULL,
  section text,
  page_start int,
  page_end int,
  -- Copied from the document so the access filter runs inside the vector query itself.
  visibility text NOT NULL,
  owner_client_id text,
  category text NOT NULL,
  embedding_model text NOT NULL,
  embedding vector(1536) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_index)
);
-- Approximate nearest-neighbour search on cosine distance.
CREATE INDEX kb_chunks_embedding_hnsw ON kb_chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX kb_chunks_access_idx ON kb_chunks (visibility, owner_client_id);
-- Re-index reuses embeddings of unchanged chunk text.
CREATE INDEX kb_chunks_reuse_idx ON kb_chunks (content_sha256, embedding_model);
