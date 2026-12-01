// The handful of shared objects that routes and consumers need, passed around as one value.
import client from 'prom-client';
import type { Db, Logger } from '@insurance/service-kit';
import type { PaymentProvider } from './provider/index.js';

export interface Deps {
  db: Db;
  logger: Logger;
  provider: PaymentProvider;
  /** payments_total{kind,status}: used for payment-failure alerting. */
  paymentsTotal: client.Counter<'kind' | 'status'>;
}

export function createPaymentsCounter(registry: client.Registry): client.Counter<'kind' | 'status'> {
  return new client.Counter({
    name: 'payments_total',
    help: 'Payments processed, by kind (premium|claim_payout) and final status',
    labelNames: ['kind', 'status'],
    registers: [registry],
  });
}
