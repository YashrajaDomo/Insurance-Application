/** Builds the customer-product service: runtime, HTTP routes, event consumers and optional seed. Does not listen. */
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  bootRuntime,
  cipherFromConfig,
  createHttpService,
  type BaseConfig,
  type InMemoryBroker,
  type Runtime,
  type TokenVerifier,
} from '@insurance/service-kit';
import { configShape, SERVICE } from './config.js';
import { registerConsumers } from './consumers.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerCustomerRoutes } from './routes/customers.js';
import { registerProductRoutes } from './routes/products.js';
import { seed } from './seed.js';

export type Config = BaseConfig & { SEED_ON_START: boolean };

export async function buildService(
  opts: { env?: Record<string, string | undefined>; broker?: InMemoryBroker; verifier?: TokenVerifier } = {},
): Promise<{ app: FastifyInstance; runtime: Runtime<Config> }> {
  const runtime: Runtime<Config> = await bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    env: opts.env,
    broker: opts.broker,
    verifier: opts.verifier,
  });
  const { config, db } = runtime;
  if (config.SEED_ON_START && config.NODE_ENV === 'production')
    throw new Error('SEED_ON_START is not allowed in production');

  const cipher = cipherFromConfig(config);
  const app = await createHttpService({
    name: SERVICE,
    logger: runtime.logger,
    db,
    bus: runtime.bus,
    verifier: runtime.verifier,
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
  });

  registerCustomerRoutes(app, db, cipher);
  registerProductRoutes(app, db);
  registerAuditRoutes(app, db);
  await registerConsumers(runtime);

  if (config.SEED_ON_START) await seed(runtime);
  return { app, runtime };
}
