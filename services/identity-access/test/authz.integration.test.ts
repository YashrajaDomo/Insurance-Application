// Authorization matrix for identity-access: 401 without a token, 403 for wrong roles, 404 across accounts,
// admin allowed, suspended accounts rejected and assignment removal revoking agent access.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AccessPolicy, InMemoryBroker, type Runtime } from '@insurance/service-kit';
import { createTestAuth, type TestAuth } from '@insurance/service-kit/testing';
import type { FastifyInstance } from 'fastify';
import { buildService } from '../src/app.js';
import type { Config } from '../src/config.js';
import { IDS, serviceEnv } from './helpers.js';

let app: FastifyInstance;
let runtime: Runtime<Config>;
let auth: TestAuth;

beforeAll(async () => {
  auth = await createTestAuth();
  ({ app, runtime } = await buildService({
    env: serviceEnv(),
    broker: new InMemoryBroker(),
    verifier: auth.verifier,
  }));
});
afterAll(async () => {
  await app.close();
  await runtime.db.close();
});

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';
const ENDPOINTS: [Method, string, object?][] = [
  ['GET', '/v1/me'],
  ['PATCH', '/v1/me', { displayName: 'X' }],
  ['POST', '/v1/me/password', { currentPassword: 'x', newPassword: 'Another-Passw0rd' }],
  ['GET', '/v1/me/assignments'],
  ['GET', '/v1/users'],
  [
    'POST',
    '/v1/users',
    { email: 'a@b.test', password: 'Initial-Passw0rd', role: 'client', displayName: 'A' },
  ],
  ['GET', `/v1/users/${IDS.erin}`],
  ['PATCH', `/v1/users/${IDS.erin}`, { displayName: 'X' }],
  ['POST', `/v1/users/${IDS.erin}/status`, { status: 'suspended', reason: 'x' }],
  ['GET', `/v1/agents/${IDS.alice}/assignments`],
  ['PUT', `/v1/agents/${IDS.alice}/assignments`, { clientIds: [] }],
  ['GET', '/v1/roles'],
  ['GET', '/v1/security-events'],
  ['GET', '/v1/audit-logs'],
];

/** Admin-only operations (403 for client and agent). */
const ADMIN_ONLY = ENDPOINTS.filter(
  ([method, url]) =>
    ['/v1/users', '/v1/security-events', '/v1/audit-logs'].some((p) => url.startsWith(p)) ||
    (method === 'PUT' && url.startsWith('/v1/agents/')),
);

const send = (token: string | undefined, [method, url, payload]: [Method, string, object?]) =>
  app.inject({
    method,
    url,
    ...(payload ? { payload } : {}),
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

describe('identity-access authorization matrix', () => {
  it('[AC-AUTHZ-01] every /v1 endpoint except registration requires a valid access token', async () => {
    for (const ep of ENDPOINTS) {
      const res = await send(undefined, ep);
      expect(res.statusCode, `${ep[0]} ${ep[1]}`).toBe(401);
      expect(res.json().code).toBe('UNAUTHENTICATED');
    }
    const expired = await auth.token({ userId: IDS.admin, role: 'admin' }, { expiresIn: '-1m' });
    expect((await send(expired, ['GET', '/v1/users'])).statusCode).toBe(401);
    const wrongAudience = await auth.token({ userId: IDS.admin, role: 'admin' }, { audience: 'other-api' });
    expect((await send(wrongAudience, ['GET', '/v1/users'])).statusCode).toBe(401);
    // Public endpoints.
    expect((await app.inject({ method: 'GET', url: '/.well-known/jwks.json' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/registrations', payload: {} })).statusCode).toBe(
      400,
    );
  });

  it('[AC-AUTHZ-03] clients and agents get 403 on admin operations and denied mutations are audited', async () => {
    const tokens = {
      client: await auth.token({ userId: IDS.carol, role: 'client' }),
      agent: await auth.token({ userId: IDS.alice, role: 'agent' }),
    };
    for (const [who, token] of Object.entries(tokens)) {
      for (const ep of ADMIN_ONLY) {
        const res = await send(token, ep);
        expect(res.statusCode, `${who} ${ep[0]} ${ep[1]}`).toBe(403);
        expect(res.json().code).toBe('FORBIDDEN');
      }
    }
    const denied = await runtime.db.query(
      `SELECT action FROM audit_log WHERE outcome = 'denied' AND actor_id IN ($1, $2)`,
      [IDS.carol, IDS.alice],
    );
    // POST users, PATCH user, POST status, PUT assignments for each of the two callers.
    expect(denied).toHaveLength(8);
    // Clients cannot read agent assignments or use the agent-only endpoint.
    expect((await send(tokens.client, ['GET', `/v1/agents/${IDS.alice}/assignments`])).statusCode).toBe(403);
    expect((await send(tokens.client, ['GET', '/v1/me/assignments'])).statusCode).toBe(403);
  });

  it("[AC-AUTHZ-02][AC-AUTHZ-04] an agent cannot read another agent's assignments (404); own is allowed", async () => {
    const alice = await auth.token({ userId: IDS.alice, role: 'agent' });
    expect((await send(alice, ['GET', `/v1/agents/${IDS.bob}/assignments`])).statusCode).toBe(404);
    const own = await send(alice, ['GET', `/v1/agents/${IDS.alice}/assignments`]);
    expect(own.statusCode).toBe(200);
    expect(own.json().clientIds).not.toContain(IDS.erin);
  });

  it('[AC-AUTHZ-02] admin is allowed everywhere', async () => {
    const admin = await auth.token({ userId: IDS.admin, role: 'admin' });
    for (const ep of ENDPOINTS.filter(([m, url]) => m === 'GET' && url !== '/v1/me/assignments')) {
      const res = await send(admin, ep);
      expect(res.statusCode, `${ep[0]} ${ep[1]}`).toBe(200);
    }
  });

  it('[AC-AUTHZ-01][AC-IAM-05] a suspended account is rejected even with a valid token', async () => {
    const sam = await auth.token({ userId: IDS.sam, role: 'client' });
    const res = await send(sam, ['GET', '/v1/me']);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
  });

  it("[AC-AUTHZ-05] removing an assignment revokes the agent's access in the projection", async () => {
    const policy = new AccessPolicy(runtime.db);
    const alice = { userId: IDS.alice, role: 'agent' as const, token: '' };
    expect(await policy.canAccessClient(alice, IDS.dave)).toBe(true);
    expect(await policy.canAccessClient(alice, IDS.erin)).toBe(false);
    const admin = await auth.token({ userId: IDS.admin, role: 'admin' });
    const res = await send(admin, ['PUT', `/v1/agents/${IDS.alice}/assignments`, { clientIds: [IDS.carol] }]);
    expect(res.statusCode).toBe(200);
    expect(await policy.canAccessClient(alice, IDS.dave)).toBe(false);
    expect(await policy.canAccessClient(alice, IDS.carol)).toBe(true);
  });
});
