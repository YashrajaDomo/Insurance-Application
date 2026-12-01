// Service-specific environment variables (on top of the kit's base config).
import { z } from 'zod';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

export const configShape = {
  SEED_ON_START: flag,
  /** Start the background notification dispatcher loop. Off by default (tests call flush()). */
  DISPATCHER_ENABLED: flag,
  DISPATCHER_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  /** `mock` keeps sent mails in memory; `smtp` sends through SMTP_URL (e.g. Mailpit). */
  EMAIL_PROVIDER: z.enum(['mock', 'smtp']).default('mock'),
  SMTP_URL: z.string().optional(),
  STORAGE_DIR: z.string().default('./.data/documents'),
};
