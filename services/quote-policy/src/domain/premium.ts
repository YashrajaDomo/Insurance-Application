/**
 * Premium engine (docs/domain-model.md#premium-engine, engineVersion "1").
 *
 *   base      = product.basePremiumMinor
 *   for each pricing rule in product order:
 *       base = roundHalfUp(base * factorBp / 10000)      # integer after every step
 *   base      = max(base, product.minPremiumMinor)
 *   coverages = Σ premiumMinor of selected coverages (required ones always included)
 *   total     = base + coverages
 *
 * Pure and deterministic: integer arithmetic only (BigInt for the multiplication), no clock,
 * no randomness, no I/O. The same snapshot + inputs + coverage codes always produce the same
 * breakdown and total, which is what `GET /v1/quotes/{id}/calculation` re-verifies.
 */
import { createHash } from 'node:crypto';
import { AppError, type FieldError } from '@insurance/service-kit';

export const ENGINE_VERSION = '1';
export const BP_ONE = 10_000;

export interface RatingInputDef {
  name: string;
  label: string;
  type: 'integer' | 'enum';
  required: boolean;
  min?: number;
  max?: number;
  values?: string[];
}

export interface BandRule {
  type: 'band';
  input: string;
  bands: { min: number; max: number; factorBp: number }[];
}

export interface LookupRule {
  type: 'lookup';
  input: string;
  values: Record<string, number>;
  defaultFactorBp?: number;
}

export type PricingRule = BandRule | LookupRule;

export interface CoverageOption {
  code: string;
  name: string;
  description: string;
  limitMinor: number;
  deductibleMinor: number;
  premiumMinor: number;
  required: boolean;
}

/** Full product snapshot as carried by `ProductUpdated` v1. */
export interface ProductSnapshot {
  productId: string;
  code: string;
  name: string;
  description: string;
  line: string;
  status: 'draft' | 'active' | 'retired';
  currency: string;
  basePremiumMinor: number;
  minPremiumMinor: number;
  termMonths: number;
  pricingVersion: number;
  ratingInputs: RatingInputDef[];
  pricingRules: PricingRule[];
  coverages: CoverageOption[];
}

export type InputValue = number | string;
export type RatingInputs = Record<string, InputValue>;

export interface BreakdownLine {
  type: 'base' | 'factor' | 'minimum' | 'coverage';
  label: string;
  /** factor lines: the rating input the rule reads. */
  input?: string;
  /** factor lines: the value used (null when an optional input was not provided). */
  value?: InputValue | null;
  /** factor lines: factor applied in basis points (10000 = x1.0). */
  factorBp?: number;
  /** coverage lines. */
  coverageCode?: string;
  /** base/factor/minimum: running base premium after this step; coverage: the coverage premium. */
  amountMinor: number;
}

export interface SelectedCoverage {
  code: string;
  name: string;
  limitMinor: number;
  deductibleMinor: number;
  premiumMinor: number;
}

export interface PremiumResult {
  engineVersion: string;
  pricingVersion: number;
  productSnapshotHash: string;
  currency: string;
  inputs: RatingInputs;
  /** Final coverage selection in product order (required ones always included). */
  coverageCodes: string[];
  coverages: SelectedCoverage[];
  breakdown: BreakdownLine[];
  basePremiumMinor: number;
  coveragePremiumMinor: number;
  totalPremiumMinor: number;
}

/** Round-half-up of `value * factorBp / 10000` for non-negative integers, exact (no floats). */
export function applyFactor(value: number, factorBp: number): number {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError('value must be a non-negative safe integer');
  if (!Number.isSafeInteger(factorBp) || factorBp < 0)
    throw new RangeError('factorBp must be a non-negative safe integer');
  const n = BigInt(value) * BigInt(factorBp);
  return Number((n + 5_000n) / 10_000n);
}

/** Canonical JSON: object keys sorted recursively, `undefined` members omitted. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonicalJson(x))).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

export function snapshotHash(snapshot: ProductSnapshot): string {
  return createHash('sha256').update(canonicalJson(snapshot)).digest('hex');
}

/** Validates rating inputs against the product definition. Returns field errors (empty = valid). */
export function validateInputs(product: ProductSnapshot, inputs: RatingInputs): FieldError[] {
  const errors: FieldError[] = [];
  const defs = new Map(product.ratingInputs.map((d) => [d.name, d]));
  for (const key of Object.keys(inputs)) {
    if (!defs.has(key)) errors.push({ path: `inputs.${key}`, message: 'unknown rating input' });
  }
  for (const def of product.ratingInputs) {
    const v = inputs[def.name];
    const path = `inputs.${def.name}`;
    if (v === undefined) {
      if (def.required) errors.push({ path, message: 'is required' });
      continue;
    }
    if (def.type === 'integer') {
      if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
        errors.push({ path, message: 'must be an integer' });
        continue;
      }
      if (def.min !== undefined && v < def.min) errors.push({ path, message: `must be >= ${def.min}` });
      if (def.max !== undefined && v > def.max) errors.push({ path, message: `must be <= ${def.max}` });
    } else {
      if (typeof v !== 'string') {
        errors.push({ path, message: 'must be a string' });
        continue;
      }
      if (!(def.values ?? []).includes(v)) {
        errors.push({ path, message: `must be one of: ${(def.values ?? []).join(', ')}` });
      }
    }
  }
  return errors;
}

function ruleFactor(
  rule: PricingRule,
  value: InputValue | undefined,
): { factorBp: number } | { error: string } {
  if (rule.type === 'band') {
    if (value === undefined) return { factorBp: BP_ONE };
    if (typeof value !== 'number') return { error: 'must be an integer' };
    const band = rule.bands.find((b) => value >= b.min && value <= b.max);
    return band ? { factorBp: band.factorBp } : { error: 'no pricing band matches this value' };
  }
  if (value === undefined) return { factorBp: rule.defaultFactorBp ?? BP_ONE };
  const key = String(value);
  const f = Object.prototype.hasOwnProperty.call(rule.values, key) ? rule.values[key] : undefined;
  if (f !== undefined) return { factorBp: f };
  if (rule.defaultFactorBp !== undefined) return { factorBp: rule.defaultFactorBp };
  return { error: 'no pricing factor for this value' };
}

/**
 * Runs the engine. Throws `VALIDATION_FAILED` (400) with field errors when inputs or coverage
 * codes are invalid for the product.
 */
export function calculatePremium(
  product: ProductSnapshot,
  inputs: RatingInputs,
  coverageCodes: string[],
): PremiumResult {
  const errors = validateInputs(product, inputs);

  const known = new Set(product.coverages.map((c) => c.code));
  const seen = new Set<string>();
  coverageCodes.forEach((code, i) => {
    if (!known.has(code))
      errors.push({ path: `coverageCodes.${i}`, message: `unknown coverage code ${code}` });
    else if (seen.has(code))
      errors.push({ path: `coverageCodes.${i}`, message: `duplicate coverage code ${code}` });
    seen.add(code);
  });

  const breakdown: BreakdownLine[] = [];
  let base = product.basePremiumMinor;
  breakdown.push({ type: 'base', label: 'Base premium', amountMinor: base });

  if (errors.length === 0) {
    for (const rule of product.pricingRules) {
      const value = inputs[rule.input];
      const r = ruleFactor(rule, value);
      if ('error' in r) {
        errors.push({ path: `inputs.${rule.input}`, message: r.error });
        continue;
      }
      base = applyFactor(base, r.factorBp);
      breakdown.push({
        type: 'factor',
        label: `${rule.type === 'band' ? 'Band' : 'Lookup'} factor: ${rule.input}`,
        input: rule.input,
        value: value ?? null,
        factorBp: r.factorBp,
        amountMinor: base,
      });
    }
  }
  if (errors.length) throw new AppError('VALIDATION_FAILED', 'Invalid rating inputs or coverages', errors);

  if (base < product.minPremiumMinor) {
    base = product.minPremiumMinor;
    breakdown.push({ type: 'minimum', label: 'Minimum premium applied', amountMinor: base });
  }

  const selected = product.coverages.filter((c) => c.required || seen.has(c.code));
  let coverageSum = 0;
  for (const c of selected) {
    coverageSum += c.premiumMinor;
    breakdown.push({ type: 'coverage', label: c.name, coverageCode: c.code, amountMinor: c.premiumMinor });
  }

  return {
    engineVersion: ENGINE_VERSION,
    pricingVersion: product.pricingVersion,
    productSnapshotHash: snapshotHash(product),
    currency: product.currency,
    inputs: { ...inputs },
    coverageCodes: selected.map((c) => c.code),
    coverages: selected.map((c) => ({
      code: c.code,
      name: c.name,
      limitMinor: c.limitMinor,
      deductibleMinor: c.deductibleMinor,
      premiumMinor: c.premiumMinor,
    })),
    breakdown,
    basePremiumMinor: base,
    coveragePremiumMinor: coverageSum,
    totalPremiumMinor: base + coverageSum,
  };
}
