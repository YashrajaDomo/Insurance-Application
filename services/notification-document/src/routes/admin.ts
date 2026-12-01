// Admin endpoints: notification templates, operational notification settings and the audit log.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  auditListQuery,
  conflict,
  forbidden,
  listAudit,
  listQuerySchema,
  notFound,
  parse,
  recordAudit,
  requirePrincipal,
  requireRole,
  runListQuery,
  type Db,
} from '@insurance/service-kit';
import {
  CATEGORIES,
  CHANNELS,
  TEMPLATES,
  findTemplate,
  placeholderSyntaxError,
} from '../domain/templates.js';
import { loadSettings } from '../notify.js';

const templateListQuery = listQuerySchema
  .extend({ channel: z.enum(CHANNELS).optional(), category: z.enum(CATEGORIES).optional() })
  .strict();

const templateParams = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,99}$/),
  channel: z.enum(CHANNELS),
});

const templateBody = z
  .object({ subject: z.string().trim().min(1).max(200), body: z.string().min(1).max(10_000) })
  .strict();

const hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'must be HH:MM (UTC)');
const settingsBody = z
  .object({
    emailEnabled: z.boolean(),
    inAppEnabled: z.boolean(),
    senderAddress: z.email().max(254),
    quietHoursUtc: z
      .object({ start: hhmm, end: hhmm })
      .strict()
      .refine((q) => q.start !== q.end, 'start and end must differ')
      .nullable()
      .optional(),
  })
  .strict();

interface TemplateRow {
  template_key: string;
  channel: string;
  subject: string;
  body: string;
  version: number;
  updated_by: string | null;
  updated_at: Date;
}

function toTemplate(r: TemplateRow) {
  const def = findTemplate(r.template_key)!;
  return {
    key: r.template_key,
    channel: r.channel,
    category: def.category,
    subject: r.subject,
    body: r.body,
    placeholders: def.placeholders,
    version: r.version,
    updatedAt: new Date(r.updated_at).toISOString(),
    updatedBy: r.updated_by,
  };
}

/** Optional `If-Match: "<version>"` header. */
function ifMatchVersion(req: FastifyRequest): number | undefined {
  const raw = req.headers['if-match'];
  if (raw === undefined) return undefined;
  const m = /^"?(\d{1,9})"?$/.exec(String(raw).trim());
  if (!m)
    throw new AppError('VALIDATION_FAILED', 'Invalid If-Match header', [
      { path: 'If-Match', message: 'must be "<version>"' },
    ]);
  return Number(m[1]);
}

export function registerAdminRoutes(app: FastifyInstance, db: Db) {
  /** Admin check for mutations: a denial is audited before the 403 is returned. */
  async function requireAdminMutation(
    req: FastifyRequest,
    action: string,
    resourceType: string,
    resourceId: string | null,
  ) {
    const user = requirePrincipal(req);
    if (user.role !== 'admin') {
      await recordAudit(db, {
        actor: user,
        action,
        resourceType,
        resourceId,
        outcome: 'denied',
        correlationId: req.correlationId,
      });
      throw forbidden();
    }
    return user;
  }

  app.get('/v1/notification-templates', async (req) => {
    requireRole(req, 'admin');
    const q = parse(templateListQuery, req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.channel) {
      params.push(q.channel);
      where.push(`channel = $${params.length}`);
    }
    if (q.category) {
      params.push(TEMPLATES.filter((t) => t.category === q.category).map((t) => t.key));
      where.push(`template_key = ANY($${params.length})`);
    }
    const page = await runListQuery<TemplateRow>(db, {
      select: '*',
      from: 'notification_templates',
      where,
      params,
      sortable: { key: 'template_key', updatedAt: 'updated_at' },
      defaultSort: 'key',
      idColumn: 'channel',
      query: q,
    });
    return { data: page.data.map(toTemplate), page: page.page };
  });

  app.put('/v1/notification-templates/:key/:channel', async (req) => {
    const params = parse(templateParams, req.params);
    const resourceId = `${params.key}/${params.channel}`;
    const user = await requireAdminMutation(
      req,
      'notification_template.update',
      'notification_template',
      resourceId,
    );
    if (!findTemplate(params.key)) throw notFound('Template');
    const body = parse(templateBody, req.body);
    const errors = [
      ...(placeholderSyntaxError(body.subject)
        ? [{ path: 'subject', message: placeholderSyntaxError(body.subject)! }]
        : []),
      ...(placeholderSyntaxError(body.body)
        ? [{ path: 'body', message: placeholderSyntaxError(body.body)! }]
        : []),
    ];
    if (errors.length) throw new AppError('VALIDATION_FAILED', 'Invalid template placeholders', errors);
    const expected = ifMatchVersion(req);

    return db.tx(async (tx) => {
      const current = await tx.one<TemplateRow>(
        'SELECT * FROM notification_templates WHERE template_key = $1 AND channel = $2 FOR UPDATE',
        [params.key, params.channel],
      );
      if (!current) throw notFound('Template');
      if (expected !== undefined && expected !== current.version)
        throw conflict('Template version does not match If-Match');
      const updated = await tx.one<TemplateRow>(
        `UPDATE notification_templates SET subject = $3, body = $4, version = version + 1, updated_by = $5, updated_at = now()
         WHERE template_key = $1 AND channel = $2 RETURNING *`,
        [params.key, params.channel, body.subject, body.body, user.userId],
      );
      await recordAudit(tx, {
        actor: user,
        action: 'notification_template.update',
        resourceType: 'notification_template',
        resourceId,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { version: updated!.version },
      });
      return toTemplate(updated!);
    });
  });

  app.get('/v1/notification-settings', async (req) => {
    requireRole(req, 'admin');
    return loadSettings(db);
  });

  app.put('/v1/notification-settings', async (req) => {
    const user = await requireAdminMutation(
      req,
      'notification_settings.update',
      'notification_settings',
      'global',
    );
    const body = parse(settingsBody, req.body);
    const expected = ifMatchVersion(req);
    return db.tx(async (tx) => {
      const current = await loadSettings(tx);
      if (expected !== undefined && expected !== current.version)
        throw conflict('Settings version does not match If-Match');
      await tx.query(
        `UPDATE notification_settings SET email_enabled = $1, in_app_enabled = $2, sender_address = $3,
           quiet_start = $4, quiet_end = $5, version = version + 1, updated_at = now() WHERE id = 1`,
        [
          body.emailEnabled,
          body.inAppEnabled,
          body.senderAddress,
          body.quietHoursUtc?.start ?? null,
          body.quietHoursUtc?.end ?? null,
        ],
      );
      const updated = await loadSettings(tx);
      await recordAudit(tx, {
        actor: user,
        action: 'notification_settings.update',
        resourceType: 'notification_settings',
        resourceId: 'global',
        outcome: 'success',
        correlationId: req.correlationId,
        details: { ...body, version: updated.version },
      });
      return updated;
    });
  });

  app.get('/v1/audit-logs', async (req) => {
    requireRole(req, 'admin');
    return listAudit(db, parse(auditListQuery.strict(), req.query));
  });
}
