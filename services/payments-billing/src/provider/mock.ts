// Mock payment provider used locally and in tests (PAYMENT_PROVIDER=mock).
import { createHash, randomUUID } from 'node:crypto';
import {
  ProviderError,
  type ChargeRequest,
  type PaymentProvider,
  type PayoutRequest,
  type ProviderResult,
  type RefundRequest,
} from './types.js';

/** Documented test tokens (docs/domain-model.md §5). Any other token ⇒ 400. */
export const MOCK_TEST_TOKENS: Record<string, string | null> = {
  tok_visa_success: null,
  tok_card_declined: 'card_declined',
  tok_insufficient_funds: 'insufficient_funds',
};

/** Payouts above this amount are rejected by the mock (lets tests exercise PaymentFailed for payouts). */
export const MOCK_PAYOUT_LIMIT_MINOR = 100_000_000;

type Op = 'charge' | 'payout' | 'refund';

interface Stored {
  op: Op;
  fingerprint: string;
  result: ProviderResult;
}

/**
 * In-memory PSP double. Honours idempotency keys exactly like a real PSP:
 * same key + same parameters ⇒ the stored result (no second money movement);
 * same key + different parameters ⇒ `idempotency_mismatch`.
 *
 * `calls` counts every invocation; `executed` counts real (non-replayed) money movements,
 * so tests can prove a client was never charged twice.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';
  readonly calls: Record<Op, number> = { charge: 0, payout: 0, refund: 0 };
  readonly executed: Record<Op, number> = { charge: 0, payout: 0, refund: 0 };
  private readonly byKey = new Map<string, Stored>();
  private readonly charges = new Map<string, { amountMinor: number; refundedMinor: number }>();

  async charge(req: ChargeRequest): Promise<ProviderResult> {
    this.calls.charge++;
    if (!(req.paymentMethodToken in MOCK_TEST_TOKENS)) {
      throw new ProviderError('invalid_payment_method', 'Unknown payment method token');
    }
    return this.once(
      'charge',
      req.idempotencyKey,
      [req.amountMinor, req.currency, req.paymentMethodToken],
      () => {
        const ref = `mock_ch_${randomUUID().replaceAll('-', '')}`;
        const failure = MOCK_TEST_TOKENS[req.paymentMethodToken];
        if (failure) return { status: 'failed', providerRef: ref, failureCode: failure };
        this.charges.set(ref, { amountMinor: req.amountMinor, refundedMinor: 0 });
        return { status: 'succeeded', providerRef: ref };
      },
    );
  }

  async payout(req: PayoutRequest): Promise<ProviderResult> {
    this.calls.payout++;
    return this.once('payout', req.idempotencyKey, [req.amountMinor, req.currency, req.clientId], () => {
      const ref = `mock_po_${randomUUID().replaceAll('-', '')}`;
      if (req.amountMinor > MOCK_PAYOUT_LIMIT_MINOR)
        return { status: 'failed', providerRef: ref, failureCode: 'payout_limit_exceeded' };
      return { status: 'succeeded', providerRef: ref };
    });
  }

  async refund(req: RefundRequest): Promise<ProviderResult> {
    this.calls.refund++;
    return this.once('refund', req.idempotencyKey, [req.providerRef, req.amountMinor], () => {
      const ref = `mock_re_${randomUUID().replaceAll('-', '')}`;
      if (!req.providerRef.startsWith('mock_ch_'))
        return { status: 'failed', providerRef: ref, failureCode: 'unknown_charge' };
      // The mock is in-memory; charges made before a restart are unknown but still refundable.
      const charge = this.charges.get(req.providerRef);
      if (charge) {
        if (charge.refundedMinor + req.amountMinor > charge.amountMinor) {
          return { status: 'failed', providerRef: ref, failureCode: 'amount_exceeds_charge' };
        }
        charge.refundedMinor += req.amountMinor;
      }
      return { status: 'succeeded', providerRef: ref };
    });
  }

  private once(op: Op, key: string, params: unknown[], exec: () => ProviderResult): ProviderResult {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([op, ...params]))
      .digest('hex');
    const stored = this.byKey.get(key);
    if (stored) {
      if (stored.fingerprint !== fingerprint) {
        throw new ProviderError('idempotency_mismatch', 'Idempotency key reused with different parameters');
      }
      return stored.result;
    }
    const result = exec();
    this.executed[op]++;
    this.byKey.set(key, { op, fingerprint, result });
    return result;
  }
}
