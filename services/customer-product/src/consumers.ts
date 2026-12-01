/**
 * Event consumers. IdentityChanged feeds the kit's access projection (account status, agent
 * assignments) and creates/refreshes the client profile stub (AC-CUS-01). Idempotent via consumeOnce
 * and ordering-safe via customers.identity_version.
 */
import { z } from 'zod';
import {
  consumeOnce,
  enqueueEvent,
  makeEvent,
  projectIdentityChanged,
  type EventEnvelope,
  type Logger,
  type Runtime,
  type Tx,
} from '@insurance/service-kit';
import { CONSUMER, QUEUE, SERVICE } from './config.js';

const identityPayload = z.object({
  userId: z.string().min(1),
  role: z.enum(['client', 'agent', 'admin']),
  status: z.enum(['active', 'suspended', 'deactivated']),
  email: z.string().min(1),
  displayName: z.string(),
  change: z.string(),
});

/** Upserts the profile stub for a client identity. Stale/duplicate versions are ignored. */
export async function applyIdentityToCustomer(tx: Tx, event: EventEnvelope, logger: Logger): Promise<void> {
  const parsed = identityPayload.safeParse(event.payload);
  if (!parsed.success) {
    logger.warn({ eventId: event.eventId }, 'IdentityChanged payload invalid; ignored');
    return;
  }
  const u = parsed.data;
  if (u.role !== 'client') return;
  const ctx = {
    producer: SERVICE,
    actor: { userId: 'system' as const, role: 'system' as const },
    correlationId: event.correlationId,
    causationId: event.eventId,
  };

  const existing = await tx.one<{ email: string; identityVersion: string | number }>(
    'SELECT email, identity_version AS "identityVersion" FROM customers WHERE client_id = $1 FOR UPDATE',
    [u.userId],
  );

  if (!existing) {
    // Any client identity without a profile gets a stub (normally from change=created).
    const fullName = u.displayName.slice(0, 200);
    await tx.query(
      `INSERT INTO customers (client_id, email, full_name, profile_complete, identity_version, version)
       VALUES ($1, $2, $3, false, $4, 1)`,
      [u.userId, u.email, fullName, event.aggregateVersion],
    );
    await enqueueEvent(
      tx,
      makeEvent(
        {
          eventType: 'CustomerUpdated',
          aggregateType: 'customer',
          aggregateId: u.userId,
          aggregateVersion: 1,
          payload: {
            clientId: u.userId,
            email: u.email,
            fullName,
            profileComplete: false,
            change: 'created',
          },
        },
        ctx,
      ),
    );
    return;
  }

  if (event.aggregateVersion <= Number(existing.identityVersion)) return; // stale or out of order
  if (existing.email === u.email) {
    await tx.query('UPDATE customers SET identity_version = $2 WHERE client_id = $1', [
      u.userId,
      event.aggregateVersion,
    ]);
    return;
  }
  const rows = await tx.query<{ version: number; fullName: string; profileComplete: boolean }>(
    `UPDATE customers SET email = $2, identity_version = $3, version = version + 1, updated_at = now()
     WHERE client_id = $1 RETURNING version, full_name AS "fullName", profile_complete AS "profileComplete"`,
    [u.userId, u.email, event.aggregateVersion],
  );
  const row = rows[0]!;
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'CustomerUpdated',
        aggregateType: 'customer',
        aggregateId: u.userId,
        aggregateVersion: Number(row.version),
        payload: {
          clientId: u.userId,
          email: u.email,
          fullName: row.fullName,
          profileComplete: row.profileComplete,
          change: 'updated',
        },
      },
      ctx,
    ),
  );
}

export async function registerConsumers(runtime: Runtime<unknown>): Promise<void> {
  await runtime.bus.subscribe({
    queue: QUEUE,
    eventTypes: ['IdentityChanged'],
    handler: async (event) => {
      await consumeOnce(runtime.db, CONSUMER, event, async (tx) => {
        await projectIdentityChanged(tx, event);
        await applyIdentityToCustomer(tx, event, runtime.logger);
      });
    },
  });
}
