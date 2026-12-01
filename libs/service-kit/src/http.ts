import { randomUUID, randomBytes } from 'node:crypto';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import client from 'prom-client';
import type { Logger } from 'pino';
import { AppError, toProblem } from './errors.js';
import { bearerToken, AccessPolicy, type Principal, type TokenVerifier } from './auth.js';
import type { Db } from './db.js';
import type { EventBus } from './events.js';

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
    correlationId: string;
    traceparent: string;
  }
}

export interface ServiceDeps {
  name: string;
  logger: Logger;
  db: Db;
  bus: EventBus;
  verifier: TokenVerifier;
  rateLimitPerMinute?: number;
  /** Max request body in bytes (default 1 MiB). */
  bodyLimit?: number;
  /** Paths (prefix match) that do not require a bearer token. */
  publicPaths?: string[];
}

const CORRELATION_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/**
 * Builds a Fastify instance with the platform baseline every service must have:
 * security headers, rate limiting, correlation IDs, W3C trace context, bearer auth,
 * suspended-account rejection, problem+json errors, health/readiness and metrics.
 */
export async function createHttpService(deps: ServiceDeps): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: deps.logger as unknown as FastifyBaseLogger,
    bodyLimit: deps.bodyLimit ?? 1024 * 1024,
    genReqId: () => randomUUID(),
    trustProxy: true,
    ajv: { customOptions: { removeAdditional: false } },
  });

  const registry = new client.Registry();
  registry.setDefaultLabels({ service: deps.name });
  client.collectDefaultMetrics({ register: registry });
  const httpDuration = new client.Histogram({
    name: 'http_server_request_duration_seconds',
    help: 'HTTP request duration',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5],
    registers: [registry],
  });
  const authFailures = new client.Counter({
    name: 'security_auth_failures_total',
    help: 'Rejected authentication or authorization attempts',
    labelNames: ['reason'],
    registers: [registry],
  });
  const outboxPending = new client.Gauge({
    name: 'outbox_pending_events',
    help: 'Events waiting in the transactional outbox',
    registers: [registry],
    collect: async function () {
      const row = await deps.db
        .one<{ n: string }>('SELECT count(*) AS n FROM outbox WHERE published_at IS NULL')
        .catch(() => undefined);
      this.set(Number(row?.n ?? 0));
    },
  });
  void outboxPending;
  app.decorate('metrics', registry);

  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    hsts: { maxAge: 31_536_000, includeSubDomains: true },
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(rateLimit, {
    max: deps.rateLimitPerMinute ?? 600,
    timeWindow: '1 minute',
    keyGenerator: (req) => req.principal?.userId ?? req.ip,
    errorResponseBuilder: () => new AppError('RATE_LIMITED', 'Too many requests'),
  });

  const policy = new AccessPolicy(deps.db);
  const publicPaths = ['/health', '/metrics', ...(deps.publicPaths ?? [])];

  app.addHook('onRequest', async (req, reply) => {
    const incoming = req.headers['x-correlation-id'];
    const cid = typeof incoming === 'string' && CORRELATION_RE.test(incoming) ? incoming : randomUUID();
    req.correlationId = cid;
    const tp = req.headers['traceparent'];
    const m = typeof tp === 'string' ? TRACEPARENT_RE.exec(tp) : null;
    const traceId = m?.[1] ?? randomBytes(16).toString('hex');
    req.traceparent = `00-${traceId}-${randomBytes(8).toString('hex')}-01`;
    req.log = req.log.child({ correlationId: cid, traceId });
    reply.header('x-correlation-id', cid);
    reply.header('cache-control', 'no-store');

    if (publicPaths.some((p) => req.url === p || req.url.startsWith(`${p}/`) || req.url.startsWith(`${p}?`)))
      return;
    const token = bearerToken(req);
    if (!token) {
      authFailures.inc({ reason: 'missing_token' });
      throw new AppError('UNAUTHENTICATED', 'Authentication required');
    }
    try {
      req.principal = await deps.verifier.verify(token);
    } catch (err) {
      authFailures.inc({ reason: 'invalid_token' });
      throw err;
    }
    if (!(await policy.isAccountActive(req.principal.userId))) {
      authFailures.inc({ reason: 'inactive_account' });
      throw new AppError('FORBIDDEN', 'Account is not active');
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    httpDuration.observe(
      { method: req.method, route: req.routeOptions.url ?? 'unmatched', status: String(reply.statusCode) },
      reply.elapsedTime / 1000,
    );
    if (reply.statusCode === 403) authFailures.inc({ reason: 'forbidden' });
  });

  app.setErrorHandler((err, req, reply) => {
    const cid = req.correlationId ?? randomUUID();
    let appErr: AppError;
    if (err instanceof AppError) appErr = err;
    else if ((err as { validation?: unknown }).validation)
      appErr = new AppError('VALIDATION_FAILED', (err as Error).message);
    else if ((err as { statusCode?: number }).statusCode === 413)
      appErr = new AppError('PAYLOAD_TOO_LARGE', 'Request body too large');
    else if ((err as { statusCode?: number }).statusCode === 415)
      appErr = new AppError('UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type');
    else if ((err as { statusCode?: number }).statusCode === 429)
      appErr = new AppError('RATE_LIMITED', 'Too many requests');
    else if ((err as { statusCode?: number }).statusCode === 400)
      appErr = new AppError('VALIDATION_FAILED', 'Malformed request');
    else {
      req.log.error({ err }, 'unhandled error');
      appErr = new AppError('INTERNAL', 'An unexpected error occurred');
    }
    if (appErr.status >= 500) req.log.error({ code: appErr.code }, appErr.message);
    void reply.status(appErr.status).type('application/problem+json').send(toProblem(appErr, cid));
  });

  app.setNotFoundHandler((req, reply) => {
    void reply
      .status(404)
      .type('application/problem+json')
      .send(toProblem(new AppError('NOT_FOUND', 'Route not found'), req.correlationId ?? randomUUID()));
  });

  app.get('/health/live', async () => ({ status: 'ok', service: deps.name }));
  app.get('/health/ready', async (_req, reply) => {
    const checks: Record<string, string> = {};
    try {
      await deps.db.ping();
      checks['database'] = 'ok';
    } catch {
      checks['database'] = 'fail';
    }
    checks['eventBus'] = deps.bus.healthy() ? 'ok' : 'fail';
    const ok = Object.values(checks).every((v) => v === 'ok');
    return reply.status(ok ? 200 : 503).send({ status: ok ? 'ok' : 'degraded', service: deps.name, checks });
  });
  app.get('/metrics', async (_req, reply) => reply.type(registry.contentType).send(await registry.metrics()));

  return app;
}

declare module 'fastify' {
  interface FastifyInstance {
    metrics: client.Registry;
  }
}

/** Context passed to every mutation for events and audit. */
export function requestContext(req: FastifyRequest, producer: string) {
  if (!req.principal) throw new AppError('UNAUTHENTICATED', 'Authentication required');
  return { producer, actor: req.principal, correlationId: req.correlationId };
}
