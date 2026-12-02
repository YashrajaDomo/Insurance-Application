// Background ingestion: stored file -> text extraction -> chunking -> embeddings -> pgvector, with status tracking.
// Work is claimed from kb_documents (status uploaded / retryable failed / stale processing), so it survives
// restarts and never runs twice for the same version. Results are only written if the document still has
// the version that was processed (a delete or re-index in the meantime discards them).
import { createHash, randomUUID } from 'node:crypto';
import type { Db, Logger } from '@insurance/service-kit';
import { chunkText } from '../domain/chunking.js';
import type { KbContentType } from '../domain/kb-files.js';
import { readAll, type DocumentStorage } from '../storage.js';
import { ExtractionError, extractText } from './extract.js';
import { AiError, type AiClient } from './foundry.js';
import { toVectorLiteral } from './kb-repo.js';

interface Claimed {
  id: string;
  version: number;
  attempts: number;
  contentType: KbContentType;
  storageKey: string;
  sha256: string;
  visibility: string;
  ownerClientId: string | null;
  category: string;
}

export interface IndexerOptions {
  maxAttempts: number;
  chunkSize: number;
  chunkOverlap: number;
  /** Base delay before an automatic retry; doubles per attempt. */
  retryBaseMs?: number;
}

/** A failure that retrying the same bytes cannot fix (bad file, missing config, rejected request). */
class PermanentError extends Error {}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class KbIndexer {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly storage: DocumentStorage,
    private readonly ai: AiClient,
    private readonly logger: Logger,
    private readonly opts: IndexerOptions,
  ) {}

  start(intervalMs: number): void {
    this.stopped = false;
    const tick = () => {
      if (this.stopped) return;
      this.runOnce()
        .catch((err) => this.logger.error({ err }, 'kb indexer loop failed'))
        .finally(() => {
          if (!this.stopped) this.timer = setTimeout(tick, intervalMs);
        });
    };
    this.timer = setTimeout(tick, 0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
  }

  /** Processes every claimable document, one at a time. Returns how many were processed. */
  runOnce(): Promise<number> {
    this.running ??= (async () => {
      let n = 0;
      try {
        for (let doc = await this.claim(); doc; doc = await this.claim()) {
          await this.process(doc);
          n++;
          if (this.stopped) break;
        }
      } finally {
        this.running = undefined;
      }
      return n;
    })();
    return this.running;
  }

  private async claim(): Promise<Claimed | undefined> {
    return this.db.one<Claimed>(
      `UPDATE kb_documents SET status = 'processing', attempts = attempts + 1, processing_started_at = now(), updated_at = now()
       WHERE id = (
         SELECT id FROM kb_documents
         WHERE (status = 'uploaded' AND next_attempt_at <= now())
            OR (status = 'failed' AND attempts < $1 AND next_attempt_at <= now())
            OR (status = 'processing' AND processing_started_at < now() - interval '15 minutes')
         ORDER BY next_attempt_at, created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED)
       RETURNING id, version, attempts, content_type AS "contentType", storage_key AS "storageKey", sha256,
                 visibility, owner_client_id AS "ownerClientId", category`,
      [this.opts.maxAttempts],
    );
  }

  private async process(doc: Claimed): Promise<void> {
    const started = Date.now();
    const log = this.logger.child({ documentId: doc.id, version: doc.version, attempt: doc.attempts });
    try {
      // 1. Original file from object storage, integrity-checked against the hash taken at upload.
      let data: Buffer;
      try {
        data = await readAll(this.storage, doc.storageKey);
      } catch (err) {
        const code =
          (err as { statusCode?: number; code?: string }).statusCode ?? (err as { code?: string }).code;
        if (code === 404 || code === 'ENOENT')
          throw new PermanentError('The original file is missing from storage');
        throw new Error(`Storage read failed: ${(err as Error).message.slice(0, 200)}`);
      }
      if (createHash('sha256').update(data).digest('hex') !== doc.sha256) {
        throw new PermanentError('Stored file does not match the uploaded file (sha256 mismatch)');
      }

      // 2. Text extraction and 3. chunking.
      const t0 = Date.now();
      const extracted = await extractText(data, doc.contentType);
      const chunks = chunkText(extracted.pages, {
        size: this.opts.chunkSize,
        overlap: this.opts.chunkOverlap,
      });
      const extractMs = Date.now() - t0;
      if (chunks.length === 0) throw new PermanentError('The document produced no text chunks');

      // 4. Embeddings: reuse vectors of identical chunk text (same model), embed only the rest.
      const problem = this.ai.embeddingProblem();
      if (problem) throw new PermanentError(`Embeddings unavailable. ${problem}`);
      const model = this.ai.embeddingModel;
      const hashes = chunks.map((c) => sha(c.content));
      const reusedRows = await this.db.query<{ h: string; v: string }>(
        `SELECT DISTINCT ON (content_sha256) content_sha256 AS h, embedding::text AS v
         FROM kb_chunks WHERE embedding_model = $1 AND content_sha256 = ANY($2::text[])`,
        [model, hashes],
      );
      const known = new Map(reusedRows.map((r) => [r.h, JSON.parse(r.v) as number[]]));
      const todo = [...new Set(hashes.filter((h) => !known.has(h)))];
      const t1 = Date.now();
      if (todo.length) {
        const texts = todo.map((h) => chunks[hashes.indexOf(h)]!.content);
        const vectors = await this.ai.embed(texts);
        todo.forEach((h, i) => known.set(h, vectors[i]!));
      }
      const embedMs = Date.now() - t1;

      // 5. Replace this document's chunks atomically, only if the document is still at this version.
      const written = await this.db.tx(async (tx) => {
        const current = await tx.one<{ version: number }>(
          'SELECT version FROM kb_documents WHERE id = $1 FOR UPDATE',
          [doc.id],
        );
        if (!current || current.version !== doc.version) return false;
        await tx.query('DELETE FROM kb_chunks WHERE document_id = $1', [doc.id]);
        for (let i = 0; i < chunks.length; i += 50) {
          const params: unknown[] = [];
          const rows = chunks.slice(i, i + 50).map((c, j) => {
            const h = hashes[i + j]!;
            params.push(
              randomUUID(),
              doc.id,
              doc.version,
              c.index,
              c.content,
              h,
              c.section ?? null,
              c.pageStart ?? null,
              c.pageEnd ?? null,
              doc.visibility,
              doc.ownerClientId,
              doc.category,
              model,
              toVectorLiteral(known.get(h)!),
            );
            const b = j * 14;
            return `(${Array.from({ length: 14 }, (_, k) => `$${b + k + 1}`).join(', ')}::vector)`;
          });
          await tx.query(
            `INSERT INTO kb_chunks (id, document_id, document_version, chunk_index, content, content_sha256, section,
               page_start, page_end, visibility, owner_client_id, category, embedding_model, embedding)
             VALUES ${rows.join(', ')}`,
            params,
          );
        }
        await tx.query(
          `UPDATE kb_documents SET status = 'indexed', last_error = NULL, chunk_count = $2, extracted_chars = $3,
             page_count = $4, embedding_model = $5, extract_ms = $6, embed_ms = $7, embeddings_reused = $8,
             indexed_at = now(), processing_started_at = NULL, updated_at = now()
           WHERE id = $1`,
          [
            doc.id,
            chunks.length,
            extracted.chars,
            extracted.pageCount ?? null,
            model,
            extractMs,
            embedMs,
            chunks.length - hashes.filter((h) => todo.includes(h)).length,
          ],
        );
        return true;
      });
      log.info(
        {
          chunks: chunks.length,
          embedded: todo.length,
          extractMs,
          embedMs,
          totalMs: Date.now() - started,
          written,
        },
        written ? 'kb document indexed' : 'kb document changed while indexing; result discarded',
      );
    } catch (err) {
      const permanent =
        err instanceof PermanentError ||
        err instanceof ExtractionError ||
        (err instanceof AiError && !err.retryable);
      const message = (err as Error).message.slice(0, 500);
      const delayMs = (this.opts.retryBaseMs ?? 30_000) * 2 ** Math.max(0, doc.attempts - 1);
      await this.db.query(
        `UPDATE kb_documents SET status = 'failed', last_error = $3, processing_started_at = NULL, updated_at = now(),
           attempts = CASE WHEN $4::boolean THEN GREATEST(attempts, $5::int) ELSE attempts END,
           next_attempt_at = now() + make_interval(secs => $6::double precision)
         WHERE id = $1 AND version = $2`,
        [doc.id, doc.version, message, permanent, this.opts.maxAttempts, delayMs / 1000],
      );
      log.warn(
        { err: { name: (err as Error).name, message }, permanent, totalMs: Date.now() - started },
        'kb document indexing failed',
      );
    }
  }
}
