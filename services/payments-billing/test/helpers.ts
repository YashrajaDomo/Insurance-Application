// Test setup: boots the service on PGlite + in-memory broker, seeds identities, and builds event fixtures.
import { randomUUID } from 'node:crypto';
import { InMemoryBroker, makeEvent, type EventEnvelope, type Role } from '@insurance/service-kit';
import { createTestAuth, testEnv } from '@insurance/service-kit/testing';
import { buildService } from '../src/app.js';
import type { MockPaymentProvider } from '../src/provider/index.js';

export const USERS = {
  admin: { userId: '00000000-0000-4000-8000-000000000001', role: 'admin' as Role },
  alice: { userId: '00000000-0000-4000-8000-000000000011', role: 'agent' as Role },
  bob: { userId: '00000000-0000-4000-8000-000000000012', role: 'agent' as Role },
  carol: { userId: '00000000-0000-4000-8000-000000000101', role: 'client' as Role },
  dave: { userId: '00000000-0000-4000-8000-000000000102', role: 'client' as Role },
  erin: { userId: '00000000-0000-4000-8000-000000000103', role: 'client' as Role },
  sam: { userId: '00000000-0000-4000-8000-000000000104', role: 'client' as Role },
};
export type UserKey = keyof typeof USERS;

const upstream = (producer: string) => ({
  producer,
  actor: { userId: USERS.admin.userId, role: 'admin' as const },
  correlationId: `corr-${randomUUID()}`,
});

const versions = new Map<string, number>();
export function identityChanged(
  user: UserKey,
  status: 'active' | 'suspended' = 'active',
  assignedClientIds?: string[],
): EventEnvelope {
  const u = USERS[user];
  const v = (versions.get(u.userId) ?? 0) + 1;
  versions.set(u.userId, v);
  return makeEvent(
    {
      eventType: 'IdentityChanged',
      aggregateType: 'user',
      aggregateId: u.userId,
      aggregateVersion: v,
      payload: {
        userId: u.userId,
        role: u.role,
        status,
        email: `${user}@insure.local`,
        displayName: user,
        change: 'updated',
        ...(assignedClientIds ? { assignedClientIds } : {}),
      },
    },
    upstream('identity-access'),
  ) as EventEnvelope;
}

export function policyApproved(
  clientId: string,
  opts: { policyId?: string; premiumMinor?: number } = {},
): EventEnvelope {
  const policyId = opts.policyId ?? randomUUID();
  return makeEvent(
    {
      eventType: 'PolicyApproved',
      aggregateType: 'policy',
      aggregateId: policyId,
      aggregateVersion: 3,
      payload: {
        policyId,
        policyNumber: 'POL-2026-000001',
        clientId,
        productId: '10000000-0000-4000-8000-000000000001',
        productName: 'Standard Auto',
        premiumMinor: opts.premiumMinor ?? 120000,
        currency: 'USD',
        approvedBy: USERS.admin.userId,
      },
    },
    upstream('quote-policy'),
  ) as EventEnvelope;
}

export function policyCancelled(clientId: string, policyId: string, wasActive: boolean): EventEnvelope {
  return makeEvent(
    {
      eventType: 'PolicyCancelled',
      aggregateType: 'policy',
      aggregateId: policyId,
      aggregateVersion: 4,
      payload: {
        policyId,
        policyNumber: 'POL-2026-000001',
        clientId,
        previousStatus: wasActive ? 'active' : 'approved',
        cancellationReason: 'CLIENT_REQUEST',
        wasActive,
      },
    },
    upstream('quote-policy'),
  ) as EventEnvelope;
}

export function claimApproved(
  clientId: string,
  opts: { claimId?: string; amountMinor?: number; to?: string } = {},
): EventEnvelope {
  const claimId = opts.claimId ?? randomUUID();
  return makeEvent(
    {
      eventType: 'ClaimStatusChanged',
      aggregateType: 'claim',
      aggregateId: claimId,
      aggregateVersion: 3,
      payload: {
        claimId,
        claimNumber: 'CLM-2026-000001',
        clientId,
        policyId: randomUUID(),
        from: 'under_review',
        to: opts.to ?? 'approved',
        approvedAmountMinor: opts.amountMinor ?? 50000,
        currency: 'USD',
      },
    },
    upstream('claims'),
  ) as EventEnvelope;
}

export async function setup() {
  const auth = await createTestAuth();
  const broker = new InMemoryBroker();
  const { app, runtime } = await buildService({
    env: testEnv('payments-billing'),
    broker,
    verifier: auth.verifier,
  });
  const provider = app.paymentProvider as MockPaymentProvider;

  const tokens = {} as Record<UserKey, string>;
  for (const k of Object.keys(USERS) as UserKey[]) tokens[k] = await auth.token(USERS[k]);

  /** Publish events into the broker and wait until consumers are done. */
  const publish = async (...events: EventEnvelope[]) => {
    for (const e of events) await broker.bus().publish(e);
    await broker.drain();
  };
  /** Flush this service's outbox and return the events it published. */
  const flush = async () => {
    await runtime.relay.flush();
    return broker.published.filter((e) => e.producer === 'payments-billing');
  };

  // Seed identities: alice -> carol, dave; bob -> erin; sam suspended.
  await publish(
    identityChanged('admin'),
    identityChanged('alice', 'active', [USERS.carol.userId, USERS.dave.userId]),
    identityChanged('bob', 'active', [USERS.erin.userId]),
    identityChanged('carol'),
    identityChanged('dave'),
    identityChanged('erin'),
    identityChanged('sam', 'suspended'),
  );

  const request = (
    user: UserKey | null,
    method: 'GET' | 'POST',
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method,
      url,
      headers: { ...(user ? { authorization: `Bearer ${tokens[user]}` } : {}), ...headers },
      ...(body !== undefined ? { payload: body as object } : {}),
    });

  /** Issues an invoice for `client` via PolicyApproved and returns it (as seen by admin). */
  const issueInvoice = async (client: UserKey, premiumMinor = 120000) => {
    const ev = policyApproved(USERS[client].userId, { premiumMinor });
    await publish(ev);
    const res = await request(
      'admin',
      'GET',
      `/v1/invoices?policyId=${(ev.payload as { policyId: string }).policyId}`,
    );
    return res.json().data[0] as { id: string; policyId: string; amountMinor: number; invoiceNumber: string };
  };

  const pay = (user: UserKey, invoiceId: string, token = 'tok_visa_success', key = `key-${randomUUID()}`) =>
    request(
      user,
      'POST',
      '/v1/payments',
      { invoiceId, paymentMethodToken: token },
      { 'idempotency-key': key },
    );

  const close = async () => {
    await app.close();
    await runtime.db.close();
  };

  return { app, runtime, broker, provider, tokens, publish, flush, request, issueInvoice, pay, close, auth };
}

export type Harness = Awaited<ReturnType<typeof setup>>;
