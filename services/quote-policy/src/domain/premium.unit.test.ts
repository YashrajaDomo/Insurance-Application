// Unit tests for the premium engine: golden AUTO-STD values, rounding, minimum premium,
// coverage sums and input validation.
import { describe, expect, it } from 'vitest';
import {
  applyFactor,
  calculatePremium,
  canonicalJson,
  snapshotHash,
  validateInputs,
  type ProductSnapshot,
} from './premium.js';
import { autoStd } from '../../test/fixtures.js';

const tiny = (over: Partial<ProductSnapshot>): ProductSnapshot =>
  autoStd({ ratingInputs: [], pricingRules: [], coverages: [], minPremiumMinor: 0, ...over });

describe('premium engine', () => {
  it('[AC-QTE-03] golden: AUTO-STD driverAge 30 / high / urban + COLL = 112625', () => {
    const r = calculatePremium(autoStd(), { driverAge: 30, vehicleValueBand: 'high', region: 'urban' }, [
      'COLL',
    ]);
    expect(r.breakdown).toEqual([
      { type: 'base', label: 'Base premium', amountMinor: 50000 },
      {
        type: 'factor',
        label: 'Band factor: driverAge',
        input: 'driverAge',
        value: 30,
        factorBp: 10000,
        amountMinor: 50000,
      },
      {
        type: 'factor',
        label: 'Lookup factor: vehicleValueBand',
        input: 'vehicleValueBand',
        value: 'high',
        factorBp: 13500,
        amountMinor: 67500,
      },
      {
        type: 'factor',
        label: 'Lookup factor: region',
        input: 'region',
        value: 'urban',
        factorBp: 11500,
        amountMinor: 77625,
      },
      { type: 'coverage', label: 'Third-party liability', coverageCode: 'LIAB', amountMinor: 20000 },
      { type: 'coverage', label: 'Collision', coverageCode: 'COLL', amountMinor: 15000 },
    ]);
    expect(r.basePremiumMinor).toBe(77625);
    expect(r.coveragePremiumMinor).toBe(35000);
    expect(r.totalPremiumMinor).toBe(112625);
    expect(r.coverageCodes).toEqual(['LIAB', 'COLL']);
    expect(r.engineVersion).toBe('1');
    expect(r.pricingVersion).toBe(1);
  });

  it('[AC-QTE-03] golden: AUTO-STD young driver, all coverages = 170700', () => {
    const r = calculatePremium(autoStd(), { driverAge: 19, vehicleValueBand: 'high', region: 'urban' }, [
      'ROAD',
      'COMP',
      'COLL',
    ]);
    expect(r.basePremiumMinor).toBe(124200);
    expect(r.totalPremiumMinor).toBe(170700);
    // coverage order follows the product, not the request
    expect(r.coverageCodes).toEqual(['LIAB', 'COLL', 'COMP', 'ROAD']);
  });

  it('[AC-QTE-03] is deterministic: same inputs + snapshot => identical result', () => {
    const a = calculatePremium(autoStd(), { driverAge: 70, vehicleValueBand: 'low', region: 'rural' }, []);
    const b = calculatePremium(autoStd(), { region: 'rural', vehicleValueBand: 'low', driverAge: 70 }, []);
    expect(a).toEqual(b);
  });

  it('[AC-QTE-03] required coverages are always included', () => {
    const r = calculatePremium(
      autoStd(),
      { driverAge: 30, vehicleValueBand: 'medium', region: 'suburban' },
      [],
    );
    expect(r.coverageCodes).toEqual(['LIAB']);
    expect(r.totalPremiumMinor).toBe(50000 + 20000);
  });

  it('[AC-QTE-03] applyFactor rounds half up', () => {
    expect(applyFactor(1, 5000)).toBe(1); // 0.5 -> 1
    expect(applyFactor(3, 5000)).toBe(2); // 1.5 -> 2
    expect(applyFactor(5, 15000)).toBe(8); // 7.5 -> 8
    expect(applyFactor(1, 4999)).toBe(0); // 0.4999 -> 0
    expect(applyFactor(33333, 15001)).toBe(50003); // 50002.83 -> 50003
    expect(applyFactor(10, 10000)).toBe(10);
    expect(applyFactor(0, 12345)).toBe(0);
    expect(applyFactor(9_007_199_254_740, 99_999)).toBe(90_071_091_827_475); // no float drift on large values
  });

  it('[AC-QTE-03] rounds after every factor step (not only at the end)', () => {
    const p = tiny({
      basePremiumMinor: 1,
      ratingInputs: [{ name: 'a', label: 'A', type: 'integer', required: true }],
      pricingRules: [
        { type: 'band', input: 'a', bands: [{ min: 0, max: 10, factorBp: 15000 }] },
        { type: 'band', input: 'a', bands: [{ min: 0, max: 10, factorBp: 15000 }] },
      ],
    });
    // step-wise: 1*1.5=1.5->2, 2*1.5=3 ; end-only would give round(2.25)=2
    expect(calculatePremium(p, { a: 1 }, []).totalPremiumMinor).toBe(3);
  });

  it('[AC-QTE-03] applies the minimum premium after the factors', () => {
    const r = calculatePremium(
      autoStd({ basePremiumMinor: 30000 }),
      { driverAge: 30, vehicleValueBand: 'low', region: 'rural' },
      [],
    );
    // 30000 * 0.9 = 27000 * 0.9 = 24300 -> min 30000
    expect(r.breakdown.find((l) => l.type === 'minimum')).toEqual({
      type: 'minimum',
      label: 'Minimum premium applied',
      amountMinor: 30000,
    });
    expect(r.totalPremiumMinor).toBe(30000 + 20000);
  });

  it('[AC-QTE-03] lookup falls back to defaultFactorBp; optional missing inputs use x1.0 / default', () => {
    const p = tiny({
      basePremiumMinor: 10000,
      ratingInputs: [
        { name: 'zone', label: 'Zone', type: 'enum', required: false, values: ['a', 'b'] },
        { name: 'age', label: 'Age', type: 'integer', required: false },
      ],
      pricingRules: [
        { type: 'lookup', input: 'zone', values: { a: 20000 }, defaultFactorBp: 5000 },
        { type: 'band', input: 'age', bands: [{ min: 0, max: 5, factorBp: 30000 }] },
      ],
    });
    expect(calculatePremium(p, { zone: 'b' }, []).totalPremiumMinor).toBe(5000);
    expect(calculatePremium(p, {}, []).totalPremiumMinor).toBe(5000);
    expect(calculatePremium(p, { zone: 'a', age: 3 }, []).totalPremiumMinor).toBe(60000);
  });

  it('[AC-QTE-01] rejects missing, unknown, out-of-range and wrongly typed inputs', () => {
    const errs = validateInputs(autoStd(), {
      driverAge: 17,
      vehicleValueBand: 'huge',
      colour: 'red',
    } as never);
    expect(errs).toEqual(
      expect.arrayContaining([
        { path: 'inputs.colour', message: 'unknown rating input' },
        { path: 'inputs.driverAge', message: 'must be >= 18' },
        { path: 'inputs.vehicleValueBand', message: 'must be one of: low, medium, high' },
        { path: 'inputs.region', message: 'is required' },
      ]),
    );
    expect(validateInputs(autoStd(), { driverAge: 100, vehicleValueBand: 'low', region: 'urban' })).toEqual([
      { path: 'inputs.driverAge', message: 'must be <= 99' },
    ]);
    expect(
      validateInputs(autoStd(), { driverAge: 30.5, vehicleValueBand: 'low', region: 'urban' })[0]?.message,
    ).toBe('must be an integer');
    expect(
      validateInputs(autoStd(), { driverAge: '30', vehicleValueBand: 'low', region: 'urban' })[0]?.message,
    ).toBe('must be an integer');
    expect(
      validateInputs(autoStd(), { driverAge: 30, vehicleValueBand: 1, region: 'urban' })[0]?.message,
    ).toBe('must be a string');
  });

  it('[AC-QTE-01] calculatePremium throws VALIDATION_FAILED for bad inputs and coverage codes', () => {
    expect(() =>
      calculatePremium(autoStd(), { driverAge: 30, vehicleValueBand: 'low', region: 'urban' }, ['NOPE']),
    ).toThrow(
      expect.objectContaining({
        code: 'VALIDATION_FAILED',
        errors: [{ path: 'coverageCodes.0', message: 'unknown coverage code NOPE' }],
      }),
    );
    expect(() =>
      calculatePremium(autoStd(), { driverAge: 30, vehicleValueBand: 'low', region: 'urban' }, [
        'COLL',
        'COLL',
      ]),
    ).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
    expect(() => calculatePremium(autoStd(), {}, [])).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    );
  });

  it('[AC-QTE-01] band with no matching range or lookup without value/default is a validation error', () => {
    const p = tiny({
      ratingInputs: [
        { name: 'n', label: 'N', type: 'integer', required: true },
        { name: 'e', label: 'E', type: 'enum', required: true, values: ['x', 'y'] },
      ],
      pricingRules: [
        { type: 'band', input: 'n', bands: [{ min: 0, max: 5, factorBp: 10000 }] },
        { type: 'lookup', input: 'e', values: { x: 10000 } },
      ],
    });
    expect(() => calculatePremium(p, { n: 9, e: 'x' }, [])).toThrow(
      expect.objectContaining({
        errors: [{ path: 'inputs.n', message: 'no pricing band matches this value' }],
      }),
    );
    expect(() => calculatePremium(p, { n: 1, e: 'y' }, [])).toThrow(
      expect.objectContaining({
        errors: [{ path: 'inputs.e', message: 'no pricing factor for this value' }],
      }),
    );
  });

  it('[AC-QTE-03] snapshot hash is sha256 of canonical JSON (key order independent)', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 'x' }], u: undefined })).toBe(
      '{"a":[{"c":"x","d":2}],"b":1}',
    );
    const s = autoStd();
    const { coverages, ...rest } = s;
    const reordered = JSON.parse(JSON.stringify({ coverages, ...rest })) as ProductSnapshot;
    expect(snapshotHash(reordered)).toBe(snapshotHash(s));
    expect(snapshotHash(s)).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshotHash(autoStd({ pricingVersion: 2 }))).not.toBe(snapshotHash(s));
  });
});
