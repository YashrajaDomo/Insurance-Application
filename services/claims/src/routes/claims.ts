// Claim endpoints: submit, list, get, update (while submitted) and history.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  AppError,
  idempotencyKey,
  listQuerySchema,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  runListQuery,
  withIdempotency,
  type Db,
  type Tx,
} from '@insurance/service-kit';
import {
  CLAIM_STATUSES,
  assertEditable,
  claimedAmountErrors,
  incidentDateErrors,
  throwIfErrors,
  utcToday,
} from '../domain/claim-state.js';
import {
  CLAIM_COLUMNS,
  claimDetail,
  findClaim,
  listHistory,
  toClaim,
  type ClaimRow,
} from '../claim-store.js';
import { findPolicy } from '../policies.js';
import { submitClaimTx } from '../submit.js';
import { assertPolicyAccess, loadAccessibleClaim } from './access.js';
import { assertSafeClaimText } from '../text-guard.js';

const idParams = z.object({ id: z.uuid() }).strict();

const submitBody = z
  .object({
    policyId: z.uuid(),
    coverageCode: z.string().min(1).max(32),
    incidentDate: z.iso.date(),
    description: z.string().trim().min(1).max(5000),
    claimedAmountMinor: z.number().int().min(1),
  })
  .strict();

const updateBody = z
  .object({
    description: z.string().trim().min(1).max(5000).optional(),
    claimedAmountMinor: z.number().int().min(1).optional(),
    incidentDate: z.iso.date().optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: 'at least one field is required' });

const listQuery = listQuerySchema
  .extend({
    status: z.enum(CLAIM_STATUSES).optional(),
    policyId: z.uuid().optional(),
    clientId: z.uuid().optional(),
    assessorId: z.uuid().optional(),
  })
  .strict();

/** Parses `If-Match: "3"` (quotes and W/ prefix optional). */
export function ifMatchVersion(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (raw === undefined) return undefined;
  const m = /^(?:W\/)?"?(\d{1,9})"?$/.exec(raw.trim());
  if (!m)
    throw new AppError('VALIDATION_FAILED', 'Invalid If-Match header', [
      { path: 'If-Match', message: 'must be "<version>"' },
    ]);
  return Number(m[1]);
}

export function registerClaimRoutes(app: FastifyInstance, db: Db): void {
  // Submit a claim: client for self, agent for an assigned client, admin for anyone (AC-CLM-01).
  app.post('/v1/claims', async (req, reply) => {
    const p = requirePrincipal(req);
    const body = parse(submitBody, req.body);
    assertSafeClaimText([['description', body.description]]);
    const key = idempotencyKey(req, false);

    // Ownership first, so a policy of another account is indistinguishable from a missing one (404).
    await assertPolicyAccess(db, req, body.policyId, (await findPolicy(db, body.policyId))?.clientId);

    const submit = async (tx: Tx) => {
      const { id } = await submitClaimTx(tx, p, req.correlationId, requestContext(req, 'claims'), body);
      return { status: 201, body: await claimDetail(tx, id) };
    };

    if (key) {
      const result = await withIdempotency(db, p.userId, key, body, submit);
      if (result.replayed) reply.header('Idempotent-Replayed', 'true');
      return reply.status(result.status).send(result.body);
    }
    const result = await db.tx(submit);
    return reply.status(result.status).send(result.body);
  });

  // List claims visible to the caller (AC-AUTHZ-02, AC-LST-01).
  app.get('/v1/claims', async (req) => {
    const p = requirePrincipal(req);
    const q = parse(listQuery, req.query);
    const params: unknown[] = [];
    const where = [new AccessPolicy(db).scope(p, 'client_id', params)];
    const filters: [string, string | undefined][] = [
      ['status', q.status],
      ['policy_id', q.policyId],
      ['client_id', q.clientId],
      ['assessor_id', q.assessorId],
    ];
    for (const [column, value] of filters) {
      if (value === undefined) continue;
      params.push(value);
      where.push(`${column} = $${params.length}`);
    }
    const page = await runListQuery<ClaimRow>(db, {
      select: CLAIM_COLUMNS,
      from: 'claims',
      where,
      params,
      sortable: {
        createdAt: 'created_at',
        incidentDate: 'incident_date',
        claimedAmountMinor: 'claimed_amount_minor',
        status: 'status',
      },
      defaultSort: '-createdAt',
      query: q,
    });
    return { data: page.data.map(toClaim), page: page.page };
  });

  // Claim detail with evidence, notes and history.
  app.get('/v1/claims/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    await loadAccessibleClaim(db, req, id, 'claim.view');
    return claimDetail(db, id);
  });

  // Update description / amount / incident date while submitted (AC-CLM-04).
  app.patch('/v1/claims/:id', async (req) => {
    const p = requirePrincipal(req);
    const { id } = parse(idParams, req.params);
    const body = parse(updateBody, req.body);
    assertSafeClaimText([['description', body.description]]);
    const expectedVersion = ifMatchVersion(req.headers['if-match']);
    await loadAccessibleClaim(db, req, id, 'claim.update');

    return db.tx(async (tx) => {
      const claim = (await findClaim(tx, id, true))!;
      if (expectedVersion !== undefined && expectedVersion !== claim.version) {
        throw new AppError('CONFLICT', `Claim version is ${claim.version}, not ${expectedVersion}`);
      }
      assertEditable(claim.status);

      const errors = [];
      if (body.claimedAmountMinor !== undefined)
        errors.push(...claimedAmountErrors(body.claimedAmountMinor, Number(claim.coverage_limit_minor)));
      if (body.incidentDate !== undefined) {
        const policy = await findPolicy(tx, claim.policy_id);
        errors.push(
          ...incidentDateErrors(
            body.incidentDate,
            policy ?? { effectiveDate: null, expiryDate: null },
            utcToday(),
          ),
        );
      }
      throwIfErrors(errors);

      await tx.query(
        `UPDATE claims SET description = coalesce($2, description), claimed_amount_minor = coalesce($3, claimed_amount_minor),
           incident_date = coalesce($4::date, incident_date), version = version + 1, updated_at = now()
         WHERE id = $1`,
        [id, body.description ?? null, body.claimedAmountMinor ?? null, body.incidentDate ?? null],
      );
      await recordAudit(tx, {
        actor: p,
        action: 'claim.update',
        resourceType: 'claim',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { fields: Object.keys(body) },
      });
      return claimDetail(tx, id);
    });
  });

  // Status history (AC-CLM-08).
  app.get('/v1/claims/:id/history', async (req) => {
    const { id } = parse(idParams, req.params);
    await loadAccessibleClaim(db, req, id);
    return { data: await listHistory(db, id) };
  });
}
