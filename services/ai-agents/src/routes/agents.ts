// HTTP API of the three agents (contracts/openapi/ai-agents.yaml).
//   Policy Approval  GET /v1/policy-reviews, GET /v1/policy-reviews/:policyId, POST …/:policyId/rerun   (admin)
//   Fraud Check      GET /v1/fraud-checks,   GET /v1/fraud-checks/:claimId,    POST …/:claimId/rerun    (admin)
//   Account Assistant POST /v1/account-assistant/chat                                                   (all roles)
//   Status           GET /v1/ai-agents/status                                                           (all roles)
// AI recommendations are admin-only: anyone else gets 404 so their existence is not disclosed (as AC-CLM-13).
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  listQuerySchema,
  parse,
  recordAudit,
  requirePrincipal,
  runListQuery,
  type Db,
  type Principal,
} from '@insurance/service-kit';
import { askAssistant } from '../agents/account-assistant.js';

export interface RouteDeps {
  db: Db;
  model?: BaseChatModel | undefined;
  modelLabel?: string | undefined;
  workerEnabled: boolean;
  assistantMaxSteps: number;
}

const iso = (v: unknown) =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v);
const isoDate = (v: unknown) => iso(v)?.slice(0, 10) ?? null;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const uuid = z.object({ id: z.uuid() });

function adminOr404(req: Parameters<typeof requirePrincipal>[0], what: string): Principal {
  const p = requirePrincipal(req);
  if (p.role !== 'admin') throw new AppError('NOT_FOUND', `${what} not found`);
  return p;
}

const REVIEW_SELECT = `r.policy_id, r.client_id, r.status, r.attempts, r.recommendation, r.confidence, r.summary, r.reasons,
  r.concerns, r.missing_information, r.checks, r.corrections, r.model, r.ai_error, r.admin_decision, r.followed_ai,
  r.requested_at, r.completed_at, p.policy_number, p.product_name, p.premium_minor, p.currency, p.status AS policy_status,
  c.full_name AS client_name`;
const REVIEW_FROM = `policy_reviews r LEFT JOIN policies p ON p.policy_id = r.policy_id LEFT JOIN clients c ON c.client_id = r.client_id`;

function reviewDto(r: Record<string, unknown>) {
  return {
    policyId: r['policy_id'],
    policyNumber: r['policy_number'] ?? null,
    clientId: r['client_id'],
    clientName: r['client_name'] ?? null,
    productName: r['product_name'] ?? null,
    premiumMinor: num(r['premium_minor']),
    currency: r['currency'] ?? null,
    policyStatus: r['policy_status'] ?? null,
    status: r['status'],
    recommendation: r['recommendation'] ?? null,
    confidence: num(r['confidence']),
    summary: r['summary'] ?? null,
    reasons: r['reasons'] ?? [],
    concerns: r['concerns'] ?? [],
    missingInformation: r['missing_information'] ?? [],
    checks: r['checks'] ?? [],
    corrections: r['corrections'] ?? [],
    model: r['model'] ?? null,
    aiError: r['ai_error'] ?? null,
    requiresAdminReview: true,
    adminDecision: r['admin_decision'] ?? null,
    followedAi: r['followed_ai'] ?? null,
    attempts: Number(r['attempts'] ?? 0),
    requestedAt: iso(r['requested_at']),
    completedAt: iso(r['completed_at']),
  };
}

const FRAUD_SELECT = `f.claim_id, f.client_id, f.status, f.attempts, f.risk_level, f.score, f.summary, f.signals, f.concerns,
  f.recommended_actions, f.corrections, f.model, f.ai_error, f.admin_decision, f.runs, f.requested_at, f.completed_at,
  cl.claim_number, cl.policy_number, cl.claimed_amount_minor, cl.currency, cl.incident_date, cl.status AS claim_status,
  c.full_name AS client_name`;
const FRAUD_FROM = `fraud_checks f LEFT JOIN claims cl ON cl.claim_id = f.claim_id LEFT JOIN clients c ON c.client_id = f.client_id`;

function fraudDto(r: Record<string, unknown>) {
  return {
    claimId: r['claim_id'],
    claimNumber: r['claim_number'] ?? null,
    policyNumber: r['policy_number'] ?? null,
    clientId: r['client_id'],
    clientName: r['client_name'] ?? null,
    claimedAmountMinor: num(r['claimed_amount_minor']),
    currency: r['currency'] ?? null,
    incidentDate: isoDate(r['incident_date']),
    claimStatus: r['claim_status'] ?? null,
    status: r['status'],
    riskLevel: r['risk_level'] ?? null,
    score: num(r['score']),
    summary: r['summary'] ?? null,
    signals: r['signals'] ?? [],
    concerns: r['concerns'] ?? [],
    recommendedActions: r['recommended_actions'] ?? [],
    corrections: r['corrections'] ?? [],
    model: r['model'] ?? null,
    aiError: r['ai_error'] ?? null,
    adminDecision: r['admin_decision'] ?? null,
    runs: Number(r['runs'] ?? 0),
    attempts: Number(r['attempts'] ?? 0),
    requestedAt: iso(r['requested_at']),
    completedAt: iso(r['completed_at']),
  };
}

const reviewListQuery = listQuerySchema
  .extend({
    status: z.enum(['pending', 'running', 'completed', 'unavailable']).optional(),
    recommendation: z.enum(['approve', 'reject', 'needs_more_info']).optional(),
    decided: z.enum(['true', 'false']).optional(),
  })
  .strict();

const fraudListQuery = listQuerySchema
  .extend({
    status: z.enum(['pending', 'running', 'completed', 'unavailable']).optional(),
    riskLevel: z.enum(['low', 'medium', 'high']).optional(),
    decided: z.enum(['true', 'false']).optional(),
  })
  .strict();

const chatBody = z
  .object({
    message: z.string().min(1).max(4000),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) }).strict())
      .max(20)
      .default([]),
  })
  .strict();

export function registerAgentRoutes(app: FastifyInstance, deps: RouteDeps) {
  const { db } = deps;

  // ---------------- Policy Approval ----------------
  app.get('/v1/policy-reviews', async (req) => {
    adminOr404(req, 'Policy review');
    const q = parse(reviewListQuery, req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.status) where.push(`r.status = $${params.push(q.status)}`);
    if (q.recommendation) where.push(`r.recommendation = $${params.push(q.recommendation)}`);
    if (q.decided)
      where.push(q.decided === 'true' ? 'r.admin_decision IS NOT NULL' : 'r.admin_decision IS NULL');
    const page = await runListQuery<Record<string, unknown>>(db, {
      select: REVIEW_SELECT,
      from: REVIEW_FROM,
      where,
      params,
      sortable: { requestedAt: 'r.requested_at', confidence: 'r.confidence' },
      defaultSort: '-requestedAt',
      idColumn: 'r.policy_id',
      query: q,
    });
    return { data: page.data.map(reviewDto), page: page.page };
  });

  app.get('/v1/policy-reviews/:id', async (req) => {
    const p = adminOr404(req, 'Policy review');
    const { id } = parse(uuid, req.params);
    const row = (
      await db.query<Record<string, unknown>>(
        `SELECT ${REVIEW_SELECT} FROM ${REVIEW_FROM} WHERE r.policy_id = $1`,
        [id],
      )
    )[0];
    if (!row) throw new AppError('NOT_FOUND', 'Policy review not found');
    await recordAudit(db, {
      actor: p,
      action: 'policy_review.view',
      resourceType: 'policy_review',
      resourceId: id,
      outcome: 'success',
      correlationId: req.correlationId,
    });
    return reviewDto(row);
  });

  app.post('/v1/policy-reviews/:id/rerun', async (req, reply) => {
    const p = adminOr404(req, 'Policy review');
    const { id } = parse(uuid, req.params);
    const rows = await db.query(
      `UPDATE policy_reviews SET status = 'pending', attempts = 0, next_run_at = now(), requested_at = now()
       WHERE policy_id = $1 AND status <> 'running' RETURNING policy_id`,
      [id],
    );
    if (!rows.length) {
      const exists = await db.query('SELECT 1 FROM policy_reviews WHERE policy_id = $1', [id]);
      if (!exists.length) throw new AppError('NOT_FOUND', 'Policy review not found');
      throw new AppError('CONFLICT', 'The review is running; try again when it has finished.');
    }
    await recordAudit(db, {
      actor: p,
      action: 'policy_review.rerun',
      resourceType: 'policy_review',
      resourceId: id,
      outcome: 'success',
      correlationId: req.correlationId,
    });
    return reply.status(202).send({ policyId: id, status: 'pending' });
  });

  // ---------------- Fraud Check ----------------
  app.get('/v1/fraud-checks', async (req) => {
    adminOr404(req, 'Fraud check');
    const q = parse(fraudListQuery, req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.status) where.push(`f.status = $${params.push(q.status)}`);
    if (q.riskLevel) where.push(`f.risk_level = $${params.push(q.riskLevel)}`);
    if (q.decided)
      where.push(q.decided === 'true' ? 'f.admin_decision IS NOT NULL' : 'f.admin_decision IS NULL');
    const page = await runListQuery<Record<string, unknown>>(db, {
      select: FRAUD_SELECT,
      from: FRAUD_FROM,
      where,
      params,
      sortable: { requestedAt: 'f.requested_at', score: 'f.score' },
      defaultSort: '-requestedAt',
      idColumn: 'f.claim_id',
      query: q,
    });
    return { data: page.data.map(fraudDto), page: page.page };
  });

  app.get('/v1/fraud-checks/:id', async (req) => {
    const p = adminOr404(req, 'Fraud check');
    const { id } = parse(uuid, req.params);
    const row = (
      await db.query<Record<string, unknown>>(
        `SELECT ${FRAUD_SELECT} FROM ${FRAUD_FROM} WHERE f.claim_id = $1`,
        [id],
      )
    )[0];
    if (!row) throw new AppError('NOT_FOUND', 'Fraud check not found');
    await recordAudit(db, {
      actor: p,
      action: 'fraud_check.view',
      resourceType: 'fraud_check',
      resourceId: id,
      outcome: 'success',
      correlationId: req.correlationId,
    });
    return fraudDto(row);
  });

  app.post('/v1/fraud-checks/:id/rerun', async (req, reply) => {
    const p = adminOr404(req, 'Fraud check');
    const { id } = parse(uuid, req.params);
    const rows = await db.query(
      `UPDATE fraud_checks SET status = 'pending', attempts = 0, next_run_at = now(), requested_at = now()
       WHERE claim_id = $1 AND status <> 'running' RETURNING claim_id`,
      [id],
    );
    if (!rows.length) {
      const exists = await db.query('SELECT 1 FROM fraud_checks WHERE claim_id = $1', [id]);
      if (!exists.length) throw new AppError('NOT_FOUND', 'Fraud check not found');
      throw new AppError('CONFLICT', 'The check is running; try again when it has finished.');
    }
    await recordAudit(db, {
      actor: p,
      action: 'fraud_check.rerun',
      resourceType: 'fraud_check',
      resourceId: id,
      outcome: 'success',
      correlationId: req.correlationId,
    });
    return reply.status(202).send({ claimId: id, status: 'pending' });
  });

  // ---------------- Account Assistant ----------------
  app.post(
    '/v1/account-assistant/chat',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      const principal = requirePrincipal(req);
      const body = parse(chatBody, req.body);
      const reply = await askAssistant({
        db,
        model: deps.model,
        principal,
        message: body.message,
        history: body.history,
        maxSteps: deps.assistantMaxSteps,
      });
      // Questions are not stored; the audit row records only that the assistant was used and what it looked up.
      await recordAudit(db, {
        actor: principal,
        action: reply.mode === 'refused' ? 'assistant.refused' : 'assistant.ask',
        resourceType: 'account_assistant',
        outcome: reply.mode === 'refused' ? 'denied' : 'success',
        correlationId: req.correlationId,
        details: { mode: reply.mode, toolsUsed: reply.toolsUsed },
      });
      return reply;
    },
  );

  // ---------------- Status ----------------
  app.get('/v1/ai-agents/status', async (req) => {
    const p = requirePrincipal(req);
    const base = {
      aiConfigured: !!deps.model,
      model: deps.modelLabel ?? null,
      agents: [
        { key: 'policy-approval', name: 'Policy Approval', audience: 'admin' },
        { key: 'fraud-check', name: 'Fraud Check', audience: 'admin' },
        { key: 'account-assistant', name: 'Account Assistant', audience: 'all' },
      ],
    };
    if (p.role !== 'admin') return base;
    const counts = (
      await db.query<Record<string, string>>(
        `SELECT
           (SELECT count(*) FROM policy_reviews WHERE status IN ('pending','running')) AS reviews_queued,
           (SELECT count(*) FROM policy_reviews WHERE status IN ('completed','unavailable') AND admin_decision IS NULL) AS reviews_awaiting,
           (SELECT count(*) FROM fraud_checks WHERE status IN ('pending','running')) AS fraud_queued,
           (SELECT count(*) FROM fraud_checks WHERE risk_level = 'high' AND admin_decision IS NULL) AS fraud_high_open`,
      )
    )[0]!;
    return {
      ...base,
      workerEnabled: deps.workerEnabled,
      queues: {
        policyReviewsQueued: Number(counts['reviews_queued']),
        policyReviewsAwaitingDecision: Number(counts['reviews_awaiting']),
        fraudChecksQueued: Number(counts['fraud_queued']),
        highRiskClaimsOpen: Number(counts['fraud_high_open']),
      },
    };
  });
}
