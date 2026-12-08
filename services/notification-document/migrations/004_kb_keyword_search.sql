-- Hybrid retrieval (AC-SAF-01): full-text keyword search over the same chunks as the vector search.
-- 'simple' configuration (no stemming dictionary): the assistant builds prefix queries from sanitised keywords.
CREATE INDEX IF NOT EXISTS kb_chunks_fts_idx ON kb_chunks USING gin (to_tsvector('simple', content));
