// Service-specific environment variables (the kit adds the shared ones).
import { z } from 'zod';

export const SERVICE = 'payments-billing';

export const configShape = {
  SERVICE_NAME: z.string().default(SERVICE),
  PORT: z.coerce.number().int().min(0).default(4005), // 0 = random port (tests)
  /** Only `mock` is implemented; a `stripe` adapter is planned. */
  PAYMENT_PROVIDER: z.enum(['mock']).default('mock'),
  SEED_ON_START: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
};
