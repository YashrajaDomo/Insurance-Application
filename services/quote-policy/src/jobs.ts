// Scheduled job: move active policies whose expiryDate has passed to `expired` and emit PolicyExpired.
import { randomUUID } from 'node:crypto';
import { enqueueEvent, makeEvent, recordAudit } from '@insurance/service-kit';
import { SERVICE, type QpRuntime } from './config.js';
import { addHistory } from './routes/policies.js';

/** Expires every active policy with expiryDate < today (YYYY-MM-DD). Returns how many were expired. */
export async function expirePolicies(runtime: QpRuntime, today: string): Promise<number> {
  const due = await runtime.db.query<{ id: string }>(
    `SELECT id FROM policies WHERE status = 'active' AND expiry_date < $1::date ORDER BY expiry_date, id`,
    [today],
  );
  const system = { userId: 'system', role: 'system' } as const;
  const correlationId = `job-expire-${randomUUID()}`;
  let count = 0;
  for (const { id } of due) {
    const done = await runtime.db.tx(async (tx) => {
      // Re-check the state inside the transaction; a concurrent cancel wins.
      const [row] = await tx.query<{
        version: number;
        policy_number: string;
        client_id: string;
        expiry: string;
      }>(
        `UPDATE policies SET status = 'expired', expired_at = now(), version = version + 1, updated_at = now()
         WHERE id = $1 AND status = 'active' AND expiry_date < $2::date
         RETURNING version, policy_number, client_id, to_char(expiry_date, 'YYYY-MM-DD') AS expiry`,
        [id, today],
      );
      if (!row) return false;
      await addHistory(tx, id, 'active', 'expired', system, `expiryDate ${row.expiry} passed`);
      await recordAudit(tx, {
        actor: system,
        action: 'policy.expire',
        resourceType: 'policy',
        resourceId: id,
        outcome: 'success',
        correlationId,
        details: { expiryDate: row.expiry },
      });
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'PolicyExpired',
            aggregateType: 'policy',
            aggregateId: id,
            aggregateVersion: row.version,
            payload: {
              policyId: id,
              policyNumber: row.policy_number,
              clientId: row.client_id,
              expiryDate: row.expiry,
            },
          },
          { producer: SERVICE, actor: system, correlationId },
        ),
      );
      return true;
    });
    if (done) count++;
  }
  if (count) runtime.logger.info({ count }, 'policies expired');
  return count;
}
