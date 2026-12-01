/** Authorization matrix for customer-product (AC-AUTHZ-01..05, AC-IAM-05, AC-AUD-03). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_PRODUCTS } from '../src/seed.js';
import { draftProduct, identityEvent, setup, USERS, type Harness } from './helpers.js';

let h: Harness;
const carolUrl = `/v1/customers/${USERS.carol.userId}`;
const erinUrl = `/v1/customers/${USERS.erin.userId}`;
const productId = SEED_PRODUCTS[0]!.id;

beforeAll(async () => {
  h = await setup();
  await h.seedIdentities();
});
afterAll(() => h.close());

async function deniedAudits(action: string, actorId: string) {
  const rows = await h.runtime.db.query<{ n: string | number }>(
    `SELECT count(*) AS n FROM audit_log WHERE action = $1 AND actor_id = $2 AND outcome = 'denied'`,
    [action, actorId],
  );
  return Number(rows[0]!.n);
}

describe('authorization matrix', () => {
  it('[AC-AUTHZ-01] every endpoint requires a valid access token (401)', async () => {
    const endpoints: [method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string][] = [
      ['GET', '/v1/customers'],
      ['GET', '/v1/customers/me'],
      ['GET', carolUrl],
      ['PATCH', carolUrl],
      ['GET', '/v1/products'],
      ['POST', '/v1/products'],
      ['GET', `/v1/products/${productId}`],
      ['PATCH', `/v1/products/${productId}`],
      ['PUT', `/v1/products/${productId}/coverages`],
      ['PUT', `/v1/products/${productId}/pricing`],
      ['POST', `/v1/products/${productId}/publish`],
      ['POST', `/v1/products/${productId}/retire`],
      ['GET', '/v1/audit-logs'],
    ];
    for (const [method, url] of endpoints) {
      const res = await h.call(method, url);
      expect(res.status, `${method} ${url}`).toBe(401);
      expect(res.body.code).toBe('UNAUTHENTICATED');
    }
    const expired = await h.auth.token({ userId: USERS.carol.userId, role: 'client' }, { expiresIn: '-1m' });
    const res = await h.app.inject({
      method: 'GET',
      url: carolUrl,
      headers: { authorization: `Bearer ${expired}` },
    });
    expect(res.statusCode).toBe(401);
    const wrongAud = await h.auth.token(
      { userId: USERS.carol.userId, role: 'client' },
      { audience: 'other' },
    );
    expect(
      (await h.app.inject({ method: 'GET', url: carolUrl, headers: { authorization: `Bearer ${wrongAud}` } }))
        .statusCode,
    ).toBe(401);
  });

  it('[AC-AUTHZ-03] wrong role gets 403 on product management and audit logs; denials on mutations are audited', async () => {
    for (const who of ['carol', 'alice'] as const) {
      const before = await deniedAudits('product.create', USERS[who].userId);
      expect((await h.call('POST', '/v1/products', who, draftProduct('NOPE-1'))).status).toBe(403);
      expect(await deniedAudits('product.create', USERS[who].userId)).toBe(before + 1);
      expect((await h.call('PATCH', `/v1/products/${productId}`, who, { name: 'x' })).status).toBe(403);
      expect(
        (await h.call('PUT', `/v1/products/${productId}/coverages`, who, { coverages: [] })).status,
      ).toBe(403);
      expect((await h.call('PUT', `/v1/products/${productId}/pricing`, who, {})).status).toBe(403);
      expect((await h.call('POST', `/v1/products/${productId}/publish`, who)).status).toBe(403);
      expect((await h.call('POST', `/v1/products/${productId}/retire`, who)).status).toBe(403);
      expect((await h.call('GET', '/v1/audit-logs', who)).status).toBe(403);
      expect(await deniedAudits('product.retire', USERS[who].userId)).toBeGreaterThan(0);
    }
    const product = await h.call('GET', `/v1/products/${productId}`, 'admin');
    expect(product.body.version).toBe(1);
  });

  it('[AC-AUTHZ-04] client cannot read or update another client by ID (404) and the denied update is audited', async () => {
    expect((await h.call('GET', erinUrl, 'carol')).status).toBe(404);
    const res = await h.call('PATCH', erinUrl, 'carol', { fullName: 'Hacked' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(await deniedAudits('customer.update', USERS.carol.userId)).toBe(1);
    expect((await h.call('GET', erinUrl, 'admin')).body.fullName).toBe('Erin Client');
  });

  it('[AC-AUTHZ-02] agent reads and updates only assigned clients (cross-account 404)', async () => {
    expect((await h.call('GET', carolUrl, 'alice')).status).toBe(200);
    expect((await h.call('PATCH', carolUrl, 'alice', { phone: '+1 555 0111' })).status).toBe(200);
    expect((await h.call('GET', erinUrl, 'alice')).status).toBe(404);
    expect((await h.call('PATCH', erinUrl, 'alice', { phone: '+1 555 0111' })).status).toBe(404);
    expect(await deniedAudits('customer.update', USERS.alice.userId)).toBe(1);
    const list = await h.call('GET', '/v1/customers?q=erin', 'alice');
    expect(list.body.data).toEqual([]);
  });

  it('[AC-AUTHZ-02] admin can read and update any client', async () => {
    expect((await h.call('GET', erinUrl, 'admin')).status).toBe(200);
    expect((await h.call('PATCH', erinUrl, 'admin', { phone: '+1 555 0123' })).status).toBe(200);
  });

  it('[AC-IAM-05] suspended accounts are rejected (403) even with a valid token', async () => {
    const res = await h.call('GET', '/v1/customers/me', 'sam');
    expect(res.status).toBe(403);
    expect((await h.call('GET', '/v1/products', 'sam')).status).toBe(403);
    // Reactivation restores access.
    await h.publish(identityEvent('sam', 3, { status: 'active', change: 'status_changed' }));
    expect((await h.call('GET', '/v1/customers/me', 'sam')).status).toBe(200);
  });

  it("[AC-AUTHZ-05] assignment removal revokes the agent's access after projection", async () => {
    expect((await h.call('GET', `/v1/customers/${USERS.dave.userId}`, 'alice')).status).toBe(200);
    await h.publish(
      identityEvent('alice', 2, { change: 'assignment_changed', assignedClientIds: [USERS.carol.userId] }),
    );
    expect((await h.call('GET', `/v1/customers/${USERS.dave.userId}`, 'alice')).status).toBe(404);
    expect(
      (await h.call('PATCH', `/v1/customers/${USERS.dave.userId}`, 'alice', { phone: '+1 555 0100' })).status,
    ).toBe(404);
    const list = await h.call('GET', '/v1/customers', 'alice');
    expect(list.body.data.map((c: { clientId: string }) => c.clientId)).toEqual([USERS.carol.userId]);
    expect(
      (await h.call('GET', `/v1/customers/${USERS.dave.userId}`, 'admin')).body.assignedAgentIds,
    ).toEqual([]);
  });

  it('[AC-AUTHZ-05] a stale assignment event does not restore revoked access', async () => {
    await h.publish(
      identityEvent('alice', 1, { assignedClientIds: [USERS.carol.userId, USERS.dave.userId] }),
    );
    expect((await h.call('GET', `/v1/customers/${USERS.dave.userId}`, 'alice')).status).toBe(404);
  });

  it('[AC-AUD-02] audit logs are admin-only and filterable', async () => {
    const res = await h.call('GET', `/v1/audit-logs?outcome=denied&actorId=${USERS.carol.userId}`, 'admin');
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(
      res.body.data.every(
        (r: { outcome: string; actorId: string }) =>
          r.outcome === 'denied' && r.actorId === USERS.carol.userId,
      ),
    ).toBe(true);
    expect((await h.call('GET', '/v1/audit-logs?outcome=maybe', 'admin')).status).toBe(400);
  });
});
