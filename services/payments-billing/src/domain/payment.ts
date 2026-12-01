// Payment and refund rules: statuses, refund limits, compensation check and card-data guard.
export const PAYMENT_KINDS = ['premium', 'claim_payout'] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

export const PAYMENT_STATUSES = ['pending', 'succeeded', 'failed', 'refunded', 'partially_refunded'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const REFUND_STATUSES = ['succeeded', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

/** Idempotency key used with the provider for a claim payout (event-catalog: claim payout saga). */
export const claimPayoutKey = (claimId: string) => `claim-payout-${claimId}`;
/** Provider key for the automatic compensation refund of a payment (at most one per payment). */
export const compensationRefundKey = (paymentId: string) => `compensation-refund-${paymentId}`;
/** Provider keys are global; HTTP keys are scoped per actor, so the actor is part of the provider key. */
export const providerKeyFor = (scope: string, actorId: string, key: string) => `${scope}:${actorId}:${key}`;

export interface RefundablePayment {
  kind: PaymentKind;
  status: PaymentStatus;
  amountMinor: number;
  refundedMinor: number;
}

export type RefundCheck =
  | { ok: true; remainingMinor: number }
  | {
      ok: false;
      reason: 'not_premium' | 'not_refundable_status' | 'exceeds_remaining';
      remainingMinor: number;
    };

/** AC-PAY-06: only succeeded (or partially refunded) premium payments are refundable, and Σ refunds ≤ amount. */
export function checkRefund(p: RefundablePayment, amountMinor: number): RefundCheck {
  const remainingMinor = p.amountMinor - p.refundedMinor;
  if (p.kind !== 'premium') return { ok: false, reason: 'not_premium', remainingMinor };
  if (p.status !== 'succeeded' && p.status !== 'partially_refunded')
    return { ok: false, reason: 'not_refundable_status', remainingMinor };
  if (!Number.isInteger(amountMinor) || amountMinor <= 0 || amountMinor > remainingMinor) {
    return { ok: false, reason: 'exceeds_remaining', remainingMinor };
  }
  return { ok: true, remainingMinor };
}

/** Payment status after `refundedMinor` (cumulative) has been refunded. */
export function statusAfterRefund(amountMinor: number, refundedMinor: number): PaymentStatus {
  if (refundedMinor <= 0) return 'succeeded';
  return refundedMinor >= amountMinor ? 'refunded' : 'partially_refunded';
}

/** Compensation applies when a policy is cancelled before activation and its premium was collected. */
export function needsCompensation(wasActive: boolean, p: RefundablePayment | undefined): boolean {
  if (wasActive || !p) return false;
  return (
    p.kind === 'premium' &&
    (p.status === 'succeeded' || p.status === 'partially_refunded') &&
    p.refundedMinor < p.amountMinor
  );
}

/**
 * Card-data guard (AC-PAY-04): payment method tokens are opaque `tok_…` strings. Anything that looks
 * like a PAN (12-19 digits, optionally separated) is rejected even before reaching the provider.
 */
export const PAYMENT_TOKEN_RE = /^tok_[A-Za-z0-9_]{1,100}$/;
export function looksLikeCardNumber(v: string): boolean {
  const digits = v.replace(/[\s-]/g, '');
  return /^\d{12,19}$/.test(digits);
}
