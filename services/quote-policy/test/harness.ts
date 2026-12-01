// Test harness: boots quote-policy in-process (PGlite + in-memory broker), projects the seed users,
// the AUTO-STD product and customer names via events, and offers small request helpers.
import type { FastifyInstance } from 'fastify';
import { InMemoryBroker, type EventEnvelope, type Role } from '@insurance/service-kit';
import { createTestAuth, testEnv, type TestAuth } from '@insurance/service-kit/testing';
import { buildService } from '../src/app.js';
import type { QpRuntime } from '../src/config.js';
import { autoStd, event, IDS, identityEvent, productEvent } from './fixtures.js';

export type UserKey = 'admin' | 'alice' | 'bob' | 'carol' | 'dave' | 'erin' | 'sam';

const ROLES: Record<UserKey, Role> = {
  admin: 'admin',
  alice: 'agent',
  bob: 'agent',
  carol: 'client',
  dave: 'client',
  erin: 'client',
  sam: 'client',
};

export interface Harness {
  app: FastifyInstance;
  runtime: QpRuntime;
  broker: InMemoryBroker;
  auth: TestAuth;
  publish(e: EventEnvelope): Promise<void>;
  call(
    user: UserKey | null,
    method: string,
    url: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<{
    status: number;
    body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- tests inspect response shapes per assertion
    headers: Record<string, unknown>;
  }>;
  flush(): Promise<EventEnvelope[]>;
  close(): Promise<void>;
  defaultInputs: { driverAge: number; vehicleValueBand: string; region: string };
}

export async function startHarness(extraEnv: Record<string, string> = {}): Promise<Harness> {
  const broker = new InMemoryBroker();
  const auth = await createTestAuth();
  const { app, runtime } = await buildService({
    env: testEnv('quote-policy', { SEED_ON_START: 'true', ...extraEnv }),
    broker,
    verifier: auth.verifier,
  });

  const publish = async (e: EventEnvelope) => {
    await broker.bus().publish(e);
    await broker.drain();
  };

  await publish(identityEvent(IDS.admin, 'admin', 1));
  await publish(identityEvent(IDS.alice, 'agent', 1, { assignedClientIds: [IDS.carol, IDS.dave] }));
  await publish(identityEvent(IDS.bob, 'agent', 1, { assignedClientIds: [IDS.erin] }));
  for (const c of [IDS.carol, IDS.dave, IDS.erin]) await publish(identityEvent(c, 'client', 1));
  await publish(identityEvent(IDS.sam, 'client', 1, { status: 'suspended' }));
  await publish(productEvent(autoStd(), 1));
  await publish(
    event('CustomerUpdated', IDS.carol, 2, {
      clientId: IDS.carol,
      email: 'carol.client@insure.local',
      fullName: 'Carol Client',
      profileComplete: true,
      change: 'updated',
    }),
  );

  let seen = 0;
  return {
    app,
    runtime,
    broker,
    auth,
    publish,
    defaultInputs: { driverAge: 30, vehicleValueBand: 'high', region: 'urban' },
    async call(user, method, url, body, headers = {}) {
      const h: Record<string, string> = { ...headers };
      if (user) h['authorization'] = `Bearer ${await auth.token({ userId: IDS[user], role: ROLES[user] })}`;
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: h,
        ...(body !== undefined ? { payload: body as object } : {}),
      });
      return { status: res.statusCode, body: res.body ? res.json() : undefined, headers: res.headers };
    },
    /** Publishes pending outbox events and returns the ones produced by this service since the last call. */
    async flush() {
      await runtime.relay.flush();
      await broker.drain();
      const mine = broker.published.slice(seen).filter((e) => e.producer === 'quote-policy');
      seen = broker.published.length;
      return mine;
    },
    async close() {
      await app.close();
      await runtime.db.close();
    },
  };
}

export async function createQuote(h: Harness, user: UserKey, extra: Record<string, unknown> = {}) {
  const res = await h.call(user, 'POST', '/v1/quotes', {
    productId: IDS.autoStd,
    inputs: h.defaultInputs,
    coverageCodes: ['COLL'],
    ...extra,
  });
  if (res.status !== 201) throw new Error(`quote create failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; clientId: string; totalPremiumMinor: number; version: number };
}

/** Creates a quote and converts it into a draft policy. */
export async function createDraftPolicy(h: Harness, user: UserKey, extra: Record<string, unknown> = {}) {
  const q = await createQuote(h, user, extra);
  const res = await h.call(user, 'POST', `/v1/quotes/${q.id}/convert`);
  if (res.status !== 201) throw new Error(`convert failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as {
    id: string;
    policyNumber: string;
    clientId: string;
    premiumMinor: number;
    version: number;
  };
}

/** Moves a policy to `approved` (submit + admin approve). */
export async function createApprovedPolicy(h: Harness, user: UserKey, extra: Record<string, unknown> = {}) {
  const p = await createDraftPolicy(h, user, extra);
  expectStatus(await h.call(user, 'POST', `/v1/policies/${p.id}/submit`), 200);
  expectStatus(await h.call('admin', 'POST', `/v1/policies/${p.id}/decision`, { decision: 'approve' }), 200);
  return p;
}

export function expectStatus(res: { status: number; body: unknown }, status: number) {
  if (res.status !== status)
    throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res;
}
