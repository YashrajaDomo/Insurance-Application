/**
 * Quote lifecycle (docs/domain-model.md §3). Pure.
 *   quoted → converted | quoted → expired (validUntil passed) | quoted → quoted (recalculated)
 * Expiry is derived: a `quoted` quote whose validUntil < today is reported as `expired`.
 */
import { invalidTransition } from '@insurance/service-kit';

export const QUOTE_STATUSES = ['quoted', 'converted', 'expired'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export function effectiveQuoteStatus(stored: QuoteStatus, validUntil: string, today: string): QuoteStatus {
  return stored === 'quoted' && validUntil < today ? 'expired' : stored;
}

/** Throws 409 INVALID_STATE_TRANSITION unless the quote is `quoted` and not expired. */
export function assertQuoteActionable(
  stored: QuoteStatus,
  validUntil: string,
  today: string,
  target: 'quoted' | 'converted',
) {
  const current = effectiveQuoteStatus(stored, validUntil, today);
  if (current !== 'quoted') throw invalidTransition('Quote', current, target);
}

export function formatPolicyNumber(year: number, seq: number): string {
  return `POL-${year}-${String(seq).padStart(6, '0')}`;
}
