// Integration tests for quotes: create, validation, list/filter/sort, update, compare,
// calculation check, convert, expiry, idempotency and the product/customer projections.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoStd, event, IDS, productEvent } from './fixtures.js';
import { createQuote, startHarness, type Harness } from './harness.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

describe('quotes', () => {
  it('[AC-QTE-01][AC-QTE-03][AC-QTE-06] client creates a quote for self; priced by the engine; emits QuoteCreated', async () => {
    const res = await h.call('carol', 'POST', '/v1/quotes', {
      productId: IDS.autoStd,
      inputs: h.defaultInputs,
      coverageCodes: ['COLL'],
    });
    expect(res.status).toBe(201);
    expect(res.headers['x-correlation-id']).toBeTruthy();
    expect(res.body).toMatchObject({
      clientId: IDS.carol,
      clientName: 'Carol Client',
      productCode: 'AUTO-STD',
      status: 'quoted',
      totalPremiumMinor: 112625,
      coverageCodes: ['LIAB', 'COLL'],
      engineVersion: '1',
      pricingVersion: 1,
      version: 1,
      createdBy: IDS.carol,
    });
    expect(res.body.breakdown).toHaveLength(6);
    const events = await h.flush();
    const created = events.find((e) => e.eventType === 'QuoteCreated' && e.aggregateId === res.body.id);
    expect(created?.payload).toMatchObject({
      quoteId: res.body.id,
      totalPremiumMinor: 112625,
      validUntil: res.body.validUntil,
    });
    expect(created?.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('[AC-QTE-02] agent quotes for an assigned client (clientId required); admin for anyone', async () => {
    expect(
      (await h.call('alice', 'POST', '/v1/quotes', { productId: IDS.autoStd, inputs: h.defaultInputs }))
        .status,
    ).toBe(400);
    const a = await h.call('alice', 'POST', '/v1/quotes', {
      clientId: IDS.dave,
      productId: IDS.autoStd,
      inputs: h.defaultInputs,
    });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ clientId: IDS.dave, createdBy: IDS.alice });
    const b = await h.call('admin', 'POST', '/v1/quotes', {
      clientId: IDS.erin,
      productId: IDS.autoStd,
      inputs: h.defaultInputs,
    });
    expect(b.status).toBe(201);
  });

  it('[AC-QTE-01] rejects invalid rating inputs, unknown inputs and unknown coverages with field errors', async () => {
    const res = await h.call('carol', 'POST', '/v1/quotes', {
      productId: IDS.autoStd,
      inputs: { driverAge: 16, vehicleValueBand: 'gold', colour: 'red' },
      coverageCodes: ['XYZ'],
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    const paths = res.body.errors.map((e: { path: string }) => e.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'inputs.colour',
        'inputs.driverAge',
        'inputs.vehicleValueBand',
        'inputs.region',
        'coverageCodes.0',
      ]),
    );
    const extra = await h.call('carol', 'POST', '/v1/quotes', {
      productId: IDS.autoStd,
      inputs: h.defaultInputs,
      foo: 1,
    });
    expect(extra.status).toBe(400);
  });

  it('[AC-QTE-01] only active products can be quoted (unknown, draft, retired => 400)', async () => {
    expect(
      (await h.call('carol', 'POST', '/v1/quotes', { productId: IDS.homePlus, inputs: {} })).body.errors[0]
        .path,
    ).toBe('productId');
    const draft = autoStd({ productId: IDS.homePlus, code: 'HOME-PLUS', status: 'draft' });
    await h.publish(productEvent(draft, 1));
    expect(
      (await h.call('carol', 'POST', '/v1/quotes', { productId: IDS.homePlus, inputs: h.defaultInputs }))
        .status,
    ).toBe(400);
    await h.publish(productEvent({ ...draft, status: 'active' }, 2));
    expect(
      (await h.call('carol', 'POST', '/v1/quotes', { productId: IDS.homePlus, inputs: h.defaultInputs }))
        .status,
    ).toBe(201);
    await h.publish(productEvent({ ...draft, status: 'retired' }, 3));
    expect(
      (await h.call('carol', 'POST', '/v1/quotes', { productId: IDS.homePlus, inputs: h.defaultInputs }))
        .status,
    ).toBe(400);
  });

  it('[AC-PRD-05][AC-EVT-02] ProductUpdated projection ignores stale versions', async () => {
    // version 3 (retired) is stored; an older "active" version must not resurrect it
    await h.publish(
      productEvent(autoStd({ productId: IDS.homePlus, code: 'HOME-PLUS', status: 'active' }), 2),
    );
    expect(
      (await h.call('carol', 'POST', '/v1/quotes', { productId: IDS.homePlus, inputs: h.defaultInputs }))
        .status,
    ).toBe(400);
  });

  it('[AC-QTE-03] GET calculation recomputes from the stored snapshot (reproducible) even after the product changes', async () => {
    const q = await createQuote(h, 'carol');
    await h.publish(productEvent(autoStd({ basePremiumMinor: 99_000, pricingVersion: 2 }), 2));
    const res = await h.call('carol', 'GET', `/v1/quotes/${q.id}/calculation`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      quoteId: q.id,
      reproducible: true,
      storedTotal: 112625,
      recomputedTotal: 112625,
      engineVersion: '1',
      pricingVersion: 1,
    });
    // a tampered stored total is detected
    await h.runtime.db.query('UPDATE quotes SET total_premium_minor = 1 WHERE id = $1', [q.id]);
    expect((await h.call('carol', 'GET', `/v1/quotes/${q.id}/calculation`)).body.reproducible).toBe(false);
    await h.publish(productEvent(autoStd({ pricingVersion: 3 }), 3));
  });

  it('[AC-QTE-04] PATCH recalculates a quoted quote and bumps the version; If-Match mismatch => 409', async () => {
    const q = await createQuote(h, 'carol');
    const res = await h.call(
      'carol',
      'PATCH',
      `/v1/quotes/${q.id}`,
      { inputs: { ...h.defaultInputs, driverAge: 19 }, coverageCodes: ['COLL', 'COMP', 'ROAD'] },
      { 'if-match': '"1"' },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 2, totalPremiumMinor: 170700, pricingVersion: 3 });
    const stale = await h.call(
      'carol',
      'PATCH',
      `/v1/quotes/${q.id}`,
      { coverageCodes: [] },
      { 'if-match': '"1"' },
    );
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('CONFLICT');
    expect((await h.call('carol', 'PATCH', `/v1/quotes/${q.id}`, {})).status).toBe(400);
    expect(
      (await h.call('carol', 'PATCH', `/v1/quotes/${q.id}`, { inputs: { driverAge: 'x' } })).status,
    ).toBe(400);
  });

  it('[AC-QTE-04] expired quotes are reported as expired and cannot be patched or converted', async () => {
    const q = await createQuote(h, 'carol');
    await h.runtime.db.query(`UPDATE quotes SET valid_until = '2020-01-01' WHERE id = $1`, [q.id]);
    expect((await h.call('carol', 'GET', `/v1/quotes/${q.id}`)).body.status).toBe('expired');
    const patch = await h.call('carol', 'PATCH', `/v1/quotes/${q.id}`, { coverageCodes: [] });
    expect(patch.status).toBe(409);
    expect(patch.body.code).toBe('INVALID_STATE_TRANSITION');
    expect((await h.call('carol', 'POST', `/v1/quotes/${q.id}/convert`)).body.code).toBe(
      'INVALID_STATE_TRANSITION',
    );
    const list = await h.call('carol', 'GET', '/v1/quotes?status=expired');
    expect(list.body.data.map((x: { id: string }) => x.id)).toContain(q.id);
  });

  it('[AC-POL-01] convert creates exactly one draft policy and emits QuoteConverted; second convert => 409', async () => {
    const q = await createQuote(h, 'carol');
    await h.flush();
    const res = await h.call('carol', 'POST', `/v1/quotes/${q.id}/convert`);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'draft',
      quoteId: q.id,
      clientId: IDS.carol,
      premiumMinor: 112625,
      termMonths: 12,
      version: 1,
    });
    expect(res.body.policyNumber).toMatch(/^POL-\d{4}-\d{6}$/);
    expect(res.body.coverages.map((c: { code: string }) => c.code)).toEqual(['LIAB', 'COLL']);
    expect(res.body.statusHistory).toEqual([
      expect.objectContaining({ from: null, to: 'draft', actorId: IDS.carol }),
    ]);
    expect(res.body.underwritingFlags).toBeUndefined();
    const again = await h.call('carol', 'POST', `/v1/quotes/${q.id}/convert`);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('INVALID_STATE_TRANSITION');
    const quote = await h.call('carol', 'GET', `/v1/quotes/${q.id}`);
    expect(quote.body).toMatchObject({ status: 'converted', policyId: res.body.id, version: 2 });
    expect((await h.call('carol', 'PATCH', `/v1/quotes/${q.id}`, { coverageCodes: [] })).status).toBe(409);
    const events = await h.flush();
    expect(events.filter((e) => e.eventType === 'QuoteConverted')).toEqual([
      expect.objectContaining({
        aggregateId: q.id,
        aggregateVersion: 2,
        payload: {
          quoteId: q.id,
          policyId: res.body.id,
          policyNumber: res.body.policyNumber,
          clientId: IDS.carol,
        },
      }),
    ]);
  });

  it('[AC-QTE-05] compares 2-4 accessible quotes in order; invalid id lists => 400', async () => {
    const a = await createQuote(h, 'dave');
    const b = await createQuote(h, 'dave', { coverageCodes: ['COMP'] });
    const res = await h.call('dave', 'GET', `/v1/quotes/compare?ids=${b.id},${a.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.map((x: { id: string }) => x.id)).toEqual([b.id, a.id]);
    expect((await h.call('dave', 'GET', `/v1/quotes/compare?ids=${a.id}`)).status).toBe(400);
    expect((await h.call('dave', 'GET', `/v1/quotes/compare?ids=${a.id},${a.id}`)).status).toBe(400);
    expect(
      (await h.call('dave', 'GET', `/v1/quotes/compare?ids=${[a.id, b.id, a.id, b.id, a.id].join(',')}`))
        .status,
    ).toBe(400);
    expect((await h.call('dave', 'GET', '/v1/quotes/compare?ids=x,y')).status).toBe(400);
  });

  it('[AC-LST-01] lists support pagination, filters and allow-listed sort', async () => {
    const page1 = await h.call('admin', 'GET', '/v1/quotes?pageSize=2&page=1&sort=totalPremiumMinor');
    expect(page1.status).toBe(200);
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.page).toMatchObject({ page: 1, pageSize: 2 });
    expect(page1.body.page.totalItems).toBeGreaterThan(4);
    const all = await h.call('admin', 'GET', '/v1/quotes?pageSize=100&sort=-totalPremiumMinor');
    const totals = all.body.data.map((q: { totalPremiumMinor: number }) => q.totalPremiumMinor);
    expect(totals).toEqual([...totals].sort((x, y) => y - x));
    const byClient = await h.call('admin', 'GET', `/v1/quotes?clientId=${IDS.dave}`);
    expect(byClient.body.data.every((q: { clientId: string }) => q.clientId === IDS.dave)).toBe(true);
    const converted = await h.call('admin', 'GET', '/v1/quotes?status=converted');
    expect(converted.body.data.every((q: { status: string }) => q.status === 'converted')).toBe(true);
    expect((await h.call('admin', 'GET', `/v1/quotes?productId=${IDS.autoStd}`)).status).toBe(200);
    expect((await h.call('admin', 'GET', '/v1/quotes?sort=clientId')).status).toBe(400);
    expect((await h.call('admin', 'GET', '/v1/quotes?status=bogus')).status).toBe(400);
    expect((await h.call('admin', 'GET', '/v1/quotes?pageSize=101')).status).toBe(400);
  });

  it('[AC-PAY-02] optional Idempotency-Key replays the first response without creating a second quote', async () => {
    const body = { productId: IDS.autoStd, inputs: h.defaultInputs };
    const key = { 'idempotency-key': 'quote-key-0000000001' };
    const first = await h.call('erin', 'POST', '/v1/quotes', body, key);
    const second = await h.call('erin', 'POST', '/v1/quotes', body, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.id).toBe(first.body.id);
    expect(
      (await h.call('erin', 'POST', '/v1/quotes', { ...body, coverageCodes: ['COLL'] }, key)).status,
    ).toBe(422);
  });

  it('[AC-EVT-02] CustomerUpdated projection updates display names and ignores stale versions', async () => {
    await h.publish(
      event('CustomerUpdated', IDS.dave, 3, {
        clientId: IDS.dave,
        email: 'dave@insure.local',
        fullName: 'Dave New',
        profileComplete: false,
        change: 'updated',
      }),
    );
    await h.publish(
      event('CustomerUpdated', IDS.dave, 2, {
        clientId: IDS.dave,
        email: 'dave@insure.local',
        fullName: 'Dave Old',
        profileComplete: false,
        change: 'updated',
      }),
    );
    const list = await h.call('dave', 'GET', '/v1/quotes');
    expect(list.body.data[0].clientName).toBe('Dave New');
  });

  it('[AC-AUD-01] quote mutations are audited', async () => {
    const res = await h.call('admin', 'GET', '/v1/audit-logs?resourceType=quote&pageSize=100');
    const actions = new Set(res.body.data.map((a: { action: string }) => a.action));
    expect(actions).toEqual(new Set(['quote.create', 'quote.update', 'quote.convert']));
  });
});
