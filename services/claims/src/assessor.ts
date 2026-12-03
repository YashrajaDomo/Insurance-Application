// Background AI assessment of submitted claims (AC-CLM-12). Advisory only: it never changes the claim status
// (AC-CLM-15). Same job pattern as the document analyser: rows of claim_assessments are claimed with
// FOR UPDATE SKIP LOCKED, survive restarts, and a stale "running" row is picked up again.
//
// Flow: wait (bounded) until the evidence has been read -> deterministic checks + claim history -> one JSON AI call
// (one retry on unusable output) -> store -> ClaimAssessed (admins are notified). Without a usable AI answer the
// rules-only recommendation is stored with status "unavailable", so admins always get a result.
import { randomUUID } from 'node:crypto';
import {
  AiError,
  enqueueEvent,
  makeEvent,
  type AiClient,
  type Db,
  type Logger,
  type Queryable,
} from '@insurance/service-kit';
import {
  rulesRecommendation,
  runChecks,
  type AssessmentInput,
  type Check,
} from './domain/assessment-rules.js';
import { buildAssessmentMessages, parseAssessment } from './domain/assessment-prompt.js';
import { utcToday } from './domain/claim-state.js';
import { findClaim } from './claim-store.js';
import {
  claimDocuments,
  customerOf,
  first,
  followUpsOf,
  priorClaimsOf,
  type IntakeRow,
} from './intake-store.js';
import { findPolicy } from './policies.js';

export interface AssessorOptions {
  maxAttempts: number;
  /** How long to wait for documents still being read before assessing without them. */
  docWaitMs: number;
  /** Base delay before a retry after a transient AI error; doubles per attempt. */
  retryBaseMs?: number;
  /** Delay between checks while documents are still being read. */
  pollMs?: number;
}

interface Job {
  claimId: string;
  attempts: number;
  requestedAt: Date | string;
}

/** Builds the assessment input of a submitted claim; undefined when its policy is unknown. */
export async function claimAssessmentInput(
  db: Queryable,
  claimId: string,
): Promise<AssessmentInput | undefined> {
  const claim = await findClaim(db, claimId);
  if (!claim) return undefined;
  const policy = await findPolicy(db, claim.policy_id);
  const coverage = policy?.coverages.find((c) => c.code === claim.coverage_code);
  const intake = claim.intake_id
    ? await first<IntakeRow>(
        db,
        `SELECT personal_info_confirmed_at, policy_reviewed_at, prior_claims_answer, prior_claims_note, follow_ups
         FROM claim_intakes WHERE id = $1`,
        [claim.intake_id],
      )
    : undefined;
  return {
    claim: {
      policyId: claim.policy_id,
      coverageCode: claim.coverage_code,
      coverageName: coverage?.name,
      incidentDate: claim.incident_date,
      claimedAmountMinor: Number(claim.claimed_amount_minor),
      currency: claim.currency,
      description: claim.description,
    },
    policy: {
      status: policy?.status ?? 'unknown',
      effectiveDate: policy?.effectiveDate ?? null,
      expiryDate: policy?.expiryDate ?? null,
      limitMinor: Number(claim.coverage_limit_minor),
      deductibleMinor: coverage?.deductibleMinor,
      productLine: policy?.productLine ?? null,
      productName: policy?.productName,
    },
    customer: await customerOf(db, claim.client_id),
    documents: await claimDocuments(db, claimId),
    priorClaims: await priorClaimsOf(db, claim.client_id, claimId),
    intake: intake
      ? {
          personalInfoConfirmed: intake.personal_info_confirmed_at !== null,
          policyReviewed: intake.policy_reviewed_at !== null,
          priorClaimsAnswer: intake.prior_claims_answer,
          priorClaimsNote: intake.prior_claims_note,
          followUps: followUpsOf(intake).filter((f): f is { question: string; answer: string } =>
            Boolean(f.answer),
          ),
        }
      : undefined,
    // Checks are judged as of the submission, not of a later re-run.
    today: claim.created_at ? new Date(claim.created_at).toISOString().slice(0, 10) : utcToday(),
  };
}

interface Outcome {
  status: 'completed' | 'unavailable';
  recommendation: 'approve' | 'reject' | 'needs_more_info';
  confidence: number;
  suggestedAmountMinor: number | null;
  summary: string;
  reasons: string[];
  concerns: string[];
  model: string | null;
  lastError?: string;
}

export class ClaimAssessor {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<number> | undefined;
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly ai: AiClient | undefined,
    private readonly logger: Logger,
    private readonly opts: AssessorOptions,
  ) {}

  start(intervalMs: number): void {
    this.stopped = false;
    const tick = () => {
      if (this.stopped) return;
      this.runOnce()
        .catch((err) => this.logger.error({ err }, 'claim assessor loop failed'))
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

  /** Processes every due job, one at a time. Returns how many were taken (including ones put back to wait). */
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
      `UPDATE claim_assessments SET status = 'running', processing_started_at = now(), updated_at = now()
       WHERE claim_id = (
         SELECT claim_id FROM claim_assessments
         WHERE (status = 'queued' AND next_attempt_at <= now())
            OR (status = 'running' AND processing_started_at < now() - interval '10 minutes')
         ORDER BY next_attempt_at, created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED)
       RETURNING claim_id AS "claimId", attempts, requested_at AS "requestedAt"`,
    );
  }

  private async requeue(
    claimId: string,
    delayMs: number,
    fields: { attempts?: number; lastError?: string } = {},
  ) {
    await this.db.query(
      `UPDATE claim_assessments SET status = 'queued', processing_started_at = NULL,
         attempts = coalesce($3, attempts), last_error = coalesce($4, last_error),
         next_attempt_at = now() + make_interval(secs => $2::double precision), updated_at = now()
       WHERE claim_id = $1`,
      [claimId, delayMs / 1000, fields.attempts ?? null, fields.lastError ?? null],
    );
  }

  private async askAi(input: AssessmentInput, checks: Check[]): Promise<Outcome | undefined> {
    if (!this.ai || this.ai.chatProblem()) return undefined;
    const messages = buildAssessmentMessages(input, checks);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.ai.chat(messages, { json: true });
      const parsed = parseAssessment(res.content, {
        claimedAmountMinor: input.claim.claimedAmountMinor,
        limitMinor: input.policy.limitMinor,
      });
      if (parsed) {
        return {
          status: 'completed',
          recommendation: parsed.recommendation,
          confidence: parsed.confidence,
          suggestedAmountMinor: parsed.suggestedAmountMinor,
          summary: parsed.summary,
          reasons: parsed.reasons,
          concerns: [...parsed.concerns, ...parsed.missingInformation.map((m) => `Missing: ${m}`)],
          model: res.model || this.ai.chatModel,
        };
      }
      this.logger.warn({ chars: res.content.length }, 'claim assessment was not valid JSON');
    }
    return undefined;
  }

  private async process(job: Job): Promise<void> {
    const log = this.logger.child({ claimId: job.claimId, attempt: job.attempts + 1 });
    const input = await claimAssessmentInput(this.db, job.claimId);
    if (!input) {
      await this.db.query(
        `UPDATE claim_assessments SET status = 'failed', last_error = 'Claim not found', processing_started_at = NULL,
           updated_at = now() WHERE claim_id = $1`,
        [job.claimId],
      );
      return;
    }

    // Give the document reader time to finish, but never wait forever (AC-CLM-12).
    const reading = input.documents.filter((d) => d.status === null).length;
    if (reading > 0 && Date.now() - new Date(job.requestedAt).getTime() < this.opts.docWaitMs) {
      await this.requeue(job.claimId, this.opts.pollMs ?? 15_000);
      return;
    }

    const checks = runChecks(input);
    let outcome: Outcome | undefined;
    let lastError: string | undefined;
    try {
      outcome = await this.askAi(input, checks);
    } catch (err) {
      lastError = (err as Error).message.slice(0, 500);
      const retryable = err instanceof AiError ? err.retryable : true;
      const attempts = job.attempts + 1;
      if (retryable && attempts < this.opts.maxAttempts) {
        const delayMs = (this.opts.retryBaseMs ?? 30_000) * 2 ** (attempts - 1);
        await this.requeue(job.claimId, delayMs, { attempts, lastError });
        log.warn({ err: { message: lastError }, delayMs }, 'claim assessment failed; will retry');
        return;
      }
      log.warn({ err: { message: lastError } }, 'claim assessment AI failed; using rules only');
    }
    outcome ??= {
      status: 'unavailable',
      ...rulesRecommendation(checks, input.claim.claimedAmountMinor),
      model: null,
      ...(lastError ? { lastError } : {}),
    };

    const documents = input.documents.map((d) => ({
      documentId: d.documentId,
      fileName: d.fileName,
      readStatus: d.status ?? 'reading',
      documentType: d.documentType,
      facts: d.facts,
      issues: d.issues,
    }));
    const history = { priorClaims: input.priorClaims.slice(0, 20), intake: input.intake ?? null };

    await this.db.tx(async (tx) => {
      const row = await tx.one<{ runs: number; claim_number: string; client_id: string }>(
        `UPDATE claim_assessments a SET status = $2, recommendation = $3, confidence = $4, suggested_amount_minor = $5,
           summary = $6, reasons = $7::jsonb, concerns = $8::jsonb, checks = $9::jsonb, documents = $10::jsonb,
           history = $11::jsonb, model = $12, last_error = $13, attempts = attempts + 1, runs = runs + 1,
           assessed_at = now(), processing_started_at = NULL, updated_at = now()
         FROM claims c WHERE a.claim_id = $1 AND c.id = a.claim_id
         RETURNING a.runs, c.claim_number, c.client_id`,
        [
          job.claimId,
          outcome.status,
          outcome.recommendation,
          outcome.confidence,
          outcome.suggestedAmountMinor,
          outcome.summary,
          JSON.stringify(outcome.reasons),
          JSON.stringify(outcome.concerns),
          JSON.stringify(checks),
          JSON.stringify(documents),
          JSON.stringify(history),
          outcome.model,
          outcome.lastError ?? null,
        ],
      );
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'ClaimAssessed',
            aggregateType: 'claim_assessment',
            aggregateId: job.claimId,
            aggregateVersion: row!.runs,
            payload: {
              claimId: job.claimId,
              claimNumber: row!.claim_number,
              clientId: row!.client_id,
              status: outcome.status,
              recommendation: outcome.recommendation,
              confidence: Math.round(outcome.confidence * 1000) / 1000,
            },
          },
          { producer: 'claims', actor: { userId: 'system', role: 'system' }, correlationId: randomUUID() },
        ),
      );
    });
    log.info({ status: outcome.status, recommendation: outcome.recommendation }, 'claim assessed');
  }
}
