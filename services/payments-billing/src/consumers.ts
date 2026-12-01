// Event consumers: identity projection, invoice issuing, claim payouts and policy-cancellation compensation.
import { randomUUID } from 'node:crypto';
import {
  consumeOnce,
  enqueueEvent,
  makeEvent,
  projectIdentityChanged,
  recordAudit,
  type EventBus,
  type EventEnvelope,
  type Tx,
} from '@insurance/service-kit';
import { SERVICE } from './config.js';
import type { Deps } from './deps.js';
import { dueDateFrom, formatInvoiceNumber } from './domain/invoice.js';
import { claimPayoutKey, compensationRefundKey, needsCompensation } from './domain/payment.js';
import type { PaymentRow } from './rows.js';

interface PolicyApproved {
  policyId: string;
  policyNumber: string;
  clientId: string;
  premiumMinor: number;
  currency: string;
}
interface PolicyCancelled {
  policyId: string;
  clientId: string;
  cancellationReason: string;
  wasActive: boolean;
}
interface ClaimStatusChanged {
  claimId: string;
  clientId: string;
  policyId: string;
  to: string;
  approvedAmountMinor?: number;
  currency: string;
}

const SYSTEM = { userId: 'system', role: 'system' } as const;

/** Context for events caused by another event (saga step). */
const systemContext = (event: EventEnvelope) => ({
  producer: SERVICE,
  actor: SYSTEM,
  correlationId: event.correlationId,
  causationId: event.eventId,
});

export async function subscribeConsumers(bus: EventBus, deps: Deps): Promise<void> {
  await bus.subscribe({
    queue: `${SERVICE}.events`,
    eventTypes: ['IdentityChanged', 'PolicyApproved', 'ClaimStatusChanged', 'PolicyCancelled'],
    handler: (event) => handleEvent(deps, event),
  });
}

export async function handleEvent(deps: Deps, event: EventEnvelope): Promise<void> {
  switch (event.eventType) {
    case 'IdentityChanged':
      await consumeOnce(deps.db, SERVICE, event, (tx) => projectIdentityChanged(tx, event));
      return;
    case 'PolicyApproved':
      await consumeOnce(deps.db, SERVICE, event, (tx) => onPolicyApproved(deps, tx, event));
      return;
    case 'PolicyCancelled':
      await consumeOnce(deps.db, SERVICE, event, (tx) => onPolicyCancelled(deps, tx, event));
      return;
    case 'ClaimStatusChanged': {
      let outcome: string | undefined;
      await consumeOnce(deps.db, SERVICE, event, async (tx) => {
        outcome = await onClaimStatusChanged(deps, tx, event);
      });
      if (outcome) deps.paymentsTotal.inc({ kind: 'claim_payout', status: outcome });
      return;
    }
  }
}

/** AC-PAY-01: one open invoice per approved policy, due in 14 days; emits InvoiceIssued. */
async function onPolicyApproved(deps: Deps, tx: Tx, event: EventEnvelope): Promise<void> {
  const p = event.payload as unknown as PolicyApproved;
  const existing = await tx.one('SELECT id FROM invoices WHERE policy_id = $1', [p.policyId]);
  if (existing) {
    deps.logger.info({ policyId: p.policyId }, 'invoice already exists for policy; ignoring PolicyApproved');
    return;
  }
  const cancelled = await tx.one('SELECT policy_id FROM policy_cancellations WHERE policy_id = $1', [
    p.policyId,
  ]);
  if (cancelled) {
    deps.logger.warn(
      { policyId: p.policyId },
      'PolicyApproved for an already cancelled policy; no invoice issued',
    );
    return;
  }
  const now = new Date();
  const seq = await tx.one<{ n: string | number }>("SELECT nextval('invoice_number_seq') AS n");
  const invoiceNumber = formatInvoiceNumber(now.getUTCFullYear(), Number(seq!.n));
  const dueDate = dueDateFrom(now);
  const id = randomUUID();
  const inserted = await tx.query(
    `INSERT INTO invoices (id, invoice_number, client_id, policy_id, policy_number, amount_minor, currency, due_date, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open')
     ON CONFLICT (policy_id) DO NOTHING RETURNING id`,
    [id, invoiceNumber, p.clientId, p.policyId, p.policyNumber, p.premiumMinor, p.currency, dueDate],
  );
  if (inserted.length === 0) return;
  await recordAudit(tx, {
    actor: SYSTEM,
    action: 'invoice.issued',
    resourceType: 'invoice',
    resourceId: id,
    outcome: 'success',
    correlationId: event.correlationId,
    details: { policyId: p.policyId, amountMinor: p.premiumMinor },
  });
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'InvoiceIssued',
        aggregateType: 'invoice',
        aggregateId: id,
        aggregateVersion: 1,
        payload: {
          invoiceId: id,
          invoiceNumber,
          clientId: p.clientId,
          policyId: p.policyId,
          amountMinor: p.premiumMinor,
          currency: p.currency,
          dueDate,
        },
      },
      systemContext(event),
    ),
  );
}

/** Claim payout saga: ClaimStatusChanged{to=approved} ⇒ exactly one payout per claim. Returns the payment status. */
async function onClaimStatusChanged(deps: Deps, tx: Tx, event: EventEnvelope): Promise<string | undefined> {
  const c = event.payload as unknown as ClaimStatusChanged;
  if (c.to !== 'approved') return undefined;
  if (c.approvedAmountMinor == null) {
    deps.logger.warn({ claimId: c.claimId }, 'approved claim without approvedAmountMinor; cannot pay out');
    return undefined;
  }
  const existing = await tx.one("SELECT id FROM payments WHERE kind = 'claim_payout' AND claim_id = $1", [
    c.claimId,
  ]);
  if (existing) {
    deps.logger.info({ claimId: c.claimId }, 'claim already paid out; ignoring duplicate approval');
    return undefined;
  }
  const key = claimPayoutKey(c.claimId);
  // Provider errors (not declines) throw, so the event is retried; the provider key prevents a double payout.
  const result = await deps.provider.payout({
    amountMinor: c.approvedAmountMinor,
    currency: c.currency,
    clientId: c.clientId,
    idempotencyKey: key,
  });
  const id = randomUUID();
  const failureCode = result.status === 'failed' ? result.failureCode : null;
  const inserted = await tx.query(
    `INSERT INTO payments (id, kind, client_id, policy_id, claim_id, amount_minor, currency, status, provider_ref, failure_code, idempotency_key, created_by)
     VALUES ($1, 'claim_payout', $2, $3, $4, $5, $6, $7, $8, $9, $10, 'system')
     ON CONFLICT DO NOTHING RETURNING id`,
    [
      id,
      c.clientId,
      c.policyId,
      c.claimId,
      c.approvedAmountMinor,
      c.currency,
      result.status,
      result.providerRef,
      failureCode,
      key,
    ],
  );
  if (inserted.length === 0) return undefined;
  await recordAudit(tx, {
    actor: SYSTEM,
    action: 'payment.claim_payout',
    resourceType: 'payment',
    resourceId: id,
    outcome: result.status === 'succeeded' ? 'success' : 'failure',
    correlationId: event.correlationId,
    details: {
      claimId: c.claimId,
      amountMinor: c.approvedAmountMinor,
      ...(failureCode ? { failureCode } : {}),
    },
  });
  const common = {
    paymentId: id,
    kind: 'claim_payout',
    clientId: c.clientId,
    amountMinor: c.approvedAmountMinor,
    currency: c.currency,
    policyId: c.policyId,
    claimId: c.claimId,
  };
  const eventType = result.status === 'succeeded' ? 'PaymentSucceeded' : 'PaymentFailed';
  const payload: Record<string, unknown> =
    result.status === 'succeeded'
      ? { ...common, providerRef: result.providerRef }
      : { ...common, failureCode };
  await enqueueEvent(
    tx,
    makeEvent(
      { eventType, aggregateType: 'payment', aggregateId: id, aggregateVersion: 1, payload },
      systemContext(event),
    ),
  );
  return result.status;
}

/** PolicyCancelled ⇒ void open invoices; if cancelled before activation and premium was paid ⇒ compensation refund. */
async function onPolicyCancelled(deps: Deps, tx: Tx, event: EventEnvelope): Promise<void> {
  const p = event.payload as unknown as PolicyCancelled;
  await tx.query(
    `INSERT INTO policy_cancellations (policy_id, was_active, cancellation_reason) VALUES ($1, $2, $3)
     ON CONFLICT (policy_id) DO NOTHING`,
    [p.policyId, p.wasActive, p.cancellationReason],
  );

  const voided = await tx.query<{ id: string }>(
    `UPDATE invoices SET status = 'void', voided_at = now(), void_reason = $2, version = version + 1, updated_at = now()
     WHERE policy_id = $1 AND status = 'open' RETURNING id`,
    [p.policyId, `POLICY_CANCELLED:${p.cancellationReason}`],
  );
  for (const inv of voided) {
    await recordAudit(tx, {
      actor: SYSTEM,
      action: 'invoice.voided',
      resourceType: 'invoice',
      resourceId: inv.id,
      outcome: 'success',
      correlationId: event.correlationId,
      details: { policyId: p.policyId, reason: p.cancellationReason },
    });
  }

  if (p.wasActive) return;
  const pay = await tx.one<PaymentRow>(
    `SELECT * FROM payments WHERE policy_id = $1 AND kind = 'premium' AND status IN ('succeeded', 'partially_refunded') FOR UPDATE`,
    [p.policyId],
  );
  const payment = pay && {
    kind: pay.kind,
    status: pay.status,
    amountMinor: Number(pay.amount_minor),
    refundedMinor: Number(pay.refunded_minor),
  };
  if (!pay || !payment || !needsCompensation(p.wasActive, payment)) return;

  const amountMinor = payment.amountMinor - payment.refundedMinor;
  const key = compensationRefundKey(pay.id);
  const result = await deps.provider.refund({
    providerRef: pay.provider_ref ?? '',
    amountMinor,
    idempotencyKey: key,
  });
  if (result.status !== 'succeeded') {
    // Throwing makes the broker retry and finally dead-letter the event for an operator (runbook).
    throw new Error(`compensation refund failed: ${result.failureCode}`);
  }
  const refundId = randomUUID();
  const reason = `Policy cancelled before activation (${p.cancellationReason})`;
  await tx.query(
    `INSERT INTO refunds (id, payment_id, client_id, policy_id, amount_minor, currency, reason, status, compensation, provider_ref, idempotency_key, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'succeeded', true, $8, $9, 'system')`,
    [refundId, pay.id, pay.client_id, p.policyId, amountMinor, pay.currency, reason, result.providerRef, key],
  );
  await tx.query(
    `UPDATE payments SET refunded_minor = amount_minor, status = 'refunded', version = version + 1, updated_at = now() WHERE id = $1`,
    [pay.id],
  );
  await recordAudit(tx, {
    actor: SYSTEM,
    action: 'refund.compensation',
    resourceType: 'refund',
    resourceId: refundId,
    outcome: 'success',
    correlationId: event.correlationId,
    details: { paymentId: pay.id, policyId: p.policyId, amountMinor },
  });
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'RefundCompleted',
        aggregateType: 'refund',
        aggregateId: refundId,
        aggregateVersion: 1,
        payload: {
          refundId,
          paymentId: pay.id,
          clientId: pay.client_id,
          policyId: p.policyId,
          amountMinor,
          currency: pay.currency,
          reason,
          compensation: true,
        },
      },
      systemContext(event),
    ),
  );
}
