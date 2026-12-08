// Policy endpoints: list, detail, submit (runs underwriting rules), admin decision, cancel.
// Also exports the row mapping and status-history helpers used by quotes, consumers and jobs.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  AppError,
  enqueueEvent,
  listQuerySchema,
  makeEvent,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  runListQuery,
  type Queryable,
  type Tx,
} from '@insurance/service-kit';
import { SERVICE, type QpRuntime } from '../config.js';
import { nextStatus, POLICY_STATUSES, type PolicyStatus } from '../domain/policy-state.js';
import { evaluateRules, type UnderwritingRuleDef } from '../domain/underwriting.js';
import type { RatingInputs, SelectedCoverage } from '../domain/premium.js';
import { checkIfMatch, ensureClientAccess, iso, parseId, requireRoleForMutation } from './helpers.js';

const listQuery = listQuerySchema
  .extend({
    status: z.enum(POLICY_STATUSES).optional(),
    clientId: z.uuid().optional(),
    productId: z.uuid().optional(),
  })
  .strict();

const decisionBody = z
  .object({ decision: z.enum(['approve', 'reject']), reason: z.string().trim().min(1).max(1000).optional() })
  .strict()
  .refine((b) => b.decision === 'approve' || b.reason !== undefined, {
    message: 'reason is required to reject',
    path: ['reason'],
  });

const cancelBody = z.object({ reason: z.string().trim().min(1).max(1000) }).strict();

const FROM_SQL = 'policies p LEFT JOIN customers c ON c.client_id = p.client_id';
const SELECT_SQL = `p.*, c.full_name AS client_name,
  to_char(p.effective_date, 'YYYY-MM-DD') AS effective_date_s, to_char(p.expiry_date, 'YYYY-MM-DD') AS expiry_date_s,
  to_char(p.renewal_date, 'YYYY-MM-DD') AS renewal_date_s`;

export interface PolicyRow {
  id: string;
  policy_number: string;
  client_id: string;
  client_name: string | null;
  quote_id: string;
  product_id: string;
  product_name: string;
  coverages: SelectedCoverage[];
  inputs: RatingInputs;
  premium_minor: number;
  currency: string;
  term_months: number;
  status: PolicyStatus;
  effective_date_s: string | null;
  expiry_date_s: string | null;
  renewal_date_s: string | null;
  underwriting_flags: string[];
  decision_reason: string | null;
  cancellation_reason: string | null;
  cancellation_note: string | null;
  payment_id: string | null;
  submitted_at: Date | null;
  approved_at: Date | null;
  activated_at: Date | null;
  cancelled_at: Date | null;
  expired_at: Date | null;
  created_by: string;
  version: number;
  created_at: Date;
  updated_at: Date;
}

/** Maps a row to the API shape. Underwriting flags are only shown to admins (AC-UW-02). */
export function toPolicy(r: PolicyRow, isAdmin: boolean) {
  return {
    id: r.id,
    policyNumber: r.policy_number,
    clientId: r.client_id,
    clientName: r.client_name,
    quoteId: r.quote_id,
    productId: r.product_id,
    productName: r.product_name,
    coverages: r.coverages,
    premiumMinor: r.premium_minor,
    currency: r.currency,
    termMonths: r.term_months,
    status: r.status,
    effectiveDate: r.effective_date_s,
    expiryDate: r.expiry_date_s,
    renewalDate: r.renewal_date_s,
    ...(isAdmin ? { underwritingFlags: r.underwriting_flags } : {}),
    decisionReason: r.decision_reason,
    cancellationReason: r.cancellation_reason,
    cancellationNote: r.cancellation_note,
    paymentId: r.payment_id,
    submittedAt: iso(r.submitted_at),
    approvedAt: iso(r.approved_at),
    activatedAt: iso(r.activated_at),
    cancelledAt: iso(r.cancelled_at),
    expiredAt: iso(r.expired_at),
    createdBy: r.created_by,
    version: r.version,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export async function findPolicy(
  q: Queryable,
  id: string,
  forUpdate = false,
): Promise<PolicyRow | undefined> {
  const rows = await q.query<PolicyRow>(
    `SELECT ${SELECT_SQL} FROM ${FROM_SQL} WHERE p.id = $1 ${forUpdate ? 'FOR UPDATE OF p' : ''}`,
    [id],
  );
  return rows[0];
}

/** Policy detail = policy + status history. */
export async function loadPolicyDetail(q: Queryable, id: string, isAdmin: boolean) {
  const row = await findPolicy(q, id);
  if (!row) throw new AppError('NOT_FOUND', 'Policy not found');
  const history = await q.query<{
    from_status: string | null;
    to_status: string;
    actor_id: string;
    actor_role: string;
    reason: string | null;
    occurred_at: Date;
  }>('SELECT * FROM policy_status_history WHERE policy_id = $1 ORDER BY occurred_at, id', [id]);
  return {
    ...toPolicy(row, isAdmin),
    statusHistory: history.map((h) => ({
      from: h.from_status,
      to: h.to_status,
      actorId: h.actor_id,
      actorRole: h.actor_role,
      reason: h.reason,
      at: iso(h.occurred_at),
    })),
  };
}

export async function addHistory(
  tx: Tx,
  policyId: string,
  from: string | null,
  to: string,
  actor: { userId: string; role: string },
  reason: string | null,
) {
  await tx.query(
    `INSERT INTO policy_status_history (id, policy_id, from_status, to_status, actor_id, actor_role, reason, occurred_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, clock_timestamp())`,
    [randomUUID(), policyId, from, to, actor.userId, actor.role, reason],
  );
}

/** Loads a policy the caller may see, else 404. Pass `auditAction` for mutations so denials are recorded. */
async function loadAccessiblePolicy(
  db: Queryable,
  req: FastifyRequest,
  id: string,
  auditAction?: string,
): Promise<PolicyRow> {
  const row = await findPolicy(db, id);
  if (!row) throw new AppError('NOT_FOUND', 'Policy not found');
  await ensureClientAccess(
    db,
    req,
    row.client_id,
    'Policy',
    auditAction ? { action: auditAction, resourceType: 'policy', resourceId: id } : undefined,
  );
  return row;
}

export function registerPolicyRoutes(app: FastifyInstance, runtime: QpRuntime) {
  const db = runtime.db;

  app.get('/v1/policies', async (req) => {
    const p = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [new AccessPolicy(db).scope(p, 'p.client_id::text', params)];
    if (q.status) {
      params.push(q.status);
      where.push(`p.status = $${params.length}`);
    }
    if (q.clientId) {
      params.push(q.clientId);
      where.push(`p.client_id = $${params.length}`);
    }
    if (q.productId) {
      params.push(q.productId);
      where.push(`p.product_id = $${params.length}`);
    }
    const page = await runListQuery<PolicyRow>(db, {
      select: SELECT_SQL,
      from: FROM_SQL,
      where,
      params,
      sortable: {
        createdAt: 'p.created_at',
        policyNumber: 'p.policy_number',
        expiryDate: 'p.expiry_date',
        status: 'p.status',
      },
      defaultSort: '-createdAt',
      idColumn: 'p.id',
      query: q,
    });
    return { data: page.data.map((r) => toPolicy(r, p.role === 'admin')), page: page.page };
  });

  app.get('/v1/policies/:id', async (req) => {
    const p = requirePrincipal(req);
    const id = parseId(req);
    await loadAccessiblePolicy(db, req, id, 'policy.view');
    return loadPolicyDetail(db, id, p.role === 'admin');
  });

  app.post('/v1/policies/:id/submit', async (req) => {
    const p = requirePrincipal(req);
    const id = parseId(req);
    await loadAccessiblePolicy(db, req, id, 'policy.submit');
    await db.tx(async (tx) => {
      const policy = (await findPolicy(tx, id, true))!;
      checkIfMatch(req, policy.version);
      const to = nextStatus(policy.status, 'submit');
      const rules = await tx.query<UnderwritingRuleDef>(
        'SELECT code, type, params, enabled FROM underwriting_rules WHERE enabled ORDER BY code',
      );
      const flags = evaluateRules(rules, {
        totalPremiumMinor: policy.premium_minor,
        coverages: policy.coverages,
        inputs: policy.inputs,
      });
      const [u] = await tx.query<{ version: number }>(
        `UPDATE policies SET status = $2, underwriting_flags = $3, submitted_at = now(), version = version + 1, updated_at = now()
         WHERE id = $1 RETURNING version`,
        [id, to, JSON.stringify(flags)],
      );
      await addHistory(tx, id, policy.status, to, p, null);
      await recordAudit(tx, {
        actor: p,
        action: 'policy.submit',
        resourceType: 'policy',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { from: policy.status, to, underwritingFlags: flags },
      });
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'PolicySubmitted',
            aggregateType: 'policy',
            aggregateId: id,
            aggregateVersion: u!.version,
            payload: {
              policyId: id,
              policyNumber: policy.policy_number,
              clientId: policy.client_id,
              productId: policy.product_id,
              productName: policy.product_name,
              premiumMinor: policy.premium_minor,
              currency: policy.currency,
              underwritingFlags: flags,
            },
          },
          requestContext(req, SERVICE),
        ),
      );
    });
    return loadPolicyDetail(db, id, p.role === 'admin');
  });

  app.post('/v1/policies/:id/decision', async (req) => {
    const id = parseId(req);
    const p = await requireRoleForMutation(db, req, ['admin'], 'policy.decision', 'policy', id);
    const body = parse(decisionBody, req.body);
    if (!(await findPolicy(db, id))) throw new AppError('NOT_FOUND', 'Policy not found');
    await db.tx(async (tx) => {
      const policy = (await findPolicy(tx, id, true))!;
      checkIfMatch(req, policy.version);
      const reason = body.reason ?? null;
      if (body.decision === 'approve') {
        const to = nextStatus(policy.status, 'approve');
        const [u] = await tx.query<{ version: number }>(
          `UPDATE policies SET status = $2, decision_reason = $3, approved_at = now(), version = version + 1, updated_at = now()
           WHERE id = $1 RETURNING version`,
          [id, to, reason],
        );
        await addHistory(tx, id, policy.status, to, p, reason);
        await recordAudit(tx, {
          actor: p,
          action: 'policy.approve',
          resourceType: 'policy',
          resourceId: id,
          outcome: 'success',
          correlationId: req.correlationId,
          details: { from: policy.status, to, reason },
        });
        await enqueueEvent(
          tx,
          makeEvent(
            {
              eventType: 'PolicyApproved',
              aggregateType: 'policy',
              aggregateId: id,
              aggregateVersion: u!.version,
              payload: {
                policyId: id,
                policyNumber: policy.policy_number,
                clientId: policy.client_id,
                productId: policy.product_id,
                productName: policy.product_name,
                premiumMinor: policy.premium_minor,
                currency: policy.currency,
                approvedBy: p.userId,
              },
            },
            requestContext(req, SERVICE),
          ),
        );
      } else {
        const to = nextStatus(policy.status, 'reject');
        const [u] = await tx.query<{ version: number }>(
          `UPDATE policies SET status = $2, decision_reason = $3, cancellation_reason = 'UNDERWRITING_REJECTED', cancellation_note = $3,
             cancelled_at = now(), version = version + 1, updated_at = now()
           WHERE id = $1 RETURNING version`,
          [id, to, reason],
        );
        await addHistory(tx, id, policy.status, to, p, reason);
        await recordAudit(tx, {
          actor: p,
          action: 'policy.reject',
          resourceType: 'policy',
          resourceId: id,
          outcome: 'success',
          correlationId: req.correlationId,
          details: { from: policy.status, to, reason },
        });
        await enqueueEvent(
          tx,
          makeEvent(
            {
              eventType: 'PolicyCancelled',
              aggregateType: 'policy',
              aggregateId: id,
              aggregateVersion: u!.version,
              payload: {
                policyId: id,
                policyNumber: policy.policy_number,
                clientId: policy.client_id,
                previousStatus: policy.status,
                cancellationReason: 'UNDERWRITING_REJECTED',
                wasActive: false,
                note: reason ?? '',
              },
            },
            requestContext(req, SERVICE),
          ),
        );
      }
    });
    return loadPolicyDetail(db, id, true);
  });

  app.post('/v1/policies/:id/cancel', async (req) => {
    const p = requirePrincipal(req);
    const id = parseId(req);
    const body = parse(cancelBody, req.body);
    await loadAccessiblePolicy(db, req, id, 'policy.cancel');
    await db.tx(async (tx) => {
      const policy = (await findPolicy(tx, id, true))!;
      checkIfMatch(req, policy.version);
      const to = nextStatus(policy.status, 'cancel');
      const cancellationReason = p.role === 'admin' ? 'ADMIN_ACTION' : 'CLIENT_REQUEST';
      const [u] = await tx.query<{ version: number }>(
        `UPDATE policies SET status = $2, cancellation_reason = $3, cancellation_note = $4, cancelled_at = now(),
           version = version + 1, updated_at = now()
         WHERE id = $1 RETURNING version`,
        [id, to, cancellationReason, body.reason],
      );
      await addHistory(tx, id, policy.status, to, p, body.reason);
      await recordAudit(tx, {
        actor: p,
        action: 'policy.cancel',
        resourceType: 'policy',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { from: policy.status, to, cancellationReason, reason: body.reason },
      });
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'PolicyCancelled',
            aggregateType: 'policy',
            aggregateId: id,
            aggregateVersion: u!.version,
            payload: {
              policyId: id,
              policyNumber: policy.policy_number,
              clientId: policy.client_id,
              previousStatus: policy.status,
              cancellationReason,
              wasActive: policy.status === 'active',
              note: body.reason,
            },
          },
          requestContext(req, SERVICE),
        ),
      );
    });
    return loadPolicyDetail(db, id, p.role === 'admin');
  });
}
