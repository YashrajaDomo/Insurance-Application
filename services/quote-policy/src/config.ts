// Service-specific environment settings (on top of the kit's base config).
import { z } from 'zod';
import type { BaseConfig, Runtime } from '@insurance/service-kit';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

export const configShape = {
  SERVICE_NAME: z.string().min(1).default('quote-policy'),
  // Default port for this service (0 = random port in tests).
  PORT: z.coerce.number().int().min(0).default(4003),
  SEED_ON_START: flag,
  JOBS_ENABLED: flag,
};

export type Config = BaseConfig & {
  SERVICE_NAME: string;
  PORT: number;
  SEED_ON_START: boolean;
  JOBS_ENABLED: boolean;
};

export type QpRuntime = Runtime<Config>;

export const SERVICE = 'quote-policy';
