/**
 * Claim lifecycle (docs/domain-model.md §4). Pure functions only — no I/O.
 *
 *   submitted ──assign(admin)──▶ under_review ──approve(admin)──▶ approved ──PaymentSucceeded(claim_payout)──▶ paid
 *                                     └────────reject(admin)───▶ rejected
 */
import { AppError, invalidTransition, type FieldError } from '@insurance/service-kit';

export const CLAIM_STATUSES = ['submitted', 'under_review', 'approved', 'rejected', 'paid'] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const TERMINAL_STATUSES: readonly ClaimStatus[] = ['rejected', 'paid'];

/** Allowed transitions: from -> to. */
export const TRANSITIONS: Readonly<Record<ClaimStatus, readonly ClaimStatus[]>> = {
  submitted: ['under_review'],
  under_review: ['approved', 'rejected'],
  approved: ['paid'],
  rejected: [],
  paid: [],
};

export function canTransition(from: ClaimStatus, to: ClaimStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Throws 409 INVALID_STATE_TRANSITION for anything not in the table. */
export function assertTransition(from: ClaimStatus, to: ClaimStatus): void {
  if (!canTransition(from, to)) throw invalidTransition('Claim', from, to);
}

export function isTerminal(status: ClaimStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** Description, amount, incident date and evidence are editable only while submitted (AC-CLM-04). */
export function isEditable(status: ClaimStatus): boolean {
  return status === 'submitted';
}

export function assertEditable(status: ClaimStatus): void {
  if (!isEditable(status)) {
    throw new AppError('INVALID_STATE_TRANSITION', `Claim cannot be modified in status ${status}`);
  }
}

export interface PolicyCoverage {
  code: string;
  limitMinor: number;
}

export interface PolicySnapshot {
  clientId: string;
  status: string;
  effectiveDate: string | null;
  expiryDate: string | null;
  coverages: PolicyCoverage[];
}

/** UTC calendar date `YYYY-MM-DD`. */
export function utcToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Incident date must be within [effectiveDate, min(expiryDate, today)]. Dates are ISO
 * `YYYY-MM-DD`, so lexical comparison is chronological.
 */
export function incidentDateErrors(
  incidentDate: string,
  policy: Pick<PolicySnapshot, 'effectiveDate' | 'expiryDate'>,
  today: string,
): FieldError[] {
  if (!policy.effectiveDate || !policy.expiryDate)
    return [{ path: 'incidentDate', message: 'policy period is unknown' }];
  const upper = policy.expiryDate < today ? policy.expiryDate : today;
  if (incidentDate < policy.effectiveDate || incidentDate > upper) {
    return [{ path: 'incidentDate', message: `must be between ${policy.effectiveDate} and ${upper}` }];
  }
  return [];
}

export function claimedAmountErrors(claimedAmountMinor: number, limitMinor: number): FieldError[] {
  if (!Number.isInteger(claimedAmountMinor) || claimedAmountMinor <= 0) {
    return [{ path: 'claimedAmountMinor', message: 'must be a positive integer' }];
  }
  if (claimedAmountMinor > limitMinor) {
    return [{ path: 'claimedAmountMinor', message: `must be <= coverage limit ${limitMinor}` }];
  }
  return [];
}

/**
 * Submission invariants (AC-CLM-01). Ownership (policy belongs to an accessible client)
 * is checked by the caller; here the claim's client is the policy's client by construction.
 * Returns the coverage on success.
 */
export function validateSubmission(input: {
  policy: PolicySnapshot;
  coverageCode: string;
  incidentDate: string;
  claimedAmountMinor: number;
  today: string;
}): { errors: FieldError[]; coverage?: PolicyCoverage } {
  const { policy } = input;
  if (policy.status !== 'active') return { errors: [{ path: 'policyId', message: 'policy is not active' }] };
  const coverage = policy.coverages.find((c) => c.code === input.coverageCode);
  if (!coverage) return { errors: [{ path: 'coverageCode', message: 'not a coverage of this policy' }] };
  const errors = [
    ...incidentDateErrors(input.incidentDate, policy, input.today),
    ...claimedAmountErrors(input.claimedAmountMinor, coverage.limitMinor),
  ];
  return errors.length ? { errors } : { errors, coverage };
}

/** approvedAmount ≤ claimed and ≤ coverage limit (AC-CLM-03). */
export function approvalErrors(
  approvedAmountMinor: number,
  claimedAmountMinor: number,
  limitMinor: number,
): FieldError[] {
  if (!Number.isInteger(approvedAmountMinor) || approvedAmountMinor <= 0) {
    return [{ path: 'approvedAmountMinor', message: 'must be a positive integer' }];
  }
  if (approvedAmountMinor > claimedAmountMinor) {
    return [{ path: 'approvedAmountMinor', message: `must be <= claimed amount ${claimedAmountMinor}` }];
  }
  if (approvedAmountMinor > limitMinor) {
    return [{ path: 'approvedAmountMinor', message: `must be <= coverage limit ${limitMinor}` }];
  }
  return [];
}

export function formatClaimNumber(year: number, seq: number): string {
  if (!Number.isInteger(seq) || seq < 1 || seq > 999_999) throw new RangeError('claim sequence out of range');
  return `CLM-${year}-${String(seq).padStart(6, '0')}`;
}

/** Throws 400 VALIDATION_FAILED if any errors. */
export function throwIfErrors(errors: FieldError[], message = 'Request validation failed'): void {
  if (errors.length) throw new AppError('VALIDATION_FAILED', message, errors);
}
