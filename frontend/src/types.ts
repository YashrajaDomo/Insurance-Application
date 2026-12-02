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
}
