// Database reads/writes for claims shared by the HTTP routes and the event consumers,
// plus mapping of database rows to the JSON shapes in contracts/openapi/claims.yaml.
import { randomUUID } from 'node:crypto';
import type { Queryable } from '@insurance/service-kit';
import { formatClaimNumber, type ClaimStatus } from './domain/claim-state.js';

export interface ClaimRow {
  id: string;
  claim_number: string;
  client_id: string;
  policy_id: string;
  policy_number: string;
  coverage_code: string;
  coverage_limit_minor: number | string;
  incident_date: string;
  description: string;
  claimed_amount_minor: number | string;
  currency: string;
  status: ClaimStatus;
  assessor_id: string | null;
  approved_amount_minor: number | string | null;
  decision_reason: string | null;
  payment_id: string | null;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
  version: number;
  /** The guided intake the claim came from (not part of the public claim shape). */
  intake_id: string | null;
}

// Dates are selected as text so node-postgres and PGlite return the same `YYYY-MM-DD` string.
export const CLAIM_COLUMNS = `id, claim_number, client_id, policy_id, policy_number, coverage_code, coverage_limit_minor,
  incident_date::text AS incident_date, description, claimed_amount_minor, currency, status, assessor_id,
  approved_amount_minor, decision_reason, payment_id, created_by, created_at, updated_at, version, intake_id`;

const iso = (v: Date | string) => new Date(v).toISOString();
// bigint columns come back as strings from node-postgres; amounts are safe integers.
const num = (v: number | string) => Number(v);

export function toClaim(r: ClaimRow) {
  return {
    id: r.id,
    claimNumber: r.claim_number,
    clientId: r.client_id,
    policyId: r.policy_id,
    policyNumber: r.policy_number,
    coverageCode: r.coverage_code,
    coverageLimitMinor: num(r.coverage_limit_minor),
    incidentDate: r.incident_date,
    description: r.description,
    claimedAmountMinor: num(r.claimed_amount_minor),
    currency: r.currency,
    status: r.status,
    assessorId: r.assessor_id,
    approvedAmountMinor: r.approved_amount_minor == null ? null : num(r.approved_amount_minor),
    decisionReason: r.decision_reason,
    paymentId: r.payment_id,
    createdBy: r.created_by,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    version: r.version,
  };
}

export async function findClaim(db: Queryable, id: string, forUpdate = false): Promise<ClaimRow | undefined> {
  const rows = await db.query<ClaimRow>(
    `SELECT ${CLAIM_COLUMNS} FROM claims WHERE id = $1 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0];
}

export async function listHistory(db: Queryable, claimId: string) {
  const rows = await db.query<{
    id: string;
    from_status: ClaimStatus | null;
    to_status: ClaimStatus;
    actor_id: string;
    actor_role: string;
    reason: string | null;
    occurred_at: Date | string;
  }>(
    `SELECT id, from_status, to_status, actor_id, actor_role, reason, occurred_at
     FROM claim_history WHERE claim_id = $1 ORDER BY seq`,
    [claimId],
  );
  return rows.map((r) => ({
    id: r.id,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    actorId: r.actor_id,
    actorRole: r.actor_role,
    reason: r.reason,
    occurredAt: iso(r.occurred_at),
  }));
}

export async function listEvidence(db: Queryable, claimId: string) {
  const rows = await db.query<{
    document_id: string;
    file_name: string;
    content_type: string;
    size_bytes: number | string;
    added_by: string;
    added_at: Date | string;
  }>(
    `SELECT document_id, file_name, content_type, size_bytes, added_by, added_at
     FROM claim_evidence WHERE claim_id = $1 ORDER BY added_at, document_id`,
    [claimId],
  );
  return rows.map(toEvidence);
}

export function toEvidence(r: {
  document_id: string;
  file_name: string;
  content_type: string;
  size_bytes: number | string;
  added_by: string;
  added_at: Date | string;
}) {
  return {
    documentId: r.document_id,
    fileName: r.file_name,
    contentType: r.content_type,
    sizeBytes: num(r.size_bytes),
    addedBy: r.added_by,
    addedAt: iso(r.added_at),
  };
}

export function toNote(r: {
  id: string;
  claim_id: string;
  author_id: string;
  author_role: string;
  message: string;
  created_at: Date | string;
}) {
  return {
    id: r.id,
    claimId: r.claim_id,
    authorId: r.author_id,
    authorRole: r.author_role,
    message: r.message,
    createdAt: iso(r.created_at),
  };
}

export async function listNotes(db: Queryable, claimId: string) {
  const rows = await db.query<{
    id: string;
    claim_id: string;
    author_id: string;
    author_role: string;
    message: string;
    created_at: Date;
  }>(
    'SELECT id, claim_id, author_id, author_role, message, created_at FROM claim_notes WHERE claim_id = $1 ORDER BY created_at, id',
    [claimId],
  );
  return rows.map(toNote);
}

/** Claim plus evidence, notes and history (GET /v1/claims/{id} and mutation responses). */
export async function claimDetail(db: Queryable, id: string) {
  const row = await findClaim(db, id);
  if (!row) return undefined;
  return {
    ...toClaim(row),
    evidence: await listEvidence(db, id),
    notes: await listNotes(db, id),
    history: await listHistory(db, id),
  };
}

/** Next CLM-YYYY-NNNNNN number; the counter row is locked by the upsert until the transaction ends. */
export async function nextClaimNumber(tx: Queryable, now: Date = new Date()): Promise<string> {
  const year = now.getUTCFullYear();
  const rows = await tx.query<{ last_value: number }>(
    `INSERT INTO claim_number_seq (year, last_value) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_value = claim_number_seq.last_value + 1
     RETURNING last_value`,
    [year],
  );
  return formatClaimNumber(year, rows[0]!.last_value);
}

/** Appends one row to the claim's status history. */
export async function addHistory(
  tx: Queryable,
  h: {
    claimId: string;
    from: ClaimStatus | null;
    to: ClaimStatus;
    actorId: string;
    actorRole: string;
    reason?: string | null;
    correlationId: string;
  },
): Promise<void> {
  await tx.query(
    `INSERT INTO claim_history (id, claim_id, seq, from_status, to_status, actor_id, actor_role, reason, correlation_id)
     VALUES ($1, $2, (SELECT coalesce(max(seq), 0) + 1 FROM claim_history WHERE claim_id = $2), $3, $4, $5, $6, $7, $8)`,
    [randomUUID(), h.claimId, h.from, h.to, h.actorId, h.actorRole, h.reason ?? null, h.correlationId],
  );
}

/** ClaimStatusChanged payload (contracts/events/ClaimStatusChanged.v1.schema.json). */
export function statusChangedPayload(
  claim: ClaimRow,
  from: ClaimStatus,
  to: ClaimStatus,
  extra: { approvedAmountMinor?: number; reason?: string; assessorId?: string } = {},
) {
  return {
    claimId: claim.id,
    claimNumber: claim.claim_number,
    clientId: claim.client_id,
    policyId: claim.policy_id,
    from,
    to,
    currency: claim.currency,
    ...extra,
  };
}
