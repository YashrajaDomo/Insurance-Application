/** Test setup: boots ai-agents on PGlite + the in-memory broker with a scripted model, plus event factories. */
import { randomUUID } from 'node:crypto';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { InMemoryBroker, makeEvent, type EventEnvelope, type Role } from '@insurance/service-kit';
import { createTestAuth, testEnv } from '@insurance/service-kit/testing';
import { buildService } from '../src/app.js';

export const USERS = {
  admin: {
    userId: '00000000-0000-4000-8000-000000000001',
    role: 'admin',
    email: 'admin@insure.local',
    name: 'Ada Admin',
  },
  alice: {
    userId: '00000000-0000-4000-8000-000000000011',
    role: 'agent',
    email: 'alice.agent@insure.local',
    name: 'Alice Agent',
  },
  bob: {
    userId: '00000000-0000-4000-8000-000000000012',
    role: 'agent',
    email: 'bob.agent@insure.local',
    name: 'Bob Agent',
  },
  carol: {
    userId: '00000000-0000-4000-8000-000000000101',
    role: 'client',
    email: 'carol.client@insure.local',
    name: 'Carol Client',
  },
  dave: {
    userId: '00000000-0000-4000-8000-000000000102',
    role: 'client',
    email: 'dave.client@insure.local',
    name: 'Dave Client',
  },
  erin: {
    userId: '00000000-0000-4000-8000-000000000103',
    role: 'client',
    email: 'erin.client@insure.local',
    name: 'Erin Client',
  },
} as const;
export type UserKey = keyof typeof USERS;

const versions = new Map<string, number>();
const nextVersion = (id: string) => {
  const v = (versions.get(id) ?? 0) + 1;
  versions.set(id, v);
  return v;
};

/** A schema-shaped event from another service (aggregate versions increase per aggregate). */
export function ev(
  eventType: string,
  aggregateType: string,
  aggregateId: string,
  payload: Record<string, unknown>,
  producer = 'test',
  occurredAt?: string,
): EventEnvelope {
  const e = makeEvent(
    {
      eventType,
      aggregateType,
      aggregateId,
      aggregateVersion: nextVersion(`${aggregateType}:${aggregateId}`),
      payload,
    },
    { producer, actor: { userId: 'system', role: 'system' }, correlationId: 'test-corr-0001' },
  ) as EventEnvelope;
  return occurredAt ? { ...e, occurredAt } : e;
}

export function identityEvent(key: UserKey, assignedClientIds?: string[]): EventEnvelope {
  const u = USERS[key];
  return ev(
    'IdentityChanged',
    'user',
    u.userId,
    {
      userId: u.userId,
      role: u.role as Role,
      status: 'active',
      email: u.email,
      displayName: u.name,
      change: 'created',
      ...(assignedClientIds ? { assignedClientIds } : {}),
    },
    'identity-access',
  );
}

export const PRODUCT_ID = '10000000-0000-4000-8000-000000000001';

export function productEvent(overrides: Record<string, unknown> = {}) {
  return ev('ProductUpdated', 'product', PRODUCT_ID, {
    productId: PRODUCT_ID,
    code: 'AUTO-STD',
    name: 'Auto Standard',
    description: 'Car insurance with collision and theft cover',
    line: 'auto',
    status: 'active',
    currency: 'USD',
    basePremiumMinor: 50000,
    minPremiumMinor: 20000,
    termMonths: 12,
    pricingVersion: 1,
    ratingInputs: [],
    pricingRules: [],
    coverages: [
      {
        code: 'COLL',
        name: 'Collision',
        description: 'Crash damage',
        limitMinor: 1000000,
        deductibleMinor: 50000,
        premiumMinor: 20000,
        required: true,
      },
    ],
    ...overrides,
  });
}

export interface PolicyFixture {
  policyId: string;
  policyNumber: string;
  clientId: string;
}

let seq = 0;
export function newPolicy(client: UserKey): PolicyFixture {
  seq++;
  return {
    policyId: randomUUID(),
    policyNumber: `POL-2026-${String(seq).padStart(6, '0')}`,
    clientId: USERS[client].userId,
  };
}

export function policySubmitted(p: PolicyFixture, o: { premiumMinor?: number; flags?: string[] } = {}) {
  return ev(
    'PolicySubmitted',
    'policy',
    p.policyId,
    {
      policyId: p.policyId,
      policyNumber: p.policyNumber,
      clientId: p.clientId,
      productId: PRODUCT_ID,
      productName: 'Auto Standard',
      premiumMinor: o.premiumMinor ?? 60000,
      currency: 'USD',
      underwritingFlags: o.flags ?? [],
    },
    'quote-policy',
  );
}

export function policyActivated(p: PolicyFixture, effectiveDate = '2026-01-01') {
  return ev(
    'PolicyActivated',
    'policy',
    p.policyId,
    {
      policyId: p.policyId,
      policyNumber: p.policyNumber,
      clientId: p.clientId,
      productId: PRODUCT_ID,
      productName: 'Auto Standard',
      productLine: 'auto',
      premiumMinor: 60000,
      currency: 'USD',
      effectiveDate,
      expiryDate: '2026-12-31',
      renewalDate: '2026-12-01',
      coverages: [
        { code: 'COLL', name: 'Collision', limitMinor: 1000000, deductibleMinor: 50000, premiumMinor: 20000 },
      ],
      paymentId: randomUUID(),
    },
    'quote-policy',
  );
}

export interface ClaimFixture {
  claimId: string;
  claimNumber: string;
  clientId: string;
  policyId: string;
  intakeId: string;
}

export function newClaim(p: PolicyFixture): ClaimFixture {
  seq++;
  return {
    claimId: randomUUID(),
    claimNumber: `CLM-2026-${String(seq).padStart(6, '0')}`,
    clientId: p.clientId,
    policyId: p.policyId,
    intakeId: randomUUID(),
  };
}

export function claimSubmitted(
  c: ClaimFixture,
  p: PolicyFixture,
  o: { incidentDate?: string; amountMinor?: number } = {},
) {
  return ev(
    'ClaimSubmitted',
    'claim',
    c.claimId,
    {
      claimId: c.claimId,
      claimNumber: c.claimNumber,
      clientId: c.clientId,
      policyId: c.policyId,
      policyNumber: p.policyNumber,
      coverageCode: 'COLL',
      incidentDate: o.incidentDate ?? '2026-06-15',
      claimedAmountMinor: o.amountMinor ?? 250000,
      currency: 'USD',
      intakeId: c.intakeId,
    },
    'claims',
  );
}

export function documentUploaded(
  ownerClientId: string,
  relatedId: string,
  sha256: string,
  documentId = randomUUID(),
) {
  return ev(
    'DocumentUploaded',
    'document',
    documentId,
    {
      documentId,
      ownerClientId,
      kind: 'claim_evidence',
      relatedId,
      fileName: 'repair-estimate.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1234,
      sha256,
    },
    'notification-document',
  );
}

export function documentAnalyzed(
  documentId: string,
  ownerClientId: string,
  relatedId: string,
  facts: Record<string, unknown>,
  o: { documentType?: string; embeddedInstructions?: boolean } = {},
) {
  return ev(
    'ClaimDocumentAnalyzed',
    'document',
    documentId,
    {
      documentId,
      ownerClientId,
      relatedId,
      status: 'analyzed',
      documentType: o.documentType ?? 'repair_estimate',
      facts,
      issues: [],
      ...(o.embeddedInstructions ? { embeddedInstructions: true } : {}),
    },
    'notification-document',
  );
}

export async function setup(opts: { model?: BaseChatModel | null } = {}) {
  const broker = new InMemoryBroker();
  const auth = await createTestAuth();
  const { app, runtime, worker } = await buildService({
    env: testEnv('ai-agents', {
      RATE_LIMIT_PER_MINUTE: '100000',
      FRAUD_START_DELAY_MS: '0',
      AGENTS_MAX_ATTEMPTS: '3',
    }),
    broker,
    verifier: auth.verifier,
    model: opts.model === undefined ? null : opts.model,
  });
  const tokens = {} as Record<UserKey, string>;
  for (const k of Object.keys(USERS) as UserKey[]) {
    const u = USERS[k];
    tokens[k] = await auth.token({ userId: u.userId, role: u.role, email: u.email });
  }

  async function publish(...events: EventEnvelope[]) {
    for (const e of events) await broker.bus().publish(e);
    await broker.drain();
  }

  /** Standard identities: alice -> carol, dave; bob -> erin; plus the product on sale. */
  async function seed() {
    await publish(
      identityEvent('admin'),
      identityEvent('carol'),
      identityEvent('dave'),
      identityEvent('erin'),
      identityEvent('alice', [USERS.carol.userId, USERS.dave.userId]),
      identityEvent('bob', [USERS.erin.userId]),
      productEvent(),
    );
  }

  async function call(method: 'GET' | 'POST', url: string, as?: UserKey, body?: unknown) {
    const res = await app.inject({
      method,
      url,
      headers: as ? { authorization: `Bearer ${tokens[as]}` } : {},
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    const json = res.body ? JSON.parse(res.body) : undefined;
    return { status: res.statusCode, body: json };
  }

  async function close() {
    await app.close();
    await runtime.db.close();
  }

  return { app, runtime, worker, broker, publish, seed, call, close };
}

export type Harness = Awaited<ReturnType<typeof setup>>;
