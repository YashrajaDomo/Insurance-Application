// Event consumers: identity/policy/customer/document projections, AI document facts, and the claim payout step
// (PaymentSucceeded{kind=claim_payout} moves an approved claim to paid).
// Every handler runs once per event (consumeOnce); stale or impossible events are logged no-ops.
import {
  consumeOnce,
  enqueueEvent,
  makeEvent,
  projectIdentityChanged,
  recordAudit,
  type Db,
  type EventBus,
  type EventEnvelope,
  type IdentityChangedPayload,
  type Logger,
  type Tx,
} from '@insurance/service-kit';
import { addHistory, findClaim, statusChangedPayload } from './claim-store.js';

const CONSUMER = 'claims';

interface PolicyActivatedPayload {
  policyId: string;
  policyNumber: string;
  clientId: string;
  currency: string;
  effectiveDate: string;
  expiryDate: string;
  coverages: { code: string; name: string; limitMinor: number; deductibleMinor?: number }[];
  productName?: string;
  productLine?: string;
}

interface CustomerUpdatedPayload {
  clientId: string;
  fullName: string;
  profileComplete: boolean;
  dateOfBirthFingerprint?: string | null;
}

interface ClaimDocumentAnalyzedPayload {
  documentId: string;
  ownerClientId: string;
  status: string;
  documentType: string;
  facts: Record<string, unknown>;
  issues: string[];
  confidence?: number;
  model?: string;
  embeddedInstructions?: boolean;
}

interface PolicyEndedPayload {
  policyId: string;
  policyNumber: string;
  clientId: string;
}

interface DocumentUploadedPayload {
  documentId: string;
  ownerClientId: string;
  kind: string;
  relatedId?: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
}

interface PaymentSucceededPayload {
  paymentId: string;
  kind: 'premium' | 'claim_payout';
  amountMinor: number;
  claimId?: string;
}

async function onIdentityChanged(tx: Tx, event: EventEnvelope) {
  await projectIdentityChanged(tx, event);
  // Own small user directory (role + status) used to check that an assessor is an admin.
  const p = event.payload as unknown as IdentityChangedPayload;
  await tx.query(
    `INSERT INTO user_projection (user_id, role, status, source_version) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role, status = EXCLUDED.status,
       source_version = EXCLUDED.source_version, updated_at = now()
     WHERE user_projection.source_version < EXCLUDED.source_version`,
    [p.userId, p.role, p.status, event.aggregateVersion],
  );
}

async function onPolicyActivated(tx: Tx, event: EventEnvelope) {
  const p = event.payload as unknown as PolicyActivatedPayload;
  const coverages = p.coverages.map((c) => ({
    code: c.code,
    name: c.name,
    limitMinor: c.limitMinor,
    ...(c.deductibleMinor === undefined ? {} : { deductibleMinor: c.deductibleMinor }),
  }));
  await tx.query(
    `INSERT INTO policy_projection (policy_id, policy_number, client_id, status, effective_date, expiry_date, currency, coverages,
       source_version, product_name, product_line)
     VALUES ($1, $2, $3, 'active', $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (policy_id) DO UPDATE SET policy_number = EXCLUDED.policy_number, client_id = EXCLUDED.client_id, status = 'active',
       effective_date = EXCLUDED.effective_date, expiry_date = EXCLUDED.expiry_date, currency = EXCLUDED.currency,
       coverages = EXCLUDED.coverages, source_version = EXCLUDED.source_version, product_name = EXCLUDED.product_name,
       product_line = EXCLUDED.product_line, updated_at = now()
     WHERE policy_projection.source_version < EXCLUDED.source_version`,
    [
      p.policyId,
      p.policyNumber,
      p.clientId,
      p.effectiveDate,
      p.expiryDate,
      p.currency,
      JSON.stringify(coverages),
      event.aggregateVersion,
      p.productName ?? null,
      p.productLine ?? null,
    ],
  );
}

/**
 * Client name for the document name check (AC-CLM-12) and the registered date of birth for KYC (AC-SAF-05),
 * as a keyed fingerprint only. An event without the fingerprint keeps the stored one; null clears it.
 */
async function onCustomerUpdated(tx: Tx, event: EventEnvelope) {
  const p = event.payload as unknown as CustomerUpdatedPayload;
  const hasDob = Object.prototype.hasOwnProperty.call(p, 'dateOfBirthFingerprint');
  const dobFp = hasDob ? (p.dateOfBirthFingerprint ?? null) : null;
  await tx.query(
    `INSERT INTO customer_projection (client_id, full_name, profile_complete, source_version, date_of_birth_fp)
     VALUES ($1, $2, $3, $4, $6)
     ON CONFLICT (client_id) DO UPDATE SET full_name = EXCLUDED.full_name, profile_complete = EXCLUDED.profile_complete,
       source_version = EXCLUDED.source_version,
       date_of_birth_fp = CASE WHEN $5::boolean THEN EXCLUDED.date_of_birth_fp ELSE customer_projection.date_of_birth_fp END,
       updated_at = now()
     WHERE customer_projection.source_version < EXCLUDED.source_version`,
    [p.clientId, p.fullName, p.profileComplete, event.aggregateVersion, hasDob, dobFp],
  );
}

/** AI-read facts of a claim document (AC-CLM-11); the latest analysis wins. */
async function onClaimDocumentAnalyzed(tx: Tx, event: EventEnvelope) {
  const p = event.payload as unknown as ClaimDocumentAnalyzedPayload;
  await tx.query(
    `INSERT INTO document_analysis (document_id, owner_client_id, status, document_type, facts, issues, confidence, model, analyzed_at, embedded_instructions)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10)
     ON CONFLICT (document_id) DO UPDATE SET status = EXCLUDED.status, document_type = EXCLUDED.document_type,
       facts = EXCLUDED.facts, issues = EXCLUDED.issues, confidence = EXCLUDED.confidence, model = EXCLUDED.model,
       analyzed_at = EXCLUDED.analyzed_at, embedded_instructions = EXCLUDED.embedded_instructions
     WHERE document_analysis.analyzed_at <= EXCLUDED.analyzed_at`,
    [
      p.documentId,
      p.ownerClientId,
      p.status,
      p.documentType,
      JSON.stringify(p.facts ?? {}),
      JSON.stringify(p.issues ?? []),
      p.confidence ?? null,
      p.model ?? null,
      event.occurredAt,
      p.embeddedInstructions === true,
    ],
  );
}

/** PolicyCancelled / PolicyExpired. Inserts a stub if the activation has not arrived yet, so it is ignored later. */
async function onPolicyEnded(tx: Tx, event: EventEnvelope, status: 'cancelled' | 'expired') {
  const p = event.payload as unknown as PolicyEndedPayload;
  await tx.query(
    `INSERT INTO policy_projection (policy_id, policy_number, client_id, status, source_version)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (policy_id) DO UPDATE SET status = EXCLUDED.status, source_version = EXCLUDED.source_version, updated_at = now()
     WHERE policy_projection.source_version < EXCLUDED.source_version`,
    [p.policyId, p.policyNumber, p.clientId, status, event.aggregateVersion],
  );
}

async function onDocumentUploaded(tx: Tx, event: EventEnvelope) {
  const p = event.payload as unknown as DocumentUploadedPayload;
  await tx.query(
    `INSERT INTO document_projection (document_id, owner_client_id, kind, related_id, file_name, content_type, size_bytes, sha256, source_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (document_id) DO UPDATE SET owner_client_id = EXCLUDED.owner_client_id, kind = EXCLUDED.kind,
       related_id = EXCLUDED.related_id, file_name = EXCLUDED.file_name, content_type = EXCLUDED.content_type,
       size_bytes = EXCLUDED.size_bytes, sha256 = EXCLUDED.sha256, source_version = EXCLUDED.source_version, updated_at = now()
     WHERE document_projection.source_version < EXCLUDED.source_version`,
    [
      p.documentId,
      p.ownerClientId,
      p.kind,
      p.relatedId ?? null,
      p.fileName,
      p.contentType,
      p.sizeBytes,
      p.sha256,
      event.aggregateVersion,
    ],
  );
}

/** Claim payout saga step: approved -> paid, emits ClaimStatusChanged + ClaimPaid (AC-CLM-06). */
async function onPaymentSucceeded(tx: Tx, event: EventEnvelope, logger: Logger) {
  const p = event.payload as unknown as PaymentSucceededPayload;
  if (p.kind !== 'claim_payout' || !p.claimId) return;
  const claim = await findClaim(tx, p.claimId, true);
  if (!claim || claim.status !== 'approved') {
    logger.warn(
      { eventId: event.eventId, claimId: p.claimId, status: claim?.status ?? 'missing' },
      'claim payout ignored: claim not approved',
    );
    return;
  }
  const rows = await tx.query<{ version: number }>(
    `UPDATE claims SET status = 'paid', payment_id = $2, version = version + 1, updated_at = now() WHERE id = $1 RETURNING version`,
    [claim.id, p.paymentId],
  );
  const version = rows[0]!.version;
  const system = { userId: 'system', role: 'system' } as const;
  await addHistory(tx, {
    claimId: claim.id,
    from: 'approved',
    to: 'paid',
    actorId: 'system',
    actorRole: 'system',
    correlationId: event.correlationId,
  });
  await recordAudit(tx, {
    actor: system,
    action: 'claim.paid',
    resourceType: 'claim',
    resourceId: claim.id,
    outcome: 'success',
    correlationId: event.correlationId,
    details: { from: 'approved', to: 'paid', paymentId: p.paymentId },
  });
  const ctx = {
    producer: 'claims',
    actor: system,
    correlationId: event.correlationId,
    causationId: event.eventId,
  };
  const approved = Number(claim.approved_amount_minor);
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'ClaimStatusChanged',
        aggregateType: 'claim',
        aggregateId: claim.id,
        aggregateVersion: version,
        payload: statusChangedPayload(claim, 'approved', 'paid', { approvedAmountMinor: approved }),
      },
      ctx,
    ),
  );
  await enqueueEvent(
    tx,
    makeEvent(
      {
        eventType: 'ClaimPaid',
        aggregateType: 'claim',
        aggregateId: claim.id,
        aggregateVersion: version,
        payload: {
          claimId: claim.id,
          claimNumber: claim.claim_number,
          clientId: claim.client_id,
          policyId: claim.policy_id,
          amountMinor: p.amountMinor,
          currency: claim.currency,
          paymentId: p.paymentId,
        },
      },
      ctx,
    ),
  );
}

export async function subscribeConsumers(db: Db, bus: EventBus, logger: Logger): Promise<void> {
  await bus.subscribe({
    queue: 'claims.events',
    eventTypes: [
      'IdentityChanged',
      'PolicyActivated',
      'PolicyCancelled',
      'PolicyExpired',
      'DocumentUploaded',
      'PaymentSucceeded',
      'CustomerUpdated',
      'ClaimDocumentAnalyzed',
    ],
    handler: async (event) => {
      await consumeOnce(db, CONSUMER, event, async (tx) => {
        switch (event.eventType) {
          case 'IdentityChanged':
            return onIdentityChanged(tx, event);
          case 'PolicyActivated':
            return onPolicyActivated(tx, event);
          case 'PolicyCancelled':
            return onPolicyEnded(tx, event, 'cancelled');
          case 'PolicyExpired':
            return onPolicyEnded(tx, event, 'expired');
          case 'DocumentUploaded':
            return onDocumentUploaded(tx, event);
          case 'PaymentSucceeded':
            return onPaymentSucceeded(tx, event, logger);
          case 'CustomerUpdated':
            return onCustomerUpdated(tx, event);
          case 'ClaimDocumentAnalyzed':
            return onClaimDocumentAnalyzed(tx, event);
        }
      });
    },
  });
}
