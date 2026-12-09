// Builds the gateway (BFF) Fastify app: security headers, CORS, correlation ids, session lookup,
// rate limiting, problem+json errors, health and metrics, then the auth and proxy routes. Does not listen.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import type { JWTVerifyGetKey } from 'jose';
import { AppError, createLogger, toProblem } from '@insurance/service-kit';
import { registerAuthRoutes } from './auth-routes.js';
import { loadGatewayConfig, trustProxyValue } from './config.js';
import { createMetrics, routeGroup } from './metrics.js';
import { OidcClient } from './oidc.js';
import { registerProxyRoutes } from './proxy-routes.js';
import { MiB } from './routing.js';
import { MemorySessionStore, type Session, type SessionStore } from './session-store.js';
import { Sessions, sessionCookieName } from './sessions.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set when a valid session cookie came with the request (and no Authorization header). */
    gwSession?: Session;
    routeGroup: string;
    // correlationId and traceparent are declared by @insurance/service-kit.
  }
}

export interface BuildGatewayOptions {
  env?: Record<string, string | undefined>;
  sessionStore?: SessionStore;
  fetchImpl?: typeof fetch;
  /** Key set for id_token verification (tests); defaults to identity's JWKS. */
  oidcKeySet?: JWTVerifyGetKey;
}

const CORRELATION_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export async function buildGateway(opts: BuildGatewayOptions = {}): Promise<FastifyInstance> {
  const cfg = loadGatewayConfig(opts.env ?? process.env);
  const logger = createLogger('gateway', cfg.LOG_LEVEL);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const store = opts.sessionStore ?? new MemorySessionStore();
  const metrics = createMetrics();
  const oidc = new OidcClient(cfg, fetchImpl, opts.oidcKeySet);
  const sessions = new Sessions(cfg, store, oidc, metrics);

  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    bodyLimit: MiB,
    genReqId: () => randomUUID(),
    // A hop count is valid at runtime; the type overloads only list boolean/string.
    trustProxy: trustProxyValue(cfg.TRUST_PROXY) as boolean,
    exposeHeadRoutes: false,
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
    hsts: { maxAge: 31_536_000, includeSubDomains: true },
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(cors, {
    origin: (origin, cb) => cb(null, origin !== undefined && cfg.corsOrigins.includes(origin)),
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: [
      'content-type',
      'accept',
      'authorization',
      'x-csrf-token',
      'idempotency-key',
      'if-match',
      'x-correlation-id',
      'traceparent',
    ],
    exposedHeaders: ['x-correlation-id', 'idempotent-replayed', 'etag', 'content-disposition', 'retry-after'],
    maxAge: 600,
  });

  // Correlation id, trace context and session lookup for every request.
  app.addHook('onRequest', async (req, reply) => {
    const incoming = req.headers['x-correlation-id'];
    req.correlationId =
      typeof incoming === 'string' && CORRELATION_RE.test(incoming) ? incoming : randomUUID();
    const m =
      typeof req.headers.traceparent === 'string' ? TRACEPARENT_RE.exec(req.headers.traceparent) : null;
    const traceId = m?.[1] ?? randomBytes(16).toString('hex');
    req.traceparent = `00-${traceId}-${randomBytes(8).toString('hex')}-01`;
    req.routeGroup = routeGroup(req.url.split('?')[0]!);
    req.log = req.log.child({ correlationId: req.correlationId, traceId });
    void reply.header('x-correlation-id', req.correlationId);
    void reply.header('cache-control', 'no-store');

    const wantsSession = req.url.startsWith('/api/') || req.url.startsWith('/auth/');
    const sid = req.cookies[sessionCookieName(cfg)];
    if (wantsSession && sid && req.headers.authorization === undefined) {
      req.gwSession = await sessions.load(sid);
      if (!req.gwSession) sessions.clearCookie(reply); // expired or unknown
    }
  });

  // Rate limit per session (when logged in) or per client IP. /auth/*, /oauth POSTs and
  // registrations use a stricter per-IP limit set on their routes.
  await app.register(rateLimit, {
    max: cfg.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    keyGenerator: (req: FastifyRequest) =>
      req.gwSession
        ? `sid:${createHash('sha256').update(req.gwSession.sessionId).digest('hex')}`
        : `ip:${req.ip}`,
    errorResponseBuilder: () => new AppError('RATE_LIMITED', 'Too many requests'),
  });

  app.addHook('onResponse', async (req, reply) => {
    metrics.httpDuration.observe(
      { method: req.method, route_group: req.routeGroup ?? 'other', status: String(reply.statusCode) },
      reply.elapsedTime / 1000,
    );
    if (reply.statusCode === 401) metrics.authFailures.inc({ reason: 'unauthenticated' });
  });

  app.setErrorHandler((err, req, reply) => {
    const cid = req.correlationId ?? randomUUID();
    const statusCode = (err as { statusCode?: number }).statusCode;
    let appErr: AppError;
    if (err instanceof AppError) appErr = err;
    else if (statusCode === 413) appErr = new AppError('PAYLOAD_TOO_LARGE', 'Request body too large');
    else if (statusCode === 415) appErr = new AppError('UNSUPPORTED_MEDIA_TYPE', 'Unsupported content type');
    else if (statusCode === 429) appErr = new AppError('RATE_LIMITED', 'Too many requests');
    else if (statusCode === 400) appErr = new AppError('VALIDATION_FAILED', 'Malformed request');
    else {
      req.log.error({ err }, 'unhandled error');
      appErr = new AppError('INTERNAL', 'An unexpected error occurred');
    }
    // dependencyError() in proxy-routes uses 504 for timeouts while keeping code DEPENDENCY_UNAVAILABLE.
    const status = (err as { httpStatus?: number }).httpStatus ?? appErr.status;
    void reply
      .status(status)
      .type('application/problem+json')
      .send({ ...toProblem(appErr, cid), status });
  });

  app.setNotFoundHandler((req, reply) => {
    void reply
      .status(404)
      .type('application/problem+json')
      .send(toProblem(new AppError('NOT_FOUND', 'Route not found'), req.correlationId ?? randomUUID()));
  });

  // Health and metrics (unauthenticated, not rate limited).
  const noLimit = { rateLimit: false };
  app.get('/health/live', { config: noLimit }, async () => ({ status: 'ok', service: 'gateway' }));
  app.get('/health/ready', { config: noLimit }, async (_req, reply) => {
    const ok = await store.ping();
    return reply.status(ok ? 200 : 503).send({
      status: ok ? 'ok' : 'degraded',
      service: 'gateway',
      checks: { sessionStore: ok ? 'ok' : 'fail' },
    });
  });
  app.get('/health/dependencies', { config: noLimit }, async (_req, reply) => {
    const upstreams = {
      identity: cfg.IDENTITY_URL,
      customer: cfg.CUSTOMER_URL,
      quote: cfg.QUOTE_URL,
      claims: cfg.CLAIMS_URL,
      payments: cfg.PAYMENTS_URL,
      notification: cfg.NOTIFICATION_URL,
      agents: cfg.AGENTS_URL,
    };
    const results = await Promise.all(
      Object.entries(upstreams).map(async ([name, base]) => {
        try {
          const res = await fetchImpl(`${base}/health/ready`, { signal: AbortSignal.timeout(2000) });
          await res.body?.cancel();
          return [name, res.ok ? 'ok' : 'fail'] as const;
        } catch {
          return [name, 'fail'] as const;
        }
      }),
    );
    const dependencies = Object.fromEntries(results);
    const ok = results.every(([, v]) => v === 'ok');
    return reply
      .status(ok ? 200 : 503)
      .send({ status: ok ? 'ok' : 'degraded', service: 'gateway', dependencies });
  });
  app.get('/metrics', { config: noLimit }, async (_req, reply) =>
    reply.type(metrics.registry.contentType).send(await metrics.registry.metrics()),
  );

  const deps = { cfg, oidc, sessions, metrics, fetchImpl };
  await app.register(async (scope) => registerAuthRoutes(scope, deps));
  await app.register(async (scope) => registerProxyRoutes(scope, deps));

  if (!opts.sessionStore) app.addHook('onClose', async () => store.close());
  return app;
}
