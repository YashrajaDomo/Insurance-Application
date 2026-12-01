// Agent -> client assignments: admins read/replace an agent's full set; agents read their own.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  conflict,
  notFound,
  parse,
  recordAudit,
  requestContext,
  requireRole,
  type Db,
  type Queryable,
} from '@insurance/service-kit';
import {
  assignedClientIds,
  bumpVersion,
  findUserById,
  publishIdentityChanged,
  SERVICE,
  type UserRow,
} from '../users.js';
import { checkIfMatch, requireAdminFor } from './checks.js';

const agentParams = z.object({ agentId: z.uuid() }).strict();
const assignmentsBody = z
  .object({ clientIds: z.array(z.uuid()).max(1000) })
  .strict()
  .refine((b) => new Set(b.clientIds).size === b.clientIds.length, {
    message: 'clientIds must be unique',
    path: ['clientIds'],
  });

/** The Assignments resource: the agent's client IDs plus basic client details. */
async function assignmentsView(q: Queryable, agent: UserRow) {
  const clients = await q.query<{ id: string; email: string; displayName: string; status: string }>(
    `SELECT u.id, u.email, u.display_name AS "displayName", u.status FROM client_assignments a
     JOIN users u ON u.id = a.client_id WHERE a.agent_id = $1 ORDER BY u.id`,
    [agent.id],
  );
  return { agentId: agent.id, version: agent.version, clientIds: clients.map((c) => c.id), clients };
}

export function registerAssignmentRoutes(app: FastifyInstance, db: Db) {
  app.get('/v1/agents/:agentId/assignments', async (req) => {
    const principal = requireRole(req, 'admin', 'agent');
    const { agentId } = parse(agentParams, req.params);
    // Agents may only see their own assignments; anything else is "not found" for them.
    if (principal.role === 'agent' && principal.userId !== agentId) throw notFound('Agent');
    const agent = await findUserById(db, agentId);
    if (!agent || agent.role !== 'agent') throw notFound('Agent');
    return assignmentsView(db, agent);
  });

  app.get('/v1/me/assignments', async (req) => {
    const principal = requireRole(req, 'agent');
    const agent = await findUserById(db, principal.userId);
    if (!agent || agent.role !== 'agent') throw notFound('Agent');
    return assignmentsView(db, agent);
  });

  app.put('/v1/agents/:agentId/assignments', async (req) => {
    const { agentId } = parse(agentParams, req.params);
    const admin = await requireAdminFor(db, req, 'ASSIGNMENTS_SET', 'user', agentId);
    const { clientIds } = parse(assignmentsBody, req.body);

    return db.tx(async (tx) => {
      const agent = await findUserById(tx, agentId, true);
      if (!agent || agent.role !== 'agent') throw notFound('Agent');
      checkIfMatch(req, agent.version);
      if (agent.status === 'deactivated') throw conflict('Deactivated agents cannot be assigned clients');

      // Only existing, non-deactivated users with role client can be assigned.
      const found = clientIds.length
        ? await tx.query<{ id: string; role: string; status: string }>(
            'SELECT id, role, status FROM users WHERE id = ANY($1::uuid[])',
            [`{${clientIds.join(',')}}`],
          )
        : [];
      const valid = new Set(
        found.filter((u) => u.role === 'client' && u.status !== 'deactivated').map((u) => u.id),
      );
      const errors = clientIds
        .map((id, i) => ({ path: `clientIds.${i}`, id }))
        .filter((e) => !valid.has(e.id))
        .map((e) => ({ path: e.path, message: 'is not an assignable client' }));
      if (errors.length) throw new AppError('VALIDATION_FAILED', 'Only client users can be assigned', errors);

      const current = await assignedClientIds(tx, agentId);
      const added = clientIds.filter((id) => !current.includes(id));
      const removed = current.filter((id) => !clientIds.includes(id));
      if (added.length === 0 && removed.length === 0) return assignmentsView(tx, agent);

      for (const id of removed)
        await tx.query('DELETE FROM client_assignments WHERE agent_id = $1 AND client_id = $2', [
          agentId,
          id,
        ]);
      for (const id of added) {
        await tx.query(
          'INSERT INTO client_assignments (agent_id, client_id, created_by) VALUES ($1, $2, $3)',
          [agentId, id, admin.userId],
        );
      }
      const updated = await bumpVersion(tx, agentId);
      await recordAudit(tx, {
        actor: admin,
        action: 'ASSIGNMENTS_SET',
        resourceType: 'user',
        resourceId: agentId,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { added, removed },
      });
      await publishIdentityChanged(tx, updated, 'assignment_changed', requestContext(req, SERVICE));
      return assignmentsView(tx, updated);
    });
  });
}
