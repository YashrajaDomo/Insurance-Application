// API proxy, identity passthrough and hardening: routing table, auth modes, CSRF, header allow-lists,
// path safety, body limits, upstream failures, audit fan-out, rate limits, health and metrics.
import http from 'node:http';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestAuth, type TestAuth } from '@insurance/service-kit/testing';
import { buildGateway } from '../src/app.js';
import { ROUTES, SERVICES } from '../src/routing.js';
import {
  gatewayEnv,
  login,
  PUBLIC_BASE_URL,
  startOidcProvider,
  startUpstreams,
  type OidcProvider,
  type Upstreams,
} from './fakes.js';

let up: Upstreams;
let idp: OidcProvider;
let app: FastifyInstance;
let auth: TestAuth;
let bearer: string;
let gatewayPort: number | undefined;

beforeAll(async () => {
  up = await startUpstreams();
  idp = await startOidcProvider();
  app = await buildGateway({ env: gatewayEnv(up, idp) });
  auth = await createTestAuth();
  bearer = `Bearer ${await auth.token({ userId: 'u-1', role: 'admin' })}`;
});
afterAll(async () => {
  app.server.closeAllConnections();
  await app.close();
  await idp.close();
  await up.close();
});
beforeEach(() => {
  up.reset();
  idp.state.nextUser = { ...idp.state.nextUser, role: 'client' };
});

async function rawGet(path: string): Promise<{ statusCode: number; body: string }> {
  if (gatewayPort === undefined) {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    gatewayPort = Number(new URL(address).port);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: gatewayPort,
        method: 'GET',
        path,
        agent: false,
        headers: { authorization: bearer },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ statusCode: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('routing', () => {
  it.each(Object.entries(ROUTES))(
    '[AC-AUTHZ-01] /api/v1/%s routes to the %s service',
    async (prefix, service) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/${prefix}/abc-123?page=2&sort=-createdAt`,
        headers: { authorization: bearer },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        service,
        method: 'GET',
        url: `/v1/${prefix}/abc-123?page=2&sort=-createdAt`,
      });
    },
  );

  it.each(SERVICES)(
    '[AC-AUD-02] /api/v1/audit/%s fans out to that service /v1/audit-logs',
    async (service) => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/audit/${service}?outcome=denied`,
        headers: { authorization: bearer },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ service, method: 'GET', url: '/v1/audit-logs?outcome=denied' });
    },
  );

  it('[AC-AUD-02] audit logs are refused for non-admin sessions before reaching the service', async () => {
    const { cookie } = await login(app, idp);
    const res = await app.inject({ method: 'GET', url: '/api/v1/audit/claims', headers: { cookie } });
    expect(res.statusCode).toBe(403);
    expect(up.last('claims')).toBeUndefined();
  });

  it('[AC-AUD-02] admin sessions can read audit logs', async () => {
    idp.state.nextUser = { ...idp.state.nextUser, role: 'admin' };
    const { cookie } = await login(app, idp);
    const res = await app.inject({ method: 'GET', url: '/api/v1/audit/payments', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(up.last('payments')!.url).toBe('/v1/audit-logs');
  });

  it.each([
    '/api/v1/unknown',
    '/api/v1/constructor',
    '/api/v1/audit/bogus',
    '/api/v1/audit/claims/extra',
    '/api/v1',
    '/api/v2/claims',
  ])('[AC-ERR-01] %s is 404 problem+json', async (url) => {
    const res = await app.inject({ method: 'GET', url, headers: { authorization: bearer } });
    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.json()).toMatchObject({
      code: 'NOT_FOUND',
      status: 404,
      correlationId: res.headers['x-correlation-id'],
    });
  });
});

describe('authentication', () => {
  it.each(Object.keys(ROUTES))(
    '[AC-AUTHZ-01] GET /api/v1/%s without credentials is 401 and never reaches the service',
    async (prefix) => {
      const res = await app.inject({ method: 'GET', url: `/api/v1/${prefix}` });
      expect(res.statusCode).toBe(401);
      expect(res.json().code).toBe('UNAUTHENTICATED');
      for (const s of SERVICES) expect(up.last(s)).toBeUndefined();
    },
  );

  it('[AC-AUTHZ-01] POST /api/v1/registrations is public and carries no credentials', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/registrations',
      headers: { 'content-type': 'application/json' },
      payload: { email: 'new@example.com' },
    });
    expect(res.statusCode).toBe(200);
    expect(up.last('identity')!.headers.authorization).toBeUndefined();
  });

  it('[AC-AUTHZ-01] other methods on /api/v1/registrations still need authentication', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/registrations' })).statusCode).toBe(401);
  });

  it('[AC-AUTHZ-01] rejects a non-bearer Authorization header', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/claims',
      headers: { authorization: 'Basic abc' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('[AC-AUTHZ-01] an unknown session cookie is 401 and the cookie is cleared', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/claims',
      headers: { cookie: 'insure_sid=forged' },
    });
    expect(res.statusCode).toBe(401);
    expect(String(res.headers['set-cookie'])).toMatch(/insure_sid=;/);
  });

  it('[AC-IAM-02] bearer tokens pass through unchanged; cookies are ignored and no CSRF is needed', async () => {
    const { cookie } = await login(app, idp);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      headers: { authorization: bearer, cookie, 'content-type': 'application/json' },
      payload: { policyId: 'p-1' },
    });
    expect(res.statusCode).toBe(200);
    expect(up.last('claims')!.headers.authorization).toBe(bearer);
  });

  it('[AC-IAM-02] session requests forward the session access token as a bearer token', async () => {
    const { cookie } = await login(app, idp);
    await app.inject({ method: 'GET', url: '/api/v1/me', headers: { cookie } });
    expect(String(up.last('identity')!.headers.authorization)).toMatch(/^Bearer eyJ/);
  });
});

describe('CSRF', () => {
  it('[AC-IAM-02] session mutation without X-CSRF-Token is 403 problem+json', async () => {
    const { cookie } = await login(app, idp);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { cookie, 'content-type': 'application/json' },
      payload: {},
    });
    expect(res.statusCode).toBe(403);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.json().code).toBe('FORBIDDEN');
    expect(up.last('quote')).toBeUndefined();
  });

  it.each(['PUT', 'PATCH', 'DELETE'] as const)(
    '[AC-IAM-02] %s with a wrong CSRF token is 403',
    async (method) => {
      const { cookie, csrf } = await login(app, idp);
      const res = await app.inject({
        method,
        url: '/api/v1/policies/p-1',
        headers: { cookie, 'x-csrf-token': `${csrf}x` },
      });
      expect(res.statusCode).toBe(403);
    },
  );

  it('[AC-IAM-02] session mutation with the right CSRF token is forwarded', async () => {
    const { cookie, csrf } = await login(app, idp);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/quotes',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      payload: { productId: 'x' },
    });
    expect(res.statusCode).toBe(200);
    expect(up.last('quote')!.bodyBytes).toBe(JSON.stringify({ productId: 'x' }).length);
  });

  it('[AC-IAM-02] GET with a session needs no CSRF token', async () => {
    const { cookie } = await login(app, idp);
    expect((await app.inject({ method: 'GET', url: '/api/v1/quotes', headers: { cookie } })).statusCode).toBe(
      200,
    );
  });
});

describe('header allow-lists', () => {
  it('[AC-IAM-02] forwards only allow-listed request headers (never cookies)', async () => {
    const { cookie, csrf } = await login(app, idp);
    await app.inject({
      method: 'POST',
      url: '/api/v1/payments',
      headers: {
        cookie: `${cookie}; other=1`,
        'x-csrf-token': csrf,
        'content-type': 'application/json',
        accept: 'application/json',
        'idempotency-key': 'key-1234567890abcdef',
        'if-match': '"2"',
        'x-correlation-id': 'corr-12345678',
        'x-forwarded-for': '6.6.6.6',
        'x-evil': '1',
      },
      payload: {},
    });
    const h = up.last('payments')!.headers;
    expect(h.cookie).toBeUndefined();
    expect(h['x-csrf-token']).toBeUndefined();
    expect(h['x-evil']).toBeUndefined();
    expect(h['x-forwarded-for']).toBeUndefined();
    expect(h['idempotency-key']).toBe('key-1234567890abcdef');
    expect(h['if-match']).toBe('"2"');
    expect(h['accept']).toBe('application/json');
    expect(h['x-correlation-id']).toBe('corr-12345678');
    expect(h['traceparent']).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });

  it('[AC-ERR-01] generates a correlation id when missing or invalid and keeps the incoming trace id', async () => {
    const traceId = 'a'.repeat(32);
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/claims',
      headers: {
        authorization: bearer,
        'x-correlation-id': 'bad id!',
        traceparent: `00-${traceId}-${'b'.repeat(16)}-01`,
      },
    });
    const cid = String(res.headers['x-correlation-id']);
    expect(cid).toMatch(/^[0-9a-f-]{36}$/);
    expect(up.last('claims')!.headers['x-correlation-id']).toBe(cid);
    expect(String(up.last('claims')!.headers.traceparent)).toMatch(new RegExp(`^00-${traceId}-`));
  });

  it('[AC-DOC-04] passes through download headers and strips everything else', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/documents/d-1/content',
      headers: { authorization: bearer },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="policy.pdf"');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['etag']).toBe('"3"');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.headers['x-internal-secret']).toBeUndefined();
    expect(res.body).toBe('%PDF-1.7 fake');
  });

  it('[AC-PAY-02] passes through Idempotent-Replayed', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/payments/replayed',
      headers: { authorization: bearer },
    });
    expect(res.headers['idempotent-replayed']).toBe('true');
  });
});

describe('path safety', () => {
  it.each(['/api/v1/claims/..%2fusers', '/api/v1/claims/a%2Fb', '/api/v1/claims/a%5cb', '/api/v1/claims//x'])(
    '[AC-ERR-01] rejects %s with 400',
    async (url) => {
      const res = await app.inject({ method: 'GET', url, headers: { authorization: bearer } });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_FAILED');
      expect(up.last('claims')).toBeUndefined();
    },
  );

  it.each(['/api/v1/claims/%2e%2e/users', '/api/v1/claims/./x'])(
    '[AC-ERR-01] rejects raw dot-segment path %s with 400',
    async (url) => {
      const res = await rawGet(url);
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).code).toBe('VALIDATION_FAILED');
      expect(up.last('claims')).toBeUndefined();
    },
  );

  it('[AC-ERR-01] rejects a raw ../ traversal sent over the wire', async () => {
    const res = await rawGet('/api/v1/claims/../users');
    expect(res.statusCode).toBe(400);
    expect(up.last('identity')).toBeUndefined();
  });
});

describe('body limits', () => {
  it('[AC-DOC-03] accepts uploads above 1 MiB on /api/v1/documents (limit 11 MiB)', async () => {
    const payload = Buffer.alloc(10 * 1024 * 1024 + 512, 1);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: bearer, 'content-type': 'multipart/form-data; boundary=x' },
      payload,
    });
    expect(res.statusCode).toBe(200);
    expect(up.last('notification')!.bodyBytes).toBe(payload.length);
    expect(String(up.last('notification')!.headers['content-type'])).toBe('multipart/form-data; boundary=x');
  });

  it('[AC-ERR-01] rejects bodies over 1 MiB elsewhere with 413', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/claims',
      headers: { authorization: bearer, 'content-type': 'application/json' },
      payload: Buffer.alloc(1024 * 1024 + 1, 32),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('[AC-ERR-01] rejects an oversized chunked body (no content-length) with 413', async () => {
    const chunks = Array.from({ length: 12 }, () => Buffer.alloc(1024 * 1024, 1));
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/documents',
      headers: { authorization: bearer, 'content-type': 'application/octet-stream' },
      payload: Readable.from(chunks),
    });
    expect(res.statusCode).toBe(413);
  });
});

describe('upstream failures', () => {
  it('[AC-ERR-01] an upstream timeout is 504 DEPENDENCY_UNAVAILABLE', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/claims/slow',
      headers: { authorization: bearer },
    });
    expect(res.statusCode).toBe(504);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.json()).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', status: 504 });
  });

  it('[AC-ERR-01] an unreachable upstream is 503 DEPENDENCY_UNAVAILABLE', async () => {
    const gw = await buildGateway({ env: gatewayEnv(up, idp, { PAYMENTS_URL: 'http://127.0.0.1:9' }) });
    const res = await gw.inject({
      method: 'GET',
      url: '/api/v1/invoices',
      headers: { authorization: bearer },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', status: 503 });
    const deps = await gw.inject({ method: 'GET', url: '/health/dependencies' });
    expect(deps.statusCode).toBe(503);
    expect(deps.json().dependencies).toMatchObject({ payments: 'fail', claims: 'ok' });
    await gw.close();
  });
});

describe('identity passthrough', () => {
  it('[AC-IAM-02] proxies /.well-known/* to identity', async () => {
    const res = await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' });
    expect(res.json()).toEqual({ issuer: PUBLIC_BASE_URL });
  });

  it('[AC-IAM-02] serves the identity login page with its cookies and a usable CSP', async () => {
    const res = await app.inject({ method: 'GET', url: '/oauth/login?x=1' });
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(String(res.headers['set-cookie'])).toMatch(/idp_csrf=abc/);
    expect(String(res.headers['content-security-policy'])).toMatch(/default-src 'self'/);
  });

  it('[AC-IAM-02] form posts keep identity cookies, drop gateway cookies and get public redirects', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/oauth/login',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: 'idp_csrf=abc; insure_sid=secret; insure_login=b',
      },
      payload: 'email=a%40b.c&password=x',
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers['x-seen-cookie']).toBeUndefined(); // not on the allow-list
    expect(res.headers.location).toBe(`${PUBLIC_BASE_URL}/oauth/authorize?resume=1`);
  });
});

describe('hardening', () => {
  it('[AC-ERR-01] every response carries x-correlation-id (health, 404, problem)', async () => {
    for (const url of ['/health/live', '/nope', '/api/v1/claims']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.headers['x-correlation-id']).toBeTruthy();
    }
  });

  it('[AC-IAM-02] sets strict security headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/session' });
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
    expect(res.headers['strict-transport-security']).toMatch(/max-age=31536000/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('[AC-IAM-02] CORS allows only configured origins, with credentials', async () => {
    const ok = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/claims',
      headers: {
        origin: PUBLIC_BASE_URL,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-csrf-token',
      },
    });
    expect(ok.headers['access-control-allow-origin']).toBe(PUBLIC_BASE_URL);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');
    const bad = await app.inject({
      method: 'GET',
      url: '/auth/session',
      headers: { origin: 'https://evil.example' },
    });
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('[AC-OBS-01] exposes health and Prometheus metrics', async () => {
    expect((await app.inject({ method: 'GET', url: '/health/live' })).json()).toEqual({
      status: 'ok',
      service: 'gateway',
    });
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/health/dependencies' })).json().status).toBe('ok');
    const metrics = (await app.inject({ method: 'GET', url: '/metrics' })).body;
    for (const name of [
      'http_server_request_duration_seconds',
      'gateway_upstream_errors_total',
      'security_auth_failures_total',
      'gateway_session_refreshes_total',
    ]) {
      expect(metrics).toContain(name);
    }
    expect(metrics).toMatch(/route_group="api:claims"/);
  });
});

describe('rate limiting', () => {
  it('[AC-IAM-02] /auth/login has a stricter per-IP limit', async () => {
    const gw = await buildGateway({ env: gatewayEnv(up, idp, { RATE_LIMIT_AUTH_PER_MINUTE: '2' }) });
    const codes = [];
    for (let i = 0; i < 3; i++)
      codes.push((await gw.inject({ method: 'GET', url: '/auth/login' })).statusCode);
    expect(codes).toEqual([302, 302, 429]);
    const res = await gw.inject({ method: 'GET', url: '/auth/login' });
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.json().code).toBe('RATE_LIMITED');
    await gw.close();
  });

  it('[AC-IAM-01] registrations use the stricter limit', async () => {
    const gw = await buildGateway({ env: gatewayEnv(up, idp, { RATE_LIMIT_AUTH_PER_MINUTE: '1' }) });
    const send = () =>
      gw.inject({
        method: 'POST',
        url: '/api/v1/registrations',
        headers: { 'content-type': 'application/json' },
        payload: {},
      });
    expect((await send()).statusCode).toBe(200);
    expect((await send()).statusCode).toBe(429);
    await gw.close();
  });

  it('[AC-ERR-01] API calls are limited per minute', async () => {
    const gw = await buildGateway({ env: gatewayEnv(up, idp, { RATE_LIMIT_PER_MINUTE: '2' }) });
    const codes = [];
    for (let i = 0; i < 3; i++)
      codes.push(
        (await gw.inject({ method: 'GET', url: '/api/v1/claims', headers: { authorization: bearer } }))
          .statusCode,
      );
    expect(codes).toEqual([200, 200, 429]);
    expect((await gw.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200); // health is exempt
    await gw.close();
  });
});
