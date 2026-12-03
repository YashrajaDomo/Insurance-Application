// Claim actions: add evidence, add a note, assign an assessor (admin) and decide (admin).
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AppError,
  conflict,
  enqueueEvent,
  makeEvent,
  parse,
  recordAudit,
  requestContext,
  requirePrincipal,
  type Db,
  type Tx,
} from '@insurance/service-kit';
import {
  approvalErrors,
  assertEditable,
  assertTransition,
  throwIfErrors,
  type ClaimStatus,
} from '../domain/claim-state.js';
import {
  addHistory,
  claimDetail,
  findClaim,
  statusChangedPayload,
  toEvidence,
  toNote,
  type ClaimRow,
} from '../claim-store.js';
import { loadAccessibleClaim, requireRoleAudited } from './access.js';
import { recordAdminDecision } from './assessments.js';

const idParams = z.object({ id: z.uuid() }).strict();
const evidenceBody = z.object({ documentId: z.uuid() }).strict();
const noteBody = z.object({ message: z.string().trim().min(1).max(2000) }).strict();
const assignBody = z.object({ assessorId: z.uuid() }).strict();
const decisionBody = z
  .object({
    decision: z.enum(['approve', 'reject']),
    approvedAmountMinor: z.number().int().min(1).optional(),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();

/**
 * Moves a claim to `to` inside the caller's transaction: state-machine check, update,
 * history row, audit record and ClaimStatusChanged event.
 */
async function changeStatus(
  tx: Tx,
  req: FastifyRequest,
  claim: ClaimRow,
  to: ClaimStatus,
  set: { assessorId?: string; approvedAmountMinor?: number; reason?: string },
  action: string,
): Promise<void> {
  const p = requirePrincipal(req);
  const from = claim.status;
  assertTransition(from, to);
  const eventExtra =
    to === 'under_review'
      ? { assessorId: set.assessorId }
      : to === 'approved'
        ? { approvedAmountMinor: set.approvedAmountMinor }
        : { reason: set.reason };
  const rows = await tx.query<{ version: number }>(
    `UPDATE claims SET status = $2, assessor_id = coalesce($3, assessor_id), approved_amount_minor = coalesce($4, approved_amount_minor),
       decision_reason = coalesce($5, decision_reason), version = version + 1, updated_at = now()
     WHERE id = $1 RETURNING version`,
    [claim.id, to, set.assessorId ?? null, set.approvedAmountMinor ?? null, set.reason ?? null],
  );
  await addHistory(tx, {
    claimId: claim.id,
    from,
    to,
    actorId: p.userId,
    actorRole: p.role,
    reason: set.reason ?? null,
    correlationId: req.correlationId,
  });
  await recordAudit(tx, {
    actor: p,
    action,
    resourceType: 'claim',
    resourceId: claim.id,
    outcome: 'success',
    correlationId: req.correlationId,
    details: { from, to, ...set },
  });
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'ClaimStatusChanged',
        aggregateType: 'claim',
        aggregateId: claim.id,
        aggregateVersion: rows[0]!.version,
        // Per transition: assessorId on assign, approvedAmountMinor on approve, reason on reject.
        payload: statusChangedPayload(claim, from, to, eventExtra),
      },
      requestContext(req, 'claims'),
    ),
  );
}

export function registerClaimActionRoutes(app: FastifyInstance, db: Db): void {
  // Attach evidence: a claim_evidence document of the claim's client, only while submitted (AC-CLM-04/05).
  app.post('/v1/claims/:id/evidence', async (req, reply) => {
    const p = requirePrincipal(req);
    const { id } = parse(idParams, req.params);
    const body = parse(evidenceBody, req.body);
    await loadAccessibleClaim(db, req, id, 'claim.evidence.add');

    const evidence = await db.tx(async (tx) => {
      const claim = (await findClaim(tx, id, true))!;
      assertEditable(claim.status);
      const doc = await tx.one<{
        owner_client_id: string;
        kind: string;
        file_name: string;
        content_type: string;
        size_bytes: number;
      }>(
        'SELECT owner_client_id, kind, file_name, content_type, size_bytes FROM document_projection WHERE document_id = $1',
        [body.documentId],
      );
      // One message for all three cases so other clients' documents are not disclosed.
      if (!doc || doc.kind !== 'claim_evidence' || doc.owner_client_id !== claim.client_id) {
        throw new AppError('VALIDATION_FAILED', 'Request validation failed', [
          { path: 'documentId', message: "must be a claim_evidence document of the claim's client" },
        ]);
      }
      const inserted = await tx.query<{
        document_id: string;
        file_name: string;
        content_type: string;
        size_bytes: number;
        added_by: string;
        added_at: Date;
      }>(
        `INSERT INTO claim_evidence (claim_id, document_id, file_name, content_type, size_bytes, added_by)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING
         RETURNING document_id, file_name, content_type, size_bytes, added_by, added_at`,
        [id, body.documentId, doc.file_name, doc.content_type, doc.size_bytes, p.userId],
      );
      if (!inserted[0]) throw conflict('Document is already attached to this claim');
      await tx.query('UPDATE claims SET version = version + 1, updated_at = now() WHERE id = $1', [id]);
      await recordAudit(tx, {
        actor: p,
        action: 'claim.evidence.add',
        resourceType: 'claim',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { documentId: body.documentId },
      });
      return toEvidence(inserted[0]);
    });
    return reply.status(201).send(evidence);
  });

  // Status note visible to the client: assigned agent or admin (AC-CLM-07). Notes emit no event.
  app.post('/v1/claims/:id/notes', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const p = await requireRoleAudited(db, req, 'claim.note.add', id, 'agent', 'admin');
    const body = parse(noteBody, req.body);
    await loadAccessibleClaim(db, req, id, 'claim.note.add');

    const note = await db.tx(async (tx) => {
      const rows = await tx.query<{
        id: string;
        claim_id: string;
        author_id: string;
        author_role: string;
        message: string;
        created_at: Date;
      }>(
        `INSERT INTO claim_notes (id, claim_id, author_id, author_role, message) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, claim_id, author_id, author_role, message, created_at`,
        [randomUUID(), id, p.userId, p.role, body.message],
      );
      await recordAudit(tx, {
        actor: p,
        action: 'claim.note.add',
        resourceType: 'claim',
        resourceId: id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { noteId: rows[0]!.id },
      });
      return toNote(rows[0]!);
    });
    return reply.status(201).send(note);
  });

  // Assign an assessor (an active admin user): submitted -> under_review (AC-CLM-03).
  app.post('/v1/claims/:id/assign', async (req) => {
    const { id } = parse(idParams, req.params);
    await requireRoleAudited(db, req, 'claim.assign', id, 'admin');
    const body = parse(assignBody, req.body);
    await loadAccessibleClaim(db, req, id);

    return db.tx(async (tx) => {
      const claim = (await findClaim(tx, id, true))!;
      assertTransition(claim.status, 'under_review');
      const assessor = await tx.one<{ role: string; status: string }>(
        'SELECT role, status FROM user_projection WHERE user_id = $1',
        [body.assessorId],
      );
      if (!assessor || assessor.role !== 'admin' || assessor.status !== 'active') {
        throwIfErrors([{ path: 'assessorId', message: 'must be an active admin user' }]);
      }
      await changeStatus(tx, req, claim, 'under_review', { assessorId: body.assessorId }, 'claim.assign');
      return claimDetail(tx, id);
    });
  });

  // Approve or reject a claim under review (AC-CLM-03).
  // The admin's decision is final; it is recorded beside the AI recommendation, if any (AC-CLM-15).
  app.post('/v1/claims/:id/decision', async (req) => {
    const { id } = parse(idParams, req.params);
    const p = await requireRoleAudited(db, req, 'claim.decide', id, 'admin');
    const body = parse(decisionBody, req.body);
    if (body.decision === 'approve' && body.approvedAmountMinor === undefined) {
      throwIfErrors([{ path: 'approvedAmountMinor', message: 'is required to approve' }]);
    }
    if (body.decision === 'reject' && body.approvedAmountMinor !== undefined) {
      throwIfErrors([{ path: 'approvedAmountMinor', message: 'is not allowed when rejecting' }]);
    }
    await loadAccessibleClaim(db, req, id);

    return db.tx(async (tx) => {
      const claim = (await findClaim(tx, id, true))!;
      if (body.decision === 'approve') {
        assertTransition(claim.status, 'approved');
        const amount = body.approvedAmountMinor!;
        throwIfErrors(
          approvalErrors(amount, Number(claim.claimed_amount_minor), Number(claim.coverage_limit_minor)),
        );
        await changeStatus(
          tx,
          req,
          claim,
          'approved',
          { approvedAmountMinor: amount, reason: body.reason },
          'claim.approve',
        );
      } else {
        assertTransition(claim.status, 'rejected');
        await changeStatus(tx, req, claim, 'rejected', { reason: body.reason }, 'claim.reject');
      }
      await recordAdminDecision(tx, id, body.decision, p.userId);
      return claimDetail(tx, id);
    });
  });
}
