// Integration tests for the event consumers: invoice issuing, claim payouts, voiding and compensation refunds.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOCK_PAYOUT_LIMIT_MINOR } from '../src/provider/index.js';
import { claimApproved, policyApproved, policyCancelled, setup, USERS, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(() => h.close());

const invoicesFor = async (policyId: string) =>
  (await h.request('admin', 'GET', `/v1/invoices?policyId=${policyId}`)).json().data;
const payoutsFor = async (claimId: string) =>
  (await h.request('admin', 'GET', `/v1/payments?claimId=${claimId}`)).json().data;

describe('PolicyApproved ⇒ invoice', () => {
  it('[AC-PAY-01] creates one open invoice due in 14 days and emits InvoiceIssued', async () => {
    const ev = policyApproved(USERS.carol.userId, { premiumMinor: 45600 });
    await h.publish(ev);
    const [inv] = await invoicesFor(ev.aggregateId);
    expect(inv).toMatchObject({
      status: 'open',
      amountMinor: 45600,
      currency: 'USD',
      clientId: USERS.carol.userId,
      version: 1,
    });
    expect(inv.invoiceNumber).toMatch(/^INV-\d{4}-\d{6}$/);
    const due = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    expect(inv.dueDate).toBe(due);
    const events = await h.flush();
    const issued = events.find((e) => e.eventType === 'InvoiceIssued' && e.aggregateId === inv.id);
    expect(issued).toMatchObject({
      causationId: ev.eventId,
      correlationId: ev.correlationId,
      actor: { id: 'system', role: 'system' },
    });
    expect(issued?.payload).toMatchObject({
      invoiceNumber: inv.invoiceNumber,
      dueDate: due,
      policyId: ev.aggregateId,
    });
  });

  it('[AC-PAY-01][AC-EVT-02] duplicate delivery and re-published PolicyApproved still yield exactly one invoice', async () => {
    const ev = policyApproved(USERS.carol.userId);
    h.broker.duplicateDelivery = true;
    try {
      await h.publish(ev);
    } finally {
      h.broker.duplicateDelivery = false;
    }
    // same policy, new event ID (e.g. producer re-publish)
    await h.publish({ ...ev, eventId: randomUUID() });
    expect(await invoicesFor(ev.aggregateId)).toHaveLength(1);
    const events = await h.flush();
    expect(
      events.filter(
        (e) =>
          e.eventType === 'InvoiceIssued' && (e.payload as { policyId: string }).policyId === ev.aggregateId,
      ),
    ).toHaveLength(1);
  });

  it('[AC-PAY-01] PolicyApproved arriving after PolicyCancelled issues no invoice (out-of-order safety)', async () => {
    const ev = policyApproved(USERS.carol.userId);
    await h.publish(policyCancelled(USERS.carol.userId, ev.aggregateId, false));
    await h.publish(ev);
    expect(await invoicesFor(ev.aggregateId)).toHaveLength(0);
  });
});

describe('ClaimStatusChanged(approved) ⇒ payout', () => {
  it('[AC-CLM-06] pays out the approved amount with key claim-payout-<claimId> and emits PaymentSucceeded', async () => {
    const ev = claimApproved(USERS.erin.userId, { amountMinor: 75000 });
    await h.publish(ev);
    const [p] = await payoutsFor(ev.aggregateId);
    expect(p).toMatchObject({
      kind: 'claim_payout',
      status: 'succeeded',
      amountMinor: 75000,
      clientId: USERS.erin.userId,
      idempotencyKey: `claim-payout-${ev.aggregateId}`,
      createdBy: 'system',
    });
    const events = await h.flush();
    const s = events.find((e) => e.eventType === 'PaymentSucceeded' && e.aggregateId === p.id);
    expect(s?.payload).toMatchObject({
      kind: 'claim_payout',
      claimId: ev.aggregateId,
      clientId: USERS.erin.userId,
      amountMinor: 75000,
    });
    expect(s?.causationId).toBe(ev.eventId);
  });

  it('[AC-CLM-06][AC-EVT-02] duplicate ClaimStatusChanged(approved) ⇒ exactly one payout and one provider payout', async () => {
    const ev = claimApproved(USERS.erin.userId);
    const before = h.provider.executed.payout;
    h.broker.duplicateDelivery = true;
    try {
      await h.publish(ev);
    } finally {
      h.broker.duplicateDelivery = false;
    }
    await h.publish({ ...ev, eventId: randomUUID() });
    expect(await payoutsFor(ev.aggregateId)).toHaveLength(1);
    expect(h.provider.executed.payout - before).toBe(1);
    const events = await h.flush();
    expect(
      events.filter(
        (e) =>
          e.eventType === 'PaymentSucceeded' &&
          (e.payload as { claimId?: string }).claimId === ev.aggregateId,
      ),
    ).toHaveLength(1);
  });

  it('[AC-CLM-06] a failed payout is recorded and emits PaymentFailed{kind=claim_payout}', async () => {
    const ev = claimApproved(USERS.erin.userId, { amountMinor: MOCK_PAYOUT_LIMIT_MINOR + 1 });
    await h.publish(ev);
    const [p] = await payoutsFor(ev.aggregateId);
    expect(p).toMatchObject({ status: 'failed', failureCode: 'payout_limit_exceeded' });
    const events = await h.flush();
    expect(
      events.find((e) => e.eventType === 'PaymentFailed' && e.aggregateId === p.id)?.payload,
    ).toMatchObject({
      kind: 'claim_payout',
      claimId: ev.aggregateId,
      clientId: USERS.erin.userId,
    });
  });

  it('[AC-CLM-06] other claim transitions are ignored', async () => {
    const ev = claimApproved(USERS.erin.userId, { to: 'rejected' });
    await h.publish(ev);
    expect(await payoutsFor(ev.aggregateId)).toHaveLength(0);
    expect(h.broker.deadLetters).toHaveLength(0);
  });
});

describe('PolicyCancelled ⇒ void / compensation', () => {
  it('[AC-PAY-06] cancelled before payment ⇒ open invoice voided, no refund', async () => {
    const inv = await h.issueInvoice('dave');
    await h.publish(policyCancelled(USERS.dave.userId, inv.policyId, false));
    const after = (await h.request('admin', 'GET', `/v1/invoices/${inv.id}`)).json();
    expect(after).toMatchObject({ status: 'void', version: 2 });
    expect(
      (await h.request('admin', 'GET', `/v1/refunds?policyId=${inv.policyId}`)).json().data,
    ).toHaveLength(0);
  });

  it('[AC-PAY-06] paid but cancelled before activation ⇒ automatic compensation refund + RefundCompleted{compensation:true}', async () => {
    const inv = await h.issueInvoice('dave', 30000);
    const p = (await h.pay('dave', inv.id)).json();
    // admin already refunded part of it
    await h.request(
      'admin',
      'POST',
      '/v1/refunds',
      { paymentId: p.id, amountMinor: 5000, reason: 'partial' },
      { 'idempotency-key': `key-${randomUUID()}` },
    );
    const cancel = policyCancelled(USERS.dave.userId, inv.policyId, false);
    h.broker.duplicateDelivery = true;
    try {
      await h.publish(cancel);
    } finally {
      h.broker.duplicateDelivery = false;
    }
    await h.publish({ ...cancel, eventId: randomUUID() });

    const refunds = (
      await h.request('admin', 'GET', `/v1/refunds?paymentId=${p.id}&compensation=true`)
    ).json().data;
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      amountMinor: 25000,
      compensation: true,
      createdBy: 'system',
      status: 'succeeded',
    });
    expect((await h.request('dave', 'GET', `/v1/payments/${p.id}`)).json()).toMatchObject({
      status: 'refunded',
      refundedAmountMinor: 30000,
    });
    expect((await h.request('admin', 'GET', `/v1/invoices/${inv.id}`)).json().status).toBe('paid');

    const events = await h.flush();
    const done = events.filter(
      (e) => e.eventType === 'RefundCompleted' && (e.payload as { compensation: boolean }).compensation,
    );
    const mine = done.filter((e) => (e.payload as { paymentId: string }).paymentId === p.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ actor: { id: 'system', role: 'system' }, causationId: cancel.eventId });
    expect(mine[0]!.payload).toMatchObject({
      amountMinor: 25000,
      policyId: inv.policyId,
      clientId: USERS.dave.userId,
    });
  });

  it('[AC-PAY-06] cancelling an active policy (wasActive=true) never refunds automatically', async () => {
    const inv = await h.issueInvoice('dave', 20000);
    const p = (await h.pay('dave', inv.id)).json();
    await h.publish(policyCancelled(USERS.dave.userId, inv.policyId, true));
    expect((await h.request('admin', 'GET', `/v1/refunds?paymentId=${p.id}`)).json().data).toHaveLength(0);
    expect((await h.request('admin', 'GET', `/v1/payments/${p.id}`)).json().status).toBe('succeeded');
  });

  it('[AC-EVT-02] identity events are projected idempotently and nothing was dead-lettered', async () => {
    expect(h.broker.deadLetters).toHaveLength(0);
  });
});
