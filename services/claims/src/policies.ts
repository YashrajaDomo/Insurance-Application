// Policy read model (policy_projection, filled from PolicyActivated/Cancelled/Expired).
import type { Queryable } from '@insurance/service-kit';
import { productLineOf, type ProductLine } from './domain/required-documents.js';

export interface PolicyCoverageView {
  code: string;
  name?: string | undefined;
  limitMinor: number;
  deductibleMinor?: number | undefined;
}

export interface PolicyView {
  policyNumber: string;
  clientId: string;
  status: string;
  effectiveDate: string | null;
  expiryDate: string | null;
  currency: string;
  coverages: PolicyCoverageView[];
  productName: string | null;
  productLine: ProductLine | null;
}

interface PolicyRow {
  policy_number: string;
  client_id: string;
  status: string;
  effective_date: string | null;
  expiry_date: string | null;
  currency: string | null;
  coverages: PolicyCoverageView[] | string;
  product_name: string | null;
  product_line: string | null;
}

export async function findPolicy(db: Queryable, policyId: string): Promise<PolicyView | undefined> {
  const rows = await db.query<PolicyRow>(
    `SELECT policy_number, client_id, status, effective_date::text AS effective_date, expiry_date::text AS expiry_date,
            currency, coverages, product_name, product_line
     FROM policy_projection WHERE policy_id = $1`,
    [policyId],
  );
  const r = rows[0];
  if (!r) return undefined;
  const coverages = (
    typeof r.coverages === 'string' ? JSON.parse(r.coverages) : r.coverages
  ) as PolicyCoverageView[];
  return {
    policyNumber: r.policy_number,
    clientId: r.client_id,
    status: r.status,
    effectiveDate: r.effective_date,
    expiryDate: r.expiry_date,
    currency: r.currency ?? 'USD',
    coverages: coverages.map((c) => ({
      code: c.code,
      ...(c.name ? { name: c.name } : {}),
      limitMinor: Number(c.limitMinor),
      ...(c.deductibleMinor === undefined ? {} : { deductibleMinor: Number(c.deductibleMinor) }),
    })),
    productName: r.product_name,
    productLine: productLineOf(r.product_line, r.product_name),
  };
}
