// Reverse proxy: /api/v1/* -> owning service /v1/* (session or bearer auth, CSRF, token refresh),
// and /oauth/*, /.well-known/* -> identity-access. Request and response bodies are streamed.
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '@insurance/service-kit';
import type { GatewayConfig } from './config.js';
import type { Metrics } from './metrics.js';
import { isSafePath, isSafeQuery, MiB, resolveApiRoute, splitUrl, type Service } from './routing.js';
import { loginCookieName, sessionCookieName, type Sessions } from './sessions.js';

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
const SAFE_METHODS = new Set(['GET', 'HEAD']);
/** Request headers copied to upstream (everything else, cookies included, is dropped). */
const REQUEST_HEADERS = ['content-type', 'accept', 'idempotency-key', 'if-match'];
/** Response headers copied back from API services. */
const API_RESPONSE_HEADERS = [
  'content-type',
  'content-disposition',
  'x-content-type-options',
  'idempotent-replayed',
  'etag',
  'retry-after',
];
/** Response headers copied back from identity's OIDC endpoints and login page. */
const OIDC_RESPONSE_HEADERS = [
  ...API_RESPONSE_HEADERS,
  'location',
  'cache-control',
  'pragma',
  'content-security-policy',
  'www-authenticate',
];
/** Used for identity HTML pages that send no CSP of their own (the gateway default would block styles). */
const LOGIN_PAGE_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const BEARER_RE = /^Bearer [A-Za-z0-9\-._~+/]+=*$/;

/** A 503/504 problem with code DEPENDENCY_UNAVAILABLE (the error handler honours httpStatus). */
function dependencyError(httpStatus: 503 | 504, message: string) {
  return Object.assign(new AppError('DEPENDENCY_UNAVAILABLE', message), { httpStatus });
}

interface ForwardOptions {
  service: string;
  url: string;
  headers: Record<string, string>;
  bodyLimit: number;
  /** Overrides UPSTREAM_TIMEOUT_MS (AI routes). */
  timeoutMs?: number;
  responseHeaders: string[];
  passSetCookie?: boolean;
  /** identity passthrough: rewrite internal redirects, give HTML pages a usable CSP. */
  identity?: boolean;
}

export function registerProxyRoutes(
  app: FastifyInstance,
  deps: { cfg: GatewayConfig; sessions: Sessions; metrics: Metrics; fetchImpl: typeof fetch },
) {
  const { cfg, sessions, metrics, fetchImpl } = deps;
  const upstreams: Record<Service, string> = {
    identity: cfg.IDENTITY_URL,
    customer: cfg.CUSTOMER_URL,
    quote: cfg.QUOTE_URL,
    claims: cfg.CLAIMS_URL,
    payments: cfg.PAYMENTS_URL,
    notification: cfg.NOTIFICATION_URL,
    agents: cfg.AGENTS_URL,
  };
  const strictLimit = {
    rateLimit: {
      max: cfg.RATE_LIMIT_AUTH_PER_MINUTE,
      timeWindow: '1 minute',
      keyGenerator: (r: FastifyRequest) => r.ip,
    },
  };

  // Bodies are not parsed: the raw request stream is handed to the handler and piped upstream.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', (_req, payload, done) => done(null, payload));

  /** Headers every upstream call gets. Correlation id and traceparent were validated/generated in app.ts. */
  function baseHeaders(req: FastifyRequest): Record<string, string> {
    const h: Record<string, string> = {
      'x-correlation-id': req.correlationId,
      traceparent: req.traceparent,
      'accept-encoding': 'identity',
    };
    for (const name of REQUEST_HEADERS) {
      const v = req.headers[name];
      if (typeof v === 'string') h[name] = v;
    }
    return h;
  }

  async function forward(req: FastifyRequest, reply: FastifyReply, o: ForwardOptions) {
    let body: Readable | undefined;
    let tooLarge = false;
    if (!SAFE_METHODS.has(req.method) && req.body instanceof Readable) {
      if (Number(req.headers['content-length'] ?? 0) > o.bodyLimit)
        throw new AppError('PAYLOAD_TOO_LARGE', 'Request body too large');
      let size = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > o.bodyLimit) {
            tooLarge = true;
            cb(new Error('body limit exceeded'));
          } else cb(null, chunk);
        },
      });
      pipeline(req.body, counter).catch(() => undefined);
      body = counter;
    } else if (req.body instanceof Readable) {
      req.body.resume(); // GET/HEAD bodies are ignored
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, o.timeoutMs ?? cfg.UPSTREAM_TIMEOUT_MS);
    reply.raw.on('close', () => controller.abort()); // client went away

    let res: Response;
    try {
      res = await fetchImpl(o.url, {
        method: req.method,
        headers: o.headers,
        ...(body
          ? { body: Readable.toWeb(body) as unknown as RequestInit['body'], duplex: 'half' as const }
          : {}),
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch {
      if (tooLarge) throw new AppError('PAYLOAD_TOO_LARGE', 'Request body too large');
      metrics.upstreamErrors.inc({ service: o.service, reason: timedOut ? 'timeout' : 'unreachable' });
      req.log.warn({ service: o.service, timedOut }, 'upstream call failed');
      throw timedOut
        ? dependencyError(504, `The ${o.service} service did not respond in time`)
        : dependencyError(503, `The ${o.service} service is unavailable`);
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 500) metrics.upstreamErrors.inc({ service: o.service, reason: 'status_5xx' });
    void reply.code(res.status);
    for (const name of o.responseHeaders) {
      const v = res.headers.get(name);
      if (v !== null) void reply.header(name, v);
    }
    if (o.identity) {
      const location = res.headers.get('location');
      if (location?.startsWith(`${cfg.OIDC_INTERNAL_URL}/`)) {
        void reply.header('location', cfg.PUBLIC_BASE_URL + location.slice(cfg.OIDC_INTERNAL_URL.length));
      }
      if (
        !res.headers.get('content-security-policy') &&
        (res.headers.get('content-type') ?? '').startsWith('text/html')
      ) {
        void reply.header('content-security-policy', LOGIN_PAGE_CSP);
      }
    }
    if (o.passSetCookie) {
      const cookies = res.headers.getSetCookie();
      if (cookies.length) void reply.header('set-cookie', cookies);
    }
    if (!res.body || req.method === 'HEAD' || res.status === 204 || res.status === 304) {
      await res.body?.cancel();
      return reply.send();
    }
    return reply.send(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]));
  }

  async function apiHandler(req: FastifyRequest, reply: FastifyReply) {
    const { path, query } = splitUrl(req.raw.url ?? '');
    if (!isSafePath(path) || !isSafeQuery(query))
      throw new AppError('VALIDATION_FAILED', 'Invalid request path');
    const route = resolveApiRoute(req.method, path);
    if (!route) throw new AppError('NOT_FOUND', 'Route not found');

    const headers = baseHeaders(req);
    const authorization = req.headers.authorization;
    if (route.isPublic) {
      // Registration: no credentials are attached.
    } else if (authorization !== undefined) {
      // Non-browser client: bearer token passed through, cookies ignored, no CSRF needed.
      if (!BEARER_RE.test(authorization)) {
        metrics.authFailures.inc({ reason: 'bad_authorization_header' });
        throw new AppError('UNAUTHENTICATED', 'Authorization header must be a Bearer token');
      }
      headers['authorization'] = authorization;
    } else if (req.gwSession) {
      const session = req.gwSession;
      if (!SAFE_METHODS.has(req.method)) sessions.checkCsrf(session, req.headers['x-csrf-token']);
      if (route.audit && session.role !== 'admin') {
        metrics.authFailures.inc({ reason: 'forbidden' });
        throw new AppError('FORBIDDEN', 'Audit logs are admin only');
      }
      try {
        headers['authorization'] = `Bearer ${(await sessions.ensureFreshToken(session)).accessToken}`;
      } catch (err) {
        if (err instanceof AppError && err.code === 'UNAUTHENTICATED') sessions.clearCookie(reply);
        throw err;
      }
    } else {
      metrics.authFailures.inc({ reason: 'missing_session' });
      throw new AppError('UNAUTHENTICATED', 'Authentication required');
    }

    return forward(req, reply, {
      service: route.service,
      url: `${upstreams[route.service]}${route.upstreamPath}${query}`,
      headers,
      bodyLimit: route.bodyLimit,
      ...(route.slow ? { timeoutMs: cfg.AI_UPSTREAM_TIMEOUT_MS } : {}),
      responseHeaders: API_RESPONSE_HEADERS,
    });
  }

  async function identityHandler(req: FastifyRequest, reply: FastifyReply) {
    const { path, query } = splitUrl(req.raw.url ?? '');
    if (!isSafePath(path) || !isSafeQuery(query))
      throw new AppError('VALIDATION_FAILED', 'Invalid request path');
    const headers = baseHeaders(req);
    // identity's own cookies (e.g. its login-form CSRF cookie) pass through; the gateway's never do.
    const own = new Set([sessionCookieName(cfg), loginCookieName(cfg)]);
    const cookie = Object.entries(req.cookies)
      .filter(([name, value]) => !own.has(name) && value !== undefined)
      .map(([name, value]) => `${name}=${encodeURIComponent(value!)}`)
      .join('; ');
    if (cookie) headers['cookie'] = cookie;
    if (typeof req.headers.authorization === 'string') headers['authorization'] = req.headers.authorization; // client auth at /oauth/token
    headers['x-forwarded-for'] = req.ip;
    headers['x-forwarded-proto'] = new URL(cfg.PUBLIC_BASE_URL).protocol.replace(':', '');
    headers['x-forwarded-host'] = new URL(cfg.PUBLIC_BASE_URL).host;

    return forward(req, reply, {
      service: 'identity',
      url: `${cfg.OIDC_INTERNAL_URL}${path}${query}`,
      headers,
      bodyLimit: MiB,
      responseHeaders: OIDC_RESPONSE_HEADERS,
      passSetCookie: path.startsWith('/oauth/'),
      identity: true,
    });
  }

  app.post('/api/v1/registrations', { config: strictLimit }, apiHandler);
  app.route({ method: METHODS, url: '/api/v1/*', handler: apiHandler });
  app.route({ method: ['GET', 'HEAD'], url: '/oauth/*', handler: identityHandler });
  app.route({ method: ['POST'], url: '/oauth/*', config: strictLimit, handler: identityHandler });
  app.route({ method: ['GET', 'HEAD'], url: '/.well-known/*', handler: identityHandler });
}
