/** Test setup: boots the service on PGlite + in-memory broker, plus the seed users and an IdentityChanged publisher. */
import { InMemoryBroker, makeEvent, type EventEnvelope, type Role } from '@insurance/service-kit';
import { createTestAuth, testEnv, type TestAuth } from '@insurance/service-kit/testing';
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
  sam: {
    userId: '00000000-0000-4000-8000-000000000104',
    role: 'client',
    email: 'sam.suspended@insure.local',
    name: 'Sam Suspended',
  },
} as const;
export type UserKey = keyof typeof USERS;

export function identityEvent(
  key: UserKey,
  version: number,
  overrides: Partial<{
    status: string;
    email: string;
    displayName: string;
    change: string;
    assignedClientIds: string[];
    role: Role;
  }> = {},
): EventEnvelope {
  const u = USERS[key];
  return makeEvent(
    {
      eventType: 'IdentityChanged',
      aggregateType: 'user',
      aggregateId: u.userId,
      aggregateVersion: version,
      payload: {
        userId: u.userId,
        role: overrides.role ?? u.role,
        status: overrides.status ?? 'active',
        email: overrides.email ?? u.email,
        displayName: overrides.displayName ?? u.name,
        change: overrides.change ?? (version === 1 ? 'created' : 'updated'),
        ...(overrides.assignedClientIds ? { assignedClientIds: overrides.assignedClientIds } : {}),
      },
    },
    {
      producer: 'identity-access',
      actor: { userId: 'system', role: 'system' },
      correlationId: 'test-corr-0001',
    },
  ) as EventEnvelope;
}

export async function setup(opts: { seed?: boolean } = {}) {
  const broker = new InMemoryBroker();
  const auth: TestAuth = await createTestAuth();
  const { app, runtime } = await buildService({
    env: testEnv('customer-product', {
      SEED_ON_START: opts.seed === false ? 'false' : 'true',
      RATE_LIMIT_PER_MINUTE: '100000',
    }),
    broker,
    verifier: auth.verifier,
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

  /** Projects the standard seed identities: alice -> carol, dave; bob -> erin; sam suspended. */
  async function seedIdentities() {
    await publish(
      identityEvent('admin', 1),
      identityEvent('carol', 1),
      identityEvent('dave', 1),
      identityEvent('erin', 1),
      identityEvent('sam', 1),
      identityEvent('alice', 1, { assignedClientIds: [USERS.carol.userId, USERS.dave.userId] }),
      identityEvent('bob', 1, { assignedClientIds: [USERS.erin.userId] }),
    );
    await publish(identityEvent('sam', 2, { status: 'suspended', change: 'status_changed' }));
  }

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    url: string,
    as?: UserKey,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await app.inject({
      method,
      url,
      headers: { ...(as ? { authorization: `Bearer ${tokens[as]}` } : {}), ...headers },
      ...(body !== undefined ? { payload: body as object } : {}),
    });
    // JSON.parse is untyped on purpose: tests assert on arbitrary response fields.
    const json = res.body ? JSON.parse(res.body) : undefined;
    return { status: res.statusCode, body: json, headers: res.headers };
  }

  /** Publishes the outbox and returns the events emitted since the last call. */
  let seen = 0;
  async function flushEvents(): Promise<EventEnvelope[]> {
    await runtime.relay.flush();
    await broker.drain();
    const fresh = broker.published.slice(seen).filter((e) => e.producer === 'customer-product');
    seen = broker.published.length;
    return fresh;
  }

  async function close() {
    await app.close();
    await runtime.db.close();
  }

  return { app, runtime, broker, auth, tokens, publish, seedIdentities, call, flushEvents, close };
}

export type Harness = Awaited<ReturnType<typeof setup>>;

/** A valid draft product body used across tests. */
export function draftProduct(code = 'PET-BASIC') {
  return {
    code,
    name: 'Pet Basic',
    description: 'Vet bills cover',
    line: 'health',
    basePremiumMinor: 20000,
    minPremiumMinor: 10000,
    termMonths: 12,
    ratingInputs: [
      { name: 'petAge', label: 'Pet age', type: 'integer', required: true, min: 0, max: 30 },
      { name: 'species', label: 'Species', type: 'enum', required: true, values: ['cat', 'dog'] },
    ],
    pricingRules: [
      {
        type: 'band',
        input: 'petAge',
        bands: [
          { min: 0, max: 5, factorBp: 9000 },
          { min: 6, max: 30, factorBp: 14000 },
        ],
      },
      { type: 'lookup', input: 'species', values: { cat: 9000, dog: 11000 } },
    ],
    coverages: [
      {
        code: 'VET',
        name: 'Vet bills',
        description: 'Treatment',
        limitMinor: 500000,
        deductibleMinor: 10000,
        premiumMinor: 5000,
        required: true,
      },
    ],
  };
}
