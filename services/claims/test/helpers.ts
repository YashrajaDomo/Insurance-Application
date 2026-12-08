// Test setup for the claims service: boots it in-process (PGlite + in-memory bus), seeds users via
// IdentityChanged, and offers small helpers to publish policy/document/payment events and call the API.
import { randomUUID, createHash } from 'node:crypto';
import {
  cipherFromConfig,
  InMemoryBroker,
  makeEvent,
  type AiClient,
  type EventEnvelope,
  type Role,
} from '@insurance/service-kit';
import { createTestAuth, testEnv } from '@insurance/service-kit/testing';
import { buildService } from '../src/app.js';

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

export function isoDate(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

export async function setup(opts: { ai?: AiClient } = {}) {
  const broker = new InMemoryBroker();
  const auth = await createTestAuth();
  const { app, runtime, assessor } = await buildService({
    env: testEnv('claims'),
    broker,
    verifier: auth.verifier,
    ...(opts.ai ? { ai: opts.ai } : {}),
  });
  const versions = new Map<string, number>();

  /** Publishes an event into the broker (as another service would) and waits for the consumers. */
  async function publish(
    eventType: string,
    aggregateType: string,
    aggregateId: string,
    payload: object,
    version?: number,
  ) {
    const v = version ?? (versions.get(aggregateId) ?? 0) + 1;
    versions.set(aggregateId, Math.max(v, versions.get(aggregateId) ?? 0));
    const event = makeEvent(
      { eventType, aggregateType, aggregateId, aggregateVersion: v, payload },
      { producer: 'test', actor: { userId: 'system', role: 'system' }, correlationId: 'test-correlation-1' },
    ) as EventEnvelope;
    await broker.bus().publish(event);
    await broker.drain();
    return event;
  }

  async function identity(
    key: UserKey,
    status: 'active' | 'suspended' | 'deactivated' = 'active',
    assignedClientIds?: string[],
  ) {
    const u = USERS[key];
    return publish('IdentityChanged', 'user', u.userId, {
      userId: u.userId,
      role: u.role,
      status,
      email: `${key}@insure.local`,
      displayName: key,
      change: 'updated',
      ...(u.role === 'agent' ? { assignedClientIds: assignedClientIds ?? [] } : {}),
    });
  }

  function policyActivatedPayload(clientId: string, policyId = randomUUID()) {
    return {
      policyId,
      policyNumber: `POL-2026-${String(Math.floor(Math.random() * 999_999)).padStart(6, '0')}`,
      clientId,
      productId: randomUUID(),
      productName: 'Standard Auto',
      premiumMinor: 50_000,
      currency: 'USD',
      effectiveDate: isoDate(-30),
      expiryDate: isoDate(334),
      renewalDate: isoDate(304),
      coverages: [
        {
          code: 'COLL',
          name: 'Collision',
          limitMinor: 1_000_000,
          deductibleMinor: 50_000,
          premiumMinor: 20_000,
        },
        { code: 'THEFT', name: 'Theft', limitMinor: 200_000, deductibleMinor: 10_000, premiumMinor: 5_000 },
      ],
      paymentId: randomUUID(),
    };
  }

  async function activatePolicy(clientId: string) {
    const payload = policyActivatedPayload(clientId);
    await publish('PolicyActivated', 'policy', payload.policyId, payload, 5);
    return payload;
  }

  function documentPayload(ownerClientId: string, kind = 'claim_evidence', relatedId?: string) {
    return {
      documentId: randomUUID(),
      ownerClientId,
      kind,
      ...(relatedId ? { relatedId } : {}),
      fileName: 'photo.png',
      contentType: 'image/png',
      sizeBytes: 1234,
      sha256: createHash('sha256').update(randomUUID()).digest('hex'),
    };
  }

  async function uploadDocument(ownerClientId: string, kind = 'claim_evidence', relatedId?: string) {
    const payload = documentPayload(ownerClientId, kind, relatedId);
    await publish('DocumentUploaded', 'document', payload.documentId, payload);
    return payload.documentId;
  }

  /** The AI reader's result for a document (ClaimDocumentAnalyzed from notification-document). */
  async function analyzeDocument(
    documentId: string,
    ownerClientId: string,
    documentType: string,
    facts: object = {},
    status: 'analyzed' | 'unreadable' | 'not_analyzed' | 'failed' = 'analyzed',
    issues: string[] = [],
  ) {
    return publish(
      'ClaimDocumentAnalyzed',
      'document',
      documentId,
      { documentId, ownerClientId, status, documentType, facts, issues },
      2,
    );
  }

  async function customerUpdated(
    key: UserKey,
    fullName: string,
    profileComplete = true,
    extra: { dateOfBirth?: string | null } = {},
  ) {
    const u = USERS[key];
    // customer-product sends only a keyed fingerprint of the date of birth (AC-CUS-03); same dev key ring here.
    const dob =
      'dateOfBirth' in extra
        ? {
            dateOfBirthFingerprint: extra.dateOfBirth
              ? cipherFromConfig({ NODE_ENV: 'test' }).fingerprint(extra.dateOfBirth)
              : null,
          }
        : {};
    return publish('CustomerUpdated', 'customer', u.userId, {
      clientId: u.userId,
      email: `${key}@insure.local`,
      fullName,
      profileComplete,
      ...dob,
      change: 'updated',
    });
  }

  async function paymentSucceeded(
    claimId: string,
    clientId: string,
    amountMinor: number,
    kind: 'claim_payout' | 'premium' = 'claim_payout',
  ) {
    const paymentId = randomUUID();
    return publish('PaymentSucceeded', 'payment', paymentId, {
      paymentId,
      kind,
      clientId,
      amountMinor,
      currency: 'USD',
      ...(kind === 'claim_payout' ? { claimId } : { policyId: randomUUID(), invoiceId: randomUUID() }),
      providerRef: `prov_${paymentId.slice(0, 8)}`,
    });
  }

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    as?: UserKey,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const auth_ = as ? { authorization: `Bearer ${await auth.token(USERS[as])}` } : {};
    const res = await app.inject({
      method,
      url,
      headers: { ...auth_, ...headers },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    return {
      status: res.statusCode,
      body: res.body ? (res.json() as Record<string, unknown> & { [k: string]: unknown }) : undefined,
      headers: res.headers,
    };
  }

  /** Publishes pending outbox events and returns the ones produced by claims so far. */
  async function producedEvents() {
    await runtime.relay.flush();
    await broker.drain();
    return broker.published.filter((e) => e.producer === 'claims');
  }

  // Standard identities: alice -> carol, dave; bob -> erin; sam is suspended.
  for (const key of ['admin', 'carol', 'dave', 'erin'] as const) await identity(key);
  await identity('alice', 'active', [USERS.carol.userId, USERS.dave.userId]);
  await identity('bob', 'active', [USERS.erin.userId]);
  await identity('sam', 'suspended');

  const claimBody = (policyId: string, extra: object = {}) => ({
    policyId,
    coverageCode: 'COLL',
    incidentDate: isoDate(-5),
    description: 'Rear-ended at a traffic light',
    claimedAmountMinor: 300_000,
    ...extra,
  });

  /** Submits a claim as `as` against a fresh active policy of `client`; returns the claim body. */
  async function submitClaim(client: UserKey = 'carol', as: UserKey = client, extra: object = {}) {
    const policy = await activatePolicy(USERS[client].userId);
    const res = await call('POST', '/v1/claims', as, claimBody(policy.policyId, extra));
    if (res.status !== 201) throw new Error(`submit failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { id: string; [k: string]: unknown };
  }

  async function assign(claimId: string) {
    return call('POST', `/v1/claims/${claimId}/assign`, 'admin', { assessorId: USERS.admin.userId });
  }

  async function approve(claimId: string, approvedAmountMinor = 250_000) {
    return call('POST', `/v1/claims/${claimId}/decision`, 'admin', {
      decision: 'approve',
      approvedAmountMinor,
      reason: 'Covered loss',
    });
  }

  return {
    app,
    runtime,
    assessor,
    broker,
    auth,
    publish,
    identity,
    policyActivatedPayload,
    activatePolicy,
    documentPayload,
    uploadDocument,
    analyzeDocument,
    customerUpdated,
    paymentSucceeded,
    call,
    producedEvents,
    claimBody,
    submitClaim,
    assign,
    approve,
    close: async () => {
      await app.close();
      await runtime.db.close();
    },
  };
}

export type Harness = Awaited<ReturnType<typeof setup>>;
