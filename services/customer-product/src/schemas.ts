/** Zod input schemas (HTTP boundary). Unknown fields are rejected everywhere (strictObject). */
import { z } from 'zod';
import { listQuerySchema } from '@insurance/service-kit';
import { PRODUCT_LINES, PRODUCT_STATUSES } from './domain/types.js';
import { COVERAGE_CODE_RE, PRODUCT_CODE_RE, RATING_INPUT_NAME_RE } from './domain/pricing-validation.js';

const MAX_MINOR = 2_000_000_000;
const minor = z.number().int().min(0).max(MAX_MINOR);
const factorBp = z.number().int().min(0).max(1_000_000);
const enumValue = z.string().regex(/^[A-Za-z0-9_-]{1,50}$/, 'must match ^[A-Za-z0-9_-]{1,50}$');

export const ratingInputSchema = z.strictObject({
  name: z.string().regex(RATING_INPUT_NAME_RE, 'must be camelCase'),
  label: z.string().trim().min(1).max(200),
  type: z.enum(['integer', 'enum']),
  required: z.boolean(),
  min: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  max: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  values: z.array(enumValue).min(1).max(100).optional(),
});

export const pricingRuleSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('band'),
    input: z.string().min(1).max(50),
    bands: z
      .array(z.strictObject({ min: z.number().int(), max: z.number().int(), factorBp }))
      .min(1)
      .max(100),
  }),
  z.strictObject({
    type: z.literal('lookup'),
    input: z.string().min(1).max(50),
    values: z.record(enumValue, factorBp),
    defaultFactorBp: factorBp.optional(),
  }),
]);

export const coverageSchema = z.strictObject({
  code: z.string().regex(COVERAGE_CODE_RE, 'must match ^[A-Z0-9_-]{2,32}$'),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).default(''),
  limitMinor: minor,
  deductibleMinor: minor,
  premiumMinor: minor,
  required: z.boolean(),
});

export const pricingSchema = z.strictObject({
  basePremiumMinor: minor,
  minPremiumMinor: minor,
  termMonths: z.number().int().min(1).max(60),
  ratingInputs: z.array(ratingInputSchema).max(50),
  pricingRules: z.array(pricingRuleSchema).max(50),
});

export const createProductSchema = z.strictObject({
  code: z.string().regex(PRODUCT_CODE_RE, 'must match ^[A-Z0-9-]{3,32}$'),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).default(''),
  line: z.enum(PRODUCT_LINES),
  currency: z.literal('USD').default('USD'),
  basePremiumMinor: minor.default(0),
  minPremiumMinor: minor.default(0),
  termMonths: z.number().int().min(1).max(60).default(12),
  ratingInputs: z.array(ratingInputSchema).max(50).default([]),
  pricingRules: z.array(pricingRuleSchema).max(50).default([]),
  coverages: z.array(coverageSchema).max(50).default([]),
});

export const patchProductSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
  })
  .refine((b) => b.name !== undefined || b.description !== undefined, {
    message: 'at least one field is required',
  });

export const coveragesBodySchema = z.strictObject({ coverages: z.array(coverageSchema).max(50) });

export const productIdParams = z.strictObject({ id: z.uuid() });

export const productListQuery = listQuerySchema
  .extend({
    status: z.enum(PRODUCT_STATUSES).optional(),
    line: z.enum(PRODUCT_LINES).optional(),
  })
  .strict();

const addressSchema = z.strictObject({
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(100),
  region: z.string().trim().min(1).max(100),
  postalCode: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .regex(/^[A-Za-z0-9 -]+$/, 'invalid postal code'),
  country: z.string().regex(/^[A-Z]{2}$/, 'must be an ISO 3166-1 alpha-2 code'),
});

const today = () => new Date().toISOString().slice(0, 10);

export const patchCustomerSchema = z
  .strictObject({
    fullName: z.string().trim().min(1).max(200).optional(),
    phone: z
      .string()
      .regex(/^\+?[0-9 ()-]{6,32}$/, 'invalid phone number')
      .nullable()
      .optional(),
    dateOfBirth: z.iso
      .date()
      .refine((d) => d >= '1900-01-01' && d < today(), 'must be a past date after 1900-01-01')
      .nullable()
      .optional(),
    nationalId: z
      .string()
      .regex(/^[A-Za-z0-9-]{4,32}$/, 'must be 4-32 letters, digits or dashes')
      .nullable()
      .optional(),
    address: addressSchema.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'at least one field is required' });

export type PatchCustomer = z.infer<typeof patchCustomerSchema>;

export const clientIdParams = z.strictObject({ clientId: z.uuid() });

export const customerListQuery = listQuerySchema
  .extend({
    q: z.string().trim().min(1).max(100).optional(),
    profileComplete: z.enum(['true', 'false']).optional(),
    assignedAgentId: z.uuid().optional(),
  })
  .strict();
