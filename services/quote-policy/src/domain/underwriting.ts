/**
 * Underwriting rules (docs/domain-model.md §3): evaluated on submit, results stored as
 * `underwritingFlags[]`. Rules only flag; they never approve or reject. Pure.
 */
import { z } from 'zod';
import type { RatingInputs } from './premium.js';

export const RULE_TYPES = ['max_total_premium', 'max_coverage_limit', 'input_range'] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const ruleParamsSchemas = {
  max_total_premium: z.object({ maxMinor: z.number().int().min(0) }).strict(),
  max_coverage_limit: z.object({ maxLimitMinor: z.number().int().min(0) }).strict(),
  input_range: z
    .object({
      input: z.string().regex(/^[a-z][A-Za-z0-9]{0,49}$/),
      min: z.number().int().optional(),
      max: z.number().int().optional(),
    })
    .strict()
    .refine((p) => p.min !== undefined || p.max !== undefined, { message: 'min or max is required' })
    .refine((p) => p.min === undefined || p.max === undefined || p.min <= p.max, {
      message: 'min must be <= max',
    }),
} as const;

export type RuleParams = {
  max_total_premium: z.infer<(typeof ruleParamsSchemas)['max_total_premium']>;
  max_coverage_limit: z.infer<(typeof ruleParamsSchemas)['max_coverage_limit']>;
  input_range: z.infer<(typeof ruleParamsSchemas)['input_range']>;
};

export interface UnderwritingRuleDef {
  code: string;
  type: RuleType;
  params: Record<string, unknown>;
  enabled: boolean;
}

export interface UnderwritingSubject {
  totalPremiumMinor: number;
  coverages: { code: string; limitMinor: number }[];
  inputs: RatingInputs;
}

/** Flag strings are capped at 100 chars (PolicySubmitted contract). */
const cap = (s: string) => (s.length > 100 ? `${s.slice(0, 97)}...` : s);

export function evaluateRules(rules: UnderwritingRuleDef[], s: UnderwritingSubject): string[] {
  const flags: string[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    switch (rule.type) {
      case 'max_total_premium': {
        const p = ruleParamsSchemas.max_total_premium.parse(rule.params);
        if (s.totalPremiumMinor > p.maxMinor)
          flags.push(cap(`${rule.code}: ${s.totalPremiumMinor} > ${p.maxMinor}`));
        break;
      }
      case 'max_coverage_limit': {
        const p = ruleParamsSchemas.max_coverage_limit.parse(rule.params);
        for (const c of s.coverages) {
          if (c.limitMinor > p.maxLimitMinor)
            flags.push(cap(`${rule.code}: ${c.code} ${c.limitMinor} > ${p.maxLimitMinor}`));
        }
        break;
      }
      case 'input_range': {
        const p = ruleParamsSchemas.input_range.parse(rule.params);
        const v = s.inputs[p.input];
        if (typeof v !== 'number') break;
        if (p.min !== undefined && v < p.min) flags.push(cap(`${rule.code}: ${p.input} ${v} < ${p.min}`));
        else if (p.max !== undefined && v > p.max)
          flags.push(cap(`${rule.code}: ${p.input} ${v} > ${p.max}`));
        break;
      }
    }
  }
  return flags;
}
