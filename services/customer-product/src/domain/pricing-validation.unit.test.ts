/** Unit tests for pricing/coverage validation and publish readiness (AC-PRD-03, AC-PRD-06). */
import { describe, expect, it } from 'vitest';
import {
  publishReadinessErrors,
  validateCoverages,
  validatePricing,
  validatePricingRules,
  validateRatingInputs,
} from './pricing-validation.js';
import type { CoverageOption, PricingRule, RatingInput } from './types.js';
import { SEED_PRODUCTS } from '../seed.js';

const inputs: RatingInput[] = [
  { name: 'driverAge', label: 'Age', type: 'integer', required: true, min: 18, max: 99 },
  { name: 'region', label: 'Region', type: 'enum', required: true, values: ['north', 'south'] },
];
const cov = (over: Partial<CoverageOption> = {}): CoverageOption => ({
  code: 'LIAB',
  name: 'Liability',
  description: '',
  limitMinor: 1000,
  deductibleMinor: 0,
  premiumMinor: 100,
  required: true,
  ...over,
});
const paths = (errs: { path: string }[]) => errs.map((e) => e.path);

describe('pricing validation', () => {
  it('[AC-PRD-06] accepts every seed product definition', () => {
    for (const p of SEED_PRODUCTS)
      expect(
        publishReadinessErrors({
          ...p,
          ratingInputs: [...p.ratingInputs],
          pricingRules: [...p.pricingRules],
          coverages: [...p.coverages],
        }),
      ).toEqual([]);
  });

  it('[AC-PRD-06] rejects overlapping bands within a rule', () => {
    const rules: PricingRule[] = [
      {
        type: 'band',
        input: 'driverAge',
        bands: [
          { min: 18, max: 30, factorBp: 10000 },
          { min: 30, max: 40, factorBp: 9000 },
        ],
      },
    ];
    expect(paths(validatePricingRules(inputs, rules))).toEqual(['pricingRules.0.bands.1']);
  });

  it('[AC-PRD-06] rejects overlapping bands across two rules on the same input', () => {
    const rules: PricingRule[] = [
      { type: 'band', input: 'driverAge', bands: [{ min: 18, max: 30, factorBp: 10000 }] },
      { type: 'band', input: 'driverAge', bands: [{ min: 25, max: 40, factorBp: 10000 }] },
    ];
    expect(validatePricingRules(inputs, rules)).toHaveLength(1);
  });

  it('[AC-PRD-06] adjacent, non-overlapping bands are valid', () => {
    const rules: PricingRule[] = [
      {
        type: 'band',
        input: 'driverAge',
        bands: [
          { min: 18, max: 24, factorBp: 1 },
          { min: 25, max: 99, factorBp: 0 },
        ],
      },
    ];
    expect(validatePricingRules(inputs, rules)).toEqual([]);
  });

  it('[AC-PRD-06] rejects bands with min > max or outside the declared input range', () => {
    const rules: PricingRule[] = [
      {
        type: 'band',
        input: 'driverAge',
        bands: [
          { min: 40, max: 30, factorBp: 1 },
          { min: 10, max: 17, factorBp: 1 },
          { min: 90, max: 120, factorBp: 1 },
        ],
      },
    ];
    expect(paths(validatePricingRules(inputs, rules))).toEqual([
      'pricingRules.0.bands.0.min',
      'pricingRules.0.bands.1.min',
      'pricingRules.0.bands.2.max',
    ]);
  });

  it('[AC-PRD-06] rejects rules referencing unknown inputs', () => {
    const rules: PricingRule[] = [
      { type: 'band', input: 'age', bands: [{ min: 0, max: 1, factorBp: 1 }] },
      { type: 'lookup', input: 'colour', values: { red: 1 } },
    ];
    expect(paths(validatePricingRules(inputs, rules))).toEqual([
      'pricingRules.0.input',
      'pricingRules.1.input',
    ]);
  });

  it('[AC-PRD-06] band rules need integer inputs; lookup rules need enum inputs', () => {
    const rules: PricingRule[] = [
      { type: 'band', input: 'region', bands: [{ min: 0, max: 1, factorBp: 1 }] },
      { type: 'lookup', input: 'driverAge', values: { '18': 1 } },
    ];
    const errs = validatePricingRules(inputs, rules);
    expect(errs.some((e) => e.message.includes('band rules require an integer input'))).toBe(true);
    expect(errs.some((e) => e.message.includes('lookup rules require an enum input'))).toBe(true);
  });

  it('[AC-PRD-06] lookup rules may only use declared enum values', () => {
    const rules: PricingRule[] = [{ type: 'lookup', input: 'region', values: { north: 10000, east: 10000 } }];
    expect(paths(validatePricingRules(inputs, rules))).toEqual(['pricingRules.0.values.east']);
  });

  it('[AC-PRD-06] rejects negative or fractional factors', () => {
    const rules: PricingRule[] = [
      { type: 'band', input: 'driverAge', bands: [{ min: 18, max: 99, factorBp: -1 }] },
      { type: 'lookup', input: 'region', values: { north: 1.5 }, defaultFactorBp: -10 },
    ];
    expect(paths(validatePricingRules(inputs, rules))).toEqual([
      'pricingRules.0.bands.0.factorBp',
      'pricingRules.1.values.north',
      'pricingRules.1.defaultFactorBp',
    ]);
  });

  it('[AC-PRD-06] validates rating input declarations', () => {
    const bad: RatingInput[] = [
      { name: 'Driver_age', label: 'x', type: 'integer', required: true },
      { name: 'zone', label: 'x', type: 'enum', required: true },
      { name: 'zone', label: 'x', type: 'enum', required: true, values: ['a', 'a'], min: 1 },
      { name: 'n', label: 'x', type: 'integer', required: true, min: 5, max: 1, values: ['x'] },
    ];
    expect(paths(validateRatingInputs(bad))).toEqual([
      'ratingInputs.0.name',
      'ratingInputs.1.values',
      'ratingInputs.2.name',
      'ratingInputs.2',
      'ratingInputs.2.values',
      'ratingInputs.3.values',
      'ratingInputs.3.min',
    ]);
  });

  it('[AC-PRD-06] validates premiums and term', () => {
    expect(
      paths(
        validatePricing({
          basePremiumMinor: -1,
          minPremiumMinor: 0.5,
          termMonths: 0,
          ratingInputs: [],
          pricingRules: [],
        }),
      ),
    ).toEqual(['basePremiumMinor', 'minPremiumMinor', 'termMonths']);
  });

  it('[AC-PRD-06] coverage codes are unique and deductible <= limit', () => {
    expect(paths(validateCoverages([cov(), cov({ deductibleMinor: 5000 })]))).toEqual([
      'coverages.1.code',
      'coverages.1.deductibleMinor',
    ]);
  });

  it('[AC-PRD-03] publish requires >= 1 coverage, >= 1 required coverage and a positive base premium', () => {
    const base = {
      basePremiumMinor: 100,
      minPremiumMinor: 0,
      termMonths: 12,
      ratingInputs: [],
      pricingRules: [],
    };
    expect(publishReadinessErrors({ ...base, coverages: [cov()] })).toEqual([]);
    expect(paths(publishReadinessErrors({ ...base, coverages: [] }))).toEqual(['coverages']);
    expect(paths(publishReadinessErrors({ ...base, coverages: [cov({ required: false })] }))).toEqual([
      'coverages',
    ]);
    expect(paths(publishReadinessErrors({ ...base, basePremiumMinor: 0, coverages: [cov()] }))).toEqual([
      'basePremiumMinor',
    ]);
  });
});
