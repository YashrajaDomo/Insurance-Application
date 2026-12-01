// Payment provider interface shared by all adapters.
/**
 * Payment service provider (PSP) port. Every call carries an idempotency key that the
 * provider honours: the same key always yields the same result and never moves money twice.
 * Implementations: `MockPaymentProvider` (PAYMENT_PROVIDER=mock, local/test).
 * Future: a Stripe adapter (PaymentIntents / Transfers / Refunds with `Idempotency-Key`).
 */
export interface ChargeRequest {
  amountMinor: number;
  currency: string;
  /** Opaque tokenised payment method; raw card data never reaches this service. */
  paymentMethodToken: string;
  idempotencyKey: string;
  description: string;
}

export interface PayoutRequest {
  amountMinor: number;
  currency: string;
  clientId: string;
  idempotencyKey: string;
}

export interface RefundRequest {
  providerRef: string;
  amountMinor: number;
  idempotencyKey: string;
}

/** Business outcome of a money movement. Declines are results, not exceptions. */
export type ProviderResult =
  | { status: 'succeeded'; providerRef: string }
  | { status: 'failed'; providerRef: string; failureCode: string };

export type ProviderErrorCode = 'invalid_payment_method' | 'idempotency_mismatch' | 'unavailable';

/** Thrown for requests the provider refuses to process at all (not declines). */
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface PaymentProvider {
  readonly name: string;
  charge(req: ChargeRequest): Promise<ProviderResult>;
  payout(req: PayoutRequest): Promise<ProviderResult>;
  refund(req: RefundRequest): Promise<ProviderResult>;
}
