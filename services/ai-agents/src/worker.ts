// Background worker for the two event-driven agents. Jobs are rows of policy_reviews / fraud_checks claimed
// with FOR UPDATE SKIP LOCKED, so several replicas never run the same job, jobs survive restarts, and a row
// stuck in "running" (crashed worker) is picked up again after 5 minutes.
//
// A transient AI failure (rate limit, timeout) is retried later with backoff; after AGENTS_MAX_ATTEMPTS, or on
// any other failure, the rules-only result is stored with status "unavailable" so admins always get a result.
import type { Db, Logger } from '@insurance/service-kit';
import type { FraudCheckGraph } from './agents/fraud-check.js';
import type { PolicyApprovalGraph } from './agents/policy-approval.js';

export interface WorkerOptions {
  maxAttempts: number;
  intervalMs: number;
  /** Base delay before a retry after a transient AI error; doubles per attempt. */
  retryBaseMs?: number;
  modelLabel?: string | undefined;
}

type Table = 'policy_reviews' | 'fraud_checks';
const KEY: Record<Table, string> = { policy_reviews: 'policy_id', fraud_checks: 'claim_id' };

async function claim(db: Db, table: Table): Promise<{ id: string; attempts: number } | undefined> {
  const key = KEY[table];
  const rows = await db.query<{ id: string; attempts: number }>(
    `UPDATE ${table} SET status = 'running', attempts = attempts + 1, started_at = now()
     WHERE ${key} = (
       SELECT ${key} FROM ${table}
       WHERE (status = 'pending' AND next_run_at <= now())
          OR (status = 'running' AND started_at < now() - interval '5 minutes')
       ORDER BY next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING ${key} AS id, attempts`,
  );
  return rows[0];
}

async function reschedule(db: Db, table: Table, id: string, delayMs: number) {
  await db.query(
    `UPDATE ${table} SET status = 'pending', next_run_at = now() + ($2::int * interval '1 millisecond') WHERE ${KEY[table]} = $1`,
    [id, delayMs],
  );
}

export class AgentWorker {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;

  constructor(
    private readonly db: Db,
    private readonly logger: Logger,
    private readonly graphs: { policy: PolicyApprovalGraph; fraud: FraudCheckGraph },
    private readonly o: WorkerOptions,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.o.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.runOnce();
    } catch (err) {
      this.logger.error({ err }, 'agent worker tick failed');
    } finally {
      this.busy = false;
    }
  }

  /** Runs every job that is due now. Returns how many jobs were processed. */
  async runOnce(): Promise<number> {
    let done = 0;
    for (;;) {
      const job = await claim(this.db, 'policy_reviews');
      if (!job) break;
      await this.runPolicyReview(job.id, job.attempts);
      done++;
    }
    for (;;) {
      const job = await claim(this.db, 'fraud_checks');
      if (!job) break;
      await this.runFraudCheck(job.id, job.attempts);
      done++;
    }
    return done;
  }

  private retryDelay(attempts: number) {
    return (this.o.retryBaseMs ?? 10_000) * 2 ** Math.max(0, attempts - 1);
  }

  /** An unexpected failure (bug, database error): retry with backoff, then mark the job unavailable. */
  private async giveUpOrRetry(table: Table, id: string, attempts: number): Promise<void> {
    if (attempts < this.o.maxAttempts) return reschedule(this.db, table, id, this.retryDelay(attempts));
    await this.db.query(
      `UPDATE ${table} SET status = 'unavailable', ai_error = 'The agent failed; see the service logs.', completed_at = now()
       WHERE ${KEY[table]} = $1`,
      [id],
    );
  }

  private async runPolicyReview(policyId: string, attempts: number): Promise<void> {
    try {
      const s = await this.graphs.policy.invoke({ policyId });
      if (!s.input) {
        // The policy is not in the read model yet (events can arrive out of order): try again shortly.
        if (attempts < this.o.maxAttempts)
          return reschedule(this.db, 'policy_reviews', policyId, this.retryDelay(attempts));
        await this.db.query(
          `UPDATE policy_reviews SET status = 'unavailable', summary = 'Policy details were not available.', completed_at = now() WHERE policy_id = $1`,
          [policyId],
        );
        return;
      }
      if (s.aiError?.transient && attempts < this.o.maxAttempts)
        return reschedule(this.db, 'policy_reviews', policyId, this.retryDelay(attempts));
      const r = s.result!;
      await this.db.query(
        `UPDATE policy_reviews SET status = $2, recommendation = $3, confidence = $4, summary = $5, reasons = $6::jsonb,
           concerns = $7::jsonb, missing_information = $8::jsonb, checks = $9::jsonb, corrections = $10::jsonb,
           model = $11, ai_error = $12, completed_at = now(),
           followed_ai = CASE WHEN admin_decision IS NULL OR $3 = 'needs_more_info' THEN NULL
                              ELSE ($3 = 'approve') = (admin_decision = 'approved') END
         WHERE policy_id = $1`,
        [
          policyId,
          s.mode === 'ai' ? 'completed' : 'unavailable',
          r.recommendation,
          r.confidence,
          r.summary,
          JSON.stringify(r.reasons),
          JSON.stringify(r.concerns),
          JSON.stringify(r.missingInformation),
          JSON.stringify(s.checks),
          JSON.stringify(r.corrections),
          s.mode === 'ai' ? (this.o.modelLabel ?? null) : null,
          s.aiError?.message ?? (s.problem ? 'The AI answer could not be used.' : null),
        ],
      );
    } catch (err) {
      this.logger.error({ err, policyId }, 'policy review failed');
      await this.giveUpOrRetry('policy_reviews', policyId, attempts);
    }
  }

  private async runFraudCheck(claimId: string, attempts: number): Promise<void> {
    try {
      const s = await this.graphs.fraud.invoke({ claimId });
      if (!s.input) {
        if (attempts < this.o.maxAttempts)
          return reschedule(this.db, 'fraud_checks', claimId, this.retryDelay(attempts));
        await this.db.query(
          `UPDATE fraud_checks SET status = 'unavailable', summary = 'Claim details were not available.', completed_at = now() WHERE claim_id = $1`,
          [claimId],
        );
        return;
      }
      if (s.aiError?.transient && attempts < this.o.maxAttempts)
        return reschedule(this.db, 'fraud_checks', claimId, this.retryDelay(attempts));
      const r = s.result!;
      await this.db.query(
        `UPDATE fraud_checks SET status = $2, risk_level = $3, score = $4, summary = $5, signals = $6::jsonb,
           concerns = $7::jsonb, recommended_actions = $8::jsonb, corrections = $9::jsonb, model = $10, ai_error = $11,
           runs = runs + 1, completed_at = now()
         WHERE claim_id = $1`,
        [
          claimId,
          s.mode === 'ai' ? 'completed' : 'unavailable',
          r.riskLevel,
          r.score,
          r.summary,
          JSON.stringify(r.signals),
          JSON.stringify(r.concerns),
          JSON.stringify(r.recommendedActions),
          JSON.stringify(r.corrections),
          s.mode === 'ai' ? (this.o.modelLabel ?? null) : null,
          s.aiError?.message ?? (s.problem ? 'The AI answer could not be used.' : null),
        ],
      );
    } catch (err) {
      this.logger.error({ err, claimId }, 'fraud check failed');
      await this.giveUpOrRetry('fraud_checks', claimId, attempts);
    }
  }
}
