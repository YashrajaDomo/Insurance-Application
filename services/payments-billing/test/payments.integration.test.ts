// Integration tests for invoices, premium payments, refunds, idempotency and listing.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { policyCancelled, setup, USERS, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(() => h.close());

describe('premium payments', () => {
  it('[AC-PAY-03][AC-PAY-04] client pays own open invoice; amount comes from the invoice; invoice becomes paid', async () => {
    const inv = await h.issueInvoice('carol', 99900);
    const res = await h.pay('carol', inv.id);
    expect(res.statusCode).toBe(201);
    expect(res.headers['x-correlation-id']).toBeTruthy();
    const p = res.json();
    expect(p).toMatchObject({
      kind: 'premium',
      status: 'succeeded',
      amountMinor: 99900,
      invoiceId: inv.id,
      policyId: inv.policyId,
      clientId: USERS.carol.userId,
    });
    expect(p.providerRef).toMatch(/^mock_ch_/);

    const after = (await h.request('carol', 'GET', `/v1/invoices/${inv.id}`)).json();
    expect(after).toMatchObject({ status: 'paid', version: 2 });
    expect(after.paidAt).toBeTruthy();

    const events = await h.flush();
    const ev = events.find((e) => e.eventType === 'PaymentSucceeded' && e.aggregateId === p.id);
    expect(ev?.payload).toMatchObject({
      kind: 'premium',
      invoiceId: inv.id,
      policyId: inv.policyId,
      amountMinor: 99900,
    });
    expect(ev?.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('[AC-PAY-04] declined card ⇒ 201 status=failed with failureCode, PaymentFailed emitted, invoice stays open', async () => {
    const inv = await h.issueInvoice('carol');
    const declined = await h.pay('carol', inv.id, 'tok_card_declined');
    expect(declined.statusCode).toBe(201);
    expect(declined.json()).toMatchObject({ status: 'failed', failureCode: 'card_declined' });
    const funds = await h.pay('carol', inv.id, 'tok_insufficient_funds');
    expect(funds.json()).toMatchObject({ status: 'failed', failureCode: 'insufficient_funds' });
    expect((await h.request('carol', 'GET', `/v1/invoices/${inv.id}`)).json().status).toBe('open');
    const events = await h.flush();
    expect(
      events.find((e) => e.eventType === 'PaymentFailed' && e.aggregateId === declined.json().id)?.payload,
    ).toMatchObject({
      failureCode: 'card_declined',
      invoiceId: inv.id,
    });
    // a later successful attempt with a new key still works
    expect((await h.pay('carol', inv.id)).json().status).toBe('succeeded');
  });

  it('[AC-PAY-04] card data is never accepted: extra fields, PAN in token, unknown token ⇒ 400', async () => {
    const inv = await h.issueInvoice('carol');
    const key = { 'idempotency-key': `key-${randomUUID()}` };
    const extra = await h.request(
      'carol',
      'POST',
      '/v1/payments',
      {
        invoiceId: inv.id,
        paymentMethodToken: 'tok_visa_success',
        cardNumber: '4242424242424242',
        cvc: '123',
      },
      key,
    );
    expect(extra.statusCode).toBe(400);
    expect(extra.json().code).toBe('VALIDATION_FAILED');
    const pan = await h.request(
      'carol',
      'POST',
      '/v1/payments',
      { invoiceId: inv.id, paymentMethodToken: '4242 4242 4242 4242' },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    expect(pan.statusCode).toBe(400);
    const amount = await h.request(
      'carol',
      'POST',
      '/v1/payments',
      { invoiceId: inv.id, paymentMethodToken: 'tok_visa_success', amountMinor: 1 },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    expect(amount.statusCode).toBe(400);
    const unknown = await h.pay('carol', inv.id, 'tok_unknown');
    expect(unknown.statusCode).toBe(400);
    expect((await h.request('carol', 'GET', `/v1/invoices/${inv.id}`)).json().status).toBe('open');
  });

  it('[AC-PAY-02] missing Idempotency-Key ⇒ 400 IDEMPOTENCY_KEY_REQUIRED; malformed key ⇒ 400', async () => {
    const inv = await h.issueInvoice('carol');
    const res = await h.request('carol', 'POST', '/v1/payments', {
      invoiceId: inv.id,
      paymentMethodToken: 'tok_visa_success',
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const bad = await h.pay('carol', inv.id, 'tok_visa_success', 'short');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('VALIDATION_FAILED');
  });

  it('[AC-PAY-02] concurrent duplicate POSTs with the same key ⇒ one provider charge, identical responses, replay header', async () => {
    const inv = await h.issueInvoice('carol');
    const before = h.provider.calls.charge;
    const key = `key-${randomUUID()}`;
    const results = await Promise.all([1, 2, 3].map(() => h.pay('carol', inv.id, 'tok_visa_success', key)));
    expect(h.provider.calls.charge - before).toBe(1);
    expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    const bodies = results.map((r) => r.json());
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual(bodies[0]);
    expect(results.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(2);
    const list = (await h.request('admin', 'GET', `/v1/payments?invoiceId=${inv.id}`)).json();
    expect(list.data).toHaveLength(1);
    // sequential retry later is also a replay
    const later = await h.pay('carol', inv.id, 'tok_visa_success', key);
    expect(later.headers['idempotent-replayed']).toBe('true');
    expect(later.json()).toEqual(bodies[0]);
  });

  it('[AC-PAY-02] same key + different body ⇒ 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const a = await h.issueInvoice('carol');
    const b = await h.issueInvoice('carol');
    const key = `key-${randomUUID()}`;
    expect((await h.pay('carol', a.id, 'tok_visa_success', key)).statusCode).toBe(201);
    const res = await h.pay('carol', b.id, 'tok_visa_success', key);
    expect(res.statusCode).toBe(422);
    expect(res.json().code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await h.request('carol', 'GET', `/v1/invoices/${b.id}`)).json().status).toBe('open');
  });

  it('[AC-PAY-03] paying a paid invoice ⇒ 409; paying a void invoice ⇒ 409; unknown invoice ⇒ 404', async () => {
    const inv = await h.issueInvoice('carol');
    await h.pay('carol', inv.id);
    const again = await h.pay('carol', inv.id);
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe('INVALID_STATE_TRANSITION');

    const voidInv = await h.issueInvoice('carol');
    await h.publish(policyCancelled(USERS.carol.userId, voidInv.policyId, false));
    const v = await h.pay('carol', voidInv.id);
    expect(v.statusCode).toBe(409);

    expect((await h.pay('carol', randomUUID())).statusCode).toBe(404);
  });

  it('[AC-PAY-03] the database allows at most one successful premium payment per invoice', async () => {
    const inv = await h.issueInvoice('carol');
    const p = (await h.pay('carol', inv.id)).json();
    await expect(
      h.runtime.db.query(
        `INSERT INTO payments (id, kind, client_id, invoice_id, policy_id, amount_minor, currency, status, idempotency_key, created_by)
         VALUES ($1, 'premium', $2, $3, $4, 1, 'USD', 'succeeded', 'x', 'test')`,
        [randomUUID(), p.clientId, inv.id, inv.policyId],
      ),
    ).rejects.toThrow(/payments_one_success_per_invoice|duplicate key/);
  });

  it('[AC-OBS-01] payments_total{kind,status} metric is exposed', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/metrics' });
    expect(res.body).toMatch(/payments_total\{[^}]*kind="premium"[^}]*status="succeeded"/);
    expect(res.body).toMatch(/payments_total\{[^}]*status="failed"/);
  });
});

describe('invoice & payment listing', () => {
  it('[AC-PAY-05][AC-LST-01] payment history paginates, filters and sorts with the standard envelope', async () => {
    const page = await h.request(
      'carol',
      'GET',
      '/v1/payments?page=1&pageSize=2&sort=-amountMinor&kind=premium',
    );
    expect(page.statusCode).toBe(200);
    const body = page.json();
    expect(body.data).toHaveLength(2);
    expect(body.page).toMatchObject({ page: 1, pageSize: 2 });
    expect(body.page.totalItems).toBeGreaterThan(2);
    expect(body.data[0].amountMinor).toBeGreaterThanOrEqual(body.data[1].amountMinor);
    const failed = (await h.request('carol', 'GET', '/v1/payments?status=failed')).json();
    expect(failed.data.length).toBeGreaterThan(0);
    expect(failed.data.every((p: { status: string }) => p.status === 'failed')).toBe(true);
    const future = (
      await h.request('carol', 'GET', `/v1/payments?from=${new Date(Date.now() + 60_000).toISOString()}`)
    ).json();
    expect(future.data).toHaveLength(0);
  });

  it('[AC-LST-01] invoices filter by status/policyId and sort by dueDate/amountMinor; invalid sort/filter ⇒ 400', async () => {
    const open = (await h.request('carol', 'GET', '/v1/invoices?status=open&sort=amountMinor')).json();
    expect(open.data.every((i: { status: string }) => i.status === 'open')).toBe(true);
    expect((await h.request('carol', 'GET', '/v1/invoices?sort=-dueDate')).statusCode).toBe(200);
    expect((await h.request('carol', 'GET', '/v1/invoices?sort=clientEmail')).statusCode).toBe(400);
    expect((await h.request('carol', 'GET', '/v1/invoices?status=weird')).statusCode).toBe(400);
    expect((await h.request('carol', 'GET', '/v1/invoices?pageSize=101')).statusCode).toBe(400);
    expect((await h.request('carol', 'GET', '/v1/invoices/not-a-uuid')).statusCode).toBe(400);
  });
});

describe('refunds', () => {
  it('[AC-PAY-06] admin partial then full refund; Σ refunds ≤ amount; RefundCompleted{compensation:false}', async () => {
    const inv = await h.issueInvoice('dave', 10000);
    const p = (await h.pay('dave', inv.id)).json();
    const refund = (amountMinor: number, key = `key-${randomUUID()}`) =>
      h.request(
        'admin',
        'POST',
        '/v1/refunds',
        { paymentId: p.id, amountMinor, reason: 'goodwill' },
        { 'idempotency-key': key },
      );

    const r1 = await refund(4000);
    expect(r1.statusCode).toBe(201);
    expect(r1.json()).toMatchObject({
      status: 'succeeded',
      amountMinor: 4000,
      compensation: false,
      paymentId: p.id,
    });
    expect((await h.request('admin', 'GET', `/v1/payments/${p.id}`)).json()).toMatchObject({
      status: 'partially_refunded',
      refundedAmountMinor: 4000,
    });

    const tooMuch = await refund(6001);
    expect(tooMuch.statusCode).toBe(409);

    const r2 = await refund(6000);
    expect(r2.statusCode).toBe(201);
    expect((await h.request('admin', 'GET', `/v1/payments/${p.id}`)).json()).toMatchObject({
      status: 'refunded',
      refundedAmountMinor: 10000,
    });
    expect((await refund(1)).statusCode).toBe(409);

    const events = await h.flush();
    const done = events.filter(
      (e) => e.eventType === 'RefundCompleted' && (e.payload as { paymentId: string }).paymentId === p.id,
    );
    expect(done).toHaveLength(2);
    expect(done[0]!.payload).toMatchObject({ compensation: false, policyId: inv.policyId });

    const list = (await h.request('admin', 'GET', `/v1/refunds?paymentId=${p.id}&sort=amountMinor`)).json();
    expect(list.data.map((r: { amountMinor: number }) => r.amountMinor)).toEqual([4000, 6000]);
    // owner sees own refunds, other client does not
    expect((await h.request('dave', 'GET', `/v1/refunds?paymentId=${p.id}`)).json().data).toHaveLength(2);
    expect((await h.request('erin', 'GET', `/v1/refunds?paymentId=${p.id}`)).json().data).toHaveLength(0);
  });

  it('[AC-PAY-06] refund requires Idempotency-Key, replays, rejects failed payments and unknown payments', async () => {
    const inv = await h.issueInvoice('dave', 5000);
    const failed = (await h.pay('dave', inv.id, 'tok_card_declined')).json();
    const ok = (await h.pay('dave', inv.id)).json();
    const body = { paymentId: ok.id, amountMinor: 100, reason: 'x' };
    expect((await h.request('admin', 'POST', '/v1/refunds', body)).json().code).toBe(
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    const key = { 'idempotency-key': `key-${randomUUID()}` };
    const before = h.provider.calls.refund;
    const a = await h.request('admin', 'POST', '/v1/refunds', body, key);
    const b = await h.request('admin', 'POST', '/v1/refunds', body, key);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.json()).toEqual(a.json());
    expect(h.provider.calls.refund - before).toBe(1);
    expect(
      (await h.request('admin', 'POST', '/v1/refunds', { ...body, amountMinor: 200 }, key)).statusCode,
    ).toBe(422);
    const onFailed = await h.request(
      'admin',
      'POST',
      '/v1/refunds',
      { ...body, paymentId: failed.id },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    expect(onFailed.statusCode).toBe(409);
    expect(onFailed.json().code).toBe('INVALID_STATE_TRANSITION');
    const missing = await h.request(
      'admin',
      'POST',
      '/v1/refunds',
      { ...body, paymentId: randomUUID() },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    expect(missing.statusCode).toBe(404);
    const invalid = await h.request(
      'admin',
      'POST',
      '/v1/refunds',
      { ...body, amountMinor: -5 },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    expect(invalid.statusCode).toBe(400);
  });

  it('[AC-AUD-01] state changes are audited and the audit log is filterable by admins', async () => {
    const res = await h.request('admin', 'GET', '/v1/audit-logs?action=refund.create&outcome=success');
    expect(res.statusCode).toBe(200);
    expect(res.json().data.length).toBeGreaterThan(0);
    const issued = (await h.request('admin', 'GET', '/v1/audit-logs?action=invoice.issued')).json();
    expect(issued.data[0]).toMatchObject({ actorId: 'system', resourceType: 'invoice' });
  });
});
