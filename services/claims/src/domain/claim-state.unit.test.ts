import { describe, expect, it } from 'vitest';
import {
  CLAIM_STATUSES,
  approvalErrors,
  assertEditable,
  assertTransition,
  canTransition,
  claimedAmountErrors,
  formatClaimNumber,
  incidentDateErrors,
  isEditable,
  isTerminal,
  utcToday,
  validateSubmission,
  type ClaimStatus,
  type PolicySnapshot,
} from './claim-state.js';

const ALLOWED = new Set([
  'submitted->under_review',
  'under_review->approved',
  'under_review->rejected',
  'approved->paid',
]);

describe('claim state machine', () => {
  for (const from of CLAIM_STATUSES) {
    for (const to of CLAIM_STATUSES) {
      const ok = ALLOWED.has(`${from}->${to}`);
      it(`[AC-CLM-02] ${ok ? 'allows' : 'rejects'} ${from} -> ${to}`, () => {
        expect(canTransition(from, to)).toBe(ok);
        if (ok) expect(() => assertTransition(from, to)).not.toThrow();
        else
          expect(() => assertTransition(from, to)).toThrow(
            expect.objectContaining({ code: 'INVALID_STATE_TRANSITION', status: 409 }),
          );
      });
    }
  }

  it('[AC-CLM-02] rejected and paid are terminal', () => {
    const terminal = CLAIM_STATUSES.filter((s) => isTerminal(s));
    expect(terminal).toEqual(['rejected', 'paid']);
    for (const s of terminal) for (const to of CLAIM_STATUSES) expect(canTransition(s, to)).toBe(false);
  });

  it('[AC-CLM-04] only submitted claims are editable', () => {
    expect(CLAIM_STATUSES.filter(isEditable)).toEqual(['submitted']);
    for (const s of CLAIM_STATUSES.filter((x) => x !== 'submitted') as ClaimStatus[]) {
      expect(() => assertEditable(s)).toThrow(expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }));
    }
  });
});

describe('claim invariants', () => {
  const policy: PolicySnapshot = {
    clientId: 'c',
    status: 'active',
    effectiveDate: '2026-01-01',
    expiryDate: '2026-12-31',
    coverages: [{ code: 'COLL', limitMinor: 500_000 }],
  };
  const base = {
    policy,
    coverageCode: 'COLL',
    incidentDate: '2026-03-01',
    claimedAmountMinor: 100_000,
    today: '2026-06-01',
  };

  it('[AC-CLM-01] accepts a valid submission and returns the coverage', () => {
    expect(validateSubmission(base)).toEqual({ errors: [], coverage: { code: 'COLL', limitMinor: 500_000 } });
  });

  it('[AC-CLM-01] rejects non-active policies', () => {
    for (const status of ['cancelled', 'expired']) {
      expect(validateSubmission({ ...base, policy: { ...policy, status } }).errors[0]?.path).toBe('policyId');
    }
  });

  it('[AC-CLM-01] rejects a coverage code not on the policy', () => {
    expect(validateSubmission({ ...base, coverageCode: 'NOPE' }).errors[0]?.path).toBe('coverageCode');
  });

  it('[AC-CLM-01] incident date must be within [effectiveDate, min(expiryDate, today)]', () => {
    expect(incidentDateErrors('2026-01-01', policy, '2026-06-01')).toEqual([]);
    expect(incidentDateErrors('2026-06-01', policy, '2026-06-01')).toEqual([]);
    expect(incidentDateErrors('2025-12-31', policy, '2026-06-01')).toHaveLength(1);
    expect(incidentDateErrors('2026-06-02', policy, '2026-06-01')).toHaveLength(1); // future
    expect(incidentDateErrors('2026-12-31', policy, '2027-02-01')).toEqual([]);
    expect(incidentDateErrors('2027-01-01', policy, '2027-02-01')).toHaveLength(1); // after expiry
    expect(
      incidentDateErrors('2026-03-01', { effectiveDate: null, expiryDate: null }, '2026-06-01'),
    ).toHaveLength(1);
  });

  it('[AC-CLM-01] claimed amount must be > 0 and <= coverage limit', () => {
    expect(claimedAmountErrors(1, 10)).toEqual([]);
    expect(claimedAmountErrors(10, 10)).toEqual([]);
    expect(claimedAmountErrors(11, 10)).toHaveLength(1);
    expect(claimedAmountErrors(0, 10)).toHaveLength(1);
    expect(claimedAmountErrors(1.5, 10)).toHaveLength(1);
    expect(validateSubmission({ ...base, claimedAmountMinor: 500_001 }).errors[0]?.path).toBe(
      'claimedAmountMinor',
    );
  });

  it('[AC-CLM-03] approved amount must be <= claimed and <= coverage limit', () => {
    expect(approvalErrors(100, 100, 100)).toEqual([]);
    expect(approvalErrors(101, 100, 200)[0]?.message).toMatch(/claimed/);
    expect(approvalErrors(150, 200, 100)[0]?.message).toMatch(/limit/);
    expect(approvalErrors(0, 100, 100)).toHaveLength(1);
  });

  it('[AC-CLM-01] claim numbers are CLM-YYYY-NNNNNN', () => {
    expect(formatClaimNumber(2026, 1)).toBe('CLM-2026-000001');
    expect(formatClaimNumber(2026, 999_999)).toBe('CLM-2026-999999');
    expect(() => formatClaimNumber(2026, 0)).toThrow(RangeError);
    expect(() => formatClaimNumber(2026, 1_000_000)).toThrow(RangeError);
  });

  it('utcToday returns the UTC calendar date', () => {
    expect(utcToday(new Date('2026-05-31T23:59:59.000Z'))).toBe('2026-05-31');
  });
});
