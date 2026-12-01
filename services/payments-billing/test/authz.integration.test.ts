// Authorization matrix: 401 / 403 / cross-account 404 / admin access / suspended accounts / assignment removal.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { identityChanged, setup, USERS, type Harness } from './helpers.js';

let h: Harness;
let carolInv: { id: string; policyId: string };
let erinInv: { id: string; policyId: string };
let erinPayment: { id: string };

beforeAll(async () => {
  h = await setup();
  carolInv = await h.issueInvoice('carol');
  erinInv = await h.issueInvoice('erin');
  await h.issueInvoice('erin');
  erinPayment = (await h.pay('erin', erinInv.id)).json();
});
afterAll(() => h.close());

const key = () => ({ 'idempotency-key': `key-${randomUUID()}` });

describe('authorization', () => {
  it('[AC-AUTHZ-01] every endpoint requires a valid access token', async () => {
    const calls: [string, string][] = [
      ['GET', '/v1/invoices'],
      ['GET', `/v1/invoices/${carolInv.id}`],
      ['GET', '/v1/payments'],
      ['GET', `/v1/payments/${erinPayment.id}`],
      ['POST', '/v1/payments'],
      ['GET', '/v1/refunds'],
      ['POST', '/v1/refunds'],
      ['GET', '/v1/audit-logs'],
    ];
    for (const [method, url] of calls) {
      const res = await h.request(null, method as 'GET' | 'POST', url, method === 'POST' ? {} : undefined);
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      expect(res.json().code).toBe('UNAUTHENTICATED');
    }
    const bad = await h.app.inject({
      method: 'GET',
      url: '/v1/invoices',
      headers: { authorization: 'Bearer nope' },
    });
    expect(bad.statusCode).toBe(401);
    const wrongAud = await h.auth.token(USERS.carol, { audience: 'other' });
    expect(
      (
        await h.app.inject({
          method: 'GET',
          url: '/v1/invoices',
          headers: { authorization: `Bearer ${wrongAud}` },
        })
      ).statusCode,
    ).toBe(401);
    expect((await h.app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
  });

  it('[AC-AUTHZ-03] agents and admins cannot pay (403, audited); clients and agents cannot refund or read audit logs (403)', async () => {
    for (const user of ['alice', 'admin'] as const) {
      const res = await h.request(
        user,
        'POST',
        '/v1/payments',
        { invoiceId: carolInv.id, paymentMethodToken: 'tok_visa_success' },
        key(),
      );
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('FORBIDDEN');
    }
    for (const user of ['carol', 'alice'] as const) {
      const r = await h.request(
        user,
        'POST',
        '/v1/refunds',
        { paymentId: erinPayment.id, amountMinor: 1, reason: 'x' },
        key(),
      );
      expect(r.statusCode).toBe(403);
      expect((await h.request(user, 'GET', '/v1/audit-logs')).statusCode).toBe(403);
    }
    const denied = (
      await h.request('admin', 'GET', '/v1/audit-logs?outcome=denied&action=payment.create')
    ).json().data;
    expect(denied.some((d: { actorId: string }) => d.actorId === USERS.alice.userId)).toBe(true);
    expect(denied.some((d: { actorId: string }) => d.actorId === USERS.admin.userId)).toBe(true);
    const deniedRefund = (
      await h.request('admin', 'GET', '/v1/audit-logs?outcome=denied&action=refund.create')
    ).json().data;
    expect(deniedRefund.length).toBeGreaterThanOrEqual(2);
  });

  it("[AC-AUTHZ-04][AC-AUTHZ-03] a client cannot read or pay another client's invoice (404, payment attempt audited)", async () => {
    expect((await h.request('carol', 'GET', `/v1/invoices/${erinInv.id}`)).statusCode).toBe(404);
    expect((await h.request('carol', 'GET', `/v1/payments/${erinPayment.id}`)).statusCode).toBe(404);
    const before = h.provider.calls.charge;
    const pay = await h.pay('carol', erinInv.id);
    expect(pay.statusCode).toBe(404);
    expect(h.provider.calls.charge).toBe(before);
    const denied = (
      await h.request('admin', 'GET', `/v1/audit-logs?outcome=denied&actorId=${USERS.carol.userId}`)
    ).json().data;
    expect(denied.some((d: { resourceId: string }) => d.resourceId === erinInv.id)).toBe(true);
    // lists are scoped
    const list = (await h.request('carol', 'GET', '/v1/invoices')).json();
    expect(list.data.every((i: { clientId: string }) => i.clientId === USERS.carol.userId)).toBe(true);
    expect(
      (await h.request('carol', 'GET', `/v1/invoices?clientId=${USERS.erin.userId}`)).json().data,
    ).toHaveLength(0);
    expect(
      (await h.request('carol', 'GET', `/v1/payments?invoiceId=${erinInv.id}`)).json().data,
    ).toHaveLength(0);
  });

  it('[AC-AUTHZ-02] agents only see assigned clients (alice: carol+dave, never erin)', async () => {
    expect((await h.request('alice', 'GET', `/v1/invoices/${carolInv.id}`)).statusCode).toBe(200);
    expect((await h.request('alice', 'GET', `/v1/invoices/${erinInv.id}`)).statusCode).toBe(404);
    expect((await h.request('alice', 'GET', `/v1/payments/${erinPayment.id}`)).statusCode).toBe(404);
    const list = (await h.request('alice', 'GET', '/v1/invoices')).json();
    expect(list.data.length).toBeGreaterThan(0);
    expect(
      list.data.every((i: { clientId: string }) =>
        [USERS.carol.userId, USERS.dave.userId].includes(i.clientId),
      ),
    ).toBe(true);
    expect((await h.request('alice', 'GET', '/v1/payments')).json().data).toHaveLength(0);
    // bob is assigned erin
    expect((await h.request('bob', 'GET', `/v1/payments/${erinPayment.id}`)).statusCode).toBe(200);
    expect((await h.request('bob', 'GET', '/v1/invoices')).json().data).toHaveLength(2);
  });

  it('[AC-AUTHZ-02] admins can read everything', async () => {
    expect((await h.request('admin', 'GET', `/v1/invoices/${erinInv.id}`)).statusCode).toBe(200);
    expect((await h.request('admin', 'GET', `/v1/payments/${erinPayment.id}`)).statusCode).toBe(200);
    expect((await h.request('admin', 'GET', '/v1/invoices')).json().page.totalItems).toBe(3);
  });

  it('[AC-AUTHZ-01][AC-IAM-05] a suspended account is rejected even with a valid token', async () => {
    const res = await h.request('sam', 'GET', '/v1/invoices');
    expect(res.statusCode).toBe(403);
    await h.publish(identityChanged('carol', 'suspended'));
    expect((await h.request('carol', 'GET', '/v1/invoices')).statusCode).toBe(403);
    expect((await h.pay('carol', carolInv.id)).statusCode).toBe(403);
    await h.publish(identityChanged('carol', 'active'));
    expect((await h.request('carol', 'GET', '/v1/invoices')).statusCode).toBe(200);
  });

  it("[AC-AUTHZ-05] removing an assignment revokes the agent's access after projection", async () => {
    expect((await h.request('alice', 'GET', `/v1/invoices/${carolInv.id}`)).statusCode).toBe(200);
    await h.publish(identityChanged('alice', 'active', [USERS.dave.userId]));
    expect((await h.request('alice', 'GET', `/v1/invoices/${carolInv.id}`)).statusCode).toBe(404);
    expect((await h.request('alice', 'GET', '/v1/invoices')).json().data).toHaveLength(0);
  });
});
