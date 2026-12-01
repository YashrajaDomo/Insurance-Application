// Builds the claims service: runtime (config, DB + migrations, bus, outbox relay), HTTP routes,
// event consumers and optional seed. Does not listen or start the relay (main.ts / tests do that).
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  bootRuntime,
  createHttpService,
  type InMemoryBroker,
  type Runtime,
  type TokenVerifier,
} from '@insurance/service-kit';
import { configShape } from './config.js';
import { registerClaimRoutes } from './routes/claims.js';
import { registerClaimActionRoutes } from './routes/claim-actions.js';
import { registerAuditRoutes } from './routes/audit.js';
import { subscribeConsumers } from './consumers.js';
import { seed } from './seed.js';

type Config = Awaited<ReturnType<typeof boot>>['config'];

function boot(opts: {
  env?: Record<string, string | undefined>;
  broker?: InMemoryBroker;
  verifier?: TokenVerifier;
}) {
  return bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    env: opts.env ?? process.env,
    ...(opts.broker ? { broker: opts.broker } : {}),
    ...(opts.verifier ? { verifier: opts.verifier } : {}),
  });
}

export async function buildService(
  opts: { env?: Record<string, string | undefined>; broker?: InMemoryBroker; verifier?: TokenVerifier } = {},
): Promise<{ app: FastifyInstance; runtime: Runtime<Config> }> {
  const runtime = await boot(opts);
  const { config, db, bus, logger, verifier } = runtime;

  const app = await createHttpService({
    name: 'claims',
    logger,
    db,
    bus,
    verifier,
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
  });
  registerClaimRoutes(app, db);
  registerClaimActionRoutes(app, db);
  registerAuditRoutes(app, db);

  await subscribeConsumers(db, bus, logger);

  if (config.SEED_ON_START === 'true') {
    if (config.NODE_ENV === 'production') throw new Error('SEED_ON_START is not allowed in production');
    await seed(config);
  }
  return { app, runtime };
}
