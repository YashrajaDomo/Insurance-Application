// Underwriting rule endpoints (admin only): list and update params/description/enabled. Updates are audited.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  listQuerySchema,
  parse,
  recordAudit,
  requireRole,
  runListQuery,
  zodToFieldErrors,
  type Queryable,
} from '@insurance/service-kit';
import type { QpRuntime } from '../config.js';
import { RULE_TYPES, ruleParamsSchemas, type RuleType } from '../domain/underwriting.js';
import { checkIfMatch, iso, parseId, requireRoleForMutation } from './helpers.js';

const listQuery = listQuerySchema
  .extend({ type: z.enum(RULE_TYPES).optional(), enabled: z.enum(['true', 'false']).optional() })
  .strict();

const updateBody = z
  .object({
    description: z.string().trim().min(1).max(500).optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.description !== undefined || b.params !== undefined || b.enabled !== undefined, {
    message: 'description, params or enabled is required',
  });

interface RuleRow {
  id: string;
  code: string;
  description: string;
  type: RuleType;
  params: Record<string, unknown>;
  action: string;
  enabled: boolean;
  version: number;
  updated_by: string | null;
  updated_at: Date;
}

function toRule(r: RuleRow) {
  return {
    id: r.id,
    code: r.code,
    description: r.description,
    type: r.type,
    params: r.params,
    action: r.action,
    enabled: r.enabled,
    version: r.version,
    updatedBy: r.updated_by,
    updatedAt: iso(r.updated_at),
  };
}

async function findRule(q: Queryable, id: string, forUpdate = false): Promise<RuleRow | undefined> {
  return (
    await q.query<RuleRow>(
      `SELECT * FROM underwriting_rules WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
      [id],
    )
  )[0];
}

export function registerUnderwritingRuleRoutes(app: FastifyInstance, runtime: QpRuntime) {
  const db = runtime.db;

  app.get('/v1/underwriting-rules', async (req) => {
    requireRole(req, 'admin');
    const q = parse(listQuery, req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.type) {
      params.push(q.type);
      where.push(`type = $${params.length}`);
    }
    if (q.enabled) {
      params.push(q.enabled === 'true');
      where.push(`enabled = $${params.length}`);
    }
    const page = await runListQuery<RuleRow>(db, {
      select: '*',
      from: 'underwriting_rules',
      where,
      params,
      sortable: { code: 'code', updatedAt: 'updated_at' },
      defaultSort: 'code',
      query: q,
    });
    return { data: page.data.map(toRule), page: page.page };
  });

  app.put('/v1/underwriting-rules/:id', async (req) => {
    const id = parseId(req);
    const p = await requireRoleForMutation(
      db,
      req,
      ['admin'],
      'underwriting_rule.update',
      'underwriting_rule',
      id,
    );
    const body = parse(updateBody, req.body);
    const updated = await db.tx(async (tx) => {
      const rule = await findRule(tx, id, true);
      if (!rule) throw new AppError('NOT_FOUND', 'Underwriting rule not found');
      checkIfMatch(req, rule.version);
      let params = rule.params;
      if (body.params !== undefined) {
        const check = ruleParamsSchemas[rule.type].safeParse(body.params);
        if (!check.success) {
          const errors = zodToFieldErrors(check.error).map((e) => ({ ...e, path: `params.${e.path}` }));
          throw new AppError('VALIDATION_FAILED', `Invalid params for rule type ${rule.type}`, errors);
        }
        params = check.data;
      }
      const description = body.description ?? rule.description;
      const enabled = body.enabled ?? rule.enabled;
      const [row] = await tx.query<RuleRow>(
        `UPDATE underwriting_rules SET description = $2, params = $3, enabled = $4, version = version + 1, updated_by = $5, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, description, JSON.stringify(params), enabled, p.userId],
      );
      await recordAudit(tx, {
        actor: p,
        action: 'underwriting_rule.update',
        resourceType: 'underwriting_rule',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: {
          before: { description: rule.description, params: rule.params, enabled: rule.enabled },
          after: { description, params, enabled },
        },
      });
      return row!;
    });
    return toRule(updated);
  });
}
