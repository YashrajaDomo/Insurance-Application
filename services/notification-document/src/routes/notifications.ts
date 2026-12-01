// User endpoints: own notifications (list, mark read) and own notification preferences.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  listQuerySchema,
  notFound,
  parse,
  recordAudit,
  requirePrincipal,
  runListQuery,
  type Db,
} from '@insurance/service-kit';
import { CATEGORIES, CHANNELS } from '../domain/templates.js';
import { loadPreferences } from '../notify.js';

const NOTIFICATION_COLUMNS = `id, user_id AS "userId", channel, category, template_key AS "templateKey", subject, body, status,
  read_at AS "readAt", sent_at AS "sentAt", source_event_id AS "sourceEventId", created_at AS "createdAt"`;

const listQuery = listQuerySchema
  .extend({
    unread: z.enum(['true', 'false']).optional(),
    category: z.enum(CATEGORIES).optional(),
    channel: z.enum(CHANNELS).optional(),
  })
  .strict();

const idParams = z.object({ id: z.uuid() });

const preferencesBody = z
  .object({
    preferences: z
      .array(z.object({ category: z.enum(CATEGORIES), email: z.boolean(), inApp: z.boolean() }).strict())
      .min(1)
      .max(CATEGORIES.length),
  })
  .strict();

export function registerNotificationRoutes(app: FastifyInstance, db: Db) {
  app.get('/v1/notifications', async (req) => {
    const user = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const where = ['user_id = $1'];
    const params: unknown[] = [user.userId];
    if (q.unread === 'true') where.push('read_at IS NULL');
    if (q.unread === 'false') where.push('read_at IS NOT NULL');
    if (q.category) {
      params.push(q.category);
      where.push(`category = $${params.length}`);
    }
    if (q.channel) {
      params.push(q.channel);
      where.push(`channel = $${params.length}`);
    }
    return runListQuery(db, {
      select: NOTIFICATION_COLUMNS,
      from: 'notifications',
      where,
      params,
      sortable: { createdAt: 'created_at' },
      defaultSort: '-createdAt',
      query: q,
    });
  });

  app.post('/v1/notifications/:id/read', async (req) => {
    const user = requirePrincipal(req);
    const { id } = parse(idParams, req.params);
    // Only the owner's notifications are visible; anything else is 404.
    const rows = await db.query(
      `UPDATE notifications SET read_at = COALESCE(read_at, now()), updated_at = now()
       WHERE id = $1 AND user_id = $2 RETURNING ${NOTIFICATION_COLUMNS}`,
      [id, user.userId],
    );
    if (!rows[0]) throw notFound('Notification');
    return rows[0];
  });

  app.post('/v1/notifications/read-all', async (req) => {
    const user = requirePrincipal(req);
    const rows = await db.query(
      'UPDATE notifications SET read_at = now(), updated_at = now() WHERE user_id = $1 AND read_at IS NULL RETURNING id',
      [user.userId],
    );
    return { updated: rows.length };
  });

  app.get('/v1/notification-preferences', async (req) => {
    const user = requirePrincipal(req);
    return { preferences: await loadPreferences(db, user.userId) };
  });

  app.put('/v1/notification-preferences', async (req) => {
    const user = requirePrincipal(req);
    const body = parse(preferencesBody, req.body);
    const categories = body.preferences.map((p) => p.category);
    if (new Set(categories).size !== categories.length) {
      throw new AppError('VALIDATION_FAILED', 'Each category may appear only once', [
        { path: 'preferences', message: 'duplicate category' },
      ]);
    }
    const index = body.preferences.findIndex((p) => p.category === 'account' && !p.email);
    if (index >= 0) {
      throw new AppError('VALIDATION_FAILED', 'Account security emails cannot be disabled', [
        { path: `preferences.${index}.email`, message: 'account emails cannot be disabled' },
      ]);
    }
    await db.tx(async (tx) => {
      for (const p of body.preferences) {
        await tx.query(
          `INSERT INTO notification_preferences (user_id, category, email, in_app) VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, category) DO UPDATE SET email = EXCLUDED.email, in_app = EXCLUDED.in_app, updated_at = now()`,
          [user.userId, p.category, p.email, p.inApp],
        );
      }
      await recordAudit(tx, {
        actor: user,
        action: 'notification_preferences.update',
        resourceType: 'notification_preferences',
        resourceId: user.userId,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { categories },
      });
    });
    return { preferences: await loadPreferences(db, user.userId) };
  });
}
