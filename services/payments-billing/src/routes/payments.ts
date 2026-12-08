// POST /v1/payments (client pays own open invoice, idempotent) and GET /v1/payments[/{id}] (scoped history).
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
import { looksLikeCardNumber, PAYMENT_TOKEN_RE, providerKeyFor } from '../domain/payment.js';
import { ProviderError, type ProviderResult } from '../provider/index.js';
import { INVOICE_COLUMNS, paymentJson, type InvoiceRow, type PaymentRow } from '../rows.js';
import { idParam } from './invoices.js';

// .strict(): any extra field (cardNumber, cvc, expiry, ...) is rejected. Tokens only (AC-PAY-04).
const createPaymentBody = z
  .object({
    invoiceId: z.uuid(),
    paymentMethodToken: z
      .string()
      .max(110)
      .refine((v) => !looksLikeCardNumber(v), 'card data is not accepted; send a payment method token')
      .refine((v) => PAYMENT_TOKEN_RE.test(v), 'must be a payment method token (tok_...)'),
  })
  .strict();

const listQuery = listQuerySchema
  .extend({
    status: z.enum(['pending', 'succeeded', 'failed', 'refunded', 'partially_refunded']).optional(),
    kind: z.enum(['premium', 'claim_payout']).optional(),
    policyId: z.uuid().optional(),
    invoiceId: z.uuid().optional(),
    claimId: z.uuid().optional(),
    clientId: z.uuid().optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
  })
  .strict();

type PaymentBody = ReturnType<typeof paymentJson>;

export function paymentRoutes(app: FastifyInstance, deps: Deps) {
  const policy = new AccessPolicy(deps.db);

  app.post('/v1/payments', async (req, reply) => {
    const principal = requirePrincipal(req);
    const ctx = requestContext(req, SERVICE);
    const deny = (reason: string, resourceId: string | null) =>
      recordAudit(deps.db, {
        actor: principal,
        action: 'payment.create',
        resourceType: 'payment',
        resourceId,
        outcome: 'denied',
        correlationId: req.correlationId,
        details: { reason },
      });

    // Only clients move their own money; agents and admins never pay on behalf of a client.
    if (principal.role !== 'client') {
      await deny('role', null);
      throw forbidden('Only clients can pay invoices');
    }
    const key = idempotencyKey(req)!;
    const body = parse(createPaymentBody, req.body);

    let crossAccount = false;
    let result;
    try {
      result = await withIdempotency<PaymentBody>(deps.db, principal.userId, key, body, async (tx) => {
        const inv = await tx.one<InvoiceRow>(
          `SELECT ${INVOICE_COLUMNS} FROM invoices WHERE id = $1 FOR UPDATE`,
          [body.invoiceId],
        );
        if (!inv) throw notFound('Invoice');
        if (inv.client_id !== principal.userId) {
          crossAccount = true;
          throw notFound('Invoice');
        }
        if (inv.status !== 'open') throw invalidTransition('Invoice', inv.status, 'paid');
        const paid = await tx.one(
          `SELECT id FROM payments WHERE invoice_id = $1 AND kind = 'premium' AND status IN ('succeeded', 'refunded', 'partially_refunded')`,
          [inv.id],
        );
        if (paid) throw conflict('Invoice already has a successful payment');

        // The amount always comes from the invoice, never from the request.
        const amountMinor = Number(inv.amount_minor);
        let charge: ProviderResult;
        try {
          charge = await deps.provider.charge({
            amountMinor,
            currency: inv.currency,
            paymentMethodToken: body.paymentMethodToken,
            idempotencyKey: providerKeyFor('premium', principal.userId, key),
            description: `Invoice ${inv.invoice_number}`,
          });
        } catch (err) {
          if (err instanceof ProviderError && err.code === 'invalid_payment_method') {
            throw new AppError('VALIDATION_FAILED', 'Payment method was rejected', [
              { path: 'paymentMethodToken', message: 'unknown or invalid payment method token' },
            ]);
          }
          req.log.error({ err: err instanceof Error ? err.message : String(err) }, 'payment provider error');
          throw new AppError('DEPENDENCY_UNAVAILABLE', 'Payment provider unavailable');
        }

        const id = randomUUID();
        const failureCode = charge.status === 'failed' ? charge.failureCode : null;
        const row = await tx.one<PaymentRow>(
          `INSERT INTO payments (id, kind, client_id, invoice_id, policy_id, amount_minor, currency, status, provider_ref, failure_code, idempotency_key, created_by)
           VALUES ($1, 'premium', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
          [
            id,
            inv.client_id,
            inv.id,
            inv.policy_id,
            amountMinor,
            inv.currency,
            charge.status,
            charge.providerRef,
            failureCode,
            key,
            principal.userId,
          ],
        );
        const common = {
          paymentId: id,
          kind: 'premium',
          clientId: inv.client_id,
          amountMinor,
          currency: inv.currency,
          invoiceId: inv.id,
          policyId: inv.policy_id,
        };
        if (charge.status === 'succeeded') {
          await tx.query(
            `UPDATE invoices SET status = 'paid', paid_at = now(), version = version + 1, updated_at = now() WHERE id = $1`,
            [inv.id],
          );
          await enqueueEvent(
            tx,
            makeEvent(
              {
                eventType: 'PaymentSucceeded',
                aggregateType: 'payment',
                aggregateId: id,
                aggregateVersion: 1,
                payload: { ...common, providerRef: charge.providerRef },
              },
              ctx,
            ),
          );
        } else {
          await enqueueEvent(
            tx,
            makeEvent(
              {
                eventType: 'PaymentFailed',
                aggregateType: 'payment',
                aggregateId: id,
                aggregateVersion: 1,
                payload: { ...common, failureCode: failureCode! },
              },
              ctx,
            ),
          );
        }
        await recordAudit(tx, {
          actor: principal,
          action: 'payment.create',
          resourceType: 'payment',
          resourceId: id,
          outcome: charge.status === 'succeeded' ? 'success' : 'failure',
          correlationId: req.correlationId,
          details: { invoiceId: inv.id, amountMinor, ...(failureCode ? { failureCode } : {}) },
        });
        // A decline is still a created payment record: 201 with status=failed keeps the idempotent response stable.
        return { status: 201, body: paymentJson(row!) };
      });
    } catch (err) {
      if (crossAccount) await deny('cross_account', body.invoiceId);
      throw err;
    }

    if (result.replayed) reply.header('Idempotent-Replayed', 'true');
    else deps.paymentsTotal.inc({ kind: 'premium', status: result.body.status });
    return reply.status(result.status).send(result.body);
  });

  app.get('/v1/payments', async (req) => {
    const principal = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [policy.scope(principal, 'client_id::text', params)];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(`${sql} $${params.length}`);
    };
    if (q.status) add('status =', q.status);
    if (q.kind) add('kind =', q.kind);
    if (q.policyId) add('policy_id =', q.policyId);
    if (q.invoiceId) add('invoice_id =', q.invoiceId);
    if (q.claimId) add('claim_id =', q.claimId);
    if (q.clientId) add('client_id =', q.clientId);
    if (q.from) add('created_at >=', q.from);
    if (q.to) add('created_at <', q.to);
    const page = await runListQuery<PaymentRow>(deps.db, {
      select: '*',
      from: 'payments',
      where,
      params,
      sortable: { createdAt: 'created_at', amountMinor: 'amount_minor' },
      defaultSort: '-createdAt',
      query: q,
    });
    return { data: page.data.map(paymentJson), page: page.page };
  });

  app.get('/v1/payments/:id', async (req) => {
    const principal = requirePrincipal(req);
    const { id } = parse(idParam, req.params);
    const row = await deps.db.one<PaymentRow>('SELECT * FROM payments WHERE id = $1', [id]);
    if (!row) throw notFound('Payment');
    await policy.assertClientAccess(principal, row.client_id, 'Payment', {
      action: 'payment.view',
      resourceType: 'payment',
      resourceId: id,
      correlationId: req.correlationId,
    });
    return paymentJson(row);
  });
}
