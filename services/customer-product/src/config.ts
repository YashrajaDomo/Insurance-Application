import { z } from 'zod';

export const SERVICE = 'customer-product';
export const CONSUMER = 'customer-product';
export const QUEUE = 'customer-product.events';

/** Service-specific env on top of the kit's baseConfigShape. */
export const configShape = {
  SERVICE_NAME: z.string().min(1).default(SERVICE),
  PORT: z.coerce.number().int().min(0).max(65535).default(4002),
  SEED_ON_START: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
};
