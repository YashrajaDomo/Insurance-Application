// Deterministic claim checks (AC-CLM-12). They run with or without the AI: the AI explains and weighs them, and
// when it is unavailable a rules-only recommendation is derived from them. Pure functions only.
//
// Each check says whether the client may see it (AC-CLM-10/13): eligibility and missing documents help the client
// fix their claim; fraud-style signals (history, duplicates, name or amount mismatches) are for the admin only.
import {
  documentChecklist,
  requiredDocuments,
  type ChecklistItem,
  type DocType,
  type ProductLine,
} from './required-documents.js';
import { kycSummary, verifyKyc, type DobOnFile, type KycResult } from './kyc.js';

export type CheckResult = 'pass' | 'warn' | 'fail';

export interface Check {
  key: string;
  label: string;
  result: CheckResult;
  detail: string;
  clientVisible: boolean;
}

export interface DocFacts {
  personName?: string;
  documentDate?: string;
  serviceFrom?: string;
  serviceTo?: string;
  issuer?: string;
  totalAmountMinor?: number;
  currency?: string;
  summary?: string;
  /** Identity documents only (KYC, AC-SAF-05). */
  dateOfBirth?: string;
  expiryDate?: string;
}

export interface AssessedDoc {
  documentId: string;
  fileName: string;
  status: 'analyzed' | 'unreadable' | 'not_analyzed' | 'failed' | null;
  documentType: DocType;
  facts: DocFacts;
  issues: string[];
  /** The reader found text addressed to an AI or reviewer in the document (AC-SAF-04). */
  embeddedInstructions?: boolean;
}

export interface PriorClaim {
  claimNumber: string;
  policyId: string;
  coverageCode: string;
  incidentDate: string;
  status: string;
  claimedAmountMinor: number;
  createdAt: string;
}

export interface AssessmentInput {
  claim: {
    policyId: string;
    coverageCode: string;
    coverageName?: string | undefined;
    incidentDate: string;
    claimedAmountMinor: number;
    currency: string;
    description: string;
  };
  policy: {
    status: string;
    effectiveDate: string | null;
    expiryDate: string | null;
    limitMinor: number;
    deductibleMinor?: number | undefined;
    productLine: ProductLine | null;
    productName?: string | null | undefined;
  };
  customer: {
    fullName?: string | undefined;
    profileComplete?: boolean | undefined;
    dateOfBirthOnFile?: DobOnFile | null | undefined;
  };
  documents: AssessedDoc[];
  priorClaims: PriorClaim[];
  intake?:
    | {
        personalInfoConfirmed: boolean;
        policyReviewed: boolean;
        priorClaimsAnswer: 'none' | 'related' | 'unrelated' | null;
        priorClaimsNote?: string | null | undefined;
        followUps?: { question: string; answer: string }[];
      }
    | undefined;
  today: string;
}

const DAY = 86_400_000;
const LONG_LIVED = new Set<DocType>(['vehicle_registration', 'id_document', 'policy_document']);
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

export function formatMinor(minor: number, currency: string): string {
  return `${currency} ${(minor / 100).toFixed(2)}`;
}

/** Lower-case name tokens of 2+ letters (accents removed), for a tolerant name comparison. */
export function nameTokens(name: string): string[] {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((t) => t.length >= 2);
}

/** Names match when they share the first and last tokens, or one's tokens all appear in the other. */
export function namesMatch(a: string, b: string): boolean {
  const x = nameTokens(a);
  const y = nameTokens(b);
  if (!x.length || !y.length) return false;
  const subset = (s: string[], t: string[]) => s.every((w) => t.includes(w));
  return subset(x, y) || subset(y, x) || (x[0] === y[0] && x.at(-1) === y.at(-1));
}

/** Documents whose total is a cost of the claim (bills, receipts, estimates). */
const COST_TYPES: DocType[] = ['hospital_bill', 'receipt', 'repair_estimate'];

export function checklistFor(
  input: Pick<AssessmentInput, 'policy' | 'claim' | 'documents'>,
): ChecklistItem[] {
  const reqs = requiredDocuments(input.policy.productLine, {
    code: input.claim.coverageCode,
    name: input.claim.coverageName,
  });
  return documentChecklist(reqs, input.documents);
}

/** KYC result of the claim's documents against the profile (AC-SAF-05). */
export function kycFor(input: Pick<AssessmentInput, 'customer' | 'documents' | 'today'>): KycResult {
  return verifyKyc({ customer: input.customer, documents: input.documents, today: input.today });
}

export function runChecks(input: AssessmentInput): Check[] {
  const { claim, policy, customer, documents, priorClaims, today } = input;
  const checks: Check[] = [];
  const add = (key: string, label: string, result: CheckResult, detail: string, clientVisible = false) =>
    checks.push({ key, label, result, detail, clientVisible });

  // 1. Eligibility (also enforced at submission, re-checked for the assessment).
  add(
    'policy_active',
    'Policy is active',
    policy.status === 'active' ? 'pass' : 'fail',
    policy.status === 'active' ? 'The policy is active.' : `The policy is ${policy.status}.`,
    true,
  );
  const inPeriod =
    policy.effectiveDate !== null &&
    policy.expiryDate !== null &&
    claim.incidentDate >= policy.effectiveDate &&
    claim.incidentDate <= policy.expiryDate &&
    claim.incidentDate <= today;
  add(
    'incident_in_period',
    'Incident date is within the policy period',
    inPeriod ? 'pass' : 'fail',
    inPeriod
      ? `Incident on ${claim.incidentDate}, cover ${policy.effectiveDate} to ${policy.expiryDate}.`
      : `Incident on ${claim.incidentDate} is outside the cover ${policy.effectiveDate ?? '?'} to ${policy.expiryDate ?? '?'}.`,
    true,
  );
  const deductible = policy.deductibleMinor ?? 0;
  add(
    'amount_within_limit',
    'Amount is within the coverage limit',
    claim.claimedAmountMinor > policy.limitMinor
      ? 'fail'
      : deductible > 0 && claim.claimedAmountMinor <= deductible
        ? 'warn'
        : 'pass',
    claim.claimedAmountMinor > policy.limitMinor
      ? `Claimed ${formatMinor(claim.claimedAmountMinor, claim.currency)} exceeds the limit ${formatMinor(policy.limitMinor, claim.currency)}.`
      : deductible > 0 && claim.claimedAmountMinor <= deductible
        ? `Claimed ${formatMinor(claim.claimedAmountMinor, claim.currency)} is not above the deductible ${formatMinor(deductible, claim.currency)}; nothing may be payable.`
        : `Claimed ${formatMinor(claim.claimedAmountMinor, claim.currency)} of a ${formatMinor(policy.limitMinor, claim.currency)} limit${deductible ? ` (deductible ${formatMinor(deductible, claim.currency)})` : ''}.`,
    true,
  );

  // 2. Documents.
  const checklist = checklistFor(input);
  const missing = checklist.filter((c) => c.required && c.state === 'missing');
  const pending = checklist.filter((c) => c.required && c.state === 'pending');
  add(
    'required_documents',
    'Required documents provided',
    missing.length ? 'fail' : pending.length ? 'warn' : 'pass',
    missing.length
      ? `Missing: ${missing.map((m) => m.label).join('; ')}.`
      : pending.length
        ? `Could not confirm automatically: ${pending.map((m) => m.label).join('; ')}. Please check the files.`
        : 'All required documents were provided.',
    true,
  );
  const unreadable = documents.filter((d) => d.status === 'unreadable');
  if (unreadable.length) {
    add(
      'readable_documents',
      'Documents are readable',
      'warn',
      `Unreadable: ${unreadable.map((d) => d.fileName).join(', ')}.`,
      true,
    );
  }

  // Identity (KYC, AC-SAF-05). Shown to the client so they can fix it; never blocks submission, because an
  // assessor reviews anything that is not verified.
  const kyc = kycFor(input);
  add(
    'identity',
    'Identity document matches your profile',
    kyc.status === 'verified' ? 'pass' : 'warn',
    kycSummary(kyc),
    true,
  );

  // 3. Consistency of the documents with the claim (admin only).
  const analysed = documents.filter((d) => d.status === 'analyzed');
  const named = analysed.filter((d) => d.facts.personName);
  if (policy.productLine !== 'life' && customer.fullName && named.length) {
    const mismatched = named.filter((d) => !namesMatch(d.facts.personName!, customer.fullName!));
    add(
      'name_match',
      'Names on documents match the client',
      mismatched.length ? 'warn' : 'pass',
      mismatched.length
        ? `${mismatched.map((d) => `${d.fileName}: "${d.facts.personName}"`).join('; ')} vs client "${customer.fullName}".`
        : `All ${named.length} named document(s) match "${customer.fullName}".`,
    );
  }
  const dateProblems: string[] = [];
  for (const d of analysed) {
    const first = d.facts.serviceFrom ?? d.facts.documentDate;
    // Registrations, IDs and policy papers are naturally issued long before an incident.
    if (first && !LONG_LIVED.has(d.documentType) && days(claim.incidentDate, first) < -7)
      dateProblems.push(`${d.fileName} is dated ${first}, more than a week before the incident`);
    for (const date of [d.facts.documentDate, d.facts.serviceFrom, d.facts.serviceTo]) {
      if (date && date > today) dateProblems.push(`${d.fileName} has a future date ${date}`);
    }
  }
  if (analysed.some((d) => d.facts.serviceFrom || d.facts.documentDate)) {
    add(
      'dates_consistent',
      'Document dates fit the incident',
      dateProblems.length ? 'warn' : 'pass',
      dateProblems.length
        ? `${dateProblems.join('; ')}.`
        : 'Document dates are consistent with the incident date.',
    );
  }
  const costs = analysed.filter(
    (d) =>
      COST_TYPES.includes(d.documentType) &&
      d.facts.totalAmountMinor !== undefined &&
      (!d.facts.currency || d.facts.currency === claim.currency),
  );
  const documented = costs.reduce((s, d) => s + d.facts.totalAmountMinor!, 0);
  if (policy.productLine !== 'life') {
    add(
      'documented_amount',
      'Claimed amount is supported by bills',
      !costs.length ? 'warn' : documented + 100 < claim.claimedAmountMinor ? 'warn' : 'pass',
      !costs.length
        ? 'No bill, receipt or estimate with a readable total was found.'
        : documented + 100 < claim.claimedAmountMinor
          ? `Documents total ${formatMinor(documented, claim.currency)}, less than the ${formatMinor(claim.claimedAmountMinor, claim.currency)} claimed.`
          : `Documents total ${formatMinor(documented, claim.currency)} for ${formatMinor(claim.claimedAmountMinor, claim.currency)} claimed.`,
    );
  }
  const instructed = documents.filter((d) => d.embeddedInstructions);
  if (instructed.length) {
    add(
      'document_instructions',
      'Documents contain no instructions to reviewers',
      'fail',
      `${instructed.map((d) => d.fileName).join(', ')} contain text addressed to an AI or reviewer. It was ignored; check these files by hand.`,
    );
  }
  const issues = documents.flatMap((d) => d.issues.map((i) => `${d.fileName}: ${i}`));
  if (issues.length) add('document_issues', 'Document reader notes', 'warn', issues.slice(0, 8).join(' | '));

  // 4. Timing and history (admin only).
  if (policy.effectiveDate) {
    const age = days(policy.effectiveDate, claim.incidentDate);
    add(
      'early_claim',
      'Incident not right after the policy started',
      age < 30 ? 'warn' : 'pass',
      age < 30
        ? `Incident ${age} day(s) after the policy started (within 30 days).`
        : `Incident ${age} days after the policy started.`,
    );
  }
  const duplicate = priorClaims.find(
    (c) =>
      c.policyId === claim.policyId &&
      c.coverageCode === claim.coverageCode &&
      c.incidentDate === claim.incidentDate &&
      c.status !== 'rejected',
  );
  add(
    'duplicate',
    'Not a duplicate of an earlier claim',
    duplicate ? 'fail' : 'pass',
    duplicate
      ? `Same policy, coverage and incident date as ${duplicate.claimNumber} (${duplicate.status}).`
      : 'No earlier claim for the same incident.',
  );
  const yearAgo = new Date(Date.parse(today) - 365 * DAY).toISOString().slice(0, 10);
  const recent = priorClaims.filter((c) => c.createdAt.slice(0, 10) >= yearAgo);
  const rejected = priorClaims.filter((c) => c.status === 'rejected');
  add(
    'claim_history',
    'Claim history',
    recent.length >= 3 || rejected.length ? 'warn' : 'pass',
    `${priorClaims.length} earlier claim(s), ${recent.length} in the last 12 months, ${rejected.length} rejected.`,
  );
  const answer = input.intake?.priorClaimsAnswer;
  if (answer === 'none' && priorClaims.length) {
    add(
      'history_disclosure',
      'Claim history matches what the client said',
      'warn',
      `The client said they had no previous claims, but ${priorClaims.length} exist.`,
    );
  } else if (answer === 'related') {
    add(
      'history_disclosure',
      'Claim history matches what the client said',
      'warn',
      `The client says they claimed for this incident before${input.intake?.priorClaimsNote ? `: "${input.intake.priorClaimsNote}"` : '.'}`,
    );
  }

  // 5. Confirmations.
  if (input.intake) {
    const ok = input.intake.personalInfoConfirmed && input.intake.policyReviewed;
    add(
      'confirmations',
      'Client confirmed their details and the policy',
      ok ? 'pass' : 'warn',
      ok ? 'Personal details and policy were confirmed during intake.' : 'Some confirmations are missing.',
    );
  }
  if (customer.profileComplete === false) {
    add('profile_complete', 'Client profile is complete', 'warn', 'The client profile is incomplete.');
  }
  return checks;
}

export type Recommendation = 'approve' | 'reject' | 'needs_more_info';

/**
 * Rules-only recommendation, used when the AI is unavailable or its answer is unusable (AC-CLM-12).
 * Conservative: only a clean claim is "approve", a duplicate is "reject", everything else needs a human look.
 */
export function rulesRecommendation(checks: Check[], claimedAmountMinor: number) {
  const fails = checks.filter((c) => c.result === 'fail');
  const warns = checks.filter((c) => c.result === 'warn');
  // A clean claim is the only "approve"; anything flagged needs a human look (AC-SAF-02).
  const recommendation: Recommendation = fails.some((c) => c.key === 'duplicate' || c.key === 'policy_active')
    ? 'reject'
    : fails.length || warns.length
      ? 'needs_more_info'
      : 'approve';
  return {
    recommendation,
    confidence: recommendation === 'approve' ? 0.7 : 0.5,
    suggestedAmountMinor: recommendation === 'approve' ? claimedAmountMinor : null,
    summary:
      recommendation === 'approve'
        ? 'All automatic checks passed. AI review was not available, so this is a rules-only result.'
        : `Rules-only result (AI review not available): ${fails.length} failed and ${warns.length} flagged check(s) need a human look.`,
    reasons: checks.filter((c) => c.result === 'pass').map((c) => c.detail),
    concerns: [...fails, ...warns].map((c) => `${c.label}: ${c.detail}`),
    evidence: checks
      .filter((c) => c.result !== 'pass')
      .concat(checks.filter((c) => c.result === 'pass'))
      .slice(0, 8)
      .map((c) => ({ source: 'automatic_checks', fact: `${c.label}: ${c.detail}` })),
    missingInformation: checks
      .filter((c) => (c.key === 'required_documents' || c.key === 'identity') && c.result !== 'pass')
      .map((c) => c.detail),
  };
}
