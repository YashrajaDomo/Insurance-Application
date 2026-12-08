/** Integration tests for customer profiles: stub creation from IdentityChanged, reads, updates, encryption, lists. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityEvent, setup, USERS, type Harness } from './helpers.js';

let h: Harness;
const address = { line1: '1 Main St', city: 'Springfield', region: 'IL', postalCode: '62701', country: 'US' };

beforeAll(async () => {
  h = await setup();
  await h.seedIdentities();
  await h.flushEvents();
});
afterAll(() => h.close());

describe('customer profile stubs', () => {
  it('[AC-CUS-01] creates a profile stub per client from IdentityChanged and emits CustomerUpdated{created}', async () => {
    const fresh = await setup({ seed: false });
    await fresh.publish(
      identityEvent('carol', 1),
      identityEvent('alice', 1, { assignedClientIds: [] }),
      identityEvent('admin', 1),
    );
    const events = await fresh.flushEvents();
    expect(events.map((e) => [e.eventType, e.aggregateId, (e.payload as { change: string }).change])).toEqual(
      [['CustomerUpdated', USERS.carol.userId, 'created']],
    );
    expect(events[0]!.payload).toEqual({
      clientId: USERS.carol.userId,
      email: USERS.carol.email,
      fullName: 'Carol Client',
      profileComplete: false,
      change: 'created',
    });
    expect(events[0]!.actor).toEqual({ id: 'system', role: 'system' });
    const res = await fresh.call('GET', `/v1/customers/${USERS.carol.userId}`, 'admin');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      fullName: 'Carol Client',
      profileComplete: false,
      version: 1,
      dateOfBirth: null,
      nationalIdMasked: null,
      address: null,
    });
    // Agents and admins are not customers.
    expect((await fresh.call('GET', `/v1/customers/${USERS.alice.userId}`, 'admin')).status).toBe(404);
    await fresh.close();
  });

  it('[AC-EVT-02] duplicate IdentityChanged delivery creates exactly one stub and one event', async () => {
    const fresh = await setup({ seed: false });
    fresh.broker.duplicateDelivery = true;
    const ev = identityEvent('dave', 1);
    await fresh.publish(ev);
    await fresh.publish(ev);
    const events = await fresh.flushEvents();
    expect(events.filter((e) => e.eventType === 'CustomerUpdated')).toHaveLength(1);
    const rows = await fresh.runtime.db.query('SELECT client_id FROM customers');
    expect(rows).toHaveLength(1);
    await fresh.close();
  });

  it('[AC-CUS-03] newer identity versions refresh the email; stale versions are ignored', async () => {
    const fresh = await setup({ seed: false });
    await fresh.publish(identityEvent('erin', 1));
    await fresh.flushEvents();
    await fresh.publish(identityEvent('erin', 3, { email: 'erin.new@insure.local' }));
    await fresh.publish(identityEvent('erin', 2, { email: 'erin.old@insure.local' }));
    const events = await fresh.flushEvents();
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({ email: 'erin.new@insure.local', change: 'updated' });
    expect(events[0]!.aggregateVersion).toBe(2);
    const res = await fresh.call('GET', `/v1/customers/${USERS.erin.userId}`, 'admin');
    expect(res.body.email).toBe('erin.new@insure.local');
    await fresh.close();
  });
});

describe('reading profiles', () => {
  it('[AC-CUS-02] client reads own profile via /me; agents and admins cannot use /me', async () => {
    const me = await h.call('GET', '/v1/customers/me', 'carol');
    expect(me.status).toBe(200);
    expect(me.body.clientId).toBe(USERS.carol.userId);
    expect(me.body.assignedAgentIds).toEqual([USERS.alice.userId]);
    expect((await h.call('GET', '/v1/customers/me', 'alice')).status).toBe(403);
    expect((await h.call('GET', '/v1/customers/me', 'admin')).status).toBe(403);
  });

  it('[AC-CUS-04] agents see assignedAgentIds on their clients', async () => {
    const res = await h.call('GET', `/v1/customers/${USERS.dave.userId}`, 'alice');
    expect(res.status).toBe(200);
    expect(res.body.assignedAgentIds).toEqual([USERS.alice.userId]);
  });

  it('[AC-ERR-01] invalid clientId path parameter is a 400 problem with correlation id', async () => {
    const res = await h.call('GET', '/v1/customers/not-a-uuid', 'admin');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.correlationId).toBe(res.headers['x-correlation-id']);
  });
});

describe('updating profiles', () => {
  it('[AC-CUS-02] client updates own profile; sensitive fields are encrypted at rest and national ID is masked', async () => {
    const res = await h.call('PATCH', `/v1/customers/${USERS.carol.userId}`, 'carol', {
      fullName: 'Carol C. Client',
      phone: '+1 555 0100',
      dateOfBirth: '1990-04-12',
      nationalId: '123-45-6789',
      address,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      fullName: 'Carol C. Client',
      phone: '+1 555 0100',
      dateOfBirth: '1990-04-12',
      nationalIdMasked: '***-**-6789',
      address,
      profileComplete: true,
      version: 2,
    });
    expect(res.body).not.toHaveProperty('nationalId');
    const [row] = await h.runtime.db.query<Record<string, string>>(
      'SELECT date_of_birth_enc, national_id_enc, address_enc FROM customers WHERE client_id = $1',
      [USERS.carol.userId],
    );
    expect(row!.date_of_birth_enc).toMatch(/^enc:/);
    expect(row!.national_id_enc).toMatch(/^enc:/);
    expect(row!.address_enc).toMatch(/^enc:/);
    // Exact values only: bare digits like "1990" can appear by chance in ciphertext, UUIDs or timestamps.
    expect(JSON.stringify(row)).not.toMatch(/1990-04-12|123-45-6789|Springfield/);
  });

  it('[AC-CUS-03] profile updates emit CustomerUpdated without sensitive fields', async () => {
    await h.flushEvents();
    await h.call('PATCH', `/v1/customers/${USERS.carol.userId}`, 'carol', { phone: '+1 555 0199' });
    const events = await h.flushEvents();
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toEqual({
      clientId: USERS.carol.userId,
      email: USERS.carol.email,
      fullName: 'Carol C. Client',
      profileComplete: true,
      // Only a keyed one-way fingerprint of the date of birth, for KYC in claims (AC-SAF-05).
      dateOfBirthFingerprint: expect.stringMatching(/^fp:dev1:[A-Za-z0-9_-]{43}$/),
      change: 'updated',
    });
    expect(JSON.stringify(events[0])).not.toMatch(/1990-04-12|123-45-6789|555 0199/);
    expect(events[0]!.actor).toEqual({ id: USERS.carol.userId, role: 'client' });
  });

  it('[AC-CUS-02] null clears optional fields and recomputes completeness', async () => {
    const res = await h.call('PATCH', `/v1/customers/${USERS.dave.userId}`, 'alice', {
      dateOfBirth: '1985-02-03',
      address,
    });
    expect(res.body.profileComplete).toBe(true);
    const cleared = await h.call('PATCH', `/v1/customers/${USERS.dave.userId}`, 'alice', {
      address: null,
      phone: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toMatchObject({
      address: null,
      phone: null,
      profileComplete: false,
      dateOfBirth: '1985-02-03',
    });
  });

  it('[AC-CUS-02] rejects unknown fields, empty bodies and invalid values', async () => {
    const url = `/v1/customers/${USERS.carol.userId}`;
    for (const body of [
      { email: 'x@y.z' },
      {},
      { dateOfBirth: '2999-01-01' },
      { nationalId: '1' },
      { address: { line1: 'x' } },
      { fullName: '' },
      { profileComplete: true },
    ]) {
      const res = await h.call('PATCH', url, 'carol', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    }
  });

  it('[AC-CUS-02] If-Match mismatch returns 409 and match succeeds', async () => {
    const url = `/v1/customers/${USERS.dave.userId}`;
    const current = (await h.call('GET', url, 'admin')).body.version as number;
    const stale = await h.call(
      'PATCH',
      url,
      'admin',
      { fullName: 'Dave D' },
      { 'if-match': `"${current - 1}"` },
    );
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('CONFLICT');
    const ok = await h.call('PATCH', url, 'admin', { fullName: 'Dave D' }, { 'if-match': `"${current}"` });
    expect(ok.status).toBe(200);
    expect(ok.body.version).toBe(current + 1);
    expect((await h.call('PATCH', url, 'admin', { fullName: 'Dave' }, { 'if-match': 'abc' })).status).toBe(
      400,
    );
  });

  it('[AC-AUD-01] agent and admin profile updates are audited without PII', async () => {
    const res = await h.call(
      'GET',
      `/v1/audit-logs?action=customer.update&outcome=success&resourceType=customer`,
      'admin',
    );
    expect(res.status).toBe(200);
    const roles = new Set(res.body.data.map((r: { actorRole: string }) => r.actorRole));
    expect(roles.has('agent') && roles.has('admin')).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/1985-02-03|123-45-6789|Springfield/);
  });
});

describe('listing customers', () => {
  it('[AC-CUS-04] admin lists all clients; agent only assigned ones with completeness; client only self', async () => {
    const admin = await h.call('GET', '/v1/customers?sort=email', 'admin');
    expect(admin.body.data.map((c: { email: string }) => c.email)).toEqual([
      USERS.carol.email,
      USERS.dave.email,
      USERS.erin.email,
      USERS.sam.email,
    ]);
    const alice = await h.call('GET', '/v1/customers?sort=email', 'alice');
    expect(
      alice.body.data.map((c: { clientId: string; profileComplete: boolean }) => [
        c.clientId,
        c.profileComplete,
      ]),
    ).toEqual([
      [USERS.carol.userId, true],
      [USERS.dave.userId, false],
    ]);
    expect(alice.body.page).toEqual({ page: 1, pageSize: 20, totalItems: 2, totalPages: 1 });
    const carol = await h.call('GET', '/v1/customers', 'carol');
    expect(carol.body.data.map((c: { clientId: string }) => c.clientId)).toEqual([USERS.carol.userId]);
  });

  it('[AC-LST-01] filters by q (escaped), profileComplete and assignedAgentId; paginates and sorts', async () => {
    const q = await h.call('GET', '/v1/customers?q=ERIN', 'admin');
    expect(q.body.data.map((c: { clientId: string }) => c.clientId)).toEqual([USERS.erin.userId]);
    const wildcard = await h.call('GET', `/v1/customers?q=${encodeURIComponent('%')}`, 'admin');
    expect(wildcard.body.data).toEqual([]);
    const complete = await h.call('GET', '/v1/customers?profileComplete=true', 'admin');
    expect(complete.body.data.map((c: { clientId: string }) => c.clientId)).toEqual([USERS.carol.userId]);
    const byAgent = await h.call('GET', `/v1/customers?assignedAgentId=${USERS.bob.userId}`, 'admin');
    expect(byAgent.body.data.map((c: { clientId: string }) => c.clientId)).toEqual([USERS.erin.userId]);
    const page2 = await h.call('GET', '/v1/customers?sort=-email&page=2&pageSize=3', 'admin');
    expect(page2.body.data.map((c: { email: string }) => c.email)).toEqual([USERS.carol.email]);
    expect(page2.body.page).toEqual({ page: 2, pageSize: 3, totalItems: 4, totalPages: 2 });
  });

  it('[AC-LST-01] rejects unknown sort fields, filters and invalid filter values', async () => {
    expect((await h.call('GET', '/v1/customers?sort=phone', 'admin')).status).toBe(400);
    expect((await h.call('GET', '/v1/customers?profileComplete=yes', 'admin')).status).toBe(400);
    expect((await h.call('GET', '/v1/customers?foo=bar', 'admin')).status).toBe(400);
    expect((await h.call('GET', '/v1/customers?pageSize=101', 'admin')).status).toBe(400);
  });

  it('[AC-AUTHZ-02] assignedAgentId filter is admin-only', async () => {
    expect((await h.call('GET', `/v1/customers?assignedAgentId=${USERS.bob.userId}`, 'alice')).status).toBe(
      403,
    );
  });
});
