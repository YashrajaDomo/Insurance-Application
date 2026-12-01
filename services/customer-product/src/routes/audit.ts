/** GET /v1/audit-logs — admin-only, filterable view of this service's append-only audit log (AC-AUD-02). */
import type { FastifyInstance } from 'fastify';
import { auditListQuery, listAudit, parse, requireRole, type Db } from '@insurance/service-kit';

export function registerAuditRoutes(app: FastifyInstance, db: Db) {
  app.get('/v1/audit-logs', async (req) => {
    requireRole(req, 'admin');
    const page = await listAudit(db, parse(auditListQuery.strict(), req.query));
    return {
      data: page.data.map((r) => ({ ...r, occurredAt: new Date(r.occurredAt).toISOString() })),
      page: page.page,
    };
  });
}
