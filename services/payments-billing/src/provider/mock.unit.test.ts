// Unit tests for the mock payment provider (test tokens, idempotency, limits).
import { describe, expect, it } from 'vitest';
import { MockPaymentProvider, MOCK_PAYOUT_LIMIT_MINOR } from './mock.js';
import { ProviderError } from './types.js';

const charge = (token: string, key = 'k1', amountMinor = 1000) => ({
  amountMinor,
  currency: 'USD',
  paymentMethodToken: token,
  idempotencyKey: key,
  description: 'test',
});

describe('MockPaymentProvider', () => {
  it('[AC-PAY-04] maps documented test tokens to outcomes and rejects unknown tokens', async () => {
    const p = new MockPaymentProvider();
    expect(await p.charge(charge('tok_visa_success', 'a'))).toMatchObject({ status: 'succeeded' });
    expect(await p.charge(charge('tok_card_declined', 'b'))).toMatchObject({
      status: 'failed',
      failureCode: 'card_declined',
    });
    expect(await p.charge(charge('tok_insufficient_funds', 'c'))).toMatchObject({
      status: 'failed',
      failureCode: 'insufficient_funds',
    });
    await expect(p.charge(charge('tok_other', 'd'))).rejects.toMatchObject({
      code: 'invalid_payment_method',
    });
  });

  it('[AC-PAY-02] same idempotency key returns the same result without a second charge', async () => {
    const p = new MockPaymentProvider();
    const a = await p.charge(charge('tok_visa_success'));
    const b = await p.charge(charge('tok_visa_success'));
    expect(b).toEqual(a);
    expect(p.calls.charge).toBe(2);
    expect(p.executed.charge).toBe(1);
    await expect(p.charge(charge('tok_visa_success', 'k1', 2000))).rejects.toBeInstanceOf(ProviderError);
  });

  it('[AC-CLM-06] payouts are idempotent and fail above the mock limit', async () => {
    const p = new MockPaymentProvider();
    const req = { amountMinor: 500, currency: 'USD', clientId: 'c', idempotencyKey: 'claim-payout-1' };
    const a = await p.payout(req);
    expect(await p.payout(req)).toEqual(a);
    expect(p.executed.payout).toBe(1);
    expect(
      await p.payout({ ...req, amountMinor: MOCK_PAYOUT_LIMIT_MINOR + 1, idempotencyKey: 'x' }),
    ).toMatchObject({
      status: 'failed',
      failureCode: 'payout_limit_exceeded',
    });
  });

  it('[AC-PAY-06] refunds never exceed the original charge', async () => {
    const p = new MockPaymentProvider();
    const ch = await p.charge(charge('tok_visa_success'));
    expect(
      await p.refund({ providerRef: ch.providerRef, amountMinor: 600, idempotencyKey: 'r1' }),
    ).toMatchObject({ status: 'succeeded' });
    expect(
      await p.refund({ providerRef: ch.providerRef, amountMinor: 600, idempotencyKey: 'r2' }),
    ).toMatchObject({
      status: 'failed',
      failureCode: 'amount_exceeds_charge',
    });
    expect(
      await p.refund({ providerRef: ch.providerRef, amountMinor: 600, idempotencyKey: 'r1' }),
    ).toMatchObject({ status: 'succeeded' });
  });
});
