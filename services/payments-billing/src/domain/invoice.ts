// Invoice rules: allowed status changes, invoice number format and due date.
/** Invoice lifecycle (docs/domain-model.md §5): open → paid (payment succeeded) · open → void (policy cancelled). */
export const INVOICE_STATUSES = ['open', 'paid', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const INVOICE_DUE_DAYS = 14;

const TRANSITIONS: Record<InvoiceStatus, readonly InvoiceStatus[]> = {
  open: ['paid', 'void'],
  paid: [],
  void: [],
};

export function canTransitionInvoice(from: InvoiceStatus, to: InvoiceStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Human-readable invoice number `INV-YYYY-NNNNNN`. */
export function formatInvoiceNumber(year: number, seq: number): string {
  if (!Number.isInteger(seq) || seq < 1) throw new RangeError('sequence must be a positive integer');
  return `INV-${String(year).padStart(4, '0')}-${String(seq).padStart(6, '0')}`;
}

/** Due date (UTC calendar date, `YYYY-MM-DD`) = issue date + `days`. */
export function dueDateFrom(issuedAt: Date, days = INVOICE_DUE_DAYS): string {
  const d = new Date(
    Date.UTC(issuedAt.getUTCFullYear(), issuedAt.getUTCMonth(), issuedAt.getUTCDate() + days),
  );
  return d.toISOString().slice(0, 10);
}
