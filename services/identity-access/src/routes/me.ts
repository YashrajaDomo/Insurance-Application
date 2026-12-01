// Public registration plus the caller's own account: GET/PATCH /v1/me and POST /v1/me/password.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  conflict,
  notFound,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  type Db,
} from '@insurance/service-kit';
import type { Config } from '../config.js';
import { hashPassword, passwordPolicyErrors, verifyPassword } from '../domain/password.js';
import { revokeUserFamilies } from '../oidc/refresh-tokens.js';
import {
  bumpVersion,
  findUserByEmail,
  findUserById,
  publishIdentityChanged,
  SERVICE,
  toUser,
  type UserRow,
} from '../users.js';
import { checkIfMatch, isUniqueViolation } from './checks.js';

export const emailSchema = z.email().max(254);
export const passwordSchema = z.string().min(1).max(256);
export const displayNameSchema = z.string().trim().min(1).max(200);

const registrationBody = z
  .object({ email: emailSchema, password: passwordSchema, displayName: displayNameSchema })
  .strict();
const updateMeBody = z.object({ displayName: displayNameSchema }).strict();
const changePasswordBody = z
  .object({ currentPassword: passwordSchema, newPassword: passwordSchema })
  .strict();

/** Throws 400 when the password breaks the policy. */
export function assertPasswordPolicy(password: string, email: string, field = 'password') {
  const errors = passwordPolicyErrors(password, email);
  if (errors.length) {
    throw new AppError(
      'VALIDATION_FAILED',
      'Password does not meet the policy',
      errors.map((message) => ({ path: field, message })),
    );
  }
}

export function registerMeRoutes(app: FastifyInstance, db: Db, config: Config) {
  app.post(
    '/v1/registrations',
    {
      config: {
        rateLimit: {
          max: config.REGISTRATION_RATE_LIMIT_PER_MINUTE,
          timeWindow: '1 minute',
          keyGenerator: (req) => req.ip,
        },
      },
    },
    async (req, reply) => {
      const body = parse(registrationBody, req.body);
      const email = body.email.toLowerCase();
      assertPasswordPolicy(body.password, email);
      const passwordHash = await hashPassword(body.password);
      const id = randomUUID();
      const ctx = {
        producer: SERVICE,
        actor: { userId: id, role: 'client' as const },
        correlationId: req.correlationId,
      };
      try {
        const user = await db.tx(async (tx) => {
          if (await findUserByEmail(tx, email)) throw conflict('An account with this email already exists');
          const [row] = await tx.query<UserRow>(
            `INSERT INTO users (id, email, password_hash, role, status, display_name) VALUES ($1, $2, $3, 'client', 'active', $4) RETURNING *`,
            [id, email, passwordHash, body.displayName],
          );
          await recordAudit(tx, {
            actor: ctx.actor,
            action: 'USER_REGISTERED',
            resourceType: 'user',
            resourceId: id,
            outcome: 'success',
            correlationId: req.correlationId,
          });
          await publishIdentityChanged(tx, row!, 'created', ctx);
          return row!;
        });
        return reply.status(201).send(toUser(user));
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('An account with this email already exists');
        throw err;
      }
    },
  );

  app.get('/v1/me', async (req, reply) => {
    const user = await findUserById(db, requirePrincipal(req).userId);
    if (!user) throw notFound('User');
    return reply.header('etag', `"${user.version}"`).send(toUser(user));
  });

  app.patch('/v1/me', async (req) => {
    const principal = requirePrincipal(req);
    const body = parse(updateMeBody, req.body);
    const user = await db.tx(async (tx) => {
      const current = await findUserById(tx, principal.userId, true);
      if (!current) throw notFound('User');
      checkIfMatch(req, current.version);
      if (current.display_name === body.displayName) return current;
      await tx.query('UPDATE users SET display_name = $2 WHERE id = $1', [current.id, body.displayName]);
      const updated = await bumpVersion(tx, current.id);
      await recordAudit(tx, {
        actor: principal,
        action: 'PROFILE_UPDATED',
        resourceType: 'user',
        resourceId: current.id,
        outcome: 'success',
        correlationId: req.correlationId,
      });
      await publishIdentityChanged(tx, updated, 'updated', requestContext(req, SERVICE));
      return updated;
    });
    return toUser(user);
  });

  app.post('/v1/me/password', async (req, reply) => {
    const principal = requirePrincipal(req);
    const body = parse(changePasswordBody, req.body);
    const user = await findUserById(db, principal.userId);
    if (!user) throw notFound('User');
    if (!(await verifyPassword(body.currentPassword, user.password_hash))) {
      await recordAudit(db, {
        actor: principal,
        action: 'PASSWORD_CHANGE_FAILED',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'failure',
        correlationId: req.correlationId,
      });
      throw new AppError('VALIDATION_FAILED', 'Current password is incorrect', [
        { path: 'currentPassword', message: 'is incorrect' },
      ]);
    }
    assertPasswordPolicy(body.newPassword, user.email, 'newPassword');
    const passwordHash = await hashPassword(body.newPassword);
    await db.tx(async (tx) => {
      await tx.query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, passwordHash]);
      const updated = await bumpVersion(tx, user.id);
      // Sign out every other session: all refresh token families of the user are revoked.
      await revokeUserFamilies(tx, user.id, 'password_changed');
      await recordAudit(tx, {
        actor: principal,
        action: 'PASSWORD_CHANGED',
        resourceType: 'user',
        resourceId: user.id,
        outcome: 'success',
        correlationId: req.correlationId,
      });
      await publishIdentityChanged(tx, updated, 'updated', requestContext(req, SERVICE));
    });
    return reply.status(204).send();
  });
}
