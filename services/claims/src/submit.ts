// Creating a claim (AC-CLM-01), shared by POST /v1/claims and the guided intake's submit (AC-CLM-09):
// same validation, claim number, history, audit row and ClaimSubmitted event, in the caller's transaction.
import { randomUUID } from 'node:crypto';
import {
  AppError,
  enqueueEvent,
  makeEvent,
  recordAudit,
  type EventContext,
  type Principal,
  type Tx,
} from '@insurance/service-kit';
import { throwIfErrors, utcToday, validateSubmission } from './domain/claim-state.js';
import { addHistory, nextClaimNumber } from './claim-store.js';
import { findPolicy } from './policies.js';

export interface NewClaim {
  policyId: string;
  coverageCode: string;
  incidentDate: string;
  description: string;
  claimedAmountMinor: number;
}

export async function submitClaimTx(
  tx: Tx,
  actor: Principal,
  correlationId: string,
  ctx: EventContext,
  body: NewClaim,
  opts: { intakeId?: string } = {},
): Promise<{ id: string; claimNumber: string; clientId: string }> {
  const policy = await findPolicy(tx, body.policyId);
  if (!policy) throw new AppError('NOT_FOUND', 'Policy not found');
  const { errors, coverage } = validateSubmission({ ...body, policy, today: utcToday() });
  throwIfErrors(errors);

  const id = randomUUID();
  const claimNumber = await nextClaimNumber(tx);
  await tx.query(
    `INSERT INTO claims (id, claim_number, client_id, policy_id, policy_number, coverage_code, coverage_limit_minor,
       incident_date, description, claimed_amount_minor, currency, status, created_by, intake_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'submitted',$12,$13)`,
    [
      id,
      claimNumber,
      policy.clientId,
      body.policyId,
      policy.policyNumber,
      body.coverageCode,
      coverage!.limitMinor,
      body.incidentDate,
      body.description,
      body.claimedAmountMinor,
      policy.currency,
      actor.userId,
      opts.intakeId ?? null,
    ],
  );
  await addHistory(tx, {
    claimId: id,
    from: null,
    to: 'submitted',
    actorId: actor.userId,
    actorRole: actor.role,
    correlationId,
  });
  await recordAudit(tx, {
    actor,
    action: 'claim.submit',
    resourceType: 'claim',
    resourceId: id,
    outcome: 'success',
    correlationId,
    details: {
      claimNumber,
      policyId: body.policyId,
      to: 'submitted',
      ...(opts.intakeId ? { intakeId: opts.intakeId } : {}),
    },
  });
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'ClaimSubmitted',
        aggregateType: 'claim',
        aggregateId: id,
        aggregateVersion: 1,
        payload: {
          claimId: id,
          claimNumber,
          clientId: policy.clientId,
          policyId: body.policyId,
          policyNumber: policy.policyNumber,
          coverageCode: body.coverageCode,
          incidentDate: body.incidentDate,
          claimedAmountMinor: body.claimedAmountMinor,
          currency: policy.currency,
          ...(opts.intakeId ? { intakeId: opts.intakeId } : {}),
        },
      },
      ctx,
    ),
  );
  return { id, claimNumber, clientId: policy.clientId };
}
