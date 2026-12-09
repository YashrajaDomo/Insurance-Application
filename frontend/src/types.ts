// Shapes of the API records the pages use (a subset of contracts/openapi/*.yaml).

export type Role = 'client' | 'agent' | 'admin';

export interface User {
  id: string;
  role: Role;
  email: string;
  name: string;
}

export interface Page<T> {
  data: T[];
  page: { page: number; pageSize: number; totalItems: number; totalPages: number };
}

export interface Coverage {
  code: string;
  name: string;
  description?: string;
  limitMinor: number;
  deductibleMinor: number;
  premiumMinor: number;
  required?: boolean;
}

export interface RatingInput {
  name: string;
  label: string;
  type: 'integer' | 'enum';
  required: boolean;
  min?: number;
  max?: number;
  values?: string[];
}

export interface Product {
  id: string;
  code: string;
  name: string;
  description: string;
  line: string;
  status: string;
  currency: string;
  basePremiumMinor: number;
  minPremiumMinor: number;
  termMonths: number;
  ratingInputs: RatingInput[];
  pricingRules: unknown[];
  coverages: Coverage[];
  pricingVersion: number;
  version: number;
}

export interface BreakdownLine {
  type: string;
  label: string;
  amountMinor: number;
  factorBp?: number;
}

export interface Quote {
  id: string;
  clientId: string;
  clientName: string | null;
  productId: string;
  productName: string;
  inputs: Record<string, string | number>;
  coverages: Coverage[];
  breakdown: BreakdownLine[];
  totalPremiumMinor: number;
  currency: string;
  status: string;
  validUntil: string;
  policyId: string | null;
  createdAt: string;
}

export interface Policy {
  id: string;
  policyNumber: string;
  clientId: string;
  clientName: string | null;
  quoteId: string;
  productName: string;
  coverages: Coverage[];
  premiumMinor: number;
  currency: string;
  termMonths: number;
  status: string;
  effectiveDate: string | null;
  expiryDate: string | null;
  renewalDate: string | null;
  underwritingFlags?: string[];
  decisionReason: string | null;
  cancellationReason: string | null;
  statusHistory?: { from: string | null; to: string; actorRole: string; reason: string | null; at: string }[];
  createdAt: string;
}

export interface Claim {
  id: string;
  claimNumber: string;
  clientId: string;
  policyId: string;
  policyNumber: string;
  coverageCode: string;
  coverageLimitMinor: number;
  incidentDate: string;
  description: string;
  claimedAmountMinor: number;
  currency: string;
  status: string;
  assessorId: string | null;
  approvedAmountMinor: number | null;
  decisionReason: string | null;
  createdAt: string;
}

export interface ClaimDetail extends Claim {
  evidence: { documentId: string; fileName: string; sizeBytes: number; addedAt: string }[];
  notes: { id: string; authorRole: string; message: string; createdAt: string }[];
  history: {
    id: string;
    fromStatus: string | null;
    toStatus: string;
    actorRole: string;
    reason: string | null;
    occurredAt: string;
  }[];
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  policyId: string;
  policyNumber: string | null;
  amountMinor: number;
  currency: string;
  dueDate: string;
  status: string;
}

export interface Payment {
  id: string;
  kind: string;
  invoiceId: string | null;
  amountMinor: number;
  refundedAmountMinor: number;
  currency: string;
  status: string;
  failureCode: string | null;
  createdAt: string;
}

export interface Customer {
  clientId: string;
  email: string;
  fullName: string;
  phone: string | null;
  dateOfBirth: string | null;
  nationalIdMasked: string | null;
  address: {
    line1: string;
    line2?: string;
    city: string;
    region: string;
    postalCode: string;
    country: string;
  } | null;
  profileComplete: boolean;
  createdAt: string;
}

export interface AccountUser {
  id: string;
  email: string;
  role: Role;
  status: string;
  statusReason: string | null;
  displayName: string;
  createdAt: string;
}

export interface DocumentMeta {
  id: string;
  kind: string;
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

export interface AuditRecord {
  id: string;
  occurredAt: string;
  actorId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: string;
  correlationId: string;
}

export type KbCategory = 'health' | 'life' | 'motor' | 'general';
export type KbVisibility = 'public' | 'internal' | 'client';

export interface KbDocument {
  id: string;
  title: string;
  description: string | null;
  category: KbCategory;
  visibility: KbVisibility;
  ownerClientId: string | null;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storageProvider: 'azure_blob' | 'local';
  storageContainer: string | null;
  version: number;
  status: 'uploaded' | 'processing' | 'indexed' | 'failed';
  attempts: number;
  lastError: string | null;
  chunkCount: number;
  pageCount: number | null;
  embeddingModel: string | null;
  extractMs: number | null;
  embedMs: number | null;
  indexedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KbStatus {
  storage: { provider: 'azure_blob' | 'local'; location: string };
  embedding: { model: string | null; dimensions: number; configured: boolean; problem: string | null };
  llm: { model: string | null; configured: boolean; problem: string | null };
  documents: Partial<Record<KbDocument['status'], number>>;
  chunks: number;
}

export interface AnswerSource {
  ref: number;
  documentId: string;
  title: string;
  fileName: string;
  category: KbCategory;
  section: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  score: number;
  excerpt: string;
  cited: boolean;
}

export interface AssistantAnswer {
  answer: string;
  grounded: boolean;
  sources: AnswerSource[];
  model: string | null;
  cached: boolean;
  timings: { embedMs: number; retrievalMs: number; generationMs: number; totalMs: number };
  /** Prompt and answer checks (AC-SAF-04/06). Optional: older answers may lack it. */
  safety?: { blocked: boolean; reason?: string; validated: boolean; retried: boolean; fallback: boolean };
}

// ---- AI claim intake (client-facing: never carries a recommendation) ----
export type IntakeStep =
  'identity' | 'policy' | 'personal_info' | 'policy_review' | 'incident' | 'documents' | 'history';

export interface IntakeDocument {
  documentId: string;
  /** identity = the photo ID of the first step (KYC); evidence = supporting document. */
  purpose: 'identity' | 'evidence';
  fileName: string;
  contentType: string | null;
  readStatus: 'reading' | 'analyzed' | 'unreadable' | 'not_analyzed' | 'failed';
  documentType: string;
  documentDate: string | null;
  totalAmountMinor: number | null;
  currency: string | null;
  issues: string[];
}

export interface ChecklistItem {
  key: string;
  label: string;
  required: boolean;
  hint?: string;
  state: 'satisfied' | 'missing' | 'pending';
  documentIds: string[];
}

export interface ClaimIntake {
  id: string;
  clientId: string;
  status: 'open' | 'submitted' | 'abandoned';
  policyId: string | null;
  policyNumber: string | null;
  productName: string | null;
  productLine: string | null;
  coverageCode: string | null;
  coverageName: string | null;
  coverageLimitMinor: number | null;
  deductibleMinor: number | null;
  currency: string | null;
  incidentDate: string | null;
  description: string | null;
  claimedAmountMinor: number | null;
  personalInfoConfirmedAt: string | null;
  policyReviewedAt: string | null;
  priorClaimsAnswer: 'none' | 'related' | 'unrelated' | null;
  priorClaimsNote: string | null;
  followUps: { question: string; answer: string | null }[];
  /** Step 1, identity verification (AC-SAF-05). The checks say whether details match, never the values. */
  identity: {
    progress: 'missing' | 'reading' | 'retry' | 'done';
    kyc: {
      status: KycStatus;
      checks: { key: string; label: string; result: 'pass' | 'warn' | 'fail'; detail: string }[];
      note: string;
    } | null;
  };
  documents: IntakeDocument[];
  checklist: ChecklistItem[];
  steps: { step: IntakeStep; done: boolean }[];
  nextStep: IntakeStep | null;
  claimId: string | null;
  claimNumber: string | null;
  submittedAt: string | null;
  createdBy: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface IntakeCheck {
  ready: boolean;
  blockers: { path: string; message: string }[];
  checks: { key: string; label: string; result: 'pass' | 'warn' | 'fail'; detail: string }[];
  followUps: string[];
  assistant: 'ai' | 'unavailable';
  intake: ClaimIntake;
}

// ---- AI claim assessment (admins only) ----
export type Recommendation = 'approve' | 'reject' | 'needs_more_info';

export interface ClaimAssessmentSummary {
  claimId: string;
  claimNumber: string;
  clientId: string;
  claimStatus: string;
  claimedAmountMinor: number;
  currency: string;
  status: 'queued' | 'running' | 'completed' | 'unavailable' | 'failed';
  recommendation: Recommendation | null;
  confidence: number | null;
  suggestedAmountMinor: number | null;
  summary: string | null;
  assessedAt: string | null;
  requestedAt: string;
  adminDecision: 'approve' | 'reject' | null;
  followedAi: boolean | null;
  decidedBy: string | null;
  decidedAt: string | null;
  /** Always true: the AI only advises, an admin decides (AC-SAF-02). */
  requiresAdminReview: boolean;
  kycStatus: KycStatus | null;
}

export type KycStatus = 'verified' | 'failed' | 'needs_manual_review';

/** Identity (KYC) check of a claim (AC-SAF-05). */
export interface KycResult {
  claimId: string;
  status: KycStatus | null;
  computedStatus: KycStatus | null;
  checks: { key: string; label: string; result: 'pass' | 'warn' | 'fail'; detail: string }[];
  documentId: string | null;
  override: { status: KycStatus; reason: string; by: string; at: string } | null;
  note: string;
}

export interface ClaimAssessment extends ClaimAssessmentSummary {
  evidence: { source: string; fact: string }[];
  missingInformation: string[];
  /** Problems found in the AI's answer and corrected before it was stored (AC-SAF-06). */
  validation: string[];
  kyc: KycResult;
  reasons: string[];
  concerns: string[];
  checks: {
    key: string;
    label: string;
    result: 'pass' | 'warn' | 'fail';
    detail: string;
    clientVisible: boolean;
  }[];
  documents: {
    documentId: string;
    fileName: string;
    readStatus: string;
    documentType: string;
    facts: {
      personName?: string;
      documentDate?: string;
      serviceFrom?: string;
      serviceTo?: string;
      issuer?: string;
      totalAmountMinor?: number;
      currency?: string;
      summary?: string;
    };
    issues: string[];
  }[];
  history: {
    priorClaims?: {
      claimNumber: string;
      coverageCode: string;
      incidentDate: string;
      status: string;
      claimedAmountMinor: number;
    }[];
    intake?: {
      personalInfoConfirmed: boolean;
      policyReviewed: boolean;
      priorClaimsAnswer: string | null;
      priorClaimsNote?: string | null;
      followUps?: { question: string; answer: string }[];
    } | null;
  };
  model: string | null;
  lastError: string | null;
}

// ---- AI agents (ai-agents service, LangGraph) ----
export type AgentJobStatus = 'pending' | 'running' | 'completed' | 'unavailable';

export interface AgentCheck {
  code: string;
  outcome: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface PolicyReview {
  policyId: string;
  policyNumber: string | null;
  clientId: string;
  clientName: string | null;
  productName: string | null;
  premiumMinor: number | null;
  currency: string | null;
  policyStatus: string | null;
  status: AgentJobStatus;
  recommendation: 'approve' | 'reject' | 'needs_more_info' | null;
  confidence: number | null;
  summary: string | null;
  reasons: string[];
  concerns: string[];
  missingInformation: string[];
  checks: AgentCheck[];
  corrections: string[];
  model: string | null;
  aiError: string | null;
  requiresAdminReview: true;
  adminDecision: 'approved' | 'rejected' | null;
  followedAi: boolean | null;
  attempts: number;
  requestedAt: string | null;
  completedAt: string | null;
}

export interface FraudSignal {
  code: string;
  weight: number;
  detail: string;
}

export interface FraudCheck {
  claimId: string;
  claimNumber: string | null;
  policyNumber: string | null;
  clientId: string;
  clientName: string | null;
  claimedAmountMinor: number | null;
  currency: string | null;
  incidentDate: string | null;
  claimStatus: string | null;
  status: AgentJobStatus;
  riskLevel: 'low' | 'medium' | 'high' | null;
  score: number | null;
  summary: string | null;
  signals: FraudSignal[];
  concerns: string[];
  recommendedActions: string[];
  corrections: string[];
  model: string | null;
  aiError: string | null;
  adminDecision: 'approved' | 'rejected' | null;
  runs: number;
  attempts: number;
  requestedAt: string | null;
  completedAt: string | null;
}

export interface AgentRecordRef {
  type: 'policy' | 'claim' | 'invoice' | 'payment' | 'product' | 'client';
  id: string;
  label: string;
  status?: string;
}

export interface AccountAssistantReply {
  answer: string;
  mode: 'ai' | 'basic' | 'refused';
  toolsUsed: string[];
  records: AgentRecordRef[];
}

export interface AgentsStatus {
  aiConfigured: boolean;
  model: string | null;
  workerEnabled?: boolean;
  agents: { key: string; name: string; audience: 'admin' | 'all' }[];
  queues?: {
    policyReviewsQueued: number;
    policyReviewsAwaitingDecision: number;
    fraudChecksQueued: number;
    highRiskClaimsOpen: number;
  };
}
