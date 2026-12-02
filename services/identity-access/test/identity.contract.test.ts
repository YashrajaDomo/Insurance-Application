// Contract checks: responses of every operation match contracts/openapi/identity-access.yaml and every
// produced IdentityChanged event matches its JSON schema.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryBroker, type Runtime } from '@insurance/service-kit';
import { eventContractErrors, openApiResponseErrors } from '@insurance/service-kit/testing';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildService } from '../src/app.js';
import type { Config } from '../src/config.js';
import {
  authorizeQuery,
  basicAuth,
  IDS,
  login,
  openLoginForm,
  REDIRECT_URI,
  SEED_PASSWORD,
  serviceEnv,
  signIn,
  tokenRequest,
} from './helpers.js';

let app: FastifyInstance;
let runtime: Runtime<Config>;
let broker: InMemoryBroker;
let admin: string;
let agent: string;
let client: string;

beforeAll(async () => {
  broker = new InMemoryBroker();
  ({ app, runtime } = await buildService({ env: serviceEnv(), broker }));
  admin = (await signIn(app, 'admin@insure.local')).access_token;
  agent = (await signIn(app, 'alice.agent@insure.local')).access_token;
  client = (await signIn(app, 'carol.client@insure.local')).access_token;
});
afterAll(async () => {
  await app.close();
  await runtime.db.close();
});

async function expectContract(method: string, path: string, res: LightMyRequestResponse) {
  const isJson = String(res.headers['content-type'] ?? '').includes('json');
  const body = isJson ? res.json() : res.body;
  expect(
    await openApiResponseErrors('identity-access', method, path, res.statusCode, body),
    `${method} ${path} ${res.statusCode}`,
  ).toEqual([]);
}

const as = (token: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: object) =>
  app.inject({ method, url, ...(payload ? { payload } : {}), headers: { authorization: `Bearer ${token}` } });

describe('identity-access OpenAPI contract', () => {
  it('[AC-IAM-02] OIDC endpoints match the contract', async () => {
    await expectContract(
      'GET',
      '/.well-known/openid-configuration',
      await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' }),
    );
    await expectContract(
      'GET',
      '/.well-known/jwks.json',
      await app.inject({ method: 'GET', url: '/.well-known/jwks.json' }),
    );
    await expectContract('GET', '/oauth/authorize', (await openLoginForm(app, authorizeQuery())).res);
    await expectContract(
      'GET',
      '/oauth/authorize',
      await app.inject({ method: 'GET', url: '/oauth/authorize', query: authorizeQuery({ client_id: 'x' }) }),
    );
    await expectContract(
      'GET',
      '/oauth/authorize',
      await app.inject({
        method: 'GET',
        url: '/oauth/authorize',
        query: authorizeQuery({ response_type: 'token' }),
      }),
    );
    const ok = await login(app, 'dave.client@insure.local', SEED_PASSWORD);
    await expectContract('POST', '/oauth/authorize', ok.res);
    await expectContract(
      'POST',
      '/oauth/authorize',
      (await login(app, 'dave.client@insure.local', 'Wrong-Passw0rd!')).res,
    );

    const tokens = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code: ok.code!,
      redirect_uri: REDIRECT_URI,
      code_verifier: ok.verifier,
    });
    await expectContract('POST', '/oauth/token', tokens);
    const refreshed = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: tokens.json().refresh_token,
    });
    await expectContract('POST', '/oauth/token', refreshed);
    await expectContract(
      'POST',
      '/oauth/token',
      await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: 'nope' }),
    );
    await expectContract(
      'POST',
      '/oauth/token',
      await tokenRequest(app, { grant_type: 'refresh_token' }, basicAuth('bad-secret-value')),
    );

    const revoke = (token: string, auth = basicAuth()) =>
      app.inject({
        method: 'POST',
        url: '/oauth/revoke',
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: auth },
        payload: `token=${token}`,
      });
    await expectContract('POST', '/oauth/revoke', await revoke(refreshed.json().refresh_token));
    await expectContract('POST', '/oauth/revoke', await revoke('x', basicAuth('bad-secret-value')));

    await expectContract('GET', '/oauth/userinfo', await as(client, 'GET', '/oauth/userinfo'));
    await expectContract(
      'GET',
      '/oauth/userinfo',
      await app.inject({ method: 'GET', url: '/oauth/userinfo' }),
    );
  });

  it('[AC-IAM-01][AC-ERR-01] /v1 responses (success and problem+json) match the contract', async () => {
    const reg = (payload: object) => app.inject({ method: 'POST', url: '/v1/registrations', payload });
    await expectContract(
      'POST',
      '/v1/registrations',
      await reg({ email: 'contract@example.test', password: 'Str0ng-Password', displayName: 'C' }),
    );
    await expectContract(
      'POST',
      '/v1/registrations',
      await reg({ email: 'contract@example.test', password: 'Str0ng-Password', displayName: 'C' }),
    );
    await expectContract(
      'POST',
      '/v1/registrations',
      await reg({ email: 'weak@example.test', password: 'weak', displayName: 'C' }),
    );

    await expectContract('GET', '/v1/me', await as(client, 'GET', '/v1/me'));
    await expectContract('GET', '/v1/me', await app.inject({ method: 'GET', url: '/v1/me' }));
    await expectContract('PATCH', '/v1/me', await as(client, 'PATCH', '/v1/me', { displayName: 'Carol' }));
    await expectContract('PATCH', '/v1/me', await as(client, 'PATCH', '/v1/me', {}));
    await expectContract(
      'POST',
      '/v1/me/password',
      await as(client, 'POST', '/v1/me/password', {
        currentPassword: 'nope',
        newPassword: 'Another-Passw0rd',
      }),
    );
    await expectContract('GET', '/v1/me/assignments', await as(agent, 'GET', '/v1/me/assignments'));
    await expectContract('GET', '/v1/me/assignments', await as(client, 'GET', '/v1/me/assignments'));

    await expectContract('GET', '/v1/users', await as(admin, 'GET', '/v1/users?role=client&sort=-createdAt'));
    await expectContract('GET', '/v1/users', await as(client, 'GET', '/v1/users'));
    await expectContract('GET', '/v1/users', await as(admin, 'GET', '/v1/users?sort=bad'));
    const created = await as(admin, 'POST', '/v1/users', {
      email: 'c2@example.test',
      password: 'Initial-Passw0rd',
      role: 'agent',
      displayName: 'C2',
    });
    await expectContract('POST', '/v1/users', created);
    await expectContract(
      'POST',
      '/v1/users',
      await as(admin, 'POST', '/v1/users', {
        email: 'c2@example.test',
        password: 'Initial-Passw0rd',
        role: 'agent',
        displayName: 'C2',
      }),
    );
    const newId = created.json().id as string;
    await expectContract('GET', '/v1/users/{id}', await as(admin, 'GET', `/v1/users/${newId}`));
    await expectContract(
      'GET',
      '/v1/users/{id}',
      await as(admin, 'GET', `/v1/users/${IDS.admin.replace('1', '9')}`),
    );
    await expectContract(
      'PATCH',
      '/v1/users/{id}',
      await as(admin, 'PATCH', `/v1/users/${newId}`, { displayName: 'C2b' }),
    );
    await expectContract(
      'PATCH',
      '/v1/users/{id}',
      await as(admin, 'PATCH', `/v1/users/${IDS.admin}`, { role: 'agent' }),
    );
    await expectContract(
      'PUT',
      '/v1/agents/{agentId}/assignments',
      await as(admin, 'PUT', `/v1/agents/${newId}/assignments`, { clientIds: [IDS.dave] }),
    );
    await expectContract(
      'PUT',
      '/v1/agents/{agentId}/assignments',
      await as(admin, 'PUT', `/v1/agents/${newId}/assignments`, { clientIds: [IDS.bob] }),
    );
    await expectContract(
      'GET',
      '/v1/agents/{agentId}/assignments',
      await as(admin, 'GET', `/v1/agents/${newId}/assignments`),
    );
    await expectContract(
      'GET',
      '/v1/agents/{agentId}/assignments',
      await as(agent, 'GET', `/v1/agents/${newId}/assignments`),
    );
    await expectContract(
      'POST',
      '/v1/users/{id}/status',
      await as(admin, 'POST', `/v1/users/${newId}/status`, { status: 'deactivated', reason: 'done' }),
    );
    await expectContract(
      'POST',
      '/v1/users/{id}/status',
      await as(admin, 'POST', `/v1/users/${newId}/status`, { status: 'active', reason: 'undo' }),
    );
    await expectContract('GET', '/v1/roles', await as(client, 'GET', '/v1/roles'));
    await expectContract('GET', '/v1/security-events', await as(admin, 'GET', '/v1/security-events'));
    await expectContract('GET', '/v1/security-events', await as(agent, 'GET', '/v1/security-events'));
    await expectContract('GET', '/v1/audit-logs', await as(admin, 'GET', '/v1/audit-logs?sort=action'));
    await expectContract('GET', '/v1/audit-logs', await as(agent, 'GET', '/v1/audit-logs'));
  });

  it('[AC-EVT-04][AC-IAM-11] every produced IdentityChanged event validates against its schema', async () => {
    await runtime.relay.flush();
    const produced = broker.published.filter((e) => e.producer === 'identity-access');
    expect(produced.length).toBeGreaterThan(10);
    const changes = new Set(produced.map((e) => (e.payload as { change: string }).change));
    expect([...changes].sort()).toEqual(['assignment_changed', 'created', 'status_changed', 'updated']);
    for (const event of produced) expect(await eventContractErrors(event), event.eventId).toEqual([]);
    // Seed events: alice carries her full assignment list.
    const aliceSeed = produced.find((e) => e.aggregateId === IDS.alice && e.aggregateVersion === 1);
    expect([...(aliceSeed!.payload as { assignedClientIds: string[] }).assignedClientIds].sort()).toEqual(
      [IDS.carol, IDS.dave].sort(),
    );
  });
});
