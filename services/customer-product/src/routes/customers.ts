/**
 * Customer profile endpoints (AC-CUS-02..04, AC-AUTHZ-*). Access follows AccessPolicy:
 * clients see themselves, agents their assigned clients, admins everyone. Cross-account => 404.
 * Date of birth, national ID and address are encrypted at rest; national ID is returned masked only.
 */
import type { FastifyInstance } from 'fastify';
import {
  AccessPolicy,
  AppError,
  enqueueEvent,
  makeEvent,
  notFound,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  requireRole,
  runListQuery,
  type Db,
  type FieldCipher,
} from '@insurance/service-kit';
import { SERVICE } from '../config.js';
import { escapeLike, isProfileComplete, type Address } from '../domain/customer.js';
import { CUSTOMER_COLUMNS, findCustomerRow, toCustomer, type CustomerRow } from '../customers-repo.js';
import { clientIdParams, customerListQuery, patchCustomerSchema } from '../schemas.js';
import { assertVersion, auditDenied, ifMatchVersion } from './helpers.js';

export function registerCustomerRoutes(app: FastifyInstance, db: Db, cipher: FieldCipher) {
  const policy = new AccessPolicy(db);

  app.get('/v1/customers', async (req) => {
    const p = requirePrincipal(req);
    const q = parse(customerListQuery, req.query);
    if (q.assignedAgentId && p.role !== 'admin')
      throw new AppError('FORBIDDEN', 'Only admins can filter by assignedAgentId');
    const params: unknown[] = [];
    const where = [policy.scope(p, 'c.client_id', params)];
    if (q.q) {
      params.push(`%${escapeLike(q.q)}%`);
      where.push(
        `(c.full_name ILIKE $${params.length} ESCAPE '\\' OR c.email ILIKE $${params.length} ESCAPE '\\')`,
      );
    }
    if (q.profileComplete) {
      params.push(q.profileComplete === 'true');
      where.push(`c.profile_complete = $${params.length}`);
    }
    if (q.assignedAgentId) {
      params.push(q.assignedAgentId);
      where.push(
        `c.client_id IN (SELECT client_id FROM agent_assignments WHERE agent_id = $${params.length} AND active)`,
      );
    }
    const page = await runListQuery<CustomerRow>(db, {
      select: CUSTOMER_COLUMNS,
      from: 'customers c',
      where,
      params,
      sortable: { fullName: 'c.full_name', email: 'c.email', createdAt: 'c.created_at' },
      defaultSort: 'fullName',
      idColumn: 'c.client_id',
      query: q,
    });
    return { data: page.data.map((r) => toCustomer(r, cipher)), page: page.page };
  });

  app.get('/v1/customers/me', async (req) => {
    const p = requireRole(req, 'client');
    const row = await findCustomerRow(db, p.userId);
    if (!row) throw notFound('Customer');
    return toCustomer(row, cipher);
  });

  app.get('/v1/customers/:clientId', async (req) => {
    const p = requirePrincipal(req);
    const { clientId } = parse(clientIdParams, req.params);
    await policy.assertClientAccess(p, clientId, 'Customer', {
      action: 'customer.view',
      resourceType: 'customer',
      resourceId: clientId,
      correlationId: req.correlationId,
    });
    const row = await findCustomerRow(db, clientId);
    if (!row) throw notFound('Customer');
    return toCustomer(row, cipher);
  });

  app.patch('/v1/customers/:clientId', async (req) => {
    const p = requirePrincipal(req);
    const { clientId } = parse(clientIdParams, req.params);
    if (!(await policy.canAccessClient(p, clientId))) {
      await auditDenied(db, req, 'customer.update', 'customer', clientId, 'not_owner_or_assigned');
      throw notFound('Customer');
    }
    const body = parse(patchCustomerSchema, req.body);
    const expected = ifMatchVersion(req);

    return db.tx(async (tx) => {
      const row = await findCustomerRow(tx, clientId, true);
      if (!row) throw notFound('Customer');
      assertVersion(expected, Number(row.version));
      const current = toCustomer(row, cipher);

      // Undefined = keep; null = clear (except fullName which cannot be cleared).
      const fullName = body.fullName ?? current.fullName;
      const phone = body.phone !== undefined ? body.phone : current.phone;
      const dateOfBirth = body.dateOfBirth !== undefined ? body.dateOfBirth : current.dateOfBirth;
      const address: Address | null = body.address !== undefined ? body.address : current.address;
      const nationalIdEnc =
        body.nationalId !== undefined ? cipher.encryptNullable(body.nationalId) : row.nationalIdEnc;
      const profileComplete = isProfileComplete({ fullName, dateOfBirth, address });

      await tx.query(
        `UPDATE customers SET full_name = $2, phone = $3, date_of_birth_enc = $4, national_id_enc = $5, address_enc = $6,
           profile_complete = $7, version = version + 1, updated_at = now()
         WHERE client_id = $1`,
        [
          clientId,
          fullName,
          phone,
          cipher.encryptNullable(dateOfBirth),
          nationalIdEnc,
          cipher.encryptNullable(address ? JSON.stringify(address) : null),
          profileComplete,
        ],
      );
      const updated = toCustomer((await findCustomerRow(tx, clientId))!, cipher);

      const ctx = requestContext(req, SERVICE);
      // Only field names are audited, never values (PII).
      await recordAudit(tx, {
        actor: { userId: p.userId, role: p.role },
        action: 'customer.update',
        resourceType: 'customer',
        resourceId: clientId,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { fields: Object.keys(body), version: updated.version },
      });
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'CustomerUpdated',
            aggregateType: 'customer',
            aggregateId: clientId,
            aggregateVersion: updated.version,
            payload: {
              clientId,
              email: updated.email,
              fullName: updated.fullName,
              profileComplete,
              // Lets claims check identity documents (KYC, AC-SAF-05) without receiving the date itself
              // (AC-CUS-03): a keyed one-way fingerprint. null = not on the profile.
              dateOfBirthFingerprint: dateOfBirth ? cipher.fingerprint(dateOfBirth) : null,
              change: 'updated',
            },
          },
          ctx,
        ),
      );
      return updated;
    });
  });
}
