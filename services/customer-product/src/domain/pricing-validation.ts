/**
 * Pure validation of product pricing definitions (AC-PRD-06) and publish readiness (AC-PRD-03).
 * No I/O. Returns field errors (empty array = valid) so handlers can answer 400 VALIDATION_FAILED
 * with every problem at once.
 */
import type { CoverageOption, PricingDefinition, PricingRule, Product, RatingInput } from './types.js';

export interface FieldError {
  path: string;
  message: string;
}

export const RATING_INPUT_NAME_RE = /^[a-z][A-Za-z0-9]{0,49}$/;
export const PRODUCT_CODE_RE = /^[A-Z0-9-]{3,32}$/;
export const COVERAGE_CODE_RE = /^[A-Z0-9_-]{2,32}$/;

const isNonNegInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

export function validateRatingInputs(inputs: RatingInput[]): FieldError[] {
  const errors: FieldError[] = [];
  const seen = new Set<string>();
  inputs.forEach((input, i) => {
    const path = `ratingInputs.${i}`;
    if (!RATING_INPUT_NAME_RE.test(input.name))
      errors.push({ path: `${path}.name`, message: 'must be camelCase (^[a-z][A-Za-z0-9]*$)' });
    if (seen.has(input.name))
      errors.push({ path: `${path}.name`, message: `duplicate rating input "${input.name}"` });
    seen.add(input.name);
    if (input.type === 'integer') {
      if (input.values !== undefined)
        errors.push({ path: `${path}.values`, message: 'values are only allowed for enum inputs' });
      if (input.min !== undefined && input.max !== undefined && input.min > input.max) {
        errors.push({ path: `${path}.min`, message: 'min must be <= max' });
      }
    } else {
      if (input.min !== undefined || input.max !== undefined) {
        errors.push({ path: path, message: 'min/max are only allowed for integer inputs' });
      }
      if (!input.values || input.values.length === 0) {
        errors.push({ path: `${path}.values`, message: 'enum inputs must declare at least one value' });
      } else if (new Set(input.values).size !== input.values.length) {
        errors.push({ path: `${path}.values`, message: 'enum values must be unique' });
      }
    }
  });
  return errors;
}

/**
 * Rules must reference declared inputs of the right type:
 *  - band rules: declared integer input; bands with min <= max, inside the input's declared range,
 *    and not overlapping any other band for the same input (across all band rules);
 *  - lookup rules: declared enum input; only declared values; factors >= 0.
 */
export function validatePricingRules(inputs: RatingInput[], rules: PricingRule[]): FieldError[] {
  const errors: FieldError[] = [];
  const byName = new Map(inputs.map((i) => [i.name, i]));
  const bandsByInput = new Map<string, { min: number; max: number; path: string }[]>();

  rules.forEach((rule, r) => {
    const path = `pricingRules.${r}`;
    const input = byName.get(rule.input);
    if (!input) {
      errors.push({ path: `${path}.input`, message: `unknown rating input "${rule.input}"` });
    }
    if (rule.type === 'band') {
      if (input && input.type !== 'integer') {
        errors.push({
          path: `${path}.input`,
          message: `band rules require an integer input; "${rule.input}" is ${input.type}`,
        });
      }
      if (rule.bands.length === 0)
        errors.push({ path: `${path}.bands`, message: 'at least one band is required' });
      rule.bands.forEach((band, b) => {
        const bpath = `${path}.bands.${b}`;
        if (!Number.isInteger(band.min) || !Number.isInteger(band.max)) {
          errors.push({ path: bpath, message: 'band bounds must be integers' });
          return;
        }
        if (!isNonNegInt(band.factorBp))
          errors.push({ path: `${bpath}.factorBp`, message: 'factorBp must be an integer >= 0' });
        if (band.min > band.max) {
          errors.push({ path: `${bpath}.min`, message: 'min must be <= max' });
          return;
        }
        if (input?.type === 'integer') {
          if (input.min !== undefined && band.min < input.min) {
            errors.push({
              path: `${bpath}.min`,
              message: `must be >= ${input.min} (declared minimum of ${input.name})`,
            });
          }
          if (input.max !== undefined && band.max > input.max) {
            errors.push({
              path: `${bpath}.max`,
              message: `must be <= ${input.max} (declared maximum of ${input.name})`,
            });
          }
        }
        const list = bandsByInput.get(rule.input) ?? [];
        for (const other of list) {
          if (band.min <= other.max && other.min <= band.max) {
            errors.push({
              path: bpath,
              message: `band ${band.min}-${band.max} overlaps ${other.min}-${other.max} (${other.path})`,
            });
          }
        }
        list.push({ min: band.min, max: band.max, path: bpath });
        bandsByInput.set(rule.input, list);
      });
    } else {
      if (input && input.type !== 'enum') {
        errors.push({
          path: `${path}.input`,
          message: `lookup rules require an enum input; "${rule.input}" is ${input.type}`,
        });
      }
      const declared = new Set(input?.type === 'enum' ? (input.values ?? []) : []);
      const entries = Object.entries(rule.values);
      if (entries.length === 0)
        errors.push({ path: `${path}.values`, message: 'at least one value factor is required' });
      for (const [value, factor] of entries) {
        if (input?.type === 'enum' && !declared.has(value)) {
          errors.push({
            path: `${path}.values.${value}`,
            message: `"${value}" is not a declared value of ${rule.input}`,
          });
        }
        if (!isNonNegInt(factor))
          errors.push({ path: `${path}.values.${value}`, message: 'factor must be an integer >= 0' });
      }
      if (rule.defaultFactorBp !== undefined && !isNonNegInt(rule.defaultFactorBp)) {
        errors.push({ path: `${path}.defaultFactorBp`, message: 'defaultFactorBp must be an integer >= 0' });
      }
    }
  });
  return errors;
}

export function validatePricing(def: PricingDefinition): FieldError[] {
  const errors: FieldError[] = [];
  if (!isNonNegInt(def.basePremiumMinor))
    errors.push({ path: 'basePremiumMinor', message: 'must be an integer >= 0' });
  if (!isNonNegInt(def.minPremiumMinor))
    errors.push({ path: 'minPremiumMinor', message: 'must be an integer >= 0' });
  if (!Number.isInteger(def.termMonths) || def.termMonths < 1 || def.termMonths > 60) {
    errors.push({ path: 'termMonths', message: 'must be an integer between 1 and 60' });
  }
  return [
    ...errors,
    ...validateRatingInputs(def.ratingInputs),
    ...validatePricingRules(def.ratingInputs, def.pricingRules),
  ];
}

export function validateCoverages(coverages: CoverageOption[]): FieldError[] {
  const errors: FieldError[] = [];
  const seen = new Set<string>();
  coverages.forEach((c, i) => {
    const path = `coverages.${i}`;
    if (!COVERAGE_CODE_RE.test(c.code))
      errors.push({ path: `${path}.code`, message: 'must match ^[A-Z0-9_-]{2,32}$' });
    if (seen.has(c.code))
      errors.push({ path: `${path}.code`, message: `duplicate coverage code "${c.code}"` });
    seen.add(c.code);
    for (const f of ['limitMinor', 'deductibleMinor', 'premiumMinor'] as const) {
      if (!isNonNegInt(c[f])) errors.push({ path: `${path}.${f}`, message: 'must be an integer >= 0' });
    }
    if (isNonNegInt(c.limitMinor) && isNonNegInt(c.deductibleMinor) && c.deductibleMinor > c.limitMinor) {
      errors.push({ path: `${path}.deductibleMinor`, message: 'must be <= limitMinor' });
    }
  });
  return errors;
}

/**
 * Requirements for a product to be (or stay) `active`: valid pricing with a positive base premium,
 * at least one coverage and at least one required coverage.
 */
export function publishReadinessErrors(
  p: Pick<Product, keyof PricingDefinition | 'coverages'>,
): FieldError[] {
  const errors = [...validatePricing(p), ...validateCoverages(p.coverages)];
  if (!(p.basePremiumMinor > 0)) errors.push({ path: 'basePremiumMinor', message: 'must be > 0 to publish' });
  if (p.coverages.length === 0)
    errors.push({ path: 'coverages', message: 'at least one coverage is required to publish' });
  else if (!p.coverages.some((c) => c.required)) {
    errors.push({ path: 'coverages', message: 'at least one required coverage is needed to publish' });
  }
  return errors;
}
