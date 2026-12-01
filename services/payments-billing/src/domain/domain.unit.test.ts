// Unit tests for the pure invoice/payment rules.
import { describe, expect, it } from 'vitest';
import { canTransitionInvoice, dueDateFrom, formatInvoiceNumber } from './invoice.js';
import {
  checkRefund,
  claimPayoutKey,
  looksLikeCardNumber,
  needsCompensation,
  PAYMENT_TOKEN_RE,
  statusAfterRefund,
} from './payment.js';

describe('invoice domain', () => {
  it('[AC-PAY-03] only open invoices can become paid or void', () => {
    expect(canTransitionInvoice('open', 'paid')).toBe(true);
    expect(canTransitionInvoice('open', 'void')).toBe(true);
    expect(canTransitionInvoice('paid', 'void')).toBe(false);
    expect(canTransitionInvoice('paid', 'paid')).toBe(false);
    expect(canTransitionInvoice('void', 'paid')).toBe(false);
    expect(canTransitionInvoice('void', 'open')).toBe(false);
  });

  it('[AC-PAY-01] formats invoice numbers as INV-YYYY-NNNNNN', () => {
    expect(formatInvoiceNumber(2026, 1)).toBe('INV-2026-000001');
    expect(formatInvoiceNumber(2026, 123456)).toBe('INV-2026-123456');
    expect(() => formatInvoiceNumber(2026, 0)).toThrow();
  });

  it('[AC-PAY-01] due date is 14 days after issue (UTC, crosses month/year)', () => {
    expect(dueDateFrom(new Date('2026-12-25T23:30:00Z'))).toBe('2027-01-08');
    expect(dueDateFrom(new Date('2026-02-20T00:00:00Z'))).toBe('2026-03-06');
  });
});

describe('payment domain', () => {
  const paid = {
    kind: 'premium' as const,
    status: 'succeeded' as const,
    amountMinor: 1000,
    refundedMinor: 0,
  };

  it('[AC-PAY-06] refunds are limited to the remaining amount of succeeded premium payments', () => {
    expect(checkRefund(paid, 1000)).toEqual({ ok: true, remainingMinor: 1000 });
    expect(checkRefund({ ...paid, status: 'partially_refunded', refundedMinor: 400 }, 600).ok).toBe(true);
    expect(checkRefund({ ...paid, status: 'partially_refunded', refundedMinor: 400 }, 601)).toMatchObject({
      ok: false,
      reason: 'exceeds_remaining',
    });
    expect(checkRefund(paid, 0)).toMatchObject({ ok: false, reason: 'exceeds_remaining' });
    expect(checkRefund({ ...paid, status: 'failed' }, 1)).toMatchObject({
      ok: false,
      reason: 'not_refundable_status',
    });
    expect(checkRefund({ ...paid, status: 'refunded', refundedMinor: 1000 }, 1)).toMatchObject({
      ok: false,
      reason: 'not_refundable_status',
    });
    expect(checkRefund({ ...paid, kind: 'claim_payout' }, 1)).toMatchObject({
      ok: false,
      reason: 'not_premium',
    });
  });

  it('[AC-PAY-06] payment status follows the cumulative refunded amount', () => {
    expect(statusAfterRefund(1000, 0)).toBe('succeeded');
    expect(statusAfterRefund(1000, 1)).toBe('partially_refunded');
    expect(statusAfterRefund(1000, 1000)).toBe('refunded');
  });

  it('[AC-PAY-06] compensation only for cancelled-before-activation policies with an unrefunded premium', () => {
    expect(needsCompensation(false, paid)).toBe(true);
    expect(needsCompensation(true, paid)).toBe(false);
    expect(needsCompensation(false, undefined)).toBe(false);
    expect(needsCompensation(false, { ...paid, status: 'refunded', refundedMinor: 1000 })).toBe(false);
    expect(needsCompensation(false, { ...paid, status: 'partially_refunded', refundedMinor: 10 })).toBe(true);
  });

  it('[AC-PAY-04] tokens only: PAN-like values are detected and not valid tokens', () => {
    expect(PAYMENT_TOKEN_RE.test('tok_visa_success')).toBe(true);
    expect(PAYMENT_TOKEN_RE.test('4242424242424242')).toBe(false);
    expect(looksLikeCardNumber('4242 4242 4242 4242')).toBe(true);
    expect(looksLikeCardNumber('tok_visa_success')).toBe(false);
  });

  it('[AC-CLM-06] claim payout idempotency key is derived from the claim ID', () => {
    expect(claimPayoutKey('abc')).toBe('claim-payout-abc');
  });
});
