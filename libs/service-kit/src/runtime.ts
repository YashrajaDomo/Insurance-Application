import type { FastifyInstance } from 'fastify';
import type { ZodRawShape } from 'zod';
import { loadConfig, type BaseConfig } from './config.js';
import { createLogger, type Logger } from './logger.js';
import { connectDb, runMigrations, type Db } from './db.js';
import { connectEventBus, OutboxRelay, type EventBus, type InMemoryBroker } from './events.js';
import { createTokenVerifier, type TokenVerifier } from './auth.js';
import { startTracing } from './tracing.js';

export interface Runtime<C> {
  config: C;
  logger: Logger;
  db: Db;
  bus: EventBus;
  verifier: TokenVerifier;
  relay: OutboxRelay;
}

export interface BootOptions<S extends ZodRawShape> {
  configShape: S;
  migrationsDir: string;
  env?: Record<string, string | undefined>;
  /** Shared broker for the in-process harness/tests when EVENT_BUS_URL=memory. */
  broker?: InMemoryBroker;
  /** Override token verification (tests use a local key set). */
  verifier?: TokenVerifier;
}

/** Wires config, logging, DB (+migrations), event bus, outbox relay and token verifier. */
export async function bootRuntime<S extends ZodRawShape>(
  opts: BootOptions<S>,
): Promise<Runtime<BaseConfig & import('zod').infer<import('zod').ZodObject<S>>>> {
  const config = loadConfig(opts.configShape, opts.env);
  const logger = createLogger(config.SERVICE_NAME, config.LOG_LEVEL);
  const db = await connectDb(config.DATABASE_URL);
  const ran = await runMigrations(db, opts.migrationsDir);
  if (ran.length) logger.info({ migrations: ran }, 'migrations applied');
  const bus = await connectEventBus(config.EVENT_BUS_URL, config.SERVICE_NAME, logger, opts.broker);
  const verifier =
    opts.verifier ??
    createTokenVerifier({
      issuer: config.OIDC_ISSUER,
      audience: config.OIDC_AUDIENCE,
      ...(config.OIDC_JWKS_URL ? { jwksUrl: config.OIDC_JWKS_URL } : {}),
    });
  const relay = new OutboxRelay(db, bus, logger, config.OUTBOX_POLL_MS);
  return { config, logger, db, bus, verifier, relay };
}

/** Standalone process entrypoint: tracing, listen, graceful shutdown. */
export async function runStandalone(name: string, build: () => Promise<{ app: FastifyInstance; runtime: Runtime<BaseConfig> }>) {
  const stopTracing = await startTracing(name);
  const { app, runtime } = await build();
  runtime.relay.start();
  await app.listen({ host: runtime.config.HOST, port: runtime.config.PORT });
  const shutdown = async (signal: string) => {
    runtime.logger.info({ signal }, 'shutting down');
    runtime.relay.stop();
    await app.close();
    await runtime.bus.close();
    await runtime.db.close();
    await stopTracing();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}
