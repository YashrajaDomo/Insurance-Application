// Event consumers. ai-agents never reads another service's database: it keeps its own read models from the
// events the other services already publish (state transfer), and queues agent work:
//   PolicySubmitted  -> Policy Approval review;  PolicyApproved / PolicyCancelled -> records the admin decision
//   ClaimSubmitted   -> Fraud Check;  new or newly read evidence -> the check is refreshed;
//   ClaimStatusChanged -> records the admin decision.
// Idempotent via consumeOnce; ordering-safe via source_version (status only moves forward).
import {
  consumeOnce,
  projectIdentityChanged,
  type EventEnvelope,
  type Runtime,
  type Tx,
} from '@insurance/service-kit';
import { CONSUMER, QUEUE } from './config.js';

export const EVENT_TYPES = [
  'IdentityChanged',
  'CustomerUpdated',
  'ProductUpdated',
  'PolicySubmitted',
  'PolicyApproved',
  'PolicyActivated',
  'PolicyCancelled',
  'PolicyExpired',
  'ClaimSubmitted',
  'ClaimStatusChanged',
  'ClaimPaid',
  'InvoiceIssued',
  'PaymentSucceeded',
  'PaymentFailed',
  'DocumentUploaded',
  'ClaimDocumentAnalyzed',
] as const;

type P = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const json = (v: unknown) => JSON.stringify(v ?? []);

export interface ProjectionOptions {
  /** Delay before a new fraud check runs, so evidence can be read first. */
  fraudStartDelayMs: number;
}

async function upsertPolicy(
  tx: Tx,
  e: EventEnvelope,
  status: string,
  f: {
    policyNumber?: string | null;
    clientId?: string | null;
    productId?: string | null;
    productName?: string | null;
    productLine?: string | null;
    premiumMinor?: number | null;
    currency?: string | null;
    underwritingFlags?: unknown;
    coverages?: unknown;
    effectiveDate?: string | null;
    expiryDate?: string | null;
    cancellationReason?: string | null;
    submittedAt?: string | null;
  },
): Promise<void> {
  const p = e.payload as P;
  await tx.query(
    `INSERT INTO policies (policy_id, policy_number, client_id, product_id, product_name, product_line, status,
       premium_minor, currency, underwriting_flags, coverages, effective_date, expiry_date, cancellation_reason,
       submitted_at, source_version)
     VALUES ($1,$2,$3,$4,COALESCE($5,''),$6,$7,$8,$9,COALESCE($10::jsonb,'[]'::jsonb),COALESCE($11::jsonb,'[]'::jsonb),
       $12,$13,$14,$15,$16)
     ON CONFLICT (policy_id) DO UPDATE SET
       product_id = COALESCE(EXCLUDED.product_id, policies.product_id),
       product_name = CASE WHEN $5::text IS NULL THEN policies.product_name ELSE EXCLUDED.product_name END,
       product_line = COALESCE(EXCLUDED.product_line, policies.product_line),
       premium_minor = COALESCE(EXCLUDED.premium_minor, policies.premium_minor),
       currency = COALESCE(EXCLUDED.currency, policies.currency),
       underwriting_flags = CASE WHEN $10::jsonb IS NULL THEN policies.underwriting_flags ELSE EXCLUDED.underwriting_flags END,
       coverages = CASE WHEN $11::jsonb IS NULL THEN policies.coverages ELSE EXCLUDED.coverages END,
       effective_date = COALESCE(EXCLUDED.effective_date, policies.effective_date),
       expiry_date = COALESCE(EXCLUDED.expiry_date, policies.expiry_date),
       cancellation_reason = COALESCE(EXCLUDED.cancellation_reason, policies.cancellation_reason),
       submitted_at = COALESCE(policies.submitted_at, EXCLUDED.submitted_at),
       status = CASE WHEN EXCLUDED.source_version > policies.source_version THEN EXCLUDED.status ELSE policies.status END,
       source_version = GREATEST(policies.source_version, EXCLUDED.source_version),
       updated_at = now()`,
    [
      str(p['policyId']),
      f.policyNumber ?? str(p['policyNumber']) ?? '',
      f.clientId ?? str(p['clientId']) ?? '',
      f.productId ?? null,
      f.productName ?? null,
      f.productLine ?? null,
      status,
      f.premiumMinor ?? null,
      f.currency ?? null,
      f.underwritingFlags === undefined ? null : json(f.underwritingFlags),
      f.coverages === undefined ? null : json(f.coverages),
      f.effectiveDate ?? null,
      f.expiryDate ?? null,
      f.cancellationReason ?? null,
      f.submittedAt ?? null,
      e.aggregateVersion,
    ],
  );
}

/** Puts the claim's fraud check back in the queue when new or newly read evidence arrives for an open claim. */
async function refreshFraudCheckFor(tx: Tx, relatedId: string | null): Promise<void> {
  if (!relatedId) return;
  await tx.query(
    `UPDATE fraud_checks f SET status = 'pending', next_run_at = now(), attempts = 0
     FROM claims c
     WHERE f.claim_id = c.claim_id AND (c.claim_id = $1 OR c.intake_id = $1)
       AND c.status IN ('submitted', 'under_review') AND f.status IN ('completed', 'unavailable')`,
    [relatedId],
  );
}

export async function applyEvent(tx: Tx, e: EventEnvelope, opts: ProjectionOptions): Promise<void> {
  const p = e.payload as P;
  switch (e.eventType) {
    case 'IdentityChanged': {
      await projectIdentityChanged(tx, e);
      if (p['role'] === 'client') {
        await tx.query(
          `INSERT INTO clients (client_id, full_name, email) VALUES ($1, $2, $3)
           ON CONFLICT (client_id) DO UPDATE SET
             full_name = CASE WHEN clients.full_name = '' THEN EXCLUDED.full_name ELSE clients.full_name END,
             email = EXCLUDED.email, updated_at = now()`,
          [str(p['userId']), str(p['displayName']) ?? '', str(p['email']) ?? ''],
        );
      }
      return;
    }
    case 'CustomerUpdated':
      await tx.query(
        `INSERT INTO clients (client_id, full_name, email, profile_complete, source_version) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (client_id) DO UPDATE SET full_name = EXCLUDED.full_name, email = EXCLUDED.email,
           profile_complete = EXCLUDED.profile_complete, source_version = EXCLUDED.source_version, updated_at = now()
         WHERE clients.source_version < EXCLUDED.source_version`,
        [
          str(p['clientId']),
          str(p['fullName']) ?? '',
          str(p['email']) ?? '',
          p['profileComplete'] === true,
          e.aggregateVersion,
        ],
      );
      return;
    case 'ProductUpdated':
      await tx.query(
        `INSERT INTO products (product_id, code, name, description, line, status, currency, base_premium_minor,
           term_months, coverages, source_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
         ON CONFLICT (product_id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name,
           description = EXCLUDED.description, line = EXCLUDED.line, status = EXCLUDED.status,
           currency = EXCLUDED.currency, base_premium_minor = EXCLUDED.base_premium_minor,
           term_months = EXCLUDED.term_months, coverages = EXCLUDED.coverages,
           source_version = EXCLUDED.source_version, updated_at = now()
         WHERE products.source_version < EXCLUDED.source_version`,
        [
          str(p['productId']),
          str(p['code']) ?? '',
          str(p['name']) ?? '',
          str(p['description']) ?? '',
          str(p['line']) ?? 'auto',
          str(p['status']) ?? 'draft',
          str(p['currency']) ?? 'USD',
          num(p['basePremiumMinor']) ?? 0,
          num(p['termMonths']) ?? 12,
          json(p['coverages']),
          e.aggregateVersion,
        ],
      );
      return;
    case 'PolicySubmitted': {
      await upsertPolicy(tx, e, 'under_review', {
        productId: str(p['productId']),
        productName: str(p['productName']),
        premiumMinor: num(p['premiumMinor']),
        currency: str(p['currency']),
        underwritingFlags: p['underwritingFlags'] ?? [],
        submittedAt: e.occurredAt,
      });
      // A resubmitted policy gets a fresh review.
      await tx.query(
        `INSERT INTO policy_reviews (policy_id, client_id, status) VALUES ($1, $2, 'pending')
         ON CONFLICT (policy_id) DO UPDATE SET status = 'pending', attempts = 0, next_run_at = now(),
           requested_at = now(), admin_decision = NULL, followed_ai = NULL`,
        [str(p['policyId']), str(p['clientId'])],
      );
      return;
    }
    case 'PolicyApproved':
      await upsertPolicy(tx, e, 'approved', {
        productId: str(p['productId']),
        productName: str(p['productName']),
        premiumMinor: num(p['premiumMinor']),
        currency: str(p['currency']),
      });
      await recordPolicyDecision(tx, str(p['policyId']), 'approved');
      return;
    case 'PolicyActivated':
      await upsertPolicy(tx, e, 'active', {
        productId: str(p['productId']),
        productName: str(p['productName']),
        productLine: str(p['productLine']),
        premiumMinor: num(p['premiumMinor']),
        currency: str(p['currency']),
        coverages: p['coverages'] ?? [],
        effectiveDate: str(p['effectiveDate']),
        expiryDate: str(p['expiryDate']),
      });
      return;
    case 'PolicyCancelled':
      await upsertPolicy(tx, e, 'cancelled', { cancellationReason: str(p['cancellationReason']) });
      if (p['previousStatus'] === 'under_review')
        await recordPolicyDecision(tx, str(p['policyId']), 'rejected');
      return;
    case 'PolicyExpired':
      await upsertPolicy(tx, e, 'expired', { expiryDate: str(p['expiryDate']) });
      return;
    case 'ClaimSubmitted':
      await tx.query(
        `INSERT INTO claims (claim_id, claim_number, client_id, policy_id, policy_number, intake_id, coverage_code,
           incident_date, claimed_amount_minor, currency, status, submitted_at, source_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'submitted',$11,$12)
         ON CONFLICT (claim_id) DO UPDATE SET intake_id = COALESCE(claims.intake_id, EXCLUDED.intake_id),
           submitted_at = EXCLUDED.submitted_at`,
        [
          str(p['claimId']),
          str(p['claimNumber']),
          str(p['clientId']),
          str(p['policyId']),
          str(p['policyNumber']),
          str(p['intakeId']),
          str(p['coverageCode']),
          str(p['incidentDate']),
          num(p['claimedAmountMinor']) ?? 0,
          str(p['currency']),
          e.occurredAt,
          e.aggregateVersion,
        ],
      );
      await tx.query(
        `INSERT INTO fraud_checks (claim_id, client_id, status, next_run_at)
         VALUES ($1, $2, 'pending', now() + ($3::int * interval '1 millisecond'))
         ON CONFLICT (claim_id) DO NOTHING`,
        [str(p['claimId']), str(p['clientId']), opts.fraudStartDelayMs],
      );
      return;
    case 'ClaimStatusChanged':
    case 'ClaimPaid': {
      const to = e.eventType === 'ClaimPaid' ? 'paid' : str(p['to']);
      await tx.query(
        `UPDATE claims SET status = $2, approved_amount_minor = COALESCE($3, approved_amount_minor),
           reason = COALESCE($4, reason), source_version = $5, updated_at = now()
         WHERE claim_id = $1 AND source_version < $5`,
        [
          str(p['claimId']),
          to,
          num(p['approvedAmountMinor']) ?? num(p['amountMinor']),
          str(p['reason']),
          e.aggregateVersion,
        ],
      );
      if (to === 'approved' || to === 'rejected')
        await tx.query(`UPDATE fraud_checks SET admin_decision = $2 WHERE claim_id = $1`, [
          str(p['claimId']),
          to,
        ]);
      return;
    }
    case 'InvoiceIssued':
      await tx.query(
        `INSERT INTO invoices (invoice_id, invoice_number, client_id, policy_id, amount_minor, currency, due_date, issued_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (invoice_id) DO NOTHING`,
        [
          str(p['invoiceId']),
          str(p['invoiceNumber']),
          str(p['clientId']),
          str(p['policyId']),
          num(p['amountMinor']) ?? 0,
          str(p['currency']),
          str(p['dueDate']),
          e.occurredAt,
        ],
      );
      return;
    case 'PaymentSucceeded':
    case 'PaymentFailed': {
      const ok = e.eventType === 'PaymentSucceeded';
      await tx.query(
        `INSERT INTO payments (payment_id, kind, client_id, amount_minor, currency, invoice_id, policy_id, claim_id,
           status, failure_code, occurred_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (payment_id) DO UPDATE SET status = EXCLUDED.status, failure_code = EXCLUDED.failure_code`,
        [
          str(p['paymentId']),
          str(p['kind']),
          str(p['clientId']),
          num(p['amountMinor']) ?? 0,
          str(p['currency']),
          str(p['invoiceId']),
          str(p['policyId']),
          str(p['claimId']),
          ok ? 'succeeded' : 'failed',
          str(p['failureCode']),
          e.occurredAt,
        ],
      );
      if (ok && str(p['invoiceId']))
        await tx.query(`UPDATE invoices SET status = 'paid', paid_at = $2 WHERE invoice_id = $1`, [
          str(p['invoiceId']),
          e.occurredAt,
        ]);
      return;
    }
    case 'DocumentUploaded': {
      const kind = str(p['kind']);
      if (kind !== 'claim_evidence' && kind !== 'claim_document') return;
      await tx.query(
        `INSERT INTO claim_documents (document_id, owner_client_id, related_id, kind, file_name, sha256, uploaded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (document_id) DO UPDATE SET related_id = COALESCE(EXCLUDED.related_id, claim_documents.related_id),
           file_name = EXCLUDED.file_name, sha256 = EXCLUDED.sha256, kind = EXCLUDED.kind`,
        [
          str(p['documentId']),
          str(p['ownerClientId']),
          str(p['relatedId']),
          kind,
          str(p['fileName']) ?? '',
          str(p['sha256']),
          e.occurredAt,
        ],
      );
      await refreshFraudCheckFor(tx, str(p['relatedId']));
      return;
    }
    case 'ClaimDocumentAnalyzed':
      await tx.query(
        `INSERT INTO claim_documents (document_id, owner_client_id, related_id, analysis_status, document_type, facts,
           embedded_instructions)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
         ON CONFLICT (document_id) DO UPDATE SET related_id = COALESCE(claim_documents.related_id, EXCLUDED.related_id),
           analysis_status = EXCLUDED.analysis_status, document_type = EXCLUDED.document_type,
           facts = EXCLUDED.facts, embedded_instructions = EXCLUDED.embedded_instructions`,
        [
          str(p['documentId']),
          str(p['ownerClientId']),
          str(p['relatedId']),
          str(p['status']),
          str(p['documentType']),
          JSON.stringify(p['facts'] ?? {}),
          p['embeddedInstructions'] === true,
        ],
      );
      await refreshFraudCheckFor(tx, str(p['relatedId']));
      return;
  }
}

async function recordPolicyDecision(tx: Tx, policyId: string | null, decision: 'approved' | 'rejected') {
  await tx.query(
    `UPDATE policy_reviews SET admin_decision = $2,
       followed_ai = CASE WHEN recommendation IS NULL OR recommendation = 'needs_more_info' THEN NULL
                          ELSE (recommendation = 'approve') = ($2 = 'approved') END
     WHERE policy_id = $1`,
    [policyId, decision],
  );
}

export async function registerConsumers(runtime: Runtime<unknown>, opts: ProjectionOptions): Promise<void> {
  await runtime.bus.subscribe({
    queue: QUEUE,
    eventTypes: [...EVENT_TYPES],
    handler: async (event) => {
      await consumeOnce(runtime.db, CONSUMER, event, (tx) => applyEvent(tx, event, opts));
    },
  });
}
