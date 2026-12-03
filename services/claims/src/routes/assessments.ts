// AI claim assessments for admins (AC-CLM-12/13/14). Advisory: reading one never changes a claim, and the admin's
// decision (POST /v1/claims/{id}/decision) stays the only way a claim is approved or rejected (AC-CLM-15).
// Clients and agents get 404, so they cannot even learn that an assessment exists.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  conflict,
  listQuerySchema,
  notFound,
  parse,
  recordAudit,
  requirePrincipal,
  runListQuery,
  type Db,
  type Principal,
  type Queryable,
} from '@insurance/service-kit';
import { findClaim } from '../claim-store.js';
import { first } from '../intake-store.js';

const idParams = z.object({ id: z.uuid() }).strict();

const listQuery = listQuerySchema
  .extend({
    claimStatus: z.enum(['submitted', 'under_review', 'approved', 'rejected', 'paid', 'open']).optional(),
    recommendation: z.enum(['approve', 'reject', 'needs_more_info']).optional(),
    status: z.enum(['queued', 'running', 'completed', 'unavailable', 'failed']).optional(),
  })
  .strict();

interface AssessmentRow {
  claim_id: string;
  claim_number: string;
  client_id: string;
  claim_status: string;
  claimed_amount_minor: number | string;
  currency: string;
  status: string;
  recommendation: string | null;
  confidence: number | string | null;
  suggested_amount_minor: number | string | null;
  summary: string | null;
  reasons: unknown;
  concerns: unknown;
  checks: unknown;
  documents: unknown;
  history: unknown;
  model: string | null;
  last_error: string | null;
  assessed_at: Date | string | null;
  requested_at: Date | string;
  admin_decision: string | null;
  followed_ai: boolean | null;
  decided_by: string | null;
  decided_at: Date | string | null;
}

const COLUMNS = `a.claim_id, c.claim_number, c.client_id, c.status AS claim_status, c.claimed_amount_minor, c.currency,
  a.status, a.recommendation, a.confidence, a.suggested_amount_minor, a.summary, a.reasons, a.concerns, a.checks,
  a.documents, a.history, a.model, a.last_error, a.assessed_at, a.requested_at, a.admin_decision, a.followed_ai,
  a.decided_by, a.decided_at`;
const FROM = 'claim_assessments a JOIN claims c ON c.id = a.claim_id';

const json = (v: unknown) => (typeof v === 'string' ? (JSON.parse(v) as unknown) : v);
const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());
const numOrNull = (v: number | string | null) => (v === null ? null : Number(v));

function toAssessment(r: AssessmentRow, full: boolean) {
  const base = {
    claimId: r.claim_id,
    claimNumber: r.claim_number,
    clientId: r.client_id,
    claimStatus: r.claim_status,
    claimedAmountMinor: Number(r.claimed_amount_minor),
    currency: r.currency,
    status: r.status,
    recommendation: r.recommendation,
    confidence: numOrNull(r.confidence),
    suggestedAmountMinor: numOrNull(r.suggested_amount_minor),
    summary: r.summary,
    assessedAt: iso(r.assessed_at),
    requestedAt: iso(r.requested_at)!,
    adminDecision: r.admin_decision,
    followedAi: r.followed_ai,
    decidedBy: r.decided_by,
    decidedAt: iso(r.decided_at),
  };
  if (!full) return base;
  return {
    ...base,
    reasons: json(r.reasons),
    concerns: json(r.concerns),
    checks: json(r.checks),
    documents: json(r.documents),
    history: json(r.history),
    model: r.model,
    lastError: r.last_error,
  };
}

async function findAssessment(db: Queryable, claimId: string) {
  return first<AssessmentRow>(db, `SELECT ${COLUMNS} FROM ${FROM} WHERE a.claim_id = $1`, [claimId]);
}

/** Admins only; anyone else gets the same 404 as for a missing claim (AC-CLM-13). Mutations are audited. */
async function requireAdmin(
  db: Db,
  req: FastifyRequest,
  claimId: string,
  action?: string,
): Promise<Principal> {
  const p = requirePrincipal(req);
  if (p.role !== 'admin') {
    if (action) {
      await recordAudit(db, {
        actor: p,
        action,
        resourceType: 'claim',
        resourceId: claimId,
        outcome: 'denied',
        correlationId: req.correlationId,
        details: { reason: 'role' },
      });
    }
    throw notFound('Claim');
  }
  return p;
}

export function registerAssessmentRoutes(app: FastifyInstance, db: Db): void {
  app.get('/v1/claims/:id/assessment', async (req) => {
    const { id } = parse(idParams, req.params);
    await requireAdmin(db, req, id);
    if (!(await findClaim(db, id))) throw notFound('Claim');
    const row = await findAssessment(db, id);
    if (!row) throw notFound('Assessment');
    return toAssessment(row, true);
  });

  // Queue a fresh assessment, e.g. after new evidence was added (also works for claims filed with the plain form).
  app.post('/v1/claims/:id/assessment/rerun', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const p = await requireAdmin(db, req, id, 'claim.assessment.rerun');
    const result = await db.tx(async (tx) => {
      const claim = await findClaim(tx, id, true);
      if (!claim) throw notFound('Claim');
      if (claim.status !== 'submitted' && claim.status !== 'under_review') {
        throw conflict(`Claim is ${claim.status}; only open claims can be re-assessed`);
      }
      const current = await tx.one<{ status: string }>(
        'SELECT status FROM claim_assessments WHERE claim_id = $1 FOR UPDATE',
        [id],
      );
      if (current && (current.status === 'queued' || current.status === 'running')) {
        throw conflict('An assessment of this claim is already in progress');
      }
      await tx.query(
        `INSERT INTO claim_assessments (claim_id, requested_by) VALUES ($1, $2)
         ON CONFLICT (claim_id) DO UPDATE SET status = 'queued', attempts = 0, last_error = NULL,
           next_attempt_at = now(), requested_at = now(), requested_by = $2, processing_started_at = NULL,
           updated_at = now()`,
        [id, p.userId],
      );
      await recordAudit(tx, {
        actor: p,
        action: 'claim.assessment.rerun',
        resourceType: 'claim',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: {},
      });
      return toAssessment((await findAssessment(tx, id))!, true);
    });
    return reply.status(202).send(result);
  });

  // The admin's decision queue: claims with their AI recommendation (AC-CLM-14).
  app.get('/v1/claim-assessments', async (req) => {
    const p = requirePrincipal(req);
    if (p.role !== 'admin') throw notFound('Resource');
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.claimStatus === 'open') where.push("c.status IN ('submitted', 'under_review')");
    else if (q.claimStatus) {
      params.push(q.claimStatus);
      where.push(`c.status = $${params.length}`);
    }
    if (q.recommendation) {
      params.push(q.recommendation);
      where.push(`a.recommendation = $${params.length}`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`a.status = $${params.length}`);
    }
    const page = await runListQuery<AssessmentRow>(db, {
      select: COLUMNS,
      from: FROM,
      where,
      params,
      sortable: {
        requestedAt: 'a.requested_at',
        assessedAt: 'a.assessed_at',
        claimedAmountMinor: 'c.claimed_amount_minor',
        confidence: 'a.confidence',
      },
      defaultSort: '-requestedAt',
      idColumn: 'a.claim_id',
      query: q,
    });
    return { data: page.data.map((r) => toAssessment(r, false)), page: page.page };
  });
}

/** Records the admin's final decision beside the AI recommendation (AC-CLM-15), in the decision's transaction. */
export async function recordAdminDecision(
  tx: Queryable,
  claimId: string,
  decision: 'approve' | 'reject',
  adminId: string,
): Promise<{ recommendation: string | null; followedAi: boolean | null } | undefined> {
  return first<{ recommendation: string | null; followedAi: boolean | null }>(
    tx,
    `UPDATE claim_assessments SET admin_decision = $2, decided_by = $3, decided_at = now(), updated_at = now(),
       followed_ai = CASE WHEN recommendation IN ('approve', 'reject') THEN recommendation = $2 ELSE NULL END
     WHERE claim_id = $1
     RETURNING recommendation, followed_ai AS "followedAi"`,
    [claimId, decision, adminId],
  );
}
