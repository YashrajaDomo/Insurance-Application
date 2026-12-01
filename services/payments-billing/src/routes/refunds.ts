// POST /v1/refunds (admin, idempotent, Σ refunds ≤ paid amount) and GET /v1/refunds (admin, or scoped for owners).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  AppError,
  conflict,
  enqueueEvent,
  forbidden,
  idempotencyKey,
  invalidTransition,
  listQuerySchema,
  makeEvent,
  notFound,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  runListQuery,
  withIdempotency,
} from '@insurance/service-kit';
import { SERVICE } from '../config.js';
import type { Deps } from '../deps.js';
import { checkRefund, providerKeyFor, statusAfterRefund } from '../domain/payment.js';
import { refundJson, type PaymentRow, type RefundRow } from '../rows.js';

const createRefundBody = z
  .object({
    paymentId: z.uuid(),
    amountMinor: z.number().int().positive(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

const listQuery = listQuerySchema
  .extend({
    paymentId: z.uuid().optional(),
    clientId: z.uuid().optional(),
    policyId: z.uuid().optional(),
    status: z.enum(['succeeded', 'failed']).optional(),
    compensation: z.enum(['true', 'false']).optional(),
  })
  .strict();

type RefundBody = ReturnType<typeof refundJson>;

export function refundRoutes(app: FastifyInstance, deps: Deps) {
  const policy = new AccessPolicy(deps.db);

  app.post('/v1/refunds', async (req, reply) => {
    const principal = requirePrincipal(req);
    const ctx = requestContext(req, SERVICE);
    if (principal.role !== 'admin') {
      await recordAudit(deps.db, {
        actor: principal,
        action: 'refund.create',
        resourceType: 'refund',
        outcome: 'denied',
        correlationId: req.correlationId,
        details: { reason: 'role' },
      });
      throw forbidden('Only admins can issue refunds');
    }
    const key = idempotencyKey(req)!;
    const body = parse(createRefundBody, req.body);

    const result = await withIdempotency<RefundBody>(deps.db, principal.userId, key, body, async (tx) => {
      const pay = await tx.one<PaymentRow>('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [
        body.paymentId,
      ]);
      if (!pay) throw notFound('Payment');
      const amountMinor = Number(pay.amount_minor);
      const refundedMinor = Number(pay.refunded_minor);
      const check = checkRefund(
        { kind: pay.kind, status: pay.status, amountMinor, refundedMinor },
        body.amountMinor,
      );
      if (!check.ok) {
        if (check.reason === 'not_premium') throw conflict('Only premium payments can be refunded');
        if (check.reason === 'not_refundable_status')
          throw invalidTransition('Payment', pay.status, 'refunded');
        throw conflict(`Refund exceeds the refundable amount (${check.remainingMinor})`);
      }

      const refund = await deps.provider
        .refund({
          providerRef: pay.provider_ref ?? '',
          amountMinor: body.amountMinor,
          idempotencyKey: providerKeyFor('refund', principal.userId, key),
        })
        .catch((err: unknown) => {
          req.log.error({ err: err instanceof Error ? err.message : String(err) }, 'payment provider error');
          throw new AppError('DEPENDENCY_UNAVAILABLE', 'Payment provider unavailable');
        });

      const id = randomUUID();
      const failureCode = refund.status === 'failed' ? refund.failureCode : null;
      const row = await tx.one<RefundRow>(
        `INSERT INTO refunds (id, payment_id, client_id, policy_id, amount_minor, currency, reason, status, compensation, provider_ref, failure_code, idempotency_key, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, $9, $10, $11, $12) RETURNING *`,
        [
          id,
          pay.id,
          pay.client_id,
          pay.policy_id,
          body.amountMinor,
          pay.currency,
          body.reason,
          refund.status,
          refund.providerRef,
          failureCode,
          key,
          principal.userId,
        ],
      );
      if (refund.status === 'succeeded') {
        const newRefunded = refundedMinor + body.amountMinor;
        await tx.query(
          'UPDATE payments SET refunded_minor = $2, status = $3, version = version + 1, updated_at = now() WHERE id = $1',
          [pay.id, newRefunded, statusAfterRefund(amountMinor, newRefunded)],
        );
        await enqueueEvent(
          tx,
          makeEvent(
            {
              eventType: 'RefundCompleted',
              aggregateType: 'refund',
              aggregateId: id,
              aggregateVersion: 1,
              payload: {
                refundId: id,
                paymentId: pay.id,
                clientId: pay.client_id,
                ...(pay.policy_id ? { policyId: pay.policy_id } : {}),
                amountMinor: body.amountMinor,
                currency: pay.currency,
                reason: body.reason,
                compensation: false,
              },
            },
            ctx,
          ),
        );
      }
      await recordAudit(tx, {
        actor: principal,
        action: 'refund.create',
        resourceType: 'refund',
        resourceId: id,
        outcome: refund.status === 'succeeded' ? 'success' : 'failure',
        correlationId: req.correlationId,
        details: {
          paymentId: pay.id,
          amountMinor: body.amountMinor,
          ...(failureCode ? { failureCode } : {}),
        },
      });
      return { status: 201, body: refundJson(row!) };
    });

    if (result.replayed) reply.header('Idempotent-Replayed', 'true');
    return reply.status(result.status).send(result.body);
  });

  app.get('/v1/refunds', async (req) => {
    const principal = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [policy.scope(principal, 'client_id::text', params)];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(`${sql} $${params.length}`);
    };
    if (q.paymentId) add('payment_id =', q.paymentId);
    if (q.clientId) add('client_id =', q.clientId);
    if (q.policyId) add('policy_id =', q.policyId);
    if (q.status) add('status =', q.status);
    if (q.compensation) add('compensation =', q.compensation === 'true');
    const page = await runListQuery<RefundRow>(deps.db, {
      select: '*',
      from: 'refunds',
      where,
      params,
      sortable: { createdAt: 'created_at', amountMinor: 'amount_minor' },
      defaultSort: '-createdAt',
      query: q,
    });
    return { data: page.data.map(refundJson), page: page.page };
  });
}
