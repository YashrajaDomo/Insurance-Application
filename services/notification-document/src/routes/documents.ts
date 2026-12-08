// Document endpoints: multipart upload (validated), scoped list, metadata and secure download.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  AppError,
  listQuerySchema,
  notFound,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  runListQuery,
  type Db,
  type Principal,
} from '@insurance/service-kit';
import {
  contentDisposition,
  detectContentType,
  isAllowedContentType,
  sanitizeFileName,
} from '../domain/files.js';
import { DOCUMENT_COLUMNS, insertDocument, type DocumentDto } from '../documents.js';
import type { DocumentStorage } from '../storage.js';

const SERVICE = 'notification-document';

const uploadFields = z
  .object({
    kind: z.enum(['claim_evidence', 'other']),
    ownerClientId: z.uuid().optional(),
    relatedId: z.uuid().optional(),
  })
  .strict();

const listQuery = listQuerySchema
  .extend({
    kind: z.enum(['policy_document', 'claim_evidence', 'claim_document', 'other']).optional(),
    relatedId: z.uuid().optional(),
    ownerClientId: z.uuid().optional(),
  })
  .strict();

const idParams = z.object({ id: z.uuid() });

interface UploadedFile {
  data: Buffer;
  filename: string;
  mimetype: string;
}

/** Reads the multipart body: text fields plus at most one file (limits are set when the plugin is registered). */
export async function readMultipart(
  req: FastifyRequest,
): Promise<{ fields: Record<string, string>; file?: UploadedFile }> {
  if (!req.isMultipart()) throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Expected multipart/form-data');
  const fields: Record<string, string> = {};
  let file: UploadedFile | undefined;
  try {
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const data = await part.toBuffer();
        if (part.fieldname !== 'file')
          throw new AppError('VALIDATION_FAILED', 'The file must be sent in the "file" field');
        file = { data, filename: part.filename, mimetype: part.mimetype };
      } else {
        fields[part.fieldname] = String(part.value);
      }
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    const code = (err as { code?: string }).code;
    if (code === 'FST_REQ_FILE_TOO_LARGE')
      throw new AppError('PAYLOAD_TOO_LARGE', 'File exceeds the 10 MiB limit');
    if (code === 'FST_FILES_LIMIT') throw new AppError('VALIDATION_FAILED', 'Only one file may be uploaded');
    throw new AppError('VALIDATION_FAILED', 'Malformed multipart request');
  }
  return { fields, file };
}

export function registerDocumentRoutes(app: FastifyInstance, db: Db, storage: DocumentStorage) {
  const policy = new AccessPolicy(db);

  async function deny(req: FastifyRequest, user: Principal, ownerClientId: string): Promise<never> {
    await recordAudit(db, {
      actor: user,
      action: 'document.upload',
      resourceType: 'document',
      resourceId: null,
      outcome: 'denied',
      correlationId: req.correlationId,
      details: { ownerClientId },
    });
    throw notFound('Client');
  }

  /**
   * Loads a document the caller may access; otherwise 404 (no existence disclosure). Every access to a
   * sensitive file is audited (AC-SAF-07): who, role, which document, view or download, success or denied —
   * metadata only, never the file contents.
   */
  async function loadAccessible(req: FastifyRequest, action: 'document.view' | 'document.download') {
    const user = requirePrincipal(req);
    const { id } = parse(idParams, req.params);
    const doc = await db.one<DocumentDto & { storageKey: string }>(
      `SELECT ${DOCUMENT_COLUMNS}, storage_key AS "storageKey" FROM documents WHERE id = $1`,
      [id],
    );
    const allowed = doc ? await policy.canAccessClient(user, doc.ownerClientId) : false;
    await recordAudit(db, {
      actor: user,
      action,
      resourceType: 'document',
      resourceId: id,
      outcome: allowed ? 'success' : 'denied',
      correlationId: req.correlationId,
      details: doc ? { kind: doc.kind, ownerClientId: doc.ownerClientId } : { reason: 'not_found' },
    });
    if (!doc || !allowed) throw notFound('Document');
    return doc;
  }

  app.post('/v1/documents', async (req, reply) => {
    const user = requirePrincipal(req);
    const { fields, file } = await readMultipart(req);
    const input = parse(uploadFields, fields);

    // Ownership: clients upload for themselves, agents for assigned clients, admins for anyone.
    let ownerClientId: string;
    if (user.role === 'client') {
      ownerClientId = input.ownerClientId ?? user.userId;
      if (ownerClientId !== user.userId) await deny(req, user, ownerClientId);
    } else {
      if (!input.ownerClientId) {
        throw new AppError('VALIDATION_FAILED', 'ownerClientId is required', [
          { path: 'ownerClientId', message: 'required' },
        ]);
      }
      ownerClientId = input.ownerClientId;
      if (!(await policy.canAccessClient(user, ownerClientId))) await deny(req, user, ownerClientId);
    }

    if (!file)
      throw new AppError('VALIDATION_FAILED', 'A file is required', [{ path: 'file', message: 'required' }]);
    if (!isAllowedContentType(file.mimetype)) {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE', 'Only PDF, PNG and JPEG files are allowed');
    }
    if (file.data.length === 0)
      throw new AppError('VALIDATION_FAILED', 'File is empty', [{ path: 'file', message: 'empty' }]);
    if (detectContentType(file.data) !== file.mimetype) {
      throw new AppError('VALIDATION_FAILED', 'File content does not match its declared type', [
        { path: 'file', message: 'magic bytes do not match content type' },
      ]);
    }

    const storageKey = await storage.put(file.data, { contentType: file.mimetype });
    try {
      const doc = await db.tx(async (tx) => {
        const created = await insertDocument(
          tx,
          {
            ownerClientId,
            kind: input.kind,
            relatedId: input.relatedId ?? null,
            fileName: sanitizeFileName(file.filename),
            contentType: file.mimetype as DocumentDto['contentType'],
            data: file.data,
            storageKey,
            createdBy: user.userId,
          },
          requestContext(req, SERVICE),
        );
        await recordAudit(tx, {
          actor: user,
          action: 'document.upload',
          resourceType: 'document',
          resourceId: created!.id,
          outcome: 'success',
          correlationId: req.correlationId,
          details: { ownerClientId, kind: input.kind },
        });
        return created!;
      });
      return reply.status(201).send(doc);
    } catch (err) {
      await storage.remove(storageKey);
      throw err;
    }
  });

  app.get('/v1/documents', async (req) => {
    const user = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [policy.scope(user, 'owner_client_id', params)];
    for (const [column, value] of [
      ['kind', q.kind],
      ['related_id', q.relatedId],
      ['owner_client_id', q.ownerClientId],
    ] as const) {
      if (value === undefined) continue;
      params.push(value);
      where.push(`${column} = $${params.length}`);
    }
    return runListQuery(db, {
      select: DOCUMENT_COLUMNS,
      from: 'documents',
      where,
      params,
      sortable: { createdAt: 'created_at', fileName: 'file_name' },
      defaultSort: '-createdAt',
      query: q,
    });
  });

  app.get('/v1/documents/:id', async (req) => {
    const { storageKey: _storageKey, ...doc } = await loadAccessible(req, 'document.view');
    return doc;
  });

  app.get('/v1/documents/:id/content', async (req, reply) => {
    const doc = await loadAccessible(req, 'document.download');
    const stream = await storage.read(doc.storageKey).catch(() => {
      throw notFound('Document content');
    });
    return reply
      .header('content-type', doc.contentType)
      .header('content-disposition', contentDisposition(doc.fileName))
      .header('x-content-type-options', 'nosniff')
      .send(stream);
  });
}
