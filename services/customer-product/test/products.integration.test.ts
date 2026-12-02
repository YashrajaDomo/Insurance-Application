/** Integration tests for the product catalogue: seed, visibility, CRUD, pricing validation, lifecycle, events, idempotency. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEED_PRODUCTS } from '../src/seed.js';
import { draftProduct, setup, type Harness } from './helpers.js';

let h: Harness;
const [AUTO, HOME, TRAVEL] = SEED_PRODUCTS;

beforeAll(async () => {
  h = await setup();
  await h.seedIdentities();
});
afterAll(() => h.close());

async function createDraft(code: string, body: Record<string, unknown> = {}) {
  const res = await h.call('POST', '/v1/products', 'admin', { ...draftProduct(code), ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; version: number; pricingVersion: number };
}

describe('seed', () => {
  it('[AC-PRD-05] seeds active products and republishes current snapshots for projection recovery', async () => {
    const events = await h.flushEvents();
    const productEvents = events.filter((e) => e.eventType === 'ProductUpdated');
    expect(productEvents.map((e) => e.aggregateId).sort()).toEqual(SEED_PRODUCTS.map((p) => p.id).sort());
    const { seed } = await import('../src/seed.js');
    expect(await seed(h.runtime)).toBe(0);
    const replayed = (await h.flushEvents()).filter((e) => e.eventType === 'ProductUpdated');
    expect(replayed.map((e) => e.aggregateId).sort()).toEqual(SEED_PRODUCTS.map((p) => p.id).sort());
    const auto = await h.call('GET', `/v1/products/${AUTO!.id}`, 'carol');
    expect(auto.body).toMatchObject({
      code: 'AUTO-STD',
      status: 'active',
      basePremiumMinor: 60000,
      minPremiumMinor: 40000,
      pricingVersion: 1,
      version: 1,
    });
  });

  it('[AC-PRD-02] product detail shows coverages, limits, deductibles and rating inputs', async () => {
    const res = await h.call('GET', `/v1/products/${HOME!.id}`, 'alice');
    expect(res.status).toBe(200);
    expect(res.body.coverages).toEqual(HOME!.coverages);
    expect(res.body.ratingInputs).toEqual(HOME!.ratingInputs);
    expect(res.body.pricingRules).toEqual(HOME!.pricingRules);
  });
});

describe('visibility', () => {
  it('[AC-PRD-01] clients and agents see only active products; admins see all and may filter by status', async () => {
    const draft = await createDraft('VIS-DRAFT');
    for (const who of ['carol', 'alice'] as const) {
      const list = await h.call('GET', '/v1/products?pageSize=100', who);
      expect(list.body.data.every((p: { status: string }) => p.status === 'active')).toBe(true);
      expect((await h.call('GET', `/v1/products/${draft.id}`, who)).status).toBe(404);
      expect((await h.call('GET', '/v1/products?status=draft', who)).body.data).toEqual([]);
    }
    const admin = await h.call('GET', '/v1/products?status=draft', 'admin');
    expect(admin.body.data.map((p: { code: string }) => p.code)).toContain('VIS-DRAFT');
    expect((await h.call('GET', `/v1/products/${draft.id}`, 'admin')).status).toBe(200);
  });

  it('[AC-LST-01] filters by line, sorts by name/code/createdAt and paginates', async () => {
    const travel = await h.call('GET', '/v1/products?line=travel', 'carol');
    expect(travel.body.data.map((p: { id: string }) => p.id)).toEqual([TRAVEL!.id]);
    const byCode = await h.call('GET', '/v1/products?sort=-code&pageSize=2', 'carol');
    expect(byCode.body.data.map((p: { code: string }) => p.code)).toEqual(['TRAVEL-BASIC', 'HOME-PLUS']);
    expect(byCode.body.page).toEqual({ page: 1, pageSize: 2, totalItems: 3, totalPages: 2 });
    const byName = await h.call('GET', '/v1/products?sort=name', 'carol');
    expect(byName.body.data.map((p: { name: string }) => p.name)).toEqual([
      'Home Plus',
      'Standard Auto',
      'Travel Basic',
    ]);
    expect((await h.call('GET', '/v1/products?sort=createdAt', 'carol')).status).toBe(200);
    expect((await h.call('GET', '/v1/products?sort=price', 'carol')).status).toBe(400);
    expect((await h.call('GET', '/v1/products?line=boat', 'carol')).status).toBe(400);
  });
});

describe('admin management', () => {
  it('[AC-PRD-03] admin creates a draft product (201 + Location) and emits a full snapshot', async () => {
    await h.flushEvents();
    const res = await h.call('POST', '/v1/products', 'admin', draftProduct('NEW-ONE'));
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/v1/products/${res.body.id}`);
    expect(res.body).toMatchObject({
      status: 'draft',
      version: 1,
      pricingVersion: 1,
      currency: 'USD',
      publishedAt: null,
      retiredAt: null,
    });
    const [ev] = await h.flushEvents();
    expect(ev).toMatchObject({ eventType: 'ProductUpdated', aggregateId: res.body.id, aggregateVersion: 1 });
    expect(ev!.payload).toMatchObject({
      productId: res.body.id,
      code: 'NEW-ONE',
      status: 'draft',
      coverages: draftProduct().coverages,
    });
  });

  it('[AC-PRD-03] minimal draft gets defaults', async () => {
    const res = await h.call('POST', '/v1/products', 'admin', {
      code: 'MIN-1',
      name: 'Minimal',
      line: 'life',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      description: '',
      basePremiumMinor: 0,
      termMonths: 12,
      ratingInputs: [],
      pricingRules: [],
      coverages: [],
    });
  });

  it('[AC-PRD-06] duplicate product code returns 409', async () => {
    const res = await h.call('POST', '/v1/products', 'admin', draftProduct('AUTO-STD'));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONFLICT');
  });

  it('[AC-PRD-06] invalid codes, unknown fields and invalid rules are rejected with 400', async () => {
    const bad = [
      draftProduct('ab'),
      { ...draftProduct('OK-CODE'), extra: true },
      {
        ...draftProduct('OK-CODE'),
        pricingRules: [
          {
            type: 'band',
            input: 'petAge',
            bands: [
              { min: 0, max: 10, factorBp: 1 },
              { min: 5, max: 12, factorBp: 1 },
            ],
          },
        ],
      },
      { ...draftProduct('OK-CODE'), pricingRules: [{ type: 'lookup', input: 'colour', values: { red: 1 } }] },
      {
        ...draftProduct('OK-CODE'),
        pricingRules: [{ type: 'lookup', input: 'species', values: { cat: -1 } }],
      },
      {
        ...draftProduct('OK-CODE'),
        pricingRules: [{ type: 'lookup', input: 'species', values: { horse: 1000 } }],
      },
      { ...draftProduct('OK-CODE'), coverages: [draftProduct().coverages[0], draftProduct().coverages[0]] },
    ];
    for (const body of bad) {
      const res = await h.call('POST', '/v1/products', 'admin', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    }
    const overlap = await h.call('POST', '/v1/products', 'admin', bad[2]);
    expect(overlap.body.errors[0].message).toMatch(/overlaps/);
  });

  it('[AC-PRD-03] PATCH edits name/description, bumps version but not pricingVersion', async () => {
    const p = await createDraft('PATCH-1');
    await h.flushEvents();
    const res = await h.call('PATCH', `/v1/products/${p.id}`, 'admin', {
      name: 'Renamed',
      description: 'New text',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      name: 'Renamed',
      description: 'New text',
      version: 2,
      pricingVersion: 1,
    });
    const [ev] = await h.flushEvents();
    expect(ev).toMatchObject({ aggregateVersion: 2, payload: { name: 'Renamed', pricingVersion: 1 } });
    expect((await h.call('PATCH', `/v1/products/${p.id}`, 'admin', { status: 'active' })).status).toBe(400);
    expect((await h.call('PATCH', `/v1/products/${p.id}`, 'admin', {})).status).toBe(400);
  });

  it('[AC-PRD-04] coverage and pricing changes increment pricingVersion', async () => {
    const p = await createDraft('PRICE-1');
    const cov = await h.call('PUT', `/v1/products/${p.id}/coverages`, 'admin', {
      coverages: [
        ...draftProduct().coverages,
        {
          code: 'DENTAL',
          name: 'Dental',
          description: '',
          limitMinor: 100000,
          deductibleMinor: 0,
          premiumMinor: 2000,
          required: false,
        },
      ],
    });
    expect(cov.status).toBe(200);
    expect(cov.body).toMatchObject({ version: 2, pricingVersion: 2 });
    const { code: _c, name: _n, description: _d, line: _l, coverages: _cv, ...pricing } = draftProduct();
    const pr = await h.call('PUT', `/v1/products/${p.id}/pricing`, 'admin', {
      ...pricing,
      basePremiumMinor: 25000,
    });
    expect(pr.status).toBe(200);
    expect(pr.body).toMatchObject({ version: 3, pricingVersion: 3, basePremiumMinor: 25000 });
    const events = (await h.flushEvents()).filter((e) => e.aggregateId === p.id);
    expect(
      events.map((e) => [e.aggregateVersion, (e.payload as { pricingVersion: number }).pricingVersion]),
    ).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  it('[AC-PRD-06] PUT pricing rejects overlapping bands, unknown inputs and negative factors', async () => {
    const p = await createDraft('PRICE-2');
    const { code: _c, name: _n, description: _d, line: _l, coverages: _cv, ...pricing } = draftProduct();
    const cases = [
      {
        ...pricing,
        pricingRules: [
          {
            type: 'band',
            input: 'petAge',
            bands: [
              { min: 0, max: 5, factorBp: 1 },
              { min: 5, max: 9, factorBp: 1 },
            ],
          },
        ],
      },
      {
        ...pricing,
        pricingRules: [{ type: 'band', input: 'weight', bands: [{ min: 0, max: 5, factorBp: 1 }] }],
      },
      {
        ...pricing,
        pricingRules: [{ type: 'band', input: 'petAge', bands: [{ min: 0, max: 5, factorBp: -100 }] }],
      },
      { ...pricing, ratingInputs: [pricing.ratingInputs[1]] }, // removes petAge still referenced by a rule
      { ...pricing, basePremiumMinor: -5 },
    ];
    for (const body of cases)
      expect(
        (await h.call('PUT', `/v1/products/${p.id}/pricing`, 'admin', body)).status,
        JSON.stringify(body),
      ).toBe(400);
    expect((await h.call('GET', `/v1/products/${p.id}`, 'admin')).body.pricingVersion).toBe(1);
  });

  it('[AC-PRD-03] If-Match mismatch returns 409', async () => {
    const p = await createDraft('IFMATCH-1');
    const res = await h.call('PATCH', `/v1/products/${p.id}`, 'admin', { name: 'x' }, { 'if-match': '"7"' });
    expect(res.status).toBe(409);
    expect(
      (await h.call('PATCH', `/v1/products/${p.id}`, 'admin', { name: 'x' }, { 'if-match': '"1"' })).status,
    ).toBe(200);
  });

  it('[AC-PRD-03] unknown product id returns 404 for admin mutations', async () => {
    const res = await h.call('POST', '/v1/products/7f1f8a3e-2c55-4b7c-9d6c-111111111111/publish', 'admin');
    expect(res.status).toBe(404);
  });
});

describe('lifecycle', () => {
  it('[AC-PRD-03] publish requires coverages with a required one and positive base premium', async () => {
    const noCov = await createDraft('PUB-NOCOV', { coverages: [] });
    expect((await h.call('POST', `/v1/products/${noCov.id}/publish`, 'admin')).status).toBe(400);
    const optionalOnly = await createDraft('PUB-OPT', {
      coverages: [{ ...draftProduct().coverages[0], required: false }],
    });
    expect((await h.call('POST', `/v1/products/${optionalOnly.id}/publish`, 'admin')).status).toBe(400);
    const zeroBase = await createDraft('PUB-ZERO', { basePremiumMinor: 0 });
    expect((await h.call('POST', `/v1/products/${zeroBase.id}/publish`, 'admin')).status).toBe(400);
  });

  it('[AC-PRD-03] draft -> active -> retired, with invalid transitions returning 409', async () => {
    const p = await createDraft('LIFE-1');
    await h.flushEvents();
    expect((await h.call('POST', `/v1/products/${p.id}/retire`, 'admin')).body.code).toBe(
      'INVALID_STATE_TRANSITION',
    );
    const pub = await h.call('POST', `/v1/products/${p.id}/publish`, 'admin');
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ status: 'active', version: 2, pricingVersion: 1 });
    expect(pub.body.publishedAt).toEqual(expect.any(String));
    expect((await h.call('GET', `/v1/products/${p.id}`, 'carol')).status).toBe(200);
    const again = await h.call('POST', `/v1/products/${p.id}/publish`, 'admin');
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('INVALID_STATE_TRANSITION');

    // Active products stay editable but must remain quotable.
    expect((await h.call('PUT', `/v1/products/${p.id}/coverages`, 'admin', { coverages: [] })).status).toBe(
      400,
    );

    const ret = await h.call('POST', `/v1/products/${p.id}/retire`, 'admin');
    expect(ret.status).toBe(200);
    expect(ret.body).toMatchObject({ status: 'retired', version: 3 });
    expect((await h.call('GET', `/v1/products/${p.id}`, 'carol')).status).toBe(404);
    for (const [method, url, body] of [
      ['POST', `/v1/products/${p.id}/retire`, undefined],
      ['POST', `/v1/products/${p.id}/publish`, undefined],
      ['PATCH', `/v1/products/${p.id}`, { name: 'x' }],
      ['PUT', `/v1/products/${p.id}/coverages`, { coverages: draftProduct().coverages }],
    ] as const) {
      const res = await h.call(method, url, 'admin', body);
      expect(res.status, `${method} ${url}`).toBe(409);
    }
    const events = (await h.flushEvents()).filter((e) => e.aggregateId === p.id);
    expect(events.map((e) => (e.payload as { status: string }).status)).toEqual(['active', 'retired']);
  });

  it('[AC-AUD-01] product mutations and transitions are audited', async () => {
    const res = await h.call(
      'GET',
      '/v1/audit-logs?resourceType=product&outcome=success&pageSize=100',
      'admin',
    );
    const actions = new Set(res.body.data.map((r: { action: string }) => r.action));
    for (const a of [
      'product.create',
      'product.update',
      'product.coverages.replace',
      'product.pricing.replace',
      'product.publish',
      'product.retire',
    ]) {
      expect(actions.has(a), a).toBe(true);
    }
  });
});

describe('idempotency', () => {
  it('[AC-PRD-03] POST /v1/products replays with the same Idempotency-Key and rejects a different body', async () => {
    const headers = { 'idempotency-key': 'create-product-key-0001' };
    const first = await h.call('POST', '/v1/products', 'admin', draftProduct('IDEM-1'), headers);
    const second = await h.call('POST', '/v1/products', 'admin', draftProduct('IDEM-1'), headers);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    const reused = await h.call('POST', '/v1/products', 'admin', draftProduct('IDEM-2'), headers);
    expect(reused.status).toBe(422);
    expect(reused.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    const list = await h.call('GET', '/v1/products?status=draft&pageSize=100', 'admin');
    expect(list.body.data.filter((p: { code: string }) => p.code === 'IDEM-1')).toHaveLength(1);
  });
});
