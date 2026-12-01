// GET /v1/audit-logs: this service's audit log, admin only (AC-AUD-02).
import type { FastifyInstance } from 'fastify';
import { auditListQuery, listAudit, parse, requireRole, type Db } from '@insurance/service-kit';

export function registerAuditRoutes(app: FastifyInstance, db: Db): void {
  app.get('/v1/audit-logs', async (req) => {
    requireRole(req, 'admin');
    const q = parse(auditListQuery.strict(), req.query);
    const page = await listAudit(db, q);
    return {
      data: page.data.map((r) => ({ ...r, occurredAt: new Date(r.occurredAt).toISOString() })),
      page: page.page,
    };
  });
}
