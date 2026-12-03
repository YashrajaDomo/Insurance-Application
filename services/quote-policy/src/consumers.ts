// Event consumers: IdentityChanged (access projection), ProductUpdated (product snapshots),
// CustomerUpdated (client names) and PaymentSucceeded (activates approved policies).
import { z } from 'zod';
import {
  consumeOnce,
  enqueueEvent,
  makeEvent,
  projectIdentityChanged,
  recordAudit,
  type EventEnvelope,
  type Tx,
} from '@insurance/service-kit';
import type { Logger } from 'pino';
import { SERVICE, type QpRuntime } from './config.js';
import { activationDates, todayUtc } from './domain/dates.js';
import { canApply } from './domain/policy-state.js';
import { addHistory, findPolicy } from './routes/policies.js';

const productPayload = z.object({
  productId: z.uuid(),
  code: z.string(),
  name: z.string(),
  status: z.enum(['draft', 'active', 'retired']),
  pricingVersion: z.number().int(),
});

const customerPayload = z.object({ clientId: z.uuid(), email: z.string(), fullName: z.string() });

const paymentPayload = z.object({
  paymentId: z.uuid(),
  kind: z.enum(['premium', 'claim_payout']),
  clientId: z.uuid(),
  amountMinor: z.number().int(),
  policyId: z.uuid().optional(),
});

async function onProductUpdated(tx: Tx, event: EventEnvelope) {
  const p = productPayload.parse(event.payload);
  // Store the latest full snapshot; older/duplicate versions are ignored.
  await tx.query(
    `INSERT INTO products (product_id, code, name, status, pricing_version, snapshot, source_version)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (product_id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name, status = EXCLUDED.status,
       pricing_version = EXCLUDED.pricing_version, snapshot = EXCLUDED.snapshot, source_version = EXCLUDED.source_version, updated_at = now()
     WHERE products.source_version < EXCLUDED.source_version`,
    [
      p.productId,
      p.code,
      p.name,
      p.status,
      p.pricingVersion,
      JSON.stringify(event.payload),
      event.aggregateVersion,
    ],
  );
}

async function onCustomerUpdated(tx: Tx, event: EventEnvelope) {
  const c = customerPayload.parse(event.payload);
  await tx.query(
    `INSERT INTO customers (client_id, email, full_name, source_version) VALUES ($1,$2,$3,$4)
     ON CONFLICT (client_id) DO UPDATE SET email = EXCLUDED.email, full_name = EXCLUDED.full_name,
       source_version = EXCLUDED.source_version, updated_at = now()
     WHERE customers.source_version < EXCLUDED.source_version`,
    [c.clientId, c.email, c.fullName, event.aggregateVersion],
  );
}

/** PaymentSucceeded{kind=premium}: approved -> active. Anything else is a logged no-op (never throws). */
async function onPaymentSucceeded(tx: Tx, event: EventEnvelope, logger: Logger) {
  const pay = paymentPayload.parse(event.payload);
  if (pay.kind !== 'premium' || !pay.policyId) return;
  const policy = await findPolicy(tx, pay.policyId, true);
  if (!policy) {
    logger.warn(
      { eventId: event.eventId, policyId: pay.policyId },
      'PaymentSucceeded for unknown policy ignored',
    );
    return;
  }
  if (policy.client_id !== pay.clientId) {
    logger.warn(
      { eventId: event.eventId, policyId: pay.policyId },
      'PaymentSucceeded client mismatch ignored',
    );
    return;
  }
  if (!canApply(policy.status, 'activate')) {
    logger.info(
      { eventId: event.eventId, policyId: pay.policyId, status: policy.status },
      'PaymentSucceeded for non-approved policy ignored',
    );
    return;
  }
  const dates = activationDates(todayUtc(), policy.term_months);
  const [u] = await tx.query<{ version: number }>(
    `UPDATE policies SET status = 'active', effective_date = $2, expiry_date = $3, renewal_date = $4, payment_id = $5,
       activated_at = now(), version = version + 1, updated_at = now()
     WHERE id = $1 RETURNING version`,
    [policy.id, dates.effectiveDate, dates.expiryDate, dates.renewalDate, pay.paymentId],
  );
  const system = { userId: 'system', role: 'system' } as const;
  await addHistory(tx, policy.id, policy.status, 'active', system, `payment ${pay.paymentId}`);
  await recordAudit(tx, {
    actor: system,
    action: 'policy.activate',
    resourceType: 'policy',
    resourceId: policy.id,
    outcome: 'success',
    correlationId: event.correlationId,
    details: { paymentId: pay.paymentId, ...dates },
  });
  // Product line from the product snapshot, so claims can ask for the right documents (AC-CLM-10).
  const product = await tx.one<{ line: string | null }>(
    `SELECT snapshot->>'line' AS line FROM products WHERE product_id = $1`,
    [policy.product_id],
  );
  const productLine = ['auto', 'home', 'travel', 'life', 'health'].includes(product?.line ?? '')
    ? product!.line!
    : undefined;
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'PolicyActivated',
        aggregateType: 'policy',
        aggregateId: policy.id,
        aggregateVersion: u!.version,
        payload: {
          policyId: policy.id,
          policyNumber: policy.policy_number,
          clientId: policy.client_id,
          productId: policy.product_id,
          productName: policy.product_name,
          ...(productLine ? { productLine } : {}),
          premiumMinor: policy.premium_minor,
          currency: policy.currency,
          ...dates,
          coverages: policy.coverages.map((c) => ({
            code: c.code,
            name: c.name,
            limitMinor: c.limitMinor,
            deductibleMinor: c.deductibleMinor,
            premiumMinor: c.premiumMinor,
          })),
          paymentId: pay.paymentId,
        },
      },
      { producer: SERVICE, actor: system, correlationId: event.correlationId, causationId: event.eventId },
    ),
  );
}

export async function registerConsumers(runtime: QpRuntime) {
  const { db, logger } = runtime;
  await runtime.bus.subscribe({
    queue: `${SERVICE}.events`,
    eventTypes: ['IdentityChanged', 'ProductUpdated', 'CustomerUpdated', 'PaymentSucceeded'],
    handler: async (event) => {
      await consumeOnce(db, SERVICE, event, async (tx) => {
        if (event.eventType === 'IdentityChanged') await projectIdentityChanged(tx, event);
        else if (event.eventType === 'ProductUpdated') await onProductUpdated(tx, event);
        else if (event.eventType === 'CustomerUpdated') await onCustomerUpdated(tx, event);
        else if (event.eventType === 'PaymentSucceeded') await onPaymentSucceeded(tx, event, logger);
      });
    },
  });
}
