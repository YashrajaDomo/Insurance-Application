/** Product model types (docs/domain-model.md §2). Shapes match contracts/events/ProductUpdated.v1.schema.json. */

export const PRODUCT_LINES = ['auto', 'home', 'travel', 'life', 'health'] as const;
export type ProductLine = (typeof PRODUCT_LINES)[number];

export const PRODUCT_STATUSES = ['draft', 'active', 'retired'] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

export interface RatingInput {
  name: string;
  label: string;
  type: 'integer' | 'enum';
  required: boolean;
  min?: number;
  max?: number;
  values?: string[];
}

export interface Band {
  min: number;
  max: number;
  factorBp: number;
}

export interface BandRule {
  type: 'band';
  input: string;
  bands: Band[];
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

export interface PricingDefinition {
  basePremiumMinor: number;
  minPremiumMinor: number;
  termMonths: number;
  ratingInputs: RatingInput[];
  pricingRules: PricingRule[];
}

export interface Product extends PricingDefinition {
  id: string;
  code: string;
  name: string;
  description: string;
  line: ProductLine;
  status: ProductStatus;
  currency: string;
  coverages: CoverageOption[];
  pricingVersion: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  retiredAt: string | null;
}

/** ProductUpdated v1 payload: full snapshot, no internal bookkeeping fields. */
export interface ProductSnapshot extends PricingDefinition {
  productId: string;
  code: string;
  name: string;
  description: string;
  line: ProductLine;
  status: ProductStatus;
  currency: string;
  pricingVersion: number;
  coverages: CoverageOption[];
}
