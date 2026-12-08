// Guided claim intake (AC-CLM-09/10/16): a draft the AI chat fills step by step, then submits as an ordinary claim.
// Clients work on their own intakes, agents on their assigned clients' intakes; admins may read but not edit.
// Nothing here returns an AI verdict: the readiness check only shows client-visible checks and follow-up questions.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  AppError,
  conflict,
  forbidden,
  listQuerySchema,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  runListQuery,
  type AiClient,
  type Db,
  type FieldCipher,
  type Logger,
  type Principal,
  type Tx,
} from '@insurance/service-kit';
import { formatMinor, runChecks } from '../domain/assessment-rules.js';
import { buildFollowUpMessages, parseFollowUps } from '../domain/assessment-prompt.js';
import { submissionBlockers } from '../domain/intake.js';
import { throwIfErrors, utcToday } from '../domain/claim-state.js';
import {
  findIntake,
  followUpsOf,
  intakeAssessmentInput,
  intakeDto,
  loadAccessibleIntake,
  type IntakeRow,
} from '../intake-store.js';
import { findPolicy } from '../policies.js';
import { submitClaimTx } from '../submit.js';
import { ifMatchVersion } from './claims.js';
import { assertSafeClaimText } from '../text-guard.js';

const idParams = z.object({ id: z.uuid() }).strict();
const docParams = z.object({ id: z.uuid(), documentId: z.uuid() }).strict();

const createBody = z.object({ clientId: z.uuid().optional(), policyId: z.uuid().optional() }).strict();

const updateBody = z
  .object({
    policyId: z.uuid().optional(),
    coverageCode: z.string().min(1).max(32).optional(),
    incidentDate: z.iso.date().optional(),
    description: z.string().trim().min(1).max(5000).optional(),
    claimedAmountMinor: z.number().int().min(1).max(1_000_000_000_00).optional(),
    personalInfoConfirmed: z.literal(true).optional(),
    policyReviewed: z.literal(true).optional(),
    priorClaimsAnswer: z.enum(['none', 'related', 'unrelated']).optional(),
    priorClaimsNote: z.string().trim().max(1000).optional(),
    followUpAnswers: z
      .array(
        z
          .object({ question: z.string().min(1).max(300), answer: z.string().trim().min(1).max(1000) })
          .strict(),
      )
      .max(10)
      .optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'at least one field is required' });

// purpose 'identity' = the photo ID of the first step (KYC, AC-SAF-05); default: supporting evidence.
const documentBody = z
  .object({ documentId: z.uuid(), purpose: z.enum(['identity', 'evidence']).optional() })
  .strict();
const submitBody = z.object({ declaration: z.literal(true) }).strict();

const listQuery = listQuerySchema
  .extend({ status: z.enum(['open', 'submitted', 'abandoned']).optional(), clientId: z.uuid().optional() })
  .strict();

const INTAKE_LIST_COLUMNS = `id, client_id, created_by, status, policy_id, coverage_code, incident_date::text AS incident_date,
  description, claimed_amount_minor, personal_info_confirmed_at, policy_reviewed_at, prior_claims_answer, prior_claims_note,
  follow_ups, claim_id, submitted_at, version, created_at, updated_at`;

/** Only the client (own) and agents (assigned clients) edit intakes; admins get 403, audited. */
async function requireEditor(
  db: Db,
  req: FastifyRequest,
  action: string,
  resourceId: string,
): Promise<Principal> {
  const p = requirePrincipal(req);
  if (p.role === 'admin') {
    await recordAudit(db, {
      actor: p,
      action,
      resourceType: 'claim_intake',
      resourceId,
      outcome: 'denied',
      correlationId: req.correlationId,
      details: { reason: 'role' },
    });
    throw forbidden('Admins review claims; the client or their agent files them');
  }
  return p;
}

/** Locks the intake, requires it open and (when If-Match is given) at the expected version. */
async function lockOpen(tx: Tx, id: string, expectedVersion?: number): Promise<IntakeRow> {
  const r = (await findIntake(tx, id, true))!;
  if (r.status !== 'open') throw conflict(`Claim intake is ${r.status}`);
  if (expectedVersion !== undefined && r.version !== expectedVersion) {
    throw new AppError('CONFLICT', `Claim intake version is ${r.version}, not ${expectedVersion}`);
  }
  return r;
}

async function audit(tx: Tx, req: FastifyRequest, p: Principal, action: string, id: string, details = {}) {
  await recordAudit(tx, {
    actor: p,
    action,
    resourceType: 'claim_intake',
    resourceId: id,
    outcome: 'success',
    correlationId: req.correlationId,
    details,
  });
}

export function registerIntakeRoutes(
  app: FastifyInstance,
  db: Db,
  deps: { ai?: AiClient | undefined; logger: Logger; cipher?: FieldCipher | undefined },
): void {
  // Start an intake: a client for themself, an agent for an assigned client (AC-CLM-09/16).
  app.post('/v1/claim-intakes', async (req, reply) => {
    const p = await requireEditor(db, req, 'claim_intake.create', 'new');
    const body = parse(createBody, req.body);
    const clientId = p.role === 'client' ? p.userId : body.clientId;
    if (!clientId) throwIfErrors([{ path: 'clientId', message: 'is required for agents' }]);
    if (p.role === 'client' && body.clientId && body.clientId !== p.userId)
      throw new AppError('NOT_FOUND', 'Client not found');
    if (!(await new AccessPolicy(db).canAccessClient(p, clientId!)))
      throw new AppError('NOT_FOUND', 'Client not found');
    if (body.policyId) {
      const policy = await findPolicy(db, body.policyId);
      if (!policy || policy.clientId !== clientId) throw new AppError('NOT_FOUND', 'Policy not found');
    }
    const id = randomUUID();
    const dto = await db.tx(async (tx) => {
      await tx.query(
        'INSERT INTO claim_intakes (id, client_id, created_by, policy_id) VALUES ($1, $2, $3, $4)',
        [id, clientId, p.userId, body.policyId ?? null],
      );
      await audit(tx, req, p, 'claim_intake.create', id, { clientId });
      return intakeDto(tx, (await findIntake(tx, id))!, deps.cipher);
    });
    return reply.status(201).header('ETag', `"${dto.version}"`).send(dto);
  });

  // Intakes visible to the caller; admins use it as the "claims in progress" list (AC-CLM-14).
  app.get('/v1/claim-intakes', async (req) => {
    const p = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [new AccessPolicy(db).scope(p, 'client_id', params)];
    for (const [column, value] of [
      ['status', q.status],
      ['client_id', q.clientId],
    ] as const) {
      if (value === undefined) continue;
      params.push(value);
      where.push(`${column} = $${params.length}`);
    }
    const page = await runListQuery<IntakeRow>(db, {
      select: INTAKE_LIST_COLUMNS,
      from: 'claim_intakes',
      where,
      params,
      sortable: { createdAt: 'created_at', updatedAt: 'updated_at', status: 'status' },
      defaultSort: '-updatedAt',
      query: q,
    });
    return { data: await Promise.all(page.data.map((r) => intakeDto(db, r, deps.cipher))), page: page.page };
  });

  app.get('/v1/claim-intakes/:id', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const r = await loadAccessibleIntake(db, req, id);
    const dto = await intakeDto(db, r, deps.cipher);
    return reply.header('ETag', `"${dto.version}"`).send(dto);
  });

  // Save answers of one or more chat steps (AC-CLM-09).
  app.patch('/v1/claim-intakes/:id', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const p = await requireEditor(db, req, 'claim_intake.update', id);
    const body = parse(updateBody, req.body);
    assertSafeClaimText([
      ['description', body.description],
      ['priorClaimsNote', body.priorClaimsNote],
      ...(body.followUpAnswers ?? []).map(
        (f, i) => [`followUpAnswers.${i}.answer`, f.answer] as [string, string],
      ),
    ]);
    const expected = ifMatchVersion(req.headers['if-match']);
    await loadAccessibleIntake(db, req, id, 'claim_intake.update');

    const dto = await db.tx(async (tx) => {
      const r = await lockOpen(tx, id, expected);
      const sets: string[] = [];
      const params: unknown[] = [];
      const set = (column: string, value: unknown) => {
        params.push(value);
        sets.push(`${column} = $${params.length}`);
      };

      const policyId = body.policyId ?? r.policy_id;
      if (body.policyId !== undefined && body.policyId !== r.policy_id) {
        const policy = await findPolicy(tx, body.policyId);
        if (!policy || policy.clientId !== r.client_id) {
          throwIfErrors([{ path: 'policyId', message: 'not a policy of this client' }]);
        }
        set('policy_id', body.policyId);
        // A different policy means different coverages and terms: those answers must be given again.
        if (body.coverageCode === undefined) set('coverage_code', null);
        set('policy_reviewed_at', null);
      }
      if (body.coverageCode !== undefined) {
        const policy = policyId ? await findPolicy(tx, policyId) : undefined;
        if (!policy) throwIfErrors([{ path: 'coverageCode', message: 'choose a policy first' }]);
        if (!policy!.coverages.some((c) => c.code === body.coverageCode)) {
          throwIfErrors([{ path: 'coverageCode', message: 'not a coverage of this policy' }]);
        }
        set('coverage_code', body.coverageCode);
      }
      if (body.incidentDate !== undefined) {
        if (body.incidentDate > utcToday())
          throwIfErrors([{ path: 'incidentDate', message: 'cannot be in the future' }]);
        set('incident_date', body.incidentDate);
      }
      if (body.description !== undefined) set('description', body.description);
      if (body.claimedAmountMinor !== undefined) set('claimed_amount_minor', body.claimedAmountMinor);
      if (body.personalInfoConfirmed) sets.push('personal_info_confirmed_at = now()');
      if (body.policyReviewed) {
        if (!policyId) throwIfErrors([{ path: 'policyReviewed', message: 'choose a policy first' }]);
        sets.push('policy_reviewed_at = now()');
      }
      if (body.priorClaimsAnswer !== undefined) set('prior_claims_answer', body.priorClaimsAnswer);
      if (body.priorClaimsNote !== undefined) set('prior_claims_note', body.priorClaimsNote || null);
      if (body.followUpAnswers) {
        const followUps = followUpsOf(r);
        for (const a of body.followUpAnswers) {
          const f = followUps.find((x) => x.question === a.question);
          if (!f) throwIfErrors([{ path: 'followUpAnswers', message: 'unknown question' }]);
          f!.answer = a.answer;
        }
        set('follow_ups', JSON.stringify(followUps));
      }
      params.push(id);
      await tx.query(
        `UPDATE claim_intakes SET ${[...sets, 'version = version + 1', 'updated_at = now()'].join(', ')}
         WHERE id = $${params.length}`,
        params,
      );
      await audit(tx, req, p, 'claim_intake.update', id, { fields: Object.keys(body) });
      return intakeDto(tx, (await findIntake(tx, id))!, deps.cipher);
    });
    return reply.header('ETag', `"${dto.version}"`).send(dto);
  });

  // Attach an uploaded claim_evidence document (uploaded with relatedId = the intake's id) (AC-CLM-16).
  app.post('/v1/claim-intakes/:id/documents', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const p = await requireEditor(db, req, 'claim_intake.document.add', id);
    const body = parse(documentBody, req.body);
    await loadAccessibleIntake(db, req, id, 'claim_intake.document.add');

    const dto = await db.tx(async (tx) => {
      const r = await lockOpen(tx, id);
      const doc = await tx.one<{ owner_client_id: string; kind: string; related_id: string | null }>(
        'SELECT owner_client_id, kind, related_id FROM document_projection WHERE document_id = $1',
        [body.documentId],
      );
      // The upload event may not have arrived yet; other clients' documents look the same (no disclosure).
      if (!doc || doc.owner_client_id !== r.client_id) {
        throw conflict('Document not found or not processed yet; try again in a moment');
      }
      if (doc.kind !== 'claim_evidence' || (doc.related_id !== null && doc.related_id !== id)) {
        throwIfErrors([{ path: 'documentId', message: 'must be claim evidence uploaded for this claim' }]);
      }
      const count = await tx.one<{ n: string }>(
        'SELECT count(*)::text AS n FROM claim_intake_documents WHERE intake_id = $1',
        [id],
      );
      if (Number(count?.n ?? 0) >= 20)
        throwIfErrors([{ path: 'documentId', message: 'at most 20 documents per claim' }]);
      await tx.query(
        `INSERT INTO claim_intake_documents (intake_id, document_id, added_by, purpose) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [id, body.documentId, p.userId, body.purpose ?? 'evidence'],
      );
      await tx.query('UPDATE claim_intakes SET version = version + 1, updated_at = now() WHERE id = $1', [
        id,
      ]);
      await audit(tx, req, p, 'claim_intake.document.add', id, {
        documentId: body.documentId,
        purpose: body.purpose ?? 'evidence',
      });
      return intakeDto(tx, (await findIntake(tx, id))!, deps.cipher);
    });
    return reply.status(201).send(dto);
  });

  app.delete('/v1/claim-intakes/:id/documents/:documentId', async (req) => {
    const { id, documentId } = parse(docParams, req.params);
    const p = await requireEditor(db, req, 'claim_intake.document.remove', id);
    await loadAccessibleIntake(db, req, id, 'claim_intake.document.remove');
    return db.tx(async (tx) => {
      await lockOpen(tx, id);
      const removed = await tx.query(
        'DELETE FROM claim_intake_documents WHERE intake_id = $1 AND document_id = $2 RETURNING 1',
        [id, documentId],
      );
      if (!removed.length) throw new AppError('NOT_FOUND', 'Document not found');
      await tx.query('UPDATE claim_intakes SET version = version + 1, updated_at = now() WHERE id = $1', [
        id,
      ]);
      await audit(tx, req, p, 'claim_intake.document.remove', id, { documentId });
      return intakeDto(tx, (await findIntake(tx, id))!, deps.cipher);
    });
  });

  // Readiness check before submit (AC-CLM-10): client-visible checks plus the AI's follow-up questions.
  // Never a verdict, never the admin-only checks.
  app.post('/v1/claim-intakes/:id/check', async (req) => {
    const { id } = parse(idParams, req.params);
    await requireEditor(db, req, 'claim_intake.check', id);
    const r = await loadAccessibleIntake(db, req, id, 'claim_intake.check');
    if (r.status !== 'open') throw conflict(`Claim intake is ${r.status}`);

    const policy = r.policy_id ? await findPolicy(db, r.policy_id) : undefined;
    const input = await intakeAssessmentInput(db, r, policy, utcToday(), deps.cipher);
    const checks = input
      ? runChecks(input)
          .filter((c) => c.clientVisible)
          .map(({ key, label, result, detail }) => ({ key, label, result, detail }))
      : [];

    let followUps = followUpsOf(r);
    let assistant: 'ai' | 'unavailable' = 'unavailable';
    if (input && deps.ai && !deps.ai.chatProblem() && r.description) {
      const answered = followUps.filter((f): f is { question: string; answer: string } => Boolean(f.answer));
      try {
        const res = await deps.ai.chat(
          buildFollowUpMessages({
            coverage: input.claim.coverageName ?? input.claim.coverageCode,
            productLine: input.policy.productLine,
            incidentDate: input.claim.incidentDate,
            claimed: formatMinor(input.claim.claimedAmountMinor, input.claim.currency),
            description: input.claim.description,
            documents: input.documents.map((d) => ({
              file: d.fileName,
              type: d.documentType,
              readStatus: d.status ?? 'reading',
              summary: d.facts.summary,
            })),
            missingDocuments: checks
              .filter((c) => c.key === 'required_documents' && c.result !== 'pass')
              .map((c) => c.detail),
            answered,
          }),
          { json: true },
        );
        const questions = parseFollowUps(res.content, followUps);
        if (questions) {
          assistant = 'ai';
          // Keep answered questions; replace unanswered ones with the latest set.
          followUps = [...answered, ...questions.map((question) => ({ question, answer: null }))];
          await db.query(
            'UPDATE claim_intakes SET follow_ups = $2, version = version + 1, updated_at = now() WHERE id = $1 AND status = $3',
            [id, JSON.stringify(followUps), 'open'],
          );
        }
      } catch (err) {
        deps.logger.warn({ err: (err as Error).message, intakeId: id }, 'follow-up questions unavailable');
      }
    }

    const fresh = (await findIntake(db, id))!;
    const dto = await intakeDto(db, fresh, deps.cipher);
    const blockers = submissionBlockers(dto.steps);
    return {
      ready: blockers.length === 0 && !checks.some((c) => c.result === 'fail'),
      blockers,
      checks,
      followUps: followUps.filter((f) => !f.answer).map((f) => f.question),
      assistant,
      intake: dto,
    };
  });

  // Submit (AC-CLM-09): becomes an ordinary `submitted` claim with the documents as evidence, and the AI
  // assessment is queued for the admins. Idempotent: submitting again returns the same claim.
  app.post('/v1/claim-intakes/:id/submit', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const p = await requireEditor(db, req, 'claim_intake.submit', id);
    parse(submitBody, req.body);
    await loadAccessibleIntake(db, req, id, 'claim_intake.submit');

    const result = await db.tx(async (tx) => {
      const r = (await findIntake(tx, id, true))!;
      if (r.status === 'submitted') return { status: 200, dto: await intakeDto(tx, r, deps.cipher) };
      if (r.status !== 'open') throw conflict(`Claim intake is ${r.status}`);
      const before = await intakeDto(tx, r, deps.cipher);
      // Same step rules as the client sees (identity first, then the claim itself).
      throwIfErrors(submissionBlockers(before.steps), 'The claim is not complete yet');

      const claim = await submitClaimTx(
        tx,
        p,
        req.correlationId,
        requestContext(req, 'claims'),
        {
          policyId: r.policy_id!,
          coverageCode: r.coverage_code!,
          incidentDate: r.incident_date!,
          description: r.description!,
          claimedAmountMinor: Number(r.claimed_amount_minor),
        },
        { intakeId: id },
      );
      await tx.query(
        `INSERT INTO claim_evidence (claim_id, document_id, file_name, content_type, size_bytes, added_by)
         SELECT $1, i.document_id, d.file_name, d.content_type, d.size_bytes, i.added_by
         FROM claim_intake_documents i JOIN document_projection d ON d.document_id = i.document_id
         WHERE i.intake_id = $2 ON CONFLICT DO NOTHING`,
        [claim.id, id],
      );
      await tx.query(
        `UPDATE claim_intakes SET status = 'submitted', claim_id = $2, submitted_at = now(), version = version + 1,
           updated_at = now() WHERE id = $1`,
        [id, claim.id],
      );
      await tx.query(
        'INSERT INTO claim_assessments (claim_id, requested_by) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [claim.id, p.userId],
      );
      await audit(tx, req, p, 'claim_intake.submit', id, {
        claimId: claim.id,
        claimNumber: claim.claimNumber,
      });
      return { status: 201, dto: await intakeDto(tx, (await findIntake(tx, id))!, deps.cipher) };
    });
    if (result.status === 200) reply.header('Idempotent-Replayed', 'true');
    return reply.status(result.status).send(result.dto);
  });

  app.post('/v1/claim-intakes/:id/abandon', async (req) => {
    const { id } = parse(idParams, req.params);
    const p = await requireEditor(db, req, 'claim_intake.abandon', id);
    await loadAccessibleIntake(db, req, id, 'claim_intake.abandon');
    return db.tx(async (tx) => {
      await lockOpen(tx, id);
      await tx.query(
        "UPDATE claim_intakes SET status = 'abandoned', version = version + 1, updated_at = now() WHERE id = $1",
        [id],
      );
      await audit(tx, req, p, 'claim_intake.abandon', id);
      return intakeDto(tx, (await findIntake(tx, id))!, deps.cipher);
    });
  });
}
