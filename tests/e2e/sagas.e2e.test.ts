// E2E journeys 5 and 6: purchase compensation (refund / void) and a purchase under duplicate event delivery.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from './client.js';
import {
  activePolicy,
  approvedPolicy,
  expectEventContracts,
  invoiceFor,
  loginAs,
  ok,
  pay,
  published,
} from './helpers.js';
import { startStack, stopStack, type Stack } from './stack.js';

let stack: Stack;
let carol: Client;
let admin: Client;

beforeAll(async () => {
  stack = await startStack();
  carol = await loginAs(stack, 'carol');
  admin = await loginAs(stack, 'admin');
});
afterAll(() => stopStack(stack));

describe('compensation', () => {
  // Path tested: the payment commits (PaymentSucceeded waits in the payments outbox), then carol cancels the
  // still-approved policy before any event is relayed. settle() then delivers both events.
  it('[AC-PAY-06] a paid policy cancelled before activation is refunded automatically', async () => {
    const policy = await approvedPolicy(stack, carol, admin);
    const invoice = await invoiceFor(carol, policy.id);
    const payment = ok(await pay(carol, invoice.id), 201);
    expect(payment.status).toBe('succeeded');

    const cancelled = ok(
      await carol.post(`/api/v1/policies/${policy.id}/cancel`, { reason: 'Changed my mind' }),
    );
    expect(cancelled.status).toBe('cancelled');
    await stack.settle();

    expect(ok(await carol.get(`/api/v1/policies/${policy.id}`)).status).toBe('cancelled');
    expect(published(stack, 'PolicyActivated', policy.id)).toHaveLength(0);
    const refunds = ok(await admin.get(`/api/v1/refunds?policyId=${policy.id}`));
    expect(refunds.data).toHaveLength(1);
    expect(refunds.data[0]).toMatchObject({ paymentId: payment.id, amountMinor: invoice.amountMinor });
    const refundEvents = published(stack, 'RefundCompleted').filter(
      (e) => e.payload['policyId'] === policy.id,
    );
    expect(refundEvents).toHaveLength(1);
    expect(refundEvents[0]!.payload['compensation']).toBe(true);
    expect(ok(await carol.get(`/api/v1/payments/${payment.id}`)).status).toBe('refunded');
  });

  it('[AC-PAY-06] an approved policy cancelled before payment has its invoice voided and cannot be paid', async () => {
    const policy = await approvedPolicy(stack, carol, admin);
    const invoice = await invoiceFor(carol, policy.id);
    ok(await carol.post(`/api/v1/policies/${policy.id}/cancel`, { reason: 'Found a cheaper offer' }));
    await stack.settle();

    expect(ok(await carol.get(`/api/v1/invoices/${invoice.id}`)).status).toBe('void');
    expect((await pay(carol, invoice.id)).status).toBe(409);
  });
});

describe('duplicate delivery', () => {
  it('[AC-EVT-02] with every event delivered twice, a purchase gives one invoice, one payment and one activation', async () => {
    stack.broker.duplicateDelivery = true;
    try {
      const policyId = await activePolicy(stack, carol, admin);

      expect(ok(await carol.get(`/api/v1/policies/${policyId}`)).status).toBe('active');
      expect(ok(await admin.get(`/api/v1/invoices?policyId=${policyId}`)).data).toHaveLength(1);
      expect(ok(await admin.get(`/api/v1/payments?policyId=${policyId}`)).data).toHaveLength(1);
      expect(
        published(stack, 'InvoiceIssued').filter((e) => e.payload['policyId'] === policyId),
      ).toHaveLength(1);
      expect(published(stack, 'PolicyActivated', policyId)).toHaveLength(1);
      const docs = ok(await carol.get(`/api/v1/documents?kind=policy_document&relatedId=${policyId}`));
      expect(docs.data).toHaveLength(1);
    } finally {
      stack.broker.duplicateDelivery = false;
    }
  });
});

describe('events', () => {
  it('[AC-EVT-04] every event published in this run matches its contract, and nothing was dead-lettered', async () => {
    await expectEventContracts(stack);
    expect(stack.broker.deadLetters).toEqual([]);
  });
});
