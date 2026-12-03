// Document rows: insert metadata + emit DocumentUploaded (used by uploads and policy PDF generation), and row mapping.
import { createHash, randomUUID } from 'node:crypto';
import { enqueueEvent, makeEvent, type EventContext, type Tx } from '@insurance/service-kit';
import type { AllowedContentType } from './domain/files.js';

export type DocumentKind = 'policy_document' | 'claim_evidence' | 'claim_document' | 'other';

export interface DocumentDto {
  id: string;
  ownerClientId: string;
  kind: DocumentKind;
  relatedId: string | null;
  fileName: string;
  contentType: AllowedContentType;
  sizeBytes: number;
  sha256: string;
  createdBy: string;
  createdAt: string;
}

export const DOCUMENT_COLUMNS = `id, owner_client_id AS "ownerClientId", kind, related_id AS "relatedId", file_name AS "fileName",
  content_type AS "contentType", size_bytes AS "sizeBytes", sha256, created_by AS "createdBy", created_at AS "createdAt"`;

export interface NewDocument {
  ownerClientId: string;
  kind: DocumentKind;
  relatedId: string | null;
  fileName: string;
  contentType: AllowedContentType;
  data: Buffer;
  storageKey: string;
  createdBy: string;
}

/** Inserts the metadata row and enqueues DocumentUploaded in the caller's transaction. Returns undefined on conflict. */
export async function insertDocument(
  tx: Tx,
  doc: NewDocument,
  ctx: EventContext,
): Promise<DocumentDto | undefined> {
  const id = randomUUID();
  const sha256 = createHash('sha256').update(doc.data).digest('hex');
  const rows = await tx.query<DocumentDto>(
    `INSERT INTO documents (id, owner_client_id, kind, related_id, file_name, content_type, size_bytes, sha256, storage_key, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT DO NOTHING RETURNING ${DOCUMENT_COLUMNS}`,
    [
      id,
      doc.ownerClientId,
      doc.kind,
      doc.relatedId,
      doc.fileName,
      doc.contentType,
      doc.data.length,
      sha256,
      doc.storageKey,
      doc.createdBy,
    ],
  );
  const row = rows[0];
  if (!row) return undefined;
  // Claim evidence is read by the AI in the background (AC-CLM-11); queued in the same transaction.
  if (doc.kind === 'claim_evidence') {
    await tx.query('INSERT INTO doc_analysis_jobs (document_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
  }
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'DocumentUploaded',
        aggregateType: 'document',
        aggregateId: id,
        aggregateVersion: 1,
        payload: {
          documentId: id,
          ownerClientId: doc.ownerClientId,
          kind: doc.kind,
          ...(doc.relatedId ? { relatedId: doc.relatedId } : {}),
          fileName: doc.fileName,
          contentType: doc.contentType,
          sizeBytes: doc.data.length,
          sha256,
        },
      },
      ctx,
    ),
  );
  return row;
}
