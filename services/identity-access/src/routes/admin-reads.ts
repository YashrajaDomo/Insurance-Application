// Read-only endpoints: role matrix, security events and audit logs (the last two admin only).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  auditListQuery,
  listAudit,
  listQuerySchema,
  parse,
  requirePrincipal,
  requireRole,
  runListQuery,
  type AuditRecord,
  type Db,
} from '@insurance/service-kit';
import { ROLE_MATRIX } from '../domain/roles.js';

export const SECURITY_ACTIONS = [
  'LOGIN_SUCCEEDED',
  'LOGIN_FAILED',
  'SECURITY_LOCKOUT',
  'REFRESH_TOKEN_REUSE',
  'AUTH_CODE_REUSE',
  'TOKEN_REVOKED',
  'PASSWORD_CHANGED',
  'PASSWORD_CHANGE_FAILED',
] as const;

const securityQuery = listQuerySchema
  .extend({
    action: z.enum(SECURITY_ACTIONS).optional(),
    actorId: z.string().max(100).optional(),
    resourceId: z.string().max(100).optional(),
    outcome: z.enum(['success', 'denied', 'failure']).optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
  })
  .strict();

export function registerAdminReadRoutes(app: FastifyInstance, db: Db) {
  app.get('/v1/roles', async (req) => {
    requirePrincipal(req);
    return { data: ROLE_MATRIX };
  });

  // Security events = the security actions above plus every denied action.
  app.get('/v1/security-events', async (req) => {
    requireRole(req, 'admin');
    const q = parse(securityQuery, req.query);
    const params: unknown[] = [`{${SECURITY_ACTIONS.join(',')}}`];
    const where = [`(action = ANY($1::text[]) OR outcome = 'denied')`];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (q.action) add('action = ?', q.action);
    if (q.actorId) add('actor_id = ?', q.actorId);
    if (q.resourceId) add('resource_id = ?', q.resourceId);
    if (q.outcome) add('outcome = ?', q.outcome);
    if (q.from) add('occurred_at >= ?', q.from);
    if (q.to) add('occurred_at < ?', q.to);
    return runListQuery<AuditRecord>(db, {
      select: `id, occurred_at AS "occurredAt", actor_id AS "actorId", actor_role AS "actorRole", action,
               resource_type AS "resourceType", resource_id AS "resourceId", outcome, correlation_id AS "correlationId", details`,
      from: 'audit_log',
      where,
      params,
      sortable: { occurredAt: 'occurred_at' },
      defaultSort: '-occurredAt',
      query: q,
    });
  });

  app.get('/v1/audit-logs', async (req) => {
    requireRole(req, 'admin');
    return listAudit(db, parse(auditListQuery.strict(), req.query));
  });
}
