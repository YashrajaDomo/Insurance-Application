// Knowledge base endpoints. Admins upload / replace / re-index / delete; everyone lists and downloads only the
// documents they may read (public, their own or their assigned clients'). Indexing runs in the background.
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  listQuerySchema,
  notFound,
  parse,
  recordAudit,
  requirePrincipal,
  requireRole,
  runListQuery,
  type Db,
  type Principal,
} from '@insurance/service-kit';
import { contentDisposition, sanitizeFileName } from '../domain/files.js';
import {
  KB_CATEGORIES,
  KB_VISIBILITIES,
  detectKbContentType,
  isAcceptedDeclaredType,
  titleFromFileName,
  type KbContentType,
} from '../domain/kb-files.js';
import { KB_COLUMNS, kbAccessPredicate, type KbDocumentDto } from '../knowledge/kb-repo.js';
import type { AiClient } from '../knowledge/foundry.js';
import type { DocumentStorage } from '../storage.js';
import { readMultipart } from './documents.js';

const text = (max: number) => z.string().trim().min(1).max(max);

const uploadFields = z
  .object({
    title: text(200).optional(),
    description: text(1000).optional(),
    category: z.enum(KB_CATEGORIES),
    visibility: z.enum(KB_VISIBILITIES).default('public'),
    ownerClientId: z.uuid().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.visibility === 'client' && !v.ownerClientId)
      ctx.addIssue({
        code: 'custom',
        path: ['ownerClientId'],
        message: 'required when visibility is client',
      });
    if (v.visibility !== 'client' && v.ownerClientId)
      ctx.addIssue({
        code: 'custom',
        path: ['ownerClientId'],
        message: 'only allowed when visibility is client',
      });
  });

const listQuery = listQuerySchema
  .extend({
    status: z.enum(['uploaded', 'processing', 'indexed', 'failed']).optional(),
    category: z.enum(KB_CATEGORIES).optional(),
    visibility: z.enum(KB_VISIBILITIES).optional(),
  })
  .strict();

const idParams = z.object({ id: z.uuid() });

export interface KbRouteDeps {
  db: Db;
  storage: DocumentStorage;
  ai: AiClient;
  /** Wakes the background indexer and drops cached answers. */
  onChange: () => void;
}

interface ValidFile {
  data: Buffer;
  fileName: string;
  contentType: KbContentType;
  sha256: string;
}

/** Reads and validates the uploaded file (type from the bytes, size, emptiness). */
async function readKbUpload(req: FastifyRequest) {
  const { fields, file } = await readMultipart(req);
  if (!file)
    throw new AppError('VALIDATION_FAILED', 'A file is required', [{ path: 'file', message: 'required' }]);
  if (file.data.length === 0)
    throw new AppError('VALIDATION_FAILED', 'File is empty', [{ path: 'file', message: 'empty' }]);
  const fileName = sanitizeFileName(file.filename);
  const contentType = detectKbContentType(file.data, fileName);
  if (!contentType || !isAcceptedDeclaredType(file.mimetype)) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Only PDF, DOCX and UTF-8 TXT files are allowed');
  }
  const valid: ValidFile = {
    data: file.data,
    fileName,
    contentType,
    sha256: createHash('sha256').update(file.data).digest('hex'),
  };
  return { fields, file: valid };
}

export function registerKnowledgeBaseRoutes(app: FastifyInstance, deps: KbRouteDeps) {
  const { db, storage, ai, onChange } = deps;

  async function duplicateOf(sha256: string, exceptId?: string) {
    return db.one<{ id: string; title: string }>(
      'SELECT id, title FROM kb_documents WHERE sha256 = $1 AND id IS DISTINCT FROM $2',
      [sha256, exceptId ?? null],
    );
  }

  function conflictDuplicate(dup: { id: string; title: string }): never {
    throw new AppError('CONFLICT', `This file is already in the knowledge base as "${dup.title}"`, [
      { path: 'file', message: `duplicate of document ${dup.id}` },
    ]);
  }

  async function store(file: ValidFile): Promise<string> {
    try {
      return await storage.put(file.data, {
        contentType: file.contentType,
        metadata: { sha256: file.sha256, purpose: 'knowledge-base' },
      });
    } catch (err) {
      req_log(app, err);
      throw new AppError('DEPENDENCY_UNAVAILABLE', 'Document storage is unavailable; the file was not saved');
    }
  }

  async function loadAccessible(user: Principal, id: string) {
    const params: unknown[] = [id];
    const doc = await db.one<KbDocumentDto & { storageKey: string }>(
      `SELECT ${KB_COLUMNS}, storage_key AS "storageKey" FROM kb_documents
       WHERE id = $1 AND ${kbAccessPredicate(user, '', params)}`,
      params,
    );
    if (!doc) throw notFound('Document');
    return doc;
  }

  const strip = ({ storageKey: _k, ...d }: KbDocumentDto & { storageKey: string }) => d;

  app.post('/v1/knowledge-base/documents', async (req, reply) => {
    const user = requireRole(req, 'admin');
    const { fields, file } = await readKbUpload(req);
    const input = parse(uploadFields, fields);
    if (input.ownerClientId) {
      const client = await db.one(`SELECT 1 FROM user_directory WHERE user_id = $1 AND role = 'client'`, [
        input.ownerClientId,
      ]);
      if (!client)
        throw new AppError('VALIDATION_FAILED', 'Unknown client', [
          { path: 'ownerClientId', message: 'not a client' },
        ]);
    }
    const dup = await duplicateOf(file.sha256);
    if (dup) conflictDuplicate(dup);

    const storageKey = await store(file);
    try {
      const doc = await db.tx(async (tx) => {
        const created = await tx.one<KbDocumentDto>(
          `INSERT INTO kb_documents (id, title, description, category, visibility, owner_client_id, file_name, content_type,
             size_bytes, sha256, storage_provider, storage_container, storage_key, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           ON CONFLICT DO NOTHING RETURNING ${KB_COLUMNS}`,
          [
            randomUUID(),
            input.title ?? titleFromFileName(file.fileName),
            input.description ?? null,
            input.category,
            input.visibility,
            input.ownerClientId ?? null,
            file.fileName,
            file.contentType,
            file.data.length,
            file.sha256,
            storage.provider,
            storage.location,
            storageKey,
            user.userId,
          ],
        );
        if (!created) throw new AppError('CONFLICT', 'This file is already in the knowledge base');
        await recordAudit(tx, {
          actor: user,
          action: 'kb_document.upload',
          resourceType: 'kb_document',
          resourceId: created.id,
          outcome: 'success',
          correlationId: req.correlationId,
          details: { title: created.title, category: created.category, visibility: created.visibility },
        });
        return created;
      });
      onChange();
      return reply.status(201).send(doc);
    } catch (err) {
      await storage.remove(storageKey).catch(() => undefined);
      throw err;
    }
  });

  /** Replaces the file of an existing document (new version); unchanged chunk texts keep their embeddings. */
  app.put('/v1/knowledge-base/documents/:id/content', async (req) => {
    const user = requireRole(req, 'admin');
    const { id } = parse(idParams, req.params);
    const { fields, file } = await readKbUpload(req);
    if (Object.keys(fields).length) throw new AppError('VALIDATION_FAILED', 'Only a file is accepted here');
    const existing = await db.one<{ storageKey: string }>(
      'SELECT storage_key AS "storageKey" FROM kb_documents WHERE id = $1',
      [id],
    );
    if (!existing) throw notFound('Document');
    const dup = await duplicateOf(file.sha256, id);
    if (dup) conflictDuplicate(dup);
    const storageKey = await store(file);
    let doc: KbDocumentDto | undefined;
    try {
      doc = await db.tx(async (tx) => {
        const updated = await tx.one<KbDocumentDto>(
          `UPDATE kb_documents SET file_name = $2, content_type = $3, size_bytes = $4, sha256 = $5, storage_provider = $6,
             storage_container = $7, storage_key = $8, version = version + 1, status = 'uploaded', attempts = 0,
             last_error = NULL, next_attempt_at = now(), updated_at = now()
           WHERE id = $1 RETURNING ${KB_COLUMNS}`,
          [
            id,
            file.fileName,
            file.contentType,
            file.data.length,
            file.sha256,
            storage.provider,
            storage.location,
            storageKey,
          ],
        );
        if (!updated) throw notFound('Document');
        await recordAudit(tx, {
          actor: user,
          action: 'kb_document.replace',
          resourceType: 'kb_document',
          resourceId: id,
          outcome: 'success',
          correlationId: req.correlationId,
          details: { version: updated.version },
        });
        return updated;
      });
    } catch (err) {
      await storage.remove(storageKey).catch(() => undefined);
      throw err;
    }
    await storage.remove(existing.storageKey).catch(() => undefined);
    onChange();
    return doc;
  });

  app.get('/v1/knowledge-base/documents', async (req) => {
    const user = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [kbAccessPredicate(user, '', params)];
    for (const [column, value] of [
      ['status', q.status],
      ['category', q.category],
      ['visibility', q.visibility],
    ] as const) {
      if (value === undefined) continue;
      params.push(value);
      where.push(`${column} = $${params.length}`);
    }
    return runListQuery(db, {
      select: KB_COLUMNS,
      from: 'kb_documents',
      where,
      params,
      sortable: { createdAt: 'created_at', title: 'title', status: 'status' },
      defaultSort: 'title',
      query: q,
    });
  });

  app.get('/v1/knowledge-base/documents/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    return strip(await loadAccessible(requirePrincipal(req), id));
  });

  app.get('/v1/knowledge-base/documents/:id/content', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const doc = await loadAccessible(requirePrincipal(req), id);
    const stream = await storage.read(doc.storageKey).catch(() => {
      throw notFound('Document content');
    });
    return reply
      .header('content-type', doc.contentType)
      .header('content-disposition', contentDisposition(doc.fileName))
      .header('x-content-type-options', 'nosniff')
      .send(stream);
  });

  /** Extracted chunks (text, section, pages, embedding size) for verification in the admin UI. */
  app.get('/v1/knowledge-base/documents/:id/chunks', async (req) => {
    requireRole(req, 'admin');
    const { id } = parse(idParams, req.params);
    const doc = await db.one<{ version: number }>('SELECT version FROM kb_documents WHERE id = $1', [id]);
    if (!doc) throw notFound('Document');
    const data = await db.query(
      `SELECT chunk_index AS "chunkIndex", section, page_start AS "pageStart", page_end AS "pageEnd", content,
              embedding_model AS "embeddingModel", vector_dims(embedding) AS "embeddingDimensions",
              document_version AS "documentVersion"
       FROM kb_chunks WHERE document_id = $1 ORDER BY chunk_index`,
      [id],
    );
    return { data };
  });

  app.post('/v1/knowledge-base/documents/:id/reindex', async (req, reply) => {
    const user = requireRole(req, 'admin');
    const { id } = parse(idParams, req.params);
    const doc = await db.tx(async (tx) => {
      const updated = await tx.one<KbDocumentDto>(
        `UPDATE kb_documents SET version = version + 1, status = 'uploaded', attempts = 0, last_error = NULL,
           next_attempt_at = now(), updated_at = now()
         WHERE id = $1 RETURNING ${KB_COLUMNS}`,
        [id],
      );
      if (!updated) throw notFound('Document');
      await recordAudit(tx, {
        actor: user,
        action: 'kb_document.reindex',
        resourceType: 'kb_document',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { version: updated.version },
      });
      return updated;
    });
    onChange();
    return reply.status(202).send(doc);
  });

  app.delete('/v1/knowledge-base/documents/:id', async (req, reply) => {
    const user = requireRole(req, 'admin');
    const { id } = parse(idParams, req.params);
    const removed = await db.tx(async (tx) => {
      // Chunks (and their vectors) go with the row: ON DELETE CASCADE.
      const row = await tx.one<{ storageKey: string; title: string }>(
        'DELETE FROM kb_documents WHERE id = $1 RETURNING storage_key AS "storageKey", title',
        [id],
      );
      if (!row) throw notFound('Document');
      await recordAudit(tx, {
        actor: user,
        action: 'kb_document.delete',
        resourceType: 'kb_document',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { title: row.title },
      });
      return row;
    });
    await storage.remove(removed.storageKey).catch((err) => req_log(app, err));
    onChange();
    return reply.status(204).send();
  });

  /** Configuration and health of the pipeline, for the admin Knowledge Base page. */
  app.get('/v1/knowledge-base/status', async (req) => {
    requireRole(req, 'admin');
    const counts = await db.query<{ status: string; n: number }>(
      'SELECT status, count(*)::int AS n FROM kb_documents GROUP BY status',
    );
    const chunks = await db.one<{ n: number }>('SELECT count(*)::int AS n FROM kb_chunks');
    return {
      storage: { provider: storage.provider, location: storage.location },
      embedding: {
        model: ai.embeddingModel || null,
        dimensions: ai.dimensions,
        configured: !ai.embeddingProblem(),
        problem: ai.embeddingProblem() ?? null,
      },
      llm: { model: ai.chatModel || null, configured: !ai.chatProblem(), problem: ai.chatProblem() ?? null },
      documents: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      chunks: chunks?.n ?? 0,
    };
  });
}

function req_log(app: FastifyInstance, err: unknown) {
  app.log.warn({ err: { message: (err as Error).message } }, 'knowledge base storage operation failed');
}
