// Registration, own account, admin user management, invariants, assignments, events and audit endpoints.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryBroker, type EventEnvelope, type Runtime } from '@insurance/service-kit';
import { createTestAuth, type TestAuth } from '@insurance/service-kit/testing';
import type { FastifyInstance } from 'fastify';
import { buildService } from '../src/app.js';
import type { Config } from '../src/config.js';
import { verifyPassword } from '../src/domain/password.js';
import { IDS, login, SEED_PASSWORD, serviceEnv } from './helpers.js';

let app: FastifyInstance;
let runtime: Runtime<Config>;
let broker: InMemoryBroker;
let auth: TestAuth;
const tokens: Record<string, string> = {};

beforeAll(async () => {
  auth = await createTestAuth();
  broker = new InMemoryBroker();
  ({ app, runtime } = await buildService({ env: serviceEnv(), broker, verifier: auth.verifier }));
  tokens.admin = await auth.token({ userId: IDS.admin, role: 'admin' });
  tokens.alice = await auth.token({ userId: IDS.alice, role: 'agent' });
  tokens.bob = await auth.token({ userId: IDS.bob, role: 'agent' });
  tokens.carol = await auth.token({ userId: IDS.carol, role: 'client' });
});
afterAll(async () => {
  await app.close();
  await runtime.db.close();
});
beforeEach(async () => {
  await runtime.relay.flush();
  broker.published.length = 0;
});

type Who = 'admin' | 'alice' | 'bob' | 'carol';
const call = (
  who: Who,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload?: object,
  headers: Record<string, string> = {},
) =>
  app.inject({
    method,
    url,
    ...(payload ? { payload } : {}),
    headers: { authorization: `Bearer ${tokens[who]}`, ...headers },
  });

async function events(): Promise<EventEnvelope[]> {
  await runtime.relay.flush();
  return broker.published.filter((e) => e.eventType === 'IdentityChanged');
}

async function createUser(role: 'client' | 'agent' | 'admin', name: string = role) {
  const res = await call('admin', 'POST', '/v1/users', {
    email: `${name}-${randomUUID().slice(0, 8)}@example.test`,
    password: 'Initial-Passw0rd',
    role,
    displayName: `New ${name}`,
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; email: string; version: number };
}

describe('registration', () => {
  it('[AC-IAM-01][AC-IAM-11] registers a client with a lower-cased email and emits IdentityChanged(created)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/registrations',
      payload: { email: 'New.Person@Example.TEST', password: 'Str0ng-Password', displayName: 'New Person' },
    });
    expect(res.statusCode).toBe(201);
    const user = res.json();
    expect(user).toMatchObject({
      email: 'new.person@example.test',
      role: 'client',
      status: 'active',
      version: 1,
    });
    expect(user.passwordHash).toBeUndefined();
    const [event] = await events();
    expect(event).toMatchObject({
      aggregateId: user.id,
      aggregateVersion: 1,
      payload: { change: 'created', role: 'client' },
    });

    // The registered user can sign in.
    expect((await login(app, 'new.person@example.test', 'Str0ng-Password')).code).toBeTruthy();
  });

  it('[AC-IAM-01] duplicate email (any case) => 409', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/registrations',
      payload: { email: 'CAROL.client@insure.local', password: 'Str0ng-Password', displayName: 'Dup' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('CONFLICT');
  });

  it('[AC-IAM-01] weak passwords and unknown fields => 400', async () => {
    const attempts = [
      { email: 'w1@example.test', password: 'Sh0rt!', displayName: 'W' },
      { email: 'w2@example.test', password: 'alllowercaseletters', displayName: 'W' },
      { email: 'w3@example.test', password: 'onlylower123456', displayName: 'W' },
      { email: 'Same.Email1@example.test', password: 'Same.Email1@example.test', displayName: 'W' },
      { email: 'w4@example.test', password: 'Str0ng-Password', displayName: 'W', role: 'admin' },
      { email: 'not-an-email', password: 'Str0ng-Password', displayName: 'W' },
    ];
    for (const payload of attempts) {
      const res = await app.inject({ method: 'POST', url: '/v1/registrations', payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      expect(res.json().code).toBe('VALIDATION_FAILED');
    }
  });
});

describe('own account', () => {
  it('[AC-IAM-11] GET/PATCH /v1/me updates the display name, bumps version and honours If-Match', async () => {
    const me = await call('carol', 'GET', '/v1/me');
    expect(me.statusCode).toBe(200);
    expect(me.headers.etag).toBe(`"${me.json().version}"`);
    const version = me.json().version as number;

    const stale = await call(
      'carol',
      'PATCH',
      '/v1/me',
      { displayName: 'Carol C.' },
      { 'if-match': `"${version - 1}"` },
    );
    expect(stale.statusCode).toBe(409);

    const ok = await call(
      'carol',
      'PATCH',
      '/v1/me',
      { displayName: 'Carol C.' },
      { 'if-match': `"${version}"` },
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ displayName: 'Carol C.', version: version + 1 });
    const [event] = await events();
    expect(event).toMatchObject({
      aggregateVersion: version + 1,
      payload: { change: 'updated', displayName: 'Carol C.' },
    });

    expect((await call('carol', 'PATCH', '/v1/me', { displayName: 'X', role: 'admin' })).statusCode).toBe(
      400,
    );
  });

  it('[AC-IAM-03] password change requires the current password, applies the policy and revokes refresh tokens', async () => {
    const user = await createUser('client', 'pw');
    const token = await auth.token({ userId: user.id, role: 'client' });
    const post = (payload: object) =>
      app.inject({
        method: 'POST',
        url: '/v1/me/password',
        payload,
        headers: { authorization: `Bearer ${token}` },
      });

    expect(
      (await post({ currentPassword: 'Wrong-Passw0rd!', newPassword: 'Another-Passw0rd' })).statusCode,
    ).toBe(400);
    expect((await post({ currentPassword: 'Initial-Passw0rd', newPassword: 'weak' })).statusCode).toBe(400);

    await runtime.db.query(
      `INSERT INTO refresh_token_families (id, user_id, client_id, scope, auth_time, expires_at) VALUES ($1, $2, 'insurance-bff', 'openid', now(), now() + interval '1 hour')`,
      [randomUUID(), user.id],
    );
    const ok = await post({ currentPassword: 'Initial-Passw0rd', newPassword: 'Another-Passw0rd' });
    expect(ok.statusCode).toBe(204);
    const row = await runtime.db.one<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [user.id],
    );
    expect(row!.password_hash).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifyPassword('Another-Passw0rd', row!.password_hash)).toBe(true);
    const open = await runtime.db.query(
      'SELECT 1 FROM refresh_token_families WHERE user_id = $1 AND revoked_at IS NULL',
      [user.id],
    );
    expect(open).toHaveLength(0);
  });
});

describe('admin user management', () => {
  it('[AC-IAM-07] lists users with filters, sorting and pagination', async () => {
    const page = await call('admin', 'GET', '/v1/users?role=client&status=suspended');
    expect(page.statusCode).toBe(200);
    expect(page.json().data.map((u: { id: string }) => u.id)).toEqual([IDS.sam]);

    const agents = await call('admin', 'GET', '/v1/users?role=agent&sort=-email&pageSize=1&page=2');
    expect(agents.json().page).toMatchObject({ page: 2, pageSize: 1 });
    expect(agents.json().page.totalItems).toBeGreaterThanOrEqual(2);

    const sorted = await call('admin', 'GET', '/v1/users?role=agent&sort=email');
    const emails = sorted.json().data.map((u: { email: string }) => u.email);
    expect(emails).toEqual([...emails].sort());

    const q = await call('admin', 'GET', '/v1/users?q=ERIN');
    expect(q.json().data.map((u: { id: string }) => u.id)).toEqual([IDS.erin]);
    const wildcard = await call('admin', 'GET', '/v1/users?q=%25');
    expect(wildcard.json().data).toHaveLength(0);

    expect((await call('admin', 'GET', '/v1/users?sort=password')).statusCode).toBe(400);
    expect((await call('admin', 'GET', '/v1/users?role=superuser')).statusCode).toBe(400);
    expect((await call('admin', 'GET', '/v1/users?unknown=1')).statusCode).toBe(400);
    expect((await call('admin', 'GET', '/v1/users?sort=createdAt')).statusCode).toBe(200);
    expect((await call('admin', 'GET', '/v1/users?sort=-displayName')).statusCode).toBe(200);
  });

  it('[AC-IAM-08] admin creates agent and admin accounts; duplicate => 409; Idempotency-Key replays', async () => {
    const agent = await createUser('agent');
    const [event] = await events();
    expect(event).toMatchObject({
      aggregateId: agent.id,
      payload: { change: 'created', role: 'agent', assignedClientIds: [] },
    });
    await createUser('admin');

    const body = {
      email: 'idem@example.test',
      password: 'Initial-Passw0rd',
      role: 'agent',
      displayName: 'Idem',
    };
    const headers = { 'idempotency-key': 'create-user-key-000001' };
    const first = await call('admin', 'POST', '/v1/users', body, headers);
    const second = await call('admin', 'POST', '/v1/users', body, headers);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json().id).toBe(first.json().id);
    expect(
      (await call('admin', 'POST', '/v1/users', { ...body, displayName: 'Other' }, headers)).statusCode,
    ).toBe(422);
    expect((await call('admin', 'POST', '/v1/users', body)).statusCode).toBe(409);
  });

  it('[AC-IAM-08][AC-IAM-11] changing role away from agent clears assignments everywhere', async () => {
    const agent = await createUser('agent', 'demote');
    await call('admin', 'PUT', `/v1/agents/${agent.id}/assignments`, { clientIds: [IDS.dave] });
    const res = await call('admin', 'PATCH', `/v1/users/${agent.id}`, { role: 'client' });
    expect(res.statusCode).toBe(200);
    expect(res.json().role).toBe('client');
    expect(
      await runtime.db.query('SELECT 1 FROM client_assignments WHERE agent_id = $1', [agent.id]),
    ).toHaveLength(0);
    expect(
      await runtime.db.query('SELECT 1 FROM agent_assignments WHERE agent_id = $1 AND active', [agent.id]),
    ).toHaveLength(0);
    const last = (await events()).at(-1)!;
    expect(last).toMatchObject({
      aggregateId: agent.id,
      payload: { change: 'role_changed', role: 'client' },
    });
  });

  it('[AC-IAM-10][AC-IAM-11] changing a client to another role removes them from agents and emits for the agent', async () => {
    const client = await createUser('client', 'promote');
    const agent = await createUser('agent', 'holder');
    await call('admin', 'PUT', `/v1/agents/${agent.id}/assignments`, { clientIds: [client.id, IDS.dave] });
    await events();
    broker.published.length = 0;
    expect((await call('admin', 'PATCH', `/v1/users/${client.id}`, { role: 'agent' })).statusCode).toBe(200);
    const evs = await events();
    const agentEvent = evs.find((e) => e.aggregateId === agent.id);
    expect(agentEvent?.payload).toMatchObject({
      change: 'assignment_changed',
      assignedClientIds: [IDS.dave],
    });
  });

  it('[AC-IAM-09] status machine: suspend, reactivate, deactivate (terminal)', async () => {
    const user = await createUser('client', 'status');
    const set = (status: string) =>
      call('admin', 'POST', `/v1/users/${user.id}/status`, { status, reason: 'test' });

    const suspended = await set('suspended');
    expect(suspended.json()).toMatchObject({ status: 'suspended', statusReason: 'test' });
    const projection = await runtime.db.one<{ status: string }>(
      'SELECT status FROM account_status WHERE user_id = $1',
      [user.id],
    );
    expect(projection!.status).toBe('suspended');
    expect((await set('suspended')).json().code).toBe('INVALID_STATE_TRANSITION');
    expect((await set('active')).json().status).toBe('active');
    expect((await set('deactivated')).json().status).toBe('deactivated');
    const back = await set('active');
    expect(back.statusCode).toBe(409);
    expect(back.json().code).toBe('INVALID_STATE_TRANSITION');
    expect((await call('admin', 'PATCH', `/v1/users/${user.id}`, { displayName: 'Zombie' })).statusCode).toBe(
      409,
    );

    const changes = (await events())
      .filter((e) => e.aggregateId === user.id)
      .map((e) => (e.payload as { status: string }).status);
    expect(changes).toEqual(['active', 'suspended', 'active', 'deactivated']);
    expect((await set('bogus')).statusCode).toBe(400);
  });

  it('[AC-IAM-09][AC-AUTHZ-03] an admin cannot change their own role or status (403, audited)', async () => {
    const role = await call('admin', 'PATCH', `/v1/users/${IDS.admin}`, { role: 'agent' });
    expect(role.statusCode).toBe(403);
    const status = await call('admin', 'POST', `/v1/users/${IDS.admin}/status`, {
      status: 'suspended',
      reason: 'x',
    });
    expect(status.statusCode).toBe(403);
    const denied = await runtime.db.query(
      `SELECT 1 FROM audit_log WHERE resource_id = $1 AND outcome = 'denied'`,
      [IDS.admin],
    );
    expect(denied.length).toBeGreaterThanOrEqual(2);
    // Own display name is fine.
    expect(
      (await call('admin', 'PATCH', `/v1/users/${IDS.admin}`, { displayName: 'Chief Admin' })).statusCode,
    ).toBe(200);
  });

  it('[AC-IAM-09] the last active admin cannot be demoted, suspended or deactivated', async () => {
    // A caller whose account is not in this database (e.g. break-glass operator) acting on the only active admin.
    const fresh = await buildService({
      env: serviceEnv(),
      broker: new InMemoryBroker(),
      verifier: auth.verifier,
    });
    try {
      const operator = await auth.token({ userId: randomUUID(), role: 'admin' });
      const headers = { authorization: `Bearer ${operator}` };
      const demote = await fresh.app.inject({
        method: 'PATCH',
        url: `/v1/users/${IDS.admin}`,
        payload: { role: 'agent' },
        headers,
      });
      expect(demote.statusCode).toBe(409);
      for (const status of ['suspended', 'deactivated']) {
        const res = await fresh.app.inject({
          method: 'POST',
          url: `/v1/users/${IDS.admin}/status`,
          payload: { status, reason: 'x' },
          headers,
        });
        expect(res.statusCode).toBe(409);
        expect(res.json().code).toBe('CONFLICT');
      }
      // With a second active admin the change is allowed.
      const second = await fresh.app.inject({
        method: 'POST',
        url: '/v1/users',
        payload: {
          email: 'second.admin@example.test',
          password: 'Initial-Passw0rd',
          role: 'admin',
          displayName: 'Second',
        },
        headers,
      });
      expect(second.statusCode).toBe(201);
      const ok = await fresh.app.inject({
        method: 'POST',
        url: `/v1/users/${IDS.admin}/status`,
        payload: { status: 'suspended', reason: 'x' },
        headers,
      });
      expect(ok.statusCode).toBe(200);
    } finally {
      await fresh.app.close();
      await fresh.runtime.db.close();
    }
  });

  it('[AC-IAM-08] PATCH validation: empty body, unknown user, If-Match mismatch', async () => {
    expect((await call('admin', 'PATCH', `/v1/users/${IDS.dave}`, {})).statusCode).toBe(400);
    expect((await call('admin', 'PATCH', `/v1/users/${randomUUID()}`, { displayName: 'X' })).statusCode).toBe(
      404,
    );
    expect((await call('admin', 'PATCH', `/v1/users/not-a-uuid`, { displayName: 'X' })).statusCode).toBe(400);
    expect(
      (await call('admin', 'PATCH', `/v1/users/${IDS.dave}`, { displayName: 'X' }, { 'if-match': '"999"' }))
        .statusCode,
    ).toBe(409);
    expect((await call('admin', 'GET', `/v1/users/${randomUUID()}`)).statusCode).toBe(404);
  });
});

describe('assignments', () => {
  it('[AC-IAM-10][AC-IAM-11] admin replaces an agent assignment set; event carries the full list', async () => {
    const agent = await createUser('agent', 'assign');
    const res = await call('admin', 'PUT', `/v1/agents/${agent.id}/assignments`, {
      clientIds: [IDS.carol, IDS.erin],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ agentId: agent.id, version: agent.version + 1 });
    expect([...res.json().clientIds].sort()).toEqual([IDS.carol, IDS.erin].sort());
    const last = (await events()).at(-1)!;
    expect(last).toMatchObject({
      aggregateId: agent.id,
      aggregateVersion: agent.version + 1,
      payload: { change: 'assignment_changed' },
    });
    expect([...(last.payload as { assignedClientIds: string[] }).assignedClientIds].sort()).toEqual(
      [IDS.carol, IDS.erin].sort(),
    );

    // Same set again is a no-op (no event, no version bump).
    const eventCount = (await events()).length;
    const again = await call('admin', 'PUT', `/v1/agents/${agent.id}/assignments`, {
      clientIds: [IDS.erin, IDS.carol],
    });
    expect(again.json().version).toBe(agent.version + 1);
    expect(await events()).toHaveLength(eventCount);

    const shrink = await call('admin', 'PUT', `/v1/agents/${agent.id}/assignments`, {
      clientIds: [IDS.erin],
    });
    expect(shrink.json().clientIds).toEqual([IDS.erin]);
    const read = await call('admin', 'GET', `/v1/agents/${agent.id}/assignments`);
    expect(read.json().clients).toEqual([
      { id: IDS.erin, email: 'erin.client@insure.local', displayName: 'Erin Client', status: 'active' },
    ]);
  });

  it('[AC-IAM-10] only client users can be assigned; target must be an agent', async () => {
    const bad = await call('admin', 'PUT', `/v1/agents/${IDS.alice}/assignments`, {
      clientIds: [IDS.carol, IDS.bob, randomUUID()],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().errors.map((e: { path: string }) => e.path)).toEqual(['clientIds.1', 'clientIds.2']);
    expect(
      (await call('admin', 'PUT', `/v1/agents/${IDS.carol}/assignments`, { clientIds: [] })).statusCode,
    ).toBe(404);
    expect(
      (
        await call('admin', 'PUT', `/v1/agents/${IDS.alice}/assignments`, {
          clientIds: [IDS.carol, IDS.carol],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await call(
          'admin',
          'PUT',
          `/v1/agents/${IDS.alice}/assignments`,
          { clientIds: [] },
          { 'if-match': '"999"' },
        )
      ).statusCode,
    ).toBe(409);
  });

  it('[AC-IAM-10] agents read their own assignments via /v1/me/assignments and /v1/agents/{self}', async () => {
    const mine = await call('bob', 'GET', '/v1/me/assignments');
    expect(mine.statusCode).toBe(200);
    expect(mine.json().clientIds).toEqual([IDS.erin]);
    expect((await call('bob', 'GET', `/v1/agents/${IDS.bob}/assignments`)).json().clientIds).toEqual([
      IDS.erin,
    ]);
  });
});

describe('roles, security events and audit logs', () => {
  it('[AC-IAM-12][AC-AUD-03] admins list security events (failed logins, lockouts, denials)', async () => {
    await login(app, 'dave.client@insure.local', 'Wrong-Passw0rd!');
    await call('carol', 'POST', `/v1/users/${IDS.erin}/status`, { status: 'suspended', reason: 'x' });
    const res = await call('admin', 'GET', '/v1/security-events?pageSize=100');
    expect(res.statusCode).toBe(200);
    const actions = res
      .json()
      .data.map((e: { action: string; outcome: string }) => `${e.action}:${e.outcome}`);
    expect(actions).toContain('LOGIN_FAILED:failure');
    expect(actions).toContain('USER_STATUS_CHANGED:denied');
    expect(res.json().data.every((e: { action: string }) => e.action !== 'USER_CREATED')).toBe(true);

    const filtered = await call('admin', 'GET', '/v1/security-events?action=LOGIN_FAILED&sort=occurredAt');
    expect(filtered.json().data.every((e: { action: string }) => e.action === 'LOGIN_FAILED')).toBe(true);
    expect((await call('admin', 'GET', '/v1/security-events?action=USER_CREATED')).statusCode).toBe(400);
  });

  it('[AC-AUD-01][AC-AUD-02] audit logs record admin mutations with correlation IDs and are filterable', async () => {
    const created = await call(
      'admin',
      'POST',
      '/v1/users',
      {
        email: 'audited@example.test',
        password: 'Initial-Passw0rd',
        role: 'client',
        displayName: 'Audited',
      },
      { 'x-correlation-id': 'corr-audit-0001' },
    );
    const res = await call(
      'admin',
      'GET',
      `/v1/audit-logs?action=USER_CREATED&actorId=${IDS.admin}&outcome=success`,
    );
    expect(res.statusCode).toBe(200);
    const entry = res.json().data.find((e: { resourceId: string }) => e.resourceId === created.json().id);
    expect(entry).toMatchObject({
      actorRole: 'admin',
      resourceType: 'user',
      correlationId: 'corr-audit-0001',
    });
    expect((await call('admin', 'GET', '/v1/audit-logs?sort=-nope')).statusCode).toBe(400);
  });

  it('[AC-IAM-08] GET /v1/roles returns the role -> permission matrix to any signed-in user', async () => {
    const res = await call('carol', 'GET', '/v1/roles');
    expect(res.statusCode).toBe(200);
    expect(res.json().data.map((r: { role: string }) => r.role)).toEqual(['client', 'agent', 'admin']);
  });

  it('[AC-IAM-02] seed is idempotent and refuses to run without SEED_PASSWORD', async () => {
    const { seed } = await import('../src/seed.js');
    expect(await seed(runtime.db, { NODE_ENV: 'test', SEED_PASSWORD })).toBe(0);
    await expect(seed(runtime.db, { NODE_ENV: 'test' })).rejects.toThrow(/SEED_PASSWORD/);
    await expect(seed(runtime.db, { NODE_ENV: 'production', SEED_PASSWORD })).rejects.toThrow(/production/);
  });
});
