// Contract tests: produced events match contracts/events, responses match the OpenAPI file, consumers accept valid fixtures.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventContractErrors, openApiResponseErrors } from '@insurance/service-kit/testing';
import {
  claimApproved,
  identityChanged,
  policyApproved,
  policyCancelled,
  setup,
  USERS,
  type Harness,
} from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(() => h.close());

const SERVICE = 'payments-billing';
const check = async (method: string, path: string, res: { statusCode: number; json: () => unknown }) =>
  expect(
    await openApiResponseErrors(SERVICE, method, path, res.statusCode, res.json()),
    `${method} ${path} ${res.statusCode}`,
  ).toEqual([]);

describe('event contracts', () => {
  it('[AC-EVT-04] consumers accept schema-valid fixtures', async () => {
    const fixtures = [
      identityChanged('carol'),
      identityChanged('alice', 'active', [USERS.carol.userId]),
      policyApproved(USERS.carol.userId),
      policyCancelled(USERS.carol.userId, randomUUID(), false),
      claimApproved(USERS.carol.userId),
    ];
    for (const f of fixtures) expect(await eventContractErrors(f), f.eventType).toEqual([]);
    await h.publish(...fixtures);
    expect(h.broker.deadLetters).toHaveLength(0);
  });

  it('[AC-EVT-04] every produced event type validates against its schema', async () => {
    const inv = await h.issueInvoice('dave');
    const p = (await h.pay('dave', inv.id)).json() as { id: string };
    const other = await h.issueInvoice('dave');
    await h.pay('dave', other.id, 'tok_card_declined');
    await h.request(
      'admin',
      'POST',
      '/v1/refunds',
      { paymentId: p.id, amountMinor: 100, reason: 'contract' },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    await h.publish(policyCancelled(USERS.dave.userId, inv.policyId, false)); // compensation refund
    await h.publish(
      claimApproved(USERS.dave.userId),
      claimApproved(USERS.dave.userId, { amountMinor: 999_999_999 }),
    );

    const events = await h.flush();
    const types = new Set(events.map((e) => e.eventType));
    expect([...types].sort()).toEqual([
      'InvoiceIssued',
      'PaymentFailed',
      'PaymentSucceeded',
      'RefundCompleted',
    ]);
    for (const e of events) expect(await eventContractErrors(e), e.eventType).toEqual([]);
  });
});

describe('OpenAPI response contracts', () => {
  it('[AC-ERR-01] every operation responds as declared (success and error shapes)', async () => {
    const inv = await h.issueInvoice('carol');
    await check('get', '/v1/invoices', await h.request('carol', 'GET', '/v1/invoices'));
    await check('get', '/v1/invoices', await h.request('carol', 'GET', '/v1/invoices?sort=nope'));
    await check('get', '/v1/invoices/{id}', await h.request('carol', 'GET', `/v1/invoices/${inv.id}`));
    await check('get', '/v1/invoices/{id}', await h.request('erin', 'GET', `/v1/invoices/${inv.id}`));
    await check('get', '/v1/invoices', await h.request(null, 'GET', '/v1/invoices'));

    const paid = await h.pay('carol', inv.id);
    await check('post', '/v1/payments', paid);
    await check('post', '/v1/payments', await h.pay('carol', inv.id));
    await check('post', '/v1/payments', await h.pay('alice', inv.id));
    await check(
      'post',
      '/v1/payments',
      await h.request('carol', 'POST', '/v1/payments', {
        invoiceId: inv.id,
        paymentMethodToken: 'tok_visa_success',
      }),
    );
    await check('post', '/v1/payments', await h.pay('carol', randomUUID()));
    const k = `key-${randomUUID()}`;
    await h.pay('carol', inv.id, 'tok_visa_success', k);
    const other = await h.issueInvoice('carol');
    await check('post', '/v1/payments', await h.pay('carol', other.id, 'tok_card_declined', k));
    await check('post', '/v1/payments', await h.pay('carol', other.id, 'tok_card_declined'));

    const payment = paid.json() as { id: string };
    await check('get', '/v1/payments', await h.request('carol', 'GET', '/v1/payments?kind=premium'));
    await check('get', '/v1/payments/{id}', await h.request('carol', 'GET', `/v1/payments/${payment.id}`));
    await check('get', '/v1/payments/{id}', await h.request('erin', 'GET', `/v1/payments/${payment.id}`));

    const refund = await h.request(
      'admin',
      'POST',
      '/v1/refunds',
      { paymentId: payment.id, amountMinor: 10, reason: 'r' },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    expect(refund.statusCode).toBe(201);
    await check('post', '/v1/refunds', refund);
    await check(
      'post',
      '/v1/refunds',
      await h.request(
        'carol',
        'POST',
        '/v1/refunds',
        { paymentId: payment.id, amountMinor: 10, reason: 'r' },
        { 'idempotency-key': `key-${randomUUID()}` },
      ),
    );
    await check(
      'post',
      '/v1/refunds',
      await h.request(
        'admin',
        'POST',
        '/v1/refunds',
        { paymentId: payment.id, amountMinor: 10_000_000, reason: 'r' },
        { 'idempotency-key': `key-${randomUUID()}` },
      ),
    );
    await check('get', '/v1/refunds', await h.request('admin', 'GET', '/v1/refunds'));
    await check('get', '/v1/refunds', await h.request('carol', 'GET', '/v1/refunds?compensation=false'));

    await check('get', '/v1/audit-logs', await h.request('admin', 'GET', '/v1/audit-logs'));
    await check('get', '/v1/audit-logs', await h.request('carol', 'GET', '/v1/audit-logs'));
  });
});
