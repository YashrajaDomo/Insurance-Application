// Background reading of claim evidence by the AI (AC-CLM-11): stored file -> PDF text or image -> AI (JSON) ->
// normalised facts -> ClaimDocumentAnalyzed (outbox) + result kept on the job. Same claim/retry pattern as the
// knowledge-base indexer: jobs are claimed with FOR UPDATE SKIP LOCKED, survive restarts, and a stale
// "processing" job is picked up again. Every outcome ends in exactly one event, so claims never waits forever:
// AI not configured -> not_analyzed; unreadable scan -> unreadable; retries exhausted -> failed.
import { createHash, randomUUID } from 'node:crypto';
import {
  AiError,
  enqueueEvent,
  makeEvent,
  messageText,
  scanUntrustedText,
  type AiClient,
  type Db,
  type Logger,
} from '@insurance/service-kit';
import { buildDocMessages, parseDocAnalysis, type ClaimDocAnalysis } from '../domain/claim-doc.js';
import { ExtractionError, extractText } from '../knowledge/extract.js';
import { readAll, type DocumentStorage } from '../storage.js';

interface Job {
  documentId: string;
  attempts: number;
  ownerClientId: string;
  relatedId: string | null;
  fileName: string;
  contentType: 'application/pdf' | 'image/png' | 'image/jpeg';
  storageKey: string;
  sha256: string;
}

export interface DocAnalyzerOptions {
  maxAttempts: number;
  /** Base delay before an automatic retry; doubles per attempt. */
  retryBaseMs?: number;
}

/** A failure retrying cannot fix. */
class PermanentError extends Error {}

export class ClaimDocAnalyzer {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly storage: DocumentStorage,
    private readonly ai: AiClient,
    private readonly logger: Logger,
    private readonly opts: DocAnalyzerOptions,
  ) {}

  start(intervalMs: number): void {
    this.stopped = false;
    const tick = () => {
      if (this.stopped) return;
      this.runOnce()
        .catch((err) => this.logger.error({ err }, 'claim document analyser loop failed'))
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

  /** Processes every due job, one at a time. Returns how many were processed. */
  runOnce(): Promise<number> {
    this.running ??= (async () => {
      let n = 0;
      try {
        for (let job = await this.claim(); job; job = await this.claim()) {
          await this.process(job);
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

  private claim(): Promise<Job | undefined> {
    return this.db.one<Job>(
      `UPDATE doc_analysis_jobs j SET status = 'processing', attempts = attempts + 1,
              processing_started_at = now(), updated_at = now()
       FROM documents d
       WHERE d.id = j.document_id AND j.document_id = (
         SELECT document_id FROM doc_analysis_jobs
         WHERE (status = 'queued' AND next_attempt_at <= now())
            OR (status = 'processing' AND processing_started_at < now() - interval '10 minutes')
         ORDER BY next_attempt_at, created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED)
       RETURNING j.document_id AS "documentId", j.attempts, d.owner_client_id AS "ownerClientId",
                 d.related_id AS "relatedId", d.file_name AS "fileName", d.content_type AS "contentType",
                 d.storage_key AS "storageKey", d.sha256`,
    );
  }

  /** Reads the document and asks the model; throws AiError (maybe retryable) or PermanentError. */
  private async analyse(job: Job): Promise<ClaimDocAnalysis> {
    if (this.ai.chatProblem()) {
      return {
        status: 'not_analyzed',
        documentType: 'unknown',
        facts: {},
        issues: ['Automatic document reading is not configured; an assessor will review this file.'],
      };
    }
    let data: Buffer;
    try {
      data = await readAll(this.storage, job.storageKey);
    } catch (err) {
      const code =
        (err as { statusCode?: number; code?: string }).statusCode ?? (err as { code?: string }).code;
      if (code === 404 || code === 'ENOENT') throw new PermanentError('The original file is missing');
      throw new Error(`Storage read failed: ${(err as Error).message.slice(0, 200)}`);
    }
    if (createHash('sha256').update(data).digest('hex') !== job.sha256) {
      throw new PermanentError('Stored file does not match the uploaded file (sha256 mismatch)');
    }

    let messages;
    let flaggedText = false;
    if (job.contentType === 'application/pdf') {
      try {
        const extracted = await extractText(data, 'application/pdf');
        const text = extracted.pages.map((p) => `[page ${p.page}]\n${p.text}`).join('\n');
        // Instructions hidden in the document are data (AC-SAF-04): flagged for the assessor, never obeyed.
        flaggedText = scanUntrustedText(text).length > 0;
        messages = buildDocMessages({ fileName: job.fileName, contentType: job.contentType, text });
      } catch (err) {
        if (err instanceof ExtractionError) {
          return {
            status: 'unreadable',
            documentType: 'unknown',
            facts: {},
            issues: [
              'This PDF has no readable text (it may be a scan). Please upload a clear photo (PNG or JPEG) of each page instead.',
            ],
          };
        }
        throw err;
      }
    } else {
      messages = buildDocMessages({
        fileName: job.fileName,
        contentType: job.contentType,
        imageDataUrl: `data:${job.contentType};base64,${data.toString('base64')}`,
      });
    }

    // One retry when the model's output is not a usable JSON object.
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.ai.chat(messages, { json: true });
      const parsed = parseDocAnalysis(res.content);
      if (parsed) {
        if (!(flaggedText || parsed.embeddedInstructions)) return { ...parsed, model: res.model };
        return {
          ...parsed,
          embeddedInstructions: true,
          issues: [
            ...parsed.issues.slice(0, 4),
            'Contains text addressed to automated reviewers; it was ignored and needs a human check.',
          ],
          model: res.model,
        };
      }
      this.logger.warn(
        { documentId: job.documentId, chars: res.content.length, prompt: messageText(messages[1]!).length },
        'claim document analysis was not valid JSON',
      );
    }
    return {
      status: 'failed',
      documentType: 'unknown',
      facts: {},
      issues: ['The document could not be analysed automatically; an assessor will review it.'],
      model: this.ai.chatModel,
    };
  }

  private async process(job: Job): Promise<void> {
    const started = Date.now();
    const log = this.logger.child({ documentId: job.documentId, attempt: job.attempts });
    let result: ClaimDocAnalysis;
    try {
      result = await this.analyse(job);
    } catch (err) {
      const retryable = !(err instanceof PermanentError) && !(err instanceof AiError && !err.retryable);
      const message = (err as Error).message.slice(0, 500);
      if (retryable && job.attempts < this.opts.maxAttempts) {
        const delayMs = (this.opts.retryBaseMs ?? 20_000) * 2 ** Math.max(0, job.attempts - 1);
        await this.db.query(
          `UPDATE doc_analysis_jobs SET status = 'queued', last_error = $2, processing_started_at = NULL,
             next_attempt_at = now() + make_interval(secs => $3::double precision), updated_at = now()
           WHERE document_id = $1`,
          [job.documentId, message, delayMs / 1000],
        );
        log.warn({ err: { message }, delayMs }, 'claim document analysis failed; will retry');
        return;
      }
      log.warn({ err: { message } }, 'claim document analysis failed permanently');
      result = {
        status: 'failed',
        documentType: 'unknown',
        facts: {},
        issues: ['The document could not be analysed automatically; an assessor will review it.'],
      };
    }

    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE doc_analysis_jobs SET status = 'done', result_status = $2, result = $3::jsonb,
           processing_started_at = NULL, updated_at = now()
         WHERE document_id = $1`,
        [job.documentId, result.status, JSON.stringify(result)],
      );
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'ClaimDocumentAnalyzed',
            aggregateType: 'document',
            aggregateId: job.documentId,
            // DocumentUploaded is version 1 of the document aggregate; the analysis is version 2.
            aggregateVersion: 2,
            payload: {
              documentId: job.documentId,
              ownerClientId: job.ownerClientId,
              ...(job.relatedId ? { relatedId: job.relatedId } : {}),
              status: result.status,
              documentType: result.documentType,
              facts: result.facts,
              issues: result.issues,
              ...(result.confidence === undefined ? {} : { confidence: result.confidence }),
              ...(result.model ? { model: result.model.slice(0, 100) } : {}),
              ...(result.embeddedInstructions ? { embeddedInstructions: true } : {}),
            },
          },
          {
            producer: 'notification-document',
            actor: { userId: 'system', role: 'system' },
            correlationId: randomUUID(),
          },
        ),
      );
    });
    log.info(
      { status: result.status, documentType: result.documentType, totalMs: Date.now() - started },
      'claim document analysed',
    );
  }
}
