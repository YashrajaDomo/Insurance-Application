/**
 * Contract tests: produced events match contracts/events, every operation's representative responses
 * match contracts/openapi/customer-product.yaml, and the IdentityChanged consumer accepts schema-valid fixtures.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventContractErrors, openApiResponseErrors } from '@insurance/service-kit/testing';
import { SEED_PRODUCTS } from '../src/seed.js';
import { draftProduct, identityEvent, setup, USERS, type Harness, type UserKey } from './helpers.js';

let h: Harness;
const SVC = 'customer-product';
const address = {
  line1: '1 Main St',
  line2: 'Apt 2',
  city: 'Springfield',
  region: 'IL',
  postalCode: '62701',
  country: 'US',
};

beforeAll(async () => {
  h = await setup();
  await h.seedIdentities();
});
afterAll(() => h.close());

/** Calls the endpoint and asserts the response conforms to the OpenAPI response schema. */
async function check(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  template: string,
  url: string,
  as: UserKey | undefined,
  expectedStatus: number,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const res = await h.call(method, url, as, body, headers);
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBe(expectedStatus);
  expect(
    await openApiResponseErrors(SVC, method, template, res.status, res.body),
    `${method} ${template} ${res.status}`,
  ).toEqual([]);
  return res;
}

describe('OpenAPI response contracts', () => {
  it('[AC-ERR-01] customer operations conform to the contract', async () => {
    const carol = `/v1/customers/${USERS.carol.userId}`;
    await check('PATCH', '/v1/customers/{clientId}', carol, 'carol', 200, {
      fullName: 'Carol C',
      phone: '+1 555 0100',
      dateOfBirth: '1990-04-12',
      nationalId: '123-45-6789',
      address,
    });
    await check('GET', '/v1/customers', '/v1/customers', 'admin', 200);
    await check('GET', '/v1/customers', '/v1/customers?sort=nope', 'admin', 400);
    await check('GET', '/v1/customers', '/v1/customers', undefined, 401);
    await check('GET', '/v1/customers', `/v1/customers?assignedAgentId=${USERS.bob.userId}`, 'alice', 403);
    await check('GET', '/v1/customers/me', '/v1/customers/me', 'carol', 200);
    await check('GET', '/v1/customers/me', '/v1/customers/me', 'admin', 403);
    await check('GET', '/v1/customers/me', '/v1/customers/me', undefined, 401);
    await check('GET', '/v1/customers/{clientId}', carol, 'alice', 200);
    await check('GET', '/v1/customers/{clientId}', '/v1/customers/xyz', 'alice', 400);
    await check('GET', '/v1/customers/{clientId}', `/v1/customers/${USERS.erin.userId}`, 'alice', 404);
    await check('GET', '/v1/customers/{clientId}', carol, 'sam', 403);
    await check('PATCH', '/v1/customers/{clientId}', carol, 'carol', 400, { unknown: 1 });
    await check('PATCH', '/v1/customers/{clientId}', `/v1/customers/${USERS.erin.userId}`, 'carol', 404, {
      fullName: 'x',
    });
    await check(
      'PATCH',
      '/v1/customers/{clientId}',
      carol,
      'carol',
      409,
      { fullName: 'x' },
      { 'if-match': '"99"' },
    );
    await check('PATCH', '/v1/customers/{clientId}', carol, undefined, 401, { fullName: 'x' });
    await check('PATCH', '/v1/customers/{clientId}', carol, 'sam', 403, { fullName: 'x' });
  });

  it('[AC-ERR-01] product operations conform to the contract', async () => {
    const created = await check('POST', '/v1/products', '/v1/products', 'admin', 201, draftProduct('CT-1'), {
      'idempotency-key': 'contract-key-000001',
    });
    await check('POST', '/v1/products', '/v1/products', 'admin', 201, draftProduct('CT-1'), {
      'idempotency-key': 'contract-key-000001',
    });
    await check('POST', '/v1/products', '/v1/products', 'admin', 422, draftProduct('CT-2'), {
      'idempotency-key': 'contract-key-000001',
    });
    await check('POST', '/v1/products', '/v1/products', 'admin', 409, draftProduct('CT-1'));
    await check('POST', '/v1/products', '/v1/products', 'admin', 400, { code: 'x' });
    await check('POST', '/v1/products', '/v1/products', 'carol', 403, draftProduct('CT-3'));
    await check('POST', '/v1/products', '/v1/products', undefined, 401, draftProduct('CT-3'));
    const id = created.body.id as string;
    const one = '/v1/products/{id}';
    await check('GET', '/v1/products', '/v1/products?status=draft', 'admin', 200);
    await check('GET', '/v1/products', '/v1/products?sort=x', 'carol', 400);
    await check('GET', '/v1/products', '/v1/products', undefined, 401);
    await check('GET', '/v1/products', '/v1/products', 'sam', 403);
    await check('GET', one, `/v1/products/${SEED_PRODUCTS[0]!.id}`, 'carol', 200);
    await check('GET', one, `/v1/products/${id}`, 'carol', 404);
    await check('GET', one, '/v1/products/abc', 'carol', 400);
    await check('GET', one, `/v1/products/${id}`, undefined, 401);
    await check('GET', one, `/v1/products/${id}`, 'sam', 403);
    await check('PATCH', one, `/v1/products/${id}`, 'admin', 200, { name: 'Contract' });
    await check('PATCH', one, `/v1/products/${id}`, 'admin', 400, { code: 'NEW' });
    await check('PATCH', one, `/v1/products/${id}`, 'alice', 403, { name: 'x' });
    await check('PATCH', one, '/v1/products/7f1f8a3e-2c55-4b7c-9d6c-111111111111', 'admin', 404, {
      name: 'x',
    });
    await check('PATCH', one, `/v1/products/${id}`, 'admin', 409, { name: 'x' }, { 'if-match': '"42"' });
    await check('PATCH', one, `/v1/products/${id}`, undefined, 401, { name: 'x' });

    const covT = '/v1/products/{id}/coverages';
    await check('PUT', covT, `/v1/products/${id}/coverages`, 'admin', 200, {
      coverages: draftProduct().coverages,
    });
    await check('PUT', covT, `/v1/products/${id}/coverages`, 'admin', 400, { coverages: [{}] });
    await check('PUT', covT, `/v1/products/${id}/coverages`, 'alice', 403, { coverages: [] });
    await check('PUT', covT, '/v1/products/7f1f8a3e-2c55-4b7c-9d6c-111111111111/coverages', 'admin', 404, {
      coverages: [],
    });
    await check(
      'PUT',
      covT,
      `/v1/products/${id}/coverages`,
      'admin',
      409,
      { coverages: [] },
      { 'if-match': '"1"' },
    );
    await check('PUT', covT, `/v1/products/${id}/coverages`, undefined, 401, { coverages: [] });

    const { code: _c, name: _n, description: _d, line: _l, coverages: _cv, ...pricing } = draftProduct();
    const prT = '/v1/products/{id}/pricing';
    await check('PUT', prT, `/v1/products/${id}/pricing`, 'admin', 200, pricing);
    await check('PUT', prT, `/v1/products/${id}/pricing`, 'admin', 400, {
      ...pricing,
      pricingRules: [{ type: 'lookup', input: 'nope', values: {} }],
    });
    await check('PUT', prT, `/v1/products/${id}/pricing`, 'carol', 403, pricing);
    await check(
      'PUT',
      prT,
      '/v1/products/7f1f8a3e-2c55-4b7c-9d6c-111111111111/pricing',
      'admin',
      404,
      pricing,
    );
    await check('PUT', prT, `/v1/products/${id}/pricing`, 'admin', 409, pricing, { 'if-match': '"1"' });
    await check('PUT', prT, `/v1/products/${id}/pricing`, undefined, 401, pricing);

    const pubT = '/v1/products/{id}/publish';
    const retT = '/v1/products/{id}/retire';
    const empty = await check('POST', '/v1/products', '/v1/products', 'admin', 201, {
      code: 'CT-EMPTY',
      name: 'Empty',
      line: 'life',
    });
    await check('POST', pubT, `/v1/products/${empty.body.id}/publish`, 'admin', 400);
    await check('POST', retT, `/v1/products/${id}/retire`, 'admin', 409);
    await check('POST', pubT, `/v1/products/${id}/publish`, 'alice', 403);
    await check('POST', pubT, `/v1/products/${id}/publish`, undefined, 401);
    await check('POST', pubT, '/v1/products/7f1f8a3e-2c55-4b7c-9d6c-111111111111/publish', 'admin', 404);
    await check('POST', pubT, `/v1/products/${id}/publish`, 'admin', 200);
    await check('POST', pubT, `/v1/products/${id}/publish`, 'admin', 409);
    await check('POST', pubT, '/v1/products/zzz/publish', 'admin', 400);
    await check('POST', retT, `/v1/products/${id}/retire`, 'carol', 403);
    await check('POST', retT, `/v1/products/${id}/retire`, undefined, 401);
    await check('POST', retT, '/v1/products/7f1f8a3e-2c55-4b7c-9d6c-111111111111/retire', 'admin', 404);
    await check('POST', retT, '/v1/products/zzz/retire', 'admin', 400);
    await check('POST', retT, `/v1/products/${id}/retire`, 'admin', 200);
  });

  it('[AC-AUD-02] audit-log responses conform to the contract', async () => {
    await check('GET', '/v1/audit-logs', '/v1/audit-logs', 'admin', 200);
    await check('GET', '/v1/audit-logs', '/v1/audit-logs?outcome=x', 'admin', 400);
    await check('GET', '/v1/audit-logs', '/v1/audit-logs', 'carol', 403);
    await check('GET', '/v1/audit-logs', '/v1/audit-logs', undefined, 401);
  });
});

describe('event contracts', () => {
  it('[AC-EVT-04] every produced event validates against its schema', async () => {
    // Make sure every kind of produced event exists: seed products, stubs, profile and product changes, email refresh.
    await h.publish(identityEvent('dave', 5, { email: 'dave.new@insure.local' }));
    const events = await h.flushEvents();
    const types = new Set(events.map((e) => e.eventType));
    expect(types).toEqual(new Set(['ProductUpdated', 'CustomerUpdated']));
    const changes = new Set(
      events
        .filter((e) => e.eventType === 'CustomerUpdated')
        .map((e) => (e.payload as { change: string }).change),
    );
    expect(changes).toEqual(new Set(['created', 'updated']));
    for (const e of events)
      expect(await eventContractErrors(e), `${e.eventType} ${e.aggregateId}`).toEqual([]);
  });
});

describe('consumer contracts', () => {
  it('[AC-EVT-04] IdentityChanged fixtures valid against the schema are accepted by the consumer', async () => {
    const fixtures = [
      identityEvent('carol', 10),
      identityEvent('carol', 11, { status: 'suspended', change: 'status_changed' }),
      identityEvent('alice', 10, { change: 'assignment_changed', assignedClientIds: [USERS.carol.userId] }),
      identityEvent('admin', 10, { change: 'role_changed' }),
    ];
    for (const f of fixtures) expect(await eventContractErrors(f)).toEqual([]);
    await h.publish(...fixtures);
    expect(h.broker.deadLetters).toEqual([]);
    const processed = await h.runtime.db.query(
      'SELECT event_id FROM processed_events WHERE event_id = ANY($1::uuid[])',
      [fixtures.map((f) => f.eventId)],
    );
    expect(processed).toHaveLength(fixtures.length);
  });
});
