// Reads for the guided claim intake (AC-CLM-09/10/16) and the assessment input shared with the assessor.
// The intake DTO is client-facing: it carries the document checklist and the reader's neutral findings
// (type, date, total, issues), never a recommendation or the admin-only checks (AC-CLM-13).
import type { FastifyRequest } from 'fastify';
import {
  AccessPolicy,
  notFound,
  recordAudit,
  requirePrincipal,
  type Db,
  type FieldCipher,
  type Queryable,
} from '@insurance/service-kit';
import {
  checklistFor,
  type AssessedDoc,
  type AssessmentInput,
  type PriorClaim,
} from './domain/assessment-rules.js';
import { identityProgress, intakeSteps, nextStep, type IntakeState } from './domain/intake.js';
import { KYC_NOTE, verifyKyc } from './domain/kyc.js';
import { utcToday } from './domain/claim-state.js';
import type { DocType } from './domain/required-documents.js';
import { findPolicy, type PolicyView } from './policies.js';

export interface IntakeRow {
  id: string;
  client_id: string;
  created_by: string;
  status: 'open' | 'submitted' | 'abandoned';
  policy_id: string | null;
  coverage_code: string | null;
  incident_date: string | null;
  description: string | null;
  claimed_amount_minor: number | string | null;
  personal_info_confirmed_at: Date | string | null;
  policy_reviewed_at: Date | string | null;
  prior_claims_answer: 'none' | 'related' | 'unrelated' | null;
  prior_claims_note: string | null;
  follow_ups: { question: string; answer: string | null }[] | string;
  claim_id: string | null;
  submitted_at: Date | string | null;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

const INTAKE_COLUMNS = `id, client_id, created_by, status, policy_id, coverage_code, incident_date::text AS incident_date,
  description, claimed_amount_minor, personal_info_confirmed_at, policy_reviewed_at, prior_claims_answer, prior_claims_note,
  follow_ups, claim_id, submitted_at, version, created_at, updated_at`;

/** First row of a query (Queryable has no one()). */
export async function first<T>(db: Queryable, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await db.query<T>(sql, params))[0];
}

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());
export const followUpsOf = (r: IntakeRow) =>
  (typeof r.follow_ups === 'string' ? JSON.parse(r.follow_ups) : r.follow_ups) as {
    question: string;
    answer: string | null;
  }[];

export async function findIntake(
  db: Queryable,
  id: string,
  forUpdate = false,
): Promise<IntakeRow | undefined> {
  const rows = await db.query<IntakeRow>(
    `SELECT ${INTAKE_COLUMNS} FROM claim_intakes WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0];
}

/** 404 for missing intakes and for intakes of clients the caller may not access (audited for mutations). */
export async function loadAccessibleIntake(
  db: Db,
  req: FastifyRequest,
  id: string,
  action?: string,
): Promise<IntakeRow> {
  const p = requirePrincipal(req);
  const intake = await findIntake(db, id);
  if (!intake) throw notFound('Claim intake');
  if (!(await new AccessPolicy(db).canAccessClient(p, intake.client_id))) {
    if (action) {
      await recordAudit(db, {
        actor: p,
        action,
        resourceType: 'claim_intake',
        resourceId: id,
        outcome: 'denied',
        correlationId: req.correlationId,
        details: { reason: 'ownership' },
      });
    }
    throw notFound('Claim intake');
  }
  return intake;
}

interface DocRow {
  document_id: string;
  file_name: string | null;
  content_type: string | null;
  status: AssessedDoc['status'];
  document_type: string | null;
  facts: Record<string, unknown> | string | null;
  issues: string[] | string | null;
  embedded_instructions?: boolean | null;
  purpose?: 'identity' | 'evidence' | null;
}

const parseJson = <T>(v: T | string | null, fallback: T): T =>
  v === null ? fallback : typeof v === 'string' ? (JSON.parse(v) as T) : v;

function toAssessedDoc(r: DocRow): AssessedDoc & { contentType: string | null } {
  return {
    documentId: r.document_id,
    fileName: r.file_name ?? 'document',
    contentType: r.content_type,
    status: r.status,
    documentType: (r.document_type ?? 'unknown') as DocType,
    facts: parseJson(r.facts, {}) as AssessedDoc['facts'],
    issues: parseJson(r.issues, [] as string[]),
    ...(r.embedded_instructions ? { embeddedInstructions: true } : {}),
  };
}

/**
 * Documents attached to an intake, with the AI reader's result (null status = still being read) and why they were
 * uploaded (the identity check or supporting evidence).
 */
export async function intakeDocuments(db: Queryable, intakeId: string) {
  const rows = await db.query<DocRow>(
    `SELECT i.document_id, i.purpose, p.file_name, p.content_type, a.status, a.document_type, a.facts, a.issues, a.embedded_instructions
     FROM claim_intake_documents i
     LEFT JOIN document_projection p ON p.document_id = i.document_id
     LEFT JOIN document_analysis a ON a.document_id = i.document_id
     WHERE i.intake_id = $1 ORDER BY i.added_at, i.document_id`,
    [intakeId],
  );
  return rows.map((r) => ({ ...toAssessedDoc(r), purpose: r.purpose ?? ('evidence' as const) }));
}

/** Evidence of a submitted claim, with the AI reader's result. */
export async function claimDocuments(db: Queryable, claimId: string) {
  const rows = await db.query<DocRow>(
    `SELECT e.document_id, e.file_name, e.content_type, a.status, a.document_type, a.facts, a.issues, a.embedded_instructions
     FROM claim_evidence e LEFT JOIN document_analysis a ON a.document_id = e.document_id
     WHERE e.claim_id = $1 ORDER BY e.added_at, e.document_id`,
    [claimId],
  );
  return rows.map(toAssessedDoc);
}

export async function priorClaimsOf(
  db: Queryable,
  clientId: string,
  excludeClaimId?: string,
): Promise<PriorClaim[]> {
  const rows = await db.query<{
    claim_number: string;
    policy_id: string;
    coverage_code: string;
    incident_date: string;
    status: string;
    claimed_amount_minor: string | number;
    created_at: Date | string;
  }>(
    `SELECT claim_number, policy_id, coverage_code, incident_date::text AS incident_date, status, claimed_amount_minor, created_at
     FROM claims WHERE client_id = $1 AND ($2::uuid IS NULL OR id <> $2::uuid) ORDER BY created_at DESC LIMIT 50`,
    [clientId, excludeClaimId ?? null],
  );
  return rows.map((r) => ({
    claimNumber: r.claim_number,
    policyId: r.policy_id,
    coverageCode: r.coverage_code,
    incidentDate: r.incident_date,
    status: r.status,
    claimedAmountMinor: Number(r.claimed_amount_minor),
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * The client's name and profile state; with a cipher also a matcher for the registered date of birth (KYC only).
 * Only a keyed fingerprint of the date is stored here, so the matcher can compare but never reveal it.
 */
export async function customerOf(db: Queryable, clientId: string, cipher?: FieldCipher) {
  const c = await first<{ full_name: string; profile_complete: boolean; date_of_birth_fp: string | null }>(
    db,
    'SELECT full_name, profile_complete, date_of_birth_fp FROM customer_projection WHERE client_id = $1',
    [clientId],
  );
  if (!c) return {};
  const fp = c.date_of_birth_fp;
  const dateOfBirthOnFile =
    cipher && fp ? { matches: (dob: string) => cipher.fingerprintMatches(fp, dob) } : null;
  return { fullName: c.full_name, profileComplete: c.profile_complete, dateOfBirthOnFile };
}

/** Assessment input for an intake draft (readiness check); undefined until policy and incident are known. */
export async function intakeAssessmentInput(
  db: Queryable,
  r: IntakeRow,
  policy: PolicyView | undefined,
  today: string,
  cipher?: FieldCipher,
): Promise<AssessmentInput | undefined> {
  if (!policy || !r.coverage_code) return undefined;
  const coverage = policy.coverages.find((c) => c.code === r.coverage_code);
  if (!coverage) return undefined;
  return {
    claim: {
      policyId: r.policy_id!,
      coverageCode: r.coverage_code,
      coverageName: coverage.name,
      incidentDate: r.incident_date ?? today,
      claimedAmountMinor: Number(r.claimed_amount_minor ?? 0),
      currency: policy.currency,
      description: r.description ?? '',
    },
    policy: {
      status: policy.status,
      effectiveDate: policy.effectiveDate,
      expiryDate: policy.expiryDate,
      limitMinor: coverage.limitMinor,
      deductibleMinor: coverage.deductibleMinor,
      productLine: policy.productLine,
      productName: policy.productName,
    },
    customer: await customerOf(db, r.client_id, cipher),
    documents: await intakeDocuments(db, r.id),
    priorClaims: await priorClaimsOf(db, r.client_id),
    intake: {
      personalInfoConfirmed: r.personal_info_confirmed_at !== null,
      policyReviewed: r.policy_reviewed_at !== null,
      priorClaimsAnswer: r.prior_claims_answer,
      priorClaimsNote: r.prior_claims_note,
      followUps: followUpsOf(r).filter((f): f is { question: string; answer: string } => Boolean(f.answer)),
    },
    today,
  };
}

/**
 * The client-facing identity block (AC-SAF-05): how far the identity step is, and once the ID is read, the KYC
 * result. The checks say only whether things match, never the values compared.
 */
async function identityOf(
  db: Queryable,
  r: IntakeRow,
  docs: Awaited<ReturnType<typeof intakeDocuments>>,
  cipher?: FieldCipher,
) {
  const progress = identityProgress(docs);
  if (progress !== 'done') return { progress, kyc: null };
  const result = verifyKyc({
    customer: await customerOf(db, r.client_id, cipher),
    documents: docs,
    today: utcToday(),
  });
  return {
    progress,
    kyc: {
      status: result.status,
      checks: result.checks.map(({ key, label, result: outcome, detail }) => ({
        key,
        label,
        result: outcome,
        detail,
      })),
      note: KYC_NOTE,
    },
  };
}

/** The client-facing intake: draft fields, checklist, steps, identity check and neutral document findings. */
export async function intakeDto(db: Queryable, r: IntakeRow, cipher?: FieldCipher) {
  const policy = r.policy_id ? await findPolicy(db, r.policy_id) : undefined;
  const coverage = policy?.coverages.find((c) => c.code === r.coverage_code);
  const docs = await intakeDocuments(db, r.id);
  const checklist =
    policy && r.coverage_code
      ? checklistFor({
          policy: { productLine: policy.productLine } as AssessmentInput['policy'],
          claim: { coverageCode: r.coverage_code, coverageName: coverage?.name } as AssessmentInput['claim'],
          documents: docs,
        })
      : [];
  const state: IntakeState = {
    status: r.status,
    policyId: r.policy_id,
    coverageCode: r.coverage_code,
    incidentDate: r.incident_date,
    description: r.description,
    claimedAmountMinor: r.claimed_amount_minor === null ? null : Number(r.claimed_amount_minor),
    personalInfoConfirmedAt: iso(r.personal_info_confirmed_at),
    policyReviewedAt: iso(r.policy_reviewed_at),
    priorClaimsAnswer: r.prior_claims_answer,
    documentCount: docs.filter((d) => d.purpose === 'evidence').length,
    identity: identityProgress(docs),
  };
  const steps = intakeSteps(state, checklist);
  const identity = await identityOf(db, r, docs, cipher);
  const claim = r.claim_id
    ? await first<{ claim_number: string }>(db, 'SELECT claim_number FROM claims WHERE id = $1', [r.claim_id])
    : undefined;
  return {
    id: r.id,
    clientId: r.client_id,
    status: r.status,
    policyId: r.policy_id,
    policyNumber: policy?.policyNumber ?? null,
    productName: policy?.productName ?? null,
    productLine: policy?.productLine ?? null,
    coverageCode: r.coverage_code,
    coverageName: coverage?.name ?? null,
    coverageLimitMinor: coverage?.limitMinor ?? null,
    deductibleMinor: coverage?.deductibleMinor ?? null,
    currency: policy?.currency ?? null,
    incidentDate: r.incident_date,
    description: r.description,
    claimedAmountMinor: state.claimedAmountMinor,
    personalInfoConfirmedAt: state.personalInfoConfirmedAt,
    policyReviewedAt: state.policyReviewedAt,
    priorClaimsAnswer: r.prior_claims_answer,
    priorClaimsNote: r.prior_claims_note,
    followUps: followUpsOf(r),
    identity,
    documents: docs.map((d) => ({
      documentId: d.documentId,
      purpose: d.purpose,
      fileName: d.fileName,
      contentType: d.contentType,
      readStatus: d.status ?? 'reading',
      documentType: d.documentType,
      documentDate: d.facts.documentDate ?? d.facts.serviceFrom ?? null,
      totalAmountMinor: d.facts.totalAmountMinor ?? null,
      currency: d.facts.currency ?? null,
      issues: d.issues,
    })),
    checklist,
    steps,
    nextStep: nextStep(steps),
    claimId: r.claim_id,
    claimNumber: claim?.claim_number ?? null,
    submittedAt: iso(r.submitted_at),
    createdBy: r.created_by,
    version: r.version,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}
