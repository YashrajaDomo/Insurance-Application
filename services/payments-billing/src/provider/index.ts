// Picks the payment provider adapter from config.
import { MockPaymentProvider } from './mock.js';
import type { PaymentProvider } from './types.js';

export * from './types.js';
export { MockPaymentProvider, MOCK_TEST_TOKENS, MOCK_PAYOUT_LIMIT_MINOR } from './mock.js';

export type ProviderName = 'mock';

/** Selects the PSP adapter from PAYMENT_PROVIDER. Only `mock` exists today; `stripe` is the planned adapter. */
export function createPaymentProvider(name: ProviderName): PaymentProvider {
  switch (name) {
    case 'mock':
      return new MockPaymentProvider();
  }
}
