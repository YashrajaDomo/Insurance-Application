// Admin user management: list/get/create users, change display name or role, change account status.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  conflict,
  forbidden,
  idempotencyKey,
  invalidTransition,
  listQuerySchema,
  notFound,
  parse,
  recordAudit,
  requestContext,
  requireRole,
  runListQuery,
  withIdempotency,
  type Db,
  type Tx,
} from '@insurance/service-kit';
import { hashPassword } from '../domain/password.js';
import { canChangeStatus, removesLastActiveAdmin } from '../domain/user-rules.js';
import { revokeUserFamilies } from '../oidc/refresh-tokens.js';
import {
  bumpVersion,
  countActiveAdmins,
  findUserByEmail,
  findUserById,
  publishIdentityChanged,
  SERVICE,
  toUser,
  type UserRow,
} from '../users.js';
import { auditDenied, checkIfMatch, isUniqueViolation, requireAdminFor } from './checks.js';
import { assertPasswordPolicy, displayNameSchema, emailSchema, passwordSchema } from './me.js';

const roleSchema = z.enum(['client', 'agent', 'admin']);
const statusSchema = z.enum(['active', 'suspended', 'deactivated']);
const idParams = z.object({ id: z.uuid() }).strict();

const listQuery = listQuerySchema
  .extend({
    role: roleSchema.optional(),
    status: statusSchema.optional(),
    q: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
const createBody = z
  .object({ email: emailSchema, password: passwordSchema, role: roleSchema, displayName: displayNameSchema })
  .strict();
const updateBody = z
  .object({ displayName: displayNameSchema.optional(), role: roleSchema.optional() })
  .strict()
  .refine((b) => b.displayName !== undefined || b.role !== undefined, {
    message: 'displayName or role is required',
  });
const statusBody = z.object({ status: statusSchema, reason: z.string().trim().min(1).max(500) }).strict();

export function registerUserRoutes(app: FastifyInstance, db: Db) {
  app.get('/v1/users', async (req) => {
    requireRole(req, 'admin');
    const q = parse(listQuery, req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.role) {
      params.push(q.role);
      where.push(`role = $${params.length}`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`status = $${params.length}`);
    }
    if (q.q) {
      params.push(`%${q.q.replace(/[\\%_]/g, '\\$&')}%`);
      where.push(`(email ILIKE $${params.length} OR display_name ILIKE $${params.length})`);
    }
    const page = await runListQuery<UserRow>(db, {
      select: '*',
      from: 'users',
      where,
      params,
      sortable: { email: 'email', createdAt: 'created_at', displayName: 'display_name' },
      defaultSort: 'email',
      query: q,
    });
    return { data: page.data.map(toUser), page: page.page };
  });

  app.get('/v1/users/:id', async (req, reply) => {
    requireRole(req, 'admin');
    const { id } = parse(idParams, req.params);
    const user = await findUserById(db, id);
    if (!user) throw notFound('User');
    return reply.header('etag', `"${user.version}"`).send(toUser(user));
  });

  app.post('/v1/users', async (req, reply) => {
    const admin = await requireAdminFor(db, req, 'USER_CREATED', 'user', null);
    const body = parse(createBody, req.body);
    const email = body.email.toLowerCase();
    assertPasswordPolicy(body.password, email);
    const key = idempotencyKey(req, false);
    const passwordHash = await hashPassword(body.password);

    const create = async (tx: Tx) => {
      if (await findUserByEmail(tx, email)) throw conflict('An account with this email already exists');
      const [row] = await tx.query<UserRow>(
        `INSERT INTO users (id, email, password_hash, role, status, display_name) VALUES ($1, $2, $3, $4, 'active', $5) RETURNING *`,
        [randomUUID(), email, passwordHash, body.role, body.displayName],
      );
      await recordAudit(tx, {
        actor: admin,
        action: 'USER_CREATED',
        resourceType: 'user',
        resourceId: row!.id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { role: body.role },
      });
      await publishIdentityChanged(tx, row!, 'created', requestContext(req, SERVICE));
      return { status: 201, body: toUser(row!) };
    };

    try {
      if (!key) {
        const result = await db.tx(create);
        return reply.status(result.status).send(result.body);
      }
      const result = await withIdempotency(db, admin.userId, key, req.body, create);
      if (result.replayed) reply.header('idempotent-replayed', 'true');
      return reply.status(result.status).send(result.body);
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('An account with this email already exists');
      throw err;
    }
  });

  app.patch('/v1/users/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const admin = await requireAdminFor(db, req, 'USER_UPDATED', 'user', id);
    const body = parse(updateBody, req.body);
    if (body.role !== undefined && id === admin.userId) {
      await auditDenied(db, req, 'USER_UPDATED', 'user', id);
      throw forbidden('Admins cannot change their own role');
    }

    const user = await db.tx(async (tx) => {
      const current = await findUserById(tx, id, true);
      if (!current) throw notFound('User');
      checkIfMatch(req, current.version);
      if (current.status === 'deactivated') throw conflict('Deactivated users cannot be changed');
      const newRole = body.role ?? current.role;
      const newName = body.displayName ?? current.display_name;
      const roleChanged = newRole !== current.role;
      if (!roleChanged && newName === current.display_name) return current;
      if (roleChanged && removesLastActiveAdmin(current, { role: newRole }, await countActiveAdmins(tx))) {
        throw conflict('The last active admin cannot be demoted');
      }

      await tx.query('UPDATE users SET display_name = $2, role = $3 WHERE id = $1', [id, newName, newRole]);
      if (roleChanged && current.role === 'agent') {
        // Changing role away from agent clears the agent's assignments.
        await tx.query('DELETE FROM client_assignments WHERE agent_id = $1', [id]);
      }
      if (roleChanged && current.role === 'client') {
        // Only clients can be assigned: remove the user from every agent and tell consumers about each agent.
        await removeClientFromAgents(tx, id, req);
      }
      const updated = await bumpVersion(tx, id);
      await recordAudit(tx, {
        actor: admin,
        action: 'USER_UPDATED',
        resourceType: 'user',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: {
          fromRole: current.role,
          toRole: newRole,
          displayNameChanged: newName !== current.display_name,
        },
      });
      await publishIdentityChanged(
        tx,
        updated,
        roleChanged ? 'role_changed' : 'updated',
        requestContext(req, SERVICE),
      );
      return updated;
    });
    return toUser(user);
  });

  app.post('/v1/users/:id/status', async (req) => {
    const { id } = parse(idParams, req.params);
    const admin = await requireAdminFor(db, req, 'USER_STATUS_CHANGED', 'user', id);
    const body = parse(statusBody, req.body);
    if (id === admin.userId) {
      await auditDenied(db, req, 'USER_STATUS_CHANGED', 'user', id);
      throw forbidden('Admins cannot change their own status');
    }

    const user = await db.tx(async (tx) => {
      const current = await findUserById(tx, id, true);
      if (!current) throw notFound('User');
      if (!canChangeStatus(current.status, body.status))
        throw invalidTransition('User', current.status, body.status);
      if (removesLastActiveAdmin(current, { status: body.status }, await countActiveAdmins(tx))) {
        throw conflict('The last active admin cannot be suspended or deactivated');
      }
      await tx.query('UPDATE users SET status = $2, status_reason = $3 WHERE id = $1', [
        id,
        body.status,
        body.reason,
      ]);
      if (body.status !== 'active') await revokeUserFamilies(tx, id, 'user_inactive');
      const updated = await bumpVersion(tx, id);
      await recordAudit(tx, {
        actor: admin,
        action: 'USER_STATUS_CHANGED',
        resourceType: 'user',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { from: current.status, to: body.status, reason: body.reason },
      });
      await publishIdentityChanged(tx, updated, 'status_changed', requestContext(req, SERVICE));
      return updated;
    });
    return toUser(user);
  });
}

/** Removes a (former) client from all agents' assignments and emits IdentityChanged for each affected agent. */
async function removeClientFromAgents(tx: Tx, clientId: string, req: Parameters<typeof requestContext>[0]) {
  const agents = await tx.query<{ agent_id: string }>(
    'DELETE FROM client_assignments WHERE client_id = $1 RETURNING agent_id',
    [clientId],
  );
  for (const { agent_id } of agents) {
    const agent = await bumpVersion(tx, agent_id);
    await publishIdentityChanged(tx, agent, 'assignment_changed', requestContext(req, SERVICE));
  }
}
