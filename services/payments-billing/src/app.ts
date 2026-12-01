// Builds the payments-billing service: runtime, HTTP routes, event consumers and metrics (no listen).
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import {
  bootRuntime,
  createHttpService,
  type BaseConfig,
  type InMemoryBroker,
  type Runtime,
  type TokenVerifier,
} from '@insurance/service-kit';
import { configShape } from './config.js';
import { subscribeConsumers } from './consumers.js';
import { createPaymentsCounter, type Deps } from './deps.js';
import { createPaymentProvider, type PaymentProvider } from './provider/index.js';
import { auditRoutes } from './routes/audit.js';
import { invoiceRoutes } from './routes/invoices.js';
import { paymentRoutes } from './routes/payments.js';
import { refundRoutes } from './routes/refunds.js';
import { seed } from './seed.js';

type Config = BaseConfig & z.infer<z.ZodObject<typeof configShape>>;

declare module 'fastify' {
  interface FastifyInstance {
    /** The active payment provider (tests read MockPaymentProvider call counters from it). */
    paymentProvider: PaymentProvider;
  }
}

export async function buildService(
  opts: { env?: Record<string, string | undefined>; broker?: InMemoryBroker; verifier?: TokenVerifier } = {},
): Promise<{ app: FastifyInstance; runtime: Runtime<Config> }> {
  const runtime = await bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.broker ? { broker: opts.broker } : {}),
    ...(opts.verifier ? { verifier: opts.verifier } : {}),
  });
  const { config, db, bus, logger, verifier } = runtime;

  const app = await createHttpService({
    name: config.SERVICE_NAME,
    logger,
    db,
    bus,
    verifier,
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
  });

  if (config.NODE_ENV === 'production')
    logger.warn('PAYMENT_PROVIDER=mock in production: no real money is moved');
  const provider = createPaymentProvider(config.PAYMENT_PROVIDER);
  app.decorate('paymentProvider', provider);
  const deps: Deps = { db, logger, provider, paymentsTotal: createPaymentsCounter(app.metrics) };

  invoiceRoutes(app, deps);
  paymentRoutes(app, deps);
  refundRoutes(app, deps);
  auditRoutes(app, deps);
  await subscribeConsumers(bus, deps);

  if (config.SEED_ON_START) await seed(runtime);
  return { app, runtime };
}
