// Converts database rows into the JSON shapes returned by the API.

export interface InvoiceRow {
  id: string;
  invoice_number: string;
  client_id: string;
  policy_id: string;
  policy_number: string | null;
  amount_minor: number | string;
  currency: string;
  due_date: string;
  status: string;
  paid_at: Date | string | null;
  voided_at: Date | string | null;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface PaymentRow {
  id: string;
  kind: 'premium' | 'claim_payout';
  client_id: string;
  invoice_id: string | null;
  policy_id: string | null;
  claim_id: string | null;
  amount_minor: number | string;
  refunded_minor: number | string;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed' | 'refunded' | 'partially_refunded';
  provider_ref: string | null;
  failure_code: string | null;
  idempotency_key: string;
  created_by: string;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface RefundRow {
  id: string;
  payment_id: string;
  client_id: string;
  policy_id: string | null;
  amount_minor: number | string;
  currency: string;
  reason: string;
  status: string;
  compensation: boolean;
  provider_ref: string | null;
  failure_code: string | null;
  created_by: string;
  created_at: Date | string;
}

const iso = (v: Date | string) => new Date(v).toISOString();
const isoOrNull = (v: Date | string | null) => (v == null ? null : iso(v));

// due_date is always selected as text (see INVOICE_COLUMNS) to avoid timezone shifts.
export const INVOICE_COLUMNS = `id, invoice_number, client_id, policy_id, policy_number, amount_minor, currency,
  to_char(due_date, 'YYYY-MM-DD') AS due_date, status, paid_at, voided_at, version, created_at, updated_at`;

export function invoiceJson(r: InvoiceRow) {
  return {
    id: r.id,
    invoiceNumber: r.invoice_number,
    clientId: r.client_id,
    policyId: r.policy_id,
    policyNumber: r.policy_number,
    amountMinor: Number(r.amount_minor),
    currency: r.currency,
    dueDate: r.due_date,
    status: r.status,
    paidAt: isoOrNull(r.paid_at),
    voidedAt: isoOrNull(r.voided_at),
    version: r.version,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export function paymentJson(r: PaymentRow) {
  return {
    id: r.id,
    kind: r.kind,
    clientId: r.client_id,
    invoiceId: r.invoice_id,
    policyId: r.policy_id,
    claimId: r.claim_id,
    amountMinor: Number(r.amount_minor),
    refundedAmountMinor: Number(r.refunded_minor),
    currency: r.currency,
    status: r.status,
    providerRef: r.provider_ref,
    failureCode: r.failure_code,
    idempotencyKey: r.idempotency_key,
    createdBy: r.created_by,
    version: r.version,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export function refundJson(r: RefundRow) {
  return {
    id: r.id,
    paymentId: r.payment_id,
    clientId: r.client_id,
    policyId: r.policy_id,
    amountMinor: Number(r.amount_minor),
    currency: r.currency,
    reason: r.reason,
    status: r.status,
    compensation: r.compensation,
    providerRef: r.provider_ref,
    failureCode: r.failure_code,
    createdBy: r.created_by,
    createdAt: iso(r.created_at),
  };
}
