// Claims-specific environment settings (added on top of the kit's base config).
import { z } from 'zod';

export const configShape = {
  SERVICE_NAME: z.string().min(1).default('claims'),
  // The kit's base PORT is "positive"; tests use PORT=0 (ephemeral), so allow 0 here.
  PORT: z.coerce.number().int().min(0).max(65535).default(4004),
  SEED_ON_START: z.enum(['true', 'false']).default('false'),
};
