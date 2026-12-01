// Builds the quote-policy service: runtime, HTTP routes, event consumers, optional seed and expiry job.
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  auditListQuery,
  bootRuntime,
  createHttpService,
  listAudit,
  parse,
  requireRole,
  type InMemoryBroker,
  type TokenVerifier,
} from '@insurance/service-kit';
import { configShape, SERVICE, type QpRuntime } from './config.js';
import { registerQuoteRoutes } from './routes/quotes.js';
import { registerPolicyRoutes } from './routes/policies.js';
import { registerUnderwritingRuleRoutes } from './routes/underwriting-rules.js';
import { registerConsumers } from './consumers.js';
import { seed } from './seed.js';
import { expirePolicies } from './jobs.js';
import { todayUtc } from './domain/dates.js';

const HOUR_MS = 60 * 60 * 1000;

export async function buildService(
  opts: { env?: Record<string, string | undefined>; broker?: InMemoryBroker; verifier?: TokenVerifier } = {},
): Promise<{ app: FastifyInstance; runtime: QpRuntime }> {
  const runtime: QpRuntime = await bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    env: opts.env ?? process.env,
    ...(opts.broker ? { broker: opts.broker } : {}),
    ...(opts.verifier ? { verifier: opts.verifier } : {}),
  });

  const app = await createHttpService({
    name: SERVICE,
    logger: runtime.logger,
    db: runtime.db,
    bus: runtime.bus,
    verifier: runtime.verifier,
    rateLimitPerMinute: runtime.config.RATE_LIMIT_PER_MINUTE,
  });

  registerQuoteRoutes(app, runtime);
  registerPolicyRoutes(app, runtime);
  registerUnderwritingRuleRoutes(app, runtime);
  app.get('/v1/audit-logs', async (req) => {
    requireRole(req, 'admin');
    return listAudit(runtime.db, parse(auditListQuery.strict(), req.query));
  });

  await registerConsumers(runtime);

  if (runtime.config.SEED_ON_START) {
    if (runtime.config.NODE_ENV === 'production')
      throw new Error('SEED_ON_START is not allowed in production');
    const n = await seed(runtime.db);
    runtime.logger.info({ inserted: n }, 'seed applied');
  }

  if (runtime.config.JOBS_ENABLED) {
    const timer = setInterval(() => {
      expirePolicies(runtime, todayUtc()).catch((err: unknown) =>
        runtime.logger.error({ err }, 'policy expiry job failed'),
      );
    }, HOUR_MS);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }

  return { app, runtime };
}
