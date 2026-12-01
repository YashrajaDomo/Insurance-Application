// Unit tests for the policy state machine: every from/to pair is checked against the documented table.
import { describe, expect, it } from 'vitest';
import { canApply, canTransition, nextStatus, POLICY_STATUSES, type PolicyStatus } from './policy-state.js';

const ALLOWED: [PolicyStatus, PolicyStatus][] = [
  ['draft', 'under_review'],
  ['under_review', 'approved'],
  ['under_review', 'cancelled'],
  ['approved', 'active'],
  ['active', 'expired'],
  ['draft', 'cancelled'],
  ['approved', 'cancelled'],
  ['active', 'cancelled'],
];

describe('policy state machine', () => {
  for (const from of POLICY_STATUSES) {
    for (const to of POLICY_STATUSES) {
      const allowed = ALLOWED.some(([f, t]) => f === from && t === to);
      it(`[AC-POL-04] ${from} -> ${to} is ${allowed ? 'allowed' : 'rejected'}`, () => {
        expect(canTransition(from, to)).toBe(allowed);
      });
    }
  }

  it('[AC-POL-02] submit: draft -> under_review', () =>
    expect(nextStatus('draft', 'submit')).toBe('under_review'));
  it('[AC-POL-03] approve/reject from under_review', () => {
    expect(nextStatus('under_review', 'approve')).toBe('approved');
    expect(nextStatus('under_review', 'reject')).toBe('cancelled');
  });
  it('[AC-POL-05] activate only from approved', () => {
    expect(nextStatus('approved', 'activate')).toBe('active');
    expect(canApply('under_review', 'activate')).toBe(false);
    expect(canApply('active', 'activate')).toBe(false);
  });
  it('[AC-POL-07] cancel from draft/under_review/approved/active only', () => {
    for (const s of ['draft', 'under_review', 'approved', 'active'] as const)
      expect(nextStatus(s, 'cancel')).toBe('cancelled');
    expect(canApply('cancelled', 'cancel')).toBe(false);
    expect(canApply('expired', 'cancel')).toBe(false);
  });
  it('[AC-POL-06] expire only from active', () => {
    expect(nextStatus('active', 'expire')).toBe('expired');
    expect(canApply('approved', 'expire')).toBe(false);
  });
  it('[AC-POL-04] invalid command throws INVALID_STATE_TRANSITION', () => {
    expect(() => nextStatus('approved', 'submit')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION', status: 409 }),
    );
    expect(() => nextStatus('cancelled', 'approve')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
  });
});
