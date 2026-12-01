// Shared e2e data and steps: seed users, a valid auto quote, the purchase saga and the event contract check.
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { eventContractErrors } from '@insurance/service-kit/testing';
import { Client, type Json } from './client.js';
import type { Stack } from './stack.js';

export const USERS = {
  admin: { id: '00000000-0000-4000-8000-000000000001', email: 'admin@insure.local' },
  alice: { id: '00000000-0000-4000-8000-000000000011', email: 'alice.agent@insure.local' },
  bob: { id: '00000000-0000-4000-8000-000000000012', email: 'bob.agent@insure.local' },
  carol: { id: '00000000-0000-4000-8000-000000000101', email: 'carol.client@insure.local' },
  dave: { id: '00000000-0000-4000-8000-000000000102', email: 'dave.client@insure.local' },
  erin: { id: '00000000-0000-4000-8000-000000000103', email: 'erin.client@insure.local' },
  sam: { id: '00000000-0000-4000-8000-000000000104', email: 'sam.suspended@insure.local' },
} as const;

export const AUTO_PRODUCT_ID = '10000000-0000-4000-8000-000000000001';

/** A young driver (19) so the seeded `young_driver` underwriting rule raises a flag. */
export const AUTO_QUOTE = {
  productId: AUTO_PRODUCT_ID,
  inputs: { driverAge: 19, vehicleValueBand: 'medium', region: 'north' },
  coverageCodes: ['COLLISION'],
};

export async function loginAs(stack: Stack, user: keyof typeof USERS): Promise<Client> {
  return new Client(stack.gatewayUrl).login(USERS[user].email, stack.seedPassword);
}

/** Expects an HTTP status and returns the body (prints the body when the status is wrong). */
export function ok(res: { status: number; body: Json }, status = 200): Json {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

/** quote -> convert -> submit -> admin approve. Returns the approved policy. */
export async function approvedPolicy(stack: Stack, client: Client, admin: Client): Promise<Json> {
  const quote = ok(await client.post('/api/v1/quotes', AUTO_QUOTE), 201);
  const draft = ok(await client.post(`/api/v1/quotes/${quote.id}/convert`), 201);
  ok(await client.post(`/api/v1/policies/${draft.id}/submit`));
  const approved = ok(await admin.post(`/api/v1/policies/${draft.id}/decision`, { decision: 'approve' }));
  await stack.settle();
  return approved;
}

/** The open invoice payments-billing issued for a policy. */
export async function invoiceFor(client: Client, policyId: string): Promise<Json> {
  const invoices = ok(await client.get(`/api/v1/invoices?policyId=${policyId}`));
  expect(invoices.data).toHaveLength(1);
  return invoices.data[0];
}

export async function pay(client: Client, invoiceId: string, key = randomUUID()) {
  return client.post(
    '/api/v1/payments',
    { invoiceId, paymentMethodToken: 'tok_visa_success' },
    { 'idempotency-key': key },
  );
}

/** approvedPolicy + the client pays the invoice. Returns the policy id (the policy is then active). */
export async function activePolicy(stack: Stack, client: Client, admin: Client): Promise<string> {
  const policy = await approvedPolicy(stack, client, admin);
  const invoice = await invoiceFor(client, policy.id);
  ok(await pay(client, invoice.id), 201);
  await stack.settle();
  return policy.id;
}

/** A tiny valid PDF, accepted as an upload. */
export const PDF_FILE = {
  name: 'evidence.pdf',
  type: 'application/pdf',
  data: Buffer.from('%PDF-1.4\n%%EOF\n'),
};

/** Every event the broker published must match its JSON schema contract. */
export async function expectEventContracts(stack: Stack) {
  expect(stack.broker.published.length).toBeGreaterThan(0);
  const problems: string[] = [];
  for (const event of stack.broker.published) {
    for (const error of await eventContractErrors(event)) {
      problems.push(`${event.eventType} (${event.producer}): ${error}`);
    }
  }
  expect([...new Set(problems)]).toEqual([]);
}

/** Events of one type (optionally about one aggregate) the broker published. */
export function published(stack: Stack, eventType: string, aggregateId?: string) {
  return stack.broker.published.filter(
    (e) => e.eventType === eventType && (aggregateId === undefined || e.aggregateId === aggregateId),
  );
}
