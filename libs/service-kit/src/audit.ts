import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Queryable } from './db.js';
import type { Principal } from './auth.js';
import { listQuerySchema, runListQuery, type Page } from './pagination.js';

export interface AuditEntry {
  actor: Pick<Principal, 'userId' | 'role'> | { userId: string; role: 'system' | 'anonymous' };
  action: string;
  resourceType: string;
  resourceId?: string | null;
  outcome: 'success' | 'denied' | 'failure';
  correlationId: string;
  details?: Record<string, unknown>;
}

/**
 * Append-only audit record. The table has a trigger that rejects UPDATE/DELETE, so the
 * application cannot rewrite history; retention/archival is an operational process
 * (docs/runbook.md#audit-retention). Call inside the mutation's transaction for
 * success outcomes so audit and change commit atomically.
 */
export async function recordAudit(db: Queryable, e: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (id, actor_id, actor_role, action, resource_type, resource_id, outcome, correlation_id, details)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      randomUUID(),
      e.actor.userId,
      e.actor.role,
      e.action,
      e.resourceType,
      e.resourceId ?? null,
      e.outcome,
      e.correlationId,
      JSON.stringify(e.details ?? {}),
    ],
  );
}

export interface AuditRecord {
  id: string;
  occurredAt: string;
  actorId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: string;
  correlationId: string;
  details: Record<string, unknown>;
}

export const auditListQuery = listQuerySchema.extend({
  actorId: z.string().max(100).optional(),
  action: z.string().max(100).optional(),
  resourceType: z.string().max(100).optional(),
  outcome: z.enum(['success', 'denied', 'failure']).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});

export async function listAudit(
  db: Queryable,
  q: z.infer<typeof auditListQuery>,
): Promise<Page<AuditRecord>> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (q.actorId) add('actor_id = ?', q.actorId);
  if (q.action) add('action = ?', q.action);
  if (q.resourceType) add('resource_type = ?', q.resourceType);
  if (q.outcome) add('outcome = ?', q.outcome);
  if (q.from) add('occurred_at >= ?', q.from);
  if (q.to) add('occurred_at < ?', q.to);
  return runListQuery<AuditRecord>(db, {
    select: `id, occurred_at AS "occurredAt", actor_id AS "actorId", actor_role AS "actorRole", action,
             resource_type AS "resourceType", resource_id AS "resourceId", outcome, correlation_id AS "correlationId", details`,
    from: 'audit_log',
    where,
    params,
    sortable: { occurredAt: 'occurred_at', action: 'action' },
    defaultSort: '-occurredAt',
    query: q,
  });
}
