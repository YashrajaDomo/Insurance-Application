// KYC verification of a claim (AC-SAF-05). Pure functions.
//
// The identity document uploaded with the claim has already been read by the document reader (type, name, date of
// birth, expiry). Here those printed details are compared with the customer's registered profile:
//   verified            - name and date of birth match, the document is not expired
//   failed              - name or date of birth do not match, or the document has expired
//   needs_manual_review - no identity document, unreadable or still being read, or a detail is missing
// "Verified" only means the printed details match the profile. Reading a document does not prove it is authentic,
// which is why an admin can always review and override the result (recorded in the audit log).
import { namesMatch, type AssessedDoc } from './assessment-rules.js';

export const KYC_STATUSES = ['verified', 'failed', 'needs_manual_review'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];

export interface KycCheck {
  key: 'id_document' | 'readable' | 'name' | 'date_of_birth' | 'expiry';
  label: string;
  result: 'pass' | 'warn' | 'fail';
  detail: string;
}

export interface KycResult {
  status: KycStatus;
  checks: KycCheck[];
  /** The identity document the checks used, if any. */
  documentId: string | null;
}

export const KYC_NOTE =
  'Verified means the name, date of birth and expiry printed on the identity document match the registered profile. ' +
  'It does not prove that the document is authentic.';

/** The registered date of birth, only as something to compare with (the date itself is not known here). */
export interface DobOnFile {
  /** null = cannot be compared (e.g. fingerprint made with a key that is no longer in the ring). */
  matches(dob: string): boolean | null;
}

export interface KycInput {
  customer: { fullName?: string | undefined; dateOfBirthOnFile?: DobOnFile | null | undefined };
  documents: Pick<AssessedDoc, 'documentId' | 'fileName' | 'status' | 'documentType' | 'facts'>[];
  today: string;
}

export function verifyKyc(input: KycInput): KycResult {
  const { customer, documents, today } = input;
  const ids = documents.filter((d) => d.documentType === 'id_document' && d.status === 'analyzed');
  const checks: KycCheck[] = [];

  if (!ids.length) {
    const reading = documents.filter((d) => d.status === null);
    const unreadable = documents.filter(
      (d) => d.status === 'unreadable' || d.status === 'failed' || d.status === 'not_analyzed',
    );
    if (reading.length) {
      checks.push({
        key: 'readable',
        label: 'Identity document read',
        result: 'warn',
        detail: 'Some documents are still being read; identity will be checked when they are.',
      });
    } else if (unreadable.length) {
      checks.push({
        key: 'readable',
        label: 'Identity document read',
        result: 'warn',
        detail: `Could not read ${unreadable.map((d) => d.fileName).join(', ')} automatically. If one is your photo ID, please upload a clearer copy; otherwise an assessor will check your identity.`,
      });
    }
    checks.push({
      key: 'id_document',
      label: 'Identity document provided',
      result: 'warn',
      detail:
        'No readable photo ID (passport, driving licence or national ID card) was found among the documents.',
    });
    return { status: 'needs_manual_review', checks, documentId: null };
  }

  // Prefer an ID that is not expired, then the one with the most details.
  const score = (d: (typeof ids)[number]) =>
    (d.facts.expiryDate && d.facts.expiryDate < today ? 0 : 4) +
    (d.facts.personName ? 1 : 0) +
    (d.facts.dateOfBirth ? 1 : 0);
  const doc = [...ids].sort((a, b) => score(b) - score(a))[0]!;
  checks.push({
    key: 'id_document',
    label: 'Identity document provided',
    result: 'pass',
    detail: `${doc.fileName} was read as an identity document.`,
  });

  if (!doc.facts.personName) {
    checks.push({
      key: 'name',
      label: 'Name matches the profile',
      result: 'warn',
      detail: 'No name could be read on the identity document.',
    });
  } else if (!customer.fullName) {
    checks.push({
      key: 'name',
      label: 'Name matches the profile',
      result: 'warn',
      detail: 'There is no name on the profile to compare with.',
    });
  } else if (namesMatch(doc.facts.personName, customer.fullName)) {
    checks.push({
      key: 'name',
      label: 'Name matches the profile',
      result: 'pass',
      detail: 'The name on the identity document matches the profile.',
    });
  } else {
    checks.push({
      key: 'name',
      label: 'Name matches the profile',
      result: 'fail',
      detail: 'The name on the identity document does not match the name on the profile.',
    });
  }

  if (!doc.facts.dateOfBirth) {
    checks.push({
      key: 'date_of_birth',
      label: 'Date of birth matches the profile',
      result: 'warn',
      detail: 'No date of birth could be read on the identity document.',
    });
  } else if (!customer.dateOfBirthOnFile) {
    checks.push({
      key: 'date_of_birth',
      label: 'Date of birth matches the profile',
      result: 'warn',
      detail: 'There is no date of birth on the profile to compare with. Please add it to your profile.',
    });
  } else if (customer.dateOfBirthOnFile.matches(doc.facts.dateOfBirth) === null) {
    checks.push({
      key: 'date_of_birth',
      label: 'Date of birth matches the profile',
      result: 'warn',
      detail: 'The date of birth could not be compared automatically; please check it manually.',
    });
  } else if (customer.dateOfBirthOnFile.matches(doc.facts.dateOfBirth)) {
    checks.push({
      key: 'date_of_birth',
      label: 'Date of birth matches the profile',
      result: 'pass',
      detail: 'The date of birth on the identity document matches the profile.',
    });
  } else {
    checks.push({
      key: 'date_of_birth',
      label: 'Date of birth matches the profile',
      result: 'fail',
      detail: 'The date of birth on the identity document does not match the profile.',
    });
  }

  if (!doc.facts.expiryDate) {
    checks.push({
      key: 'expiry',
      label: 'Document not expired',
      result: 'warn',
      detail: 'No expiry date could be read on the identity document.',
    });
  } else if (doc.facts.expiryDate < today) {
    checks.push({
      key: 'expiry',
      label: 'Document not expired',
      result: 'fail',
      detail: `The identity document expired on ${doc.facts.expiryDate}.`,
    });
  } else {
    checks.push({
      key: 'expiry',
      label: 'Document not expired',
      result: 'pass',
      detail: `Valid until ${doc.facts.expiryDate}.`,
    });
  }

  const status: KycStatus = checks.some((c) => c.result === 'fail')
    ? 'failed'
    : checks.some((c) => c.result === 'warn')
      ? 'needs_manual_review'
      : 'verified';
  return { status, checks, documentId: doc.documentId };
}

/** One client-friendly line for the intake readiness check. */
export function kycSummary(k: KycResult): string {
  if (k.status === 'verified') return 'Your identity document matches your profile.';
  const problem = k.checks.find((c) => c.result === 'fail') ?? k.checks.find((c) => c.result === 'warn');
  return problem?.detail ?? 'Your identity will be checked by an assessor.';
}
