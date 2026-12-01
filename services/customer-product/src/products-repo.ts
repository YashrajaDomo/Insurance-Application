/** Product persistence + mapping. All functions take the caller's Queryable (use `tx` inside transactions). */
import { conflict, notFound, type Queryable } from '@insurance/service-kit';
import type { CoverageOption, PricingRule, Product, ProductSnapshot, RatingInput } from './domain/types.js';

export const PRODUCT_COLUMNS = `id, code, name, description, line, status, currency,
  base_premium_minor AS "basePremiumMinor", min_premium_minor AS "minPremiumMinor", term_months AS "termMonths",
  rating_inputs AS "ratingInputs", pricing_rules AS "pricingRules", coverages,
  pricing_version AS "pricingVersion", version, created_at AS "createdAt", updated_at AS "updatedAt",
  published_at AS "publishedAt", retired_at AS "retiredAt"`;

type Ts = Date | string | null;
type ProductRow = Omit<Product, 'createdAt' | 'updatedAt' | 'publishedAt' | 'retiredAt'> & {
  createdAt: Ts;
  updatedAt: Ts;
  publishedAt: Ts;
  retiredAt: Ts;
};

const iso = (v: Ts): string | null => (v == null ? null : new Date(v).toISOString());
const json = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

/** Drops absent optional keys so responses/events never carry `null` where the schema expects omission. */
export function normalizeRatingInput(i: RatingInput): RatingInput {
  return {
    name: i.name,
    label: i.label,
    type: i.type,
    required: i.required,
    ...(i.min != null ? { min: i.min } : {}),
    ...(i.max != null ? { max: i.max } : {}),
    ...(i.values != null ? { values: [...i.values] } : {}),
  };
}

export function normalizeRule(r: PricingRule): PricingRule {
  if (r.type === 'band')
    return {
      type: 'band',
      input: r.input,
      bands: r.bands.map((b) => ({ min: b.min, max: b.max, factorBp: b.factorBp })),
    };
  return {
    type: 'lookup',
    input: r.input,
    values: { ...r.values },
    ...(r.defaultFactorBp != null ? { defaultFactorBp: r.defaultFactorBp } : {}),
  };
}

export function normalizeCoverage(c: CoverageOption): CoverageOption {
  return {
    code: c.code,
    name: c.name,
    description: c.description ?? '',
    limitMinor: c.limitMinor,
    deductibleMinor: c.deductibleMinor,
    premiumMinor: c.premiumMinor,
    required: c.required,
  };
}

export function toProduct(r: ProductRow): Product {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    description: r.description,
    line: r.line,
    status: r.status,
    currency: r.currency,
    basePremiumMinor: Number(r.basePremiumMinor),
    minPremiumMinor: Number(r.minPremiumMinor),
    termMonths: Number(r.termMonths),
    ratingInputs: json<RatingInput[]>(r.ratingInputs).map(normalizeRatingInput),
    pricingRules: json<PricingRule[]>(r.pricingRules).map(normalizeRule),
    coverages: json<CoverageOption[]>(r.coverages).map(normalizeCoverage),
    pricingVersion: Number(r.pricingVersion),
    version: Number(r.version),
    createdAt: iso(r.createdAt)!,
    updatedAt: iso(r.updatedAt)!,
    publishedAt: iso(r.publishedAt),
    retiredAt: iso(r.retiredAt),
  };
}

export function toSnapshot(p: Product): ProductSnapshot {
  return {
    productId: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    line: p.line,
    status: p.status,
    currency: p.currency,
    basePremiumMinor: p.basePremiumMinor,
    minPremiumMinor: p.minPremiumMinor,
    termMonths: p.termMonths,
    pricingVersion: p.pricingVersion,
    ratingInputs: p.ratingInputs.map(normalizeRatingInput),
    pricingRules: p.pricingRules.map(normalizeRule),
    coverages: p.coverages.map(normalizeCoverage),
  };
}

export async function findProduct(
  db: Queryable,
  id: string,
  forUpdate = false,
): Promise<Product | undefined> {
  const rows = await db.query<ProductRow>(
    `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0] ? toProduct(rows[0]) : undefined;
}

export async function getProductForUpdate(db: Queryable, id: string): Promise<Product> {
  const p = await findProduct(db, id, true);
  if (!p) throw notFound('Product');
  return p;
}

export type NewProduct = Omit<
  Product,
  'createdAt' | 'updatedAt' | 'publishedAt' | 'retiredAt' | 'version' | 'pricingVersion'
> & {
  publishedAt?: string | null;
};

/** Inserts a product; returns undefined when the id already exists (seed idempotency). Code clash => 409. */
export async function insertProduct(
  db: Queryable,
  p: NewProduct,
  onIdConflictIgnore = false,
): Promise<Product | undefined> {
  const existingCode = await db.query<{ id: string }>('SELECT id FROM products WHERE code = $1', [p.code]);
  if (existingCode[0] && !(onIdConflictIgnore && existingCode[0].id === p.id)) {
    throw conflict(`Product code ${p.code} already exists`);
  }
  const rows = await db
    .query<ProductRow>(
      `INSERT INTO products (id, code, name, description, line, status, currency, base_premium_minor, min_premium_minor,
       term_months, rating_inputs, pricing_rules, coverages, published_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
     ${onIdConflictIgnore ? 'ON CONFLICT (id) DO NOTHING' : ''}
     RETURNING ${PRODUCT_COLUMNS}`,
      [
        p.id,
        p.code,
        p.name,
        p.description,
        p.line,
        p.status,
        p.currency,
        p.basePremiumMinor,
        p.minPremiumMinor,
        p.termMonths,
        JSON.stringify(p.ratingInputs.map(normalizeRatingInput)),
        JSON.stringify(p.pricingRules.map(normalizeRule)),
        JSON.stringify(p.coverages.map(normalizeCoverage)),
        p.publishedAt ?? null,
      ],
    )
    .catch((err: unknown) => {
      // Concurrent insert with the same code lost the race on products_code_uq.
      if ((err as { code?: string }).code === '23505')
        throw conflict(`Product code ${p.code} already exists`);
      throw err;
    });
  return rows[0] ? toProduct(rows[0]) : undefined;
}

/**
 * Persists the full mutable state of `next`, bumping `version` (and `pricingVersion` when
 * `pricingChanged`). Timestamps for status changes are set by the caller via `statusTimestamps`.
 */
export async function saveProduct(
  db: Queryable,
  next: Product,
  opts: { pricingChanged: boolean; published?: boolean; retired?: boolean },
): Promise<Product> {
  const rows = await db.query<ProductRow>(
    `UPDATE products SET name = $2, description = $3, status = $4, base_premium_minor = $5, min_premium_minor = $6,
       term_months = $7, rating_inputs = $8, pricing_rules = $9, coverages = $10,
       pricing_version = pricing_version + $11, version = version + 1, updated_at = now(),
       published_at = CASE WHEN $12 THEN now() ELSE published_at END,
       retired_at = CASE WHEN $13 THEN now() ELSE retired_at END
     WHERE id = $1 RETURNING ${PRODUCT_COLUMNS}`,
    [
      next.id,
      next.name,
      next.description,
      next.status,
      next.basePremiumMinor,
      next.minPremiumMinor,
      next.termMonths,
      JSON.stringify(next.ratingInputs.map(normalizeRatingInput)),
      JSON.stringify(next.pricingRules.map(normalizeRule)),
      JSON.stringify(next.coverages.map(normalizeCoverage)),
      opts.pricingChanged ? 1 : 0,
      opts.published === true,
      opts.retired === true,
    ],
  );
  return toProduct(rows[0]!);
}
