// GET /v1/invoices and GET /v1/invoices/{id}: read-only, scoped to the caller's accessible clients.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  listQuerySchema,
  notFound,
  parse,
  requirePrincipal,
  runListQuery,
} from '@insurance/service-kit';
import type { Deps } from '../deps.js';
import { INVOICE_COLUMNS, invoiceJson, type InvoiceRow } from '../rows.js';

const listQuery = listQuerySchema
  .extend({
    status: z.enum(['open', 'paid', 'void']).optional(),
    policyId: z.uuid().optional(),
    clientId: z.uuid().optional(),
  })
  .strict();

export const idParam = z.object({ id: z.uuid() }).strict();

export function invoiceRoutes(app: FastifyInstance, deps: Deps) {
  const policy = new AccessPolicy(deps.db);

  app.get('/v1/invoices', async (req) => {
    const principal = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [policy.scope(principal, 'client_id::text', params)];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(`${sql} $${params.length}`);
    };
    if (q.status) add('status =', q.status);
    if (q.policyId) add('policy_id =', q.policyId);
    if (q.clientId) add('client_id =', q.clientId);
    const page = await runListQuery<InvoiceRow>(deps.db, {
      select: INVOICE_COLUMNS,
      from: 'invoices',
      where,
      params,
      sortable: { createdAt: 'created_at', dueDate: 'due_date', amountMinor: 'amount_minor' },
      defaultSort: '-createdAt',
      query: q,
    });
    return { data: page.data.map(invoiceJson), page: page.page };
  });

  app.get('/v1/invoices/:id', async (req) => {
    const principal = requirePrincipal(req);
    const { id } = parse(idParam, req.params);
    const row = await deps.db.one<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE id = $1`, [id]);
    if (!row) throw notFound('Invoice');
    await policy.assertClientAccess(principal, row.client_id, 'Invoice', {
      action: 'invoice.view',
      resourceType: 'invoice',
      resourceId: id,
      correlationId: req.correlationId,
    });
    return invoiceJson(row);
  });
}
