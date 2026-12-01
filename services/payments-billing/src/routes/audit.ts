// GET /v1/audit-logs: admin-only view of this service's audit trail.
import type { FastifyInstance } from 'fastify';
import { auditListQuery, listAudit, parse, requireRole } from '@insurance/service-kit';
import type { Deps } from '../deps.js';

export function auditRoutes(app: FastifyInstance, deps: Deps) {
  app.get('/v1/audit-logs', async (req) => {
    requireRole(req, 'admin');
    return listAudit(deps.db, parse(auditListQuery.strict(), req.query));
  });
}
