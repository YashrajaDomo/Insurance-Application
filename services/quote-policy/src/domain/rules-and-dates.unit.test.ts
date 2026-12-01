// Unit tests for underwriting rule evaluation, quote expiry, policy numbers and activation dates.
import { describe, expect, it } from 'vitest';
import { evaluateRules, ruleParamsSchemas } from './underwriting.js';
import { activationDates, addMonths, quoteValidUntil } from './dates.js';
import { assertQuoteActionable, effectiveQuoteStatus, formatPolicyNumber } from './quote-state.js';

const rules = [
  {
    code: 'max_total_premium',
    type: 'max_total_premium' as const,
    params: { maxMinor: 300000 },
    enabled: true,
  },
  {
    code: 'max_coverage_limit',
    type: 'max_coverage_limit' as const,
    params: { maxLimitMinor: 50000000 },
    enabled: true,
  },
  {
    code: 'young_driver',
    type: 'input_range' as const,
    params: { input: 'driverAge', min: 21 },
    enabled: true,
  },
];

describe('underwriting rules', () => {
  it('[AC-POL-02] produces flags for each rule that trips', () => {
    const flags = evaluateRules(rules, {
      totalPremiumMinor: 412000,
      coverages: [
        { code: 'LIAB', limitMinor: 100000000 },
        { code: 'COLL', limitMinor: 10 },
      ],
      inputs: { driverAge: 19 },
    });
    expect(flags).toEqual([
      'max_total_premium: 412000 > 300000',
      'max_coverage_limit: LIAB 100000000 > 50000000',
      'young_driver: driverAge 19 < 21',
    ]);
  });
  it('[AC-POL-02] no flags when within limits; disabled rules are skipped', () => {
    expect(
      evaluateRules(rules, {
        totalPremiumMinor: 300000,
        coverages: [{ code: 'A', limitMinor: 50000000 }],
        inputs: { driverAge: 21 },
      }),
    ).toEqual([]);
    expect(
      evaluateRules(
        rules.map((r) => ({ ...r, enabled: false })),
        { totalPremiumMinor: 9e6, coverages: [], inputs: { driverAge: 1 } },
      ),
    ).toEqual([]);
  });
  it('[AC-POL-02] input_range checks max too and ignores non-numeric/missing inputs', () => {
    const r = [
      { code: 'old', type: 'input_range' as const, params: { input: 'driverAge', max: 80 }, enabled: true },
    ];
    expect(evaluateRules(r, { totalPremiumMinor: 0, coverages: [], inputs: { driverAge: 81 } })).toEqual([
      'old: driverAge 81 > 80',
    ]);
    expect(evaluateRules(r, { totalPremiumMinor: 0, coverages: [], inputs: {} })).toEqual([]);
  });
  it('[AC-UW-01] params schemas reject malformed params', () => {
    expect(ruleParamsSchemas.input_range.safeParse({ input: 'driverAge' }).success).toBe(false);
    expect(ruleParamsSchemas.input_range.safeParse({ input: 'driverAge', min: 5, max: 1 }).success).toBe(
      false,
    );
    expect(ruleParamsSchemas.max_total_premium.safeParse({ maxMinor: -1 }).success).toBe(false);
    expect(ruleParamsSchemas.max_total_premium.safeParse({ maxMinor: 1, extra: 1 }).success).toBe(false);
  });
});

describe('quote expiry and dates', () => {
  it('[AC-QTE-04] quoted past validUntil is reported expired and cannot be changed', () => {
    expect(effectiveQuoteStatus('quoted', '2026-11-30', '2026-12-01')).toBe('expired');
    expect(effectiveQuoteStatus('quoted', '2026-12-01', '2026-12-01')).toBe('quoted');
    expect(effectiveQuoteStatus('converted', '2020-01-01', '2026-12-01')).toBe('converted');
    expect(() => assertQuoteActionable('quoted', '2026-11-30', '2026-12-01', 'converted')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
    expect(() => assertQuoteActionable('converted', '2027-01-01', '2026-12-01', 'quoted')).toThrow(
      expect.objectContaining({ code: 'INVALID_STATE_TRANSITION' }),
    );
    expect(() => assertQuoteActionable('quoted', '2027-01-01', '2026-12-01', 'converted')).not.toThrow();
  });
  it('[AC-QTE-04] quotes are valid for 30 days', () =>
    expect(quoteValidUntil('2026-12-01')).toBe('2026-12-31'));
  it('[AC-POL-05] activation dates: expiry = effective + term - 1 day, renewal = expiry - 30 days', () => {
    expect(activationDates('2026-12-01', 12)).toEqual({
      effectiveDate: '2026-12-01',
      expiryDate: '2027-11-30',
      renewalDate: '2027-10-31',
    });
    expect(activationDates('2028-02-29', 12)).toEqual({
      effectiveDate: '2028-02-29',
      expiryDate: '2029-02-27',
      renewalDate: '2029-01-28',
    });
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
  });
  it('[AC-POL-01] policy numbers are POL-YYYY-NNNNNN', () => {
    expect(formatPolicyNumber(2026, 42)).toBe('POL-2026-000042');
  });
});
