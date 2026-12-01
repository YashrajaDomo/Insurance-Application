import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectDb, runMigrations, type Db } from './db.js';
import {
  consumeOnce,
  enqueueEvent,
  InMemoryBroker,
  makeEvent,
  OutboxRelay,
  type EventEnvelope,
} from './events.js';
import { recordAudit } from './audit.js';
import { withIdempotency } from './idempotency.js';
import { AccessPolicy, projectIdentityChanged, type Principal } from './auth.js';
import { createLogger } from './logger.js';
import { FieldCipher, DEV_ENCRYPTION_KEYS } from './crypto.js';

let db: Db;
const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'mig-'));
const agent: Principal = { userId: 'agent-1', role: 'agent', token: '' };
const ctx = {
  producer: 'test',
  actor: { userId: 'admin-1', role: 'admin' as const },
  correlationId: 'corr-12345678',
};

beforeAll(async () => {
  db = await connectDb('pglite:memory');
  await runMigrations(db, emptyDir);
});
afterAll(() => db.close());

describe('service-kit', () => {
  it('[AC-AUD-01] audit_log is append-only (UPDATE/DELETE rejected)', async () => {
    await recordAudit(db, {
      actor: ctx.actor,
      action: 'x',
      resourceType: 'y',
      outcome: 'success',
      correlationId: 'c',
    });
    await expect(db.query('UPDATE audit_log SET action = $1', ['tampered'])).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
  });

  it('[AC-EVT-01] outbox publishes committed events only, exactly once per flush', async () => {
    const broker = new InMemoryBroker();
    const relay = new OutboxRelay(db, broker.bus(), createLogger('t', 'silent'));
    const ev = makeEvent(
      { eventType: 'T', aggregateType: 'a', aggregateId: '1', aggregateVersion: 1, payload: {} },
      ctx,
    );
    await db.tx((tx) => enqueueEvent(tx, ev));
    await expect(
      db.tx(async (tx) => {
        await enqueueEvent(
          tx,
          makeEvent(
            { eventType: 'T', aggregateType: 'a', aggregateId: '2', aggregateVersion: 1, payload: {} },
            ctx,
          ),
        );
        throw new Error('rollback');
      }),
    ).rejects.toThrow();
    expect(await relay.flush()).toBe(1);
    expect(await relay.flush()).toBe(0);
    expect(broker.published.map((e) => e.aggregateId)).toEqual(['1']);
  });

  it('[AC-EVT-02] consumers are idempotent under duplicate delivery', async () => {
    const ev = makeEvent(
      { eventType: 'T', aggregateType: 'a', aggregateId: '9', aggregateVersion: 1, payload: {} },
      ctx,
    );
    let n = 0;
    expect(await consumeOnce(db, 'c1', ev, async () => void n++)).toBe(true);
    expect(await consumeOnce(db, 'c1', ev, async () => void n++)).toBe(false);
    expect(n).toBe(1);
  });

  it('[AC-EVT-03] retries with backoff then dead-letters', async () => {
    const broker = new InMemoryBroker({ maxAttempts: 3, baseDelayMs: 1, factor: 2, maxDelayMs: 5 });
    let attempts = 0;
    await broker.bus().subscribe({
      queue: 'q',
      eventTypes: ['T'],
      handler: async () => {
        attempts++;
        throw new Error('boom');
      },
    });
    await broker
      .bus()
      .publish(
        makeEvent(
          { eventType: 'T', aggregateType: 'a', aggregateId: '1', aggregateVersion: 1, payload: {} },
          ctx,
        ),
      );
    await broker.drain();
    expect(attempts).toBe(3);
    expect(broker.deadLetters).toHaveLength(1);
  });

  it('[AC-PAY-02] idempotency replays the stored response and rejects key reuse with a different body', async () => {
    let executed = 0;
    const run = (body: unknown) =>
      withIdempotency(db, 'u1', 'key-aaaaaaaaaaaaaaaa', body, async () => ({
        status: 201,
        body: { n: ++executed },
      }));
    const [a, b] = await Promise.all([run({ amount: 10 }), run({ amount: 10 })]);
    expect(executed).toBe(1);
    expect(a.body).toEqual(b.body);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    await expect(run({ amount: 11 })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('[AC-AUTHZ-03] agent assignment projection ignores stale and out-of-order events', async () => {
    const policy = new AccessPolicy(db);
    const ev = (v: number, ids: string[]): EventEnvelope =>
      makeEvent(
        {
          eventType: 'IdentityChanged',
          aggregateType: 'user',
          aggregateId: 'agent-1',
          aggregateVersion: v,
          payload: {
            userId: 'agent-1',
            role: 'agent',
            status: 'active',
            email: 'a@x',
            displayName: 'A',
            change: 'assignment_changed',
            assignedClientIds: ids,
          },
        },
        ctx,
      ) as EventEnvelope;
    await db.tx((tx) => projectIdentityChanged(tx, ev(2, ['client-2'])));
    await db.tx((tx) => projectIdentityChanged(tx, ev(1, ['client-1'])));
    expect(await policy.canAccessClient(agent, 'client-2')).toBe(true);
    expect(await policy.canAccessClient(agent, 'client-1')).toBe(false);
    const params: unknown[] = [];
    const rows = await db.query(
      `SELECT 'client-2' AS c WHERE ${policy.scope(agent, "'client-2'", params)}`,
      params,
    );
    expect(rows).toHaveLength(1);
  });

  it('field cipher round-trips and detects tampering', () => {
    const c = new FieldCipher(DEV_ENCRYPTION_KEYS, 'dev1');
    const enc = c.encrypt('1985-01-01');
    expect(enc).not.toContain('1985');
    expect(c.decrypt(enc)).toBe('1985-01-01');
    expect(() => c.decrypt(enc.slice(0, -4) + 'AAAA')).toThrow();
  });

  it('[AC-AUTHZ-05] an agent demoted to another role loses all client access', async () => {
    const policy = new AccessPolicy(db);
    const ev = (v: number, role: 'agent' | 'client') =>
      makeEvent(
        {
          eventType: 'IdentityChanged',
          aggregateType: 'user',
          aggregateId: 'agent-9',
          aggregateVersion: v,
          payload: {
            userId: 'agent-9',
            role,
            status: 'active',
            email: 'a@x',
            displayName: 'A',
            change: 'role_changed',
            ...(role === 'agent' ? { assignedClientIds: ['client-9'] } : {}),
          },
        },
        ctx,
      ) as EventEnvelope;
    await db.tx((tx) => projectIdentityChanged(tx, ev(1, 'agent')));
    const a9: Principal = { userId: 'agent-9', role: 'agent', token: '' };
    expect(await policy.canAccessClient(a9, 'client-9')).toBe(true);
    await db.tx((tx) => projectIdentityChanged(tx, ev(2, 'client')));
    expect(await policy.canAccessClient(a9, 'client-9')).toBe(false);
  });
});
