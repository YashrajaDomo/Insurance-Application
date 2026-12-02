// Knowledge-base rows: column mapping, the access predicate shared by listing and vector search, vector literals.
import type { Principal } from '@insurance/service-kit';
import type { KbContentType } from '../domain/kb-files.js';

export interface KbDocumentDto {
  id: string;
  title: string;
  description: string | null;
  category: 'health' | 'life' | 'motor' | 'general';
  visibility: 'public' | 'internal' | 'client';
  ownerClientId: string | null;
  fileName: string;
  contentType: KbContentType;
  sizeBytes: number;
  sha256: string;
  storageProvider: 'azure_blob' | 'local';
  storageContainer: string | null;
  version: number;
  status: 'uploaded' | 'processing' | 'indexed' | 'failed';
  attempts: number;
  lastError: string | null;
  chunkCount: number;
  extractedChars: number | null;
  pageCount: number | null;
  embeddingModel: string | null;
  extractMs: number | null;
  embedMs: number | null;
  embeddingsReused: number | null;
  indexedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export const KB_COLUMNS = `id, title, description, category, visibility, owner_client_id AS "ownerClientId",
  file_name AS "fileName", content_type AS "contentType", size_bytes AS "sizeBytes", sha256,
  storage_provider AS "storageProvider", storage_container AS "storageContainer", version, status, attempts,
  last_error AS "lastError", chunk_count AS "chunkCount", extracted_chars AS "extractedChars",
  page_count AS "pageCount", embedding_model AS "embeddingModel", extract_ms AS "extractMs", embed_ms AS "embedMs",
  embeddings_reused AS "embeddingsReused", indexed_at AS "indexedAt", created_by AS "createdBy",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

/**
 * SQL predicate restricting knowledge-base rows to what the principal may read. Used by listing AND by the
 * vector search itself, so unauthorised text is never retrieved (and therefore never reaches the LLM).
 *   admin  -> everything
 *   client -> public documents + documents of their own client account
 *   agent  -> public documents + documents of actively assigned clients
 * `internal` documents are admin-only. `prefix` is the table alias ('' or 'c.').
 */
export function kbAccessPredicate(p: Principal, prefix: string, params: unknown[]): string {
  if (p.role === 'admin') return 'TRUE';
  params.push(p.userId);
  const i = params.length;
  const owner =
    p.role === 'client'
      ? `${prefix}owner_client_id = $${i}`
      : `${prefix}owner_client_id IN (SELECT client_id FROM agent_assignments WHERE agent_id = $${i} AND active = true)`;
  return `(${prefix}visibility = 'public' OR (${prefix}visibility = 'client' AND ${owner}))`;
}

/** pgvector text literal: '[0.1,0.2,...]'. Non-finite numbers are rejected. */
export function toVectorLiteral(v: number[]): string {
  if (!v.every(Number.isFinite)) throw new Error('embedding contains non-finite values');
  return `[${v.join(',')}]`;
}
