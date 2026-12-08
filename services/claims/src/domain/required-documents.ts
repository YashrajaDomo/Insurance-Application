// Required supporting documents per product line (AC-CLM-10), following the knowledge-base guide
// "Required Documents for Insurance Claims" (scripts/kb/content-general.mjs §2-5). Pure functions only.

export const PRODUCT_LINES = ['auto', 'home', 'travel', 'life', 'health'] as const;
export type ProductLine = (typeof PRODUCT_LINES)[number];

/** Document types produced by the AI reader (ClaimDocumentAnalyzed.documentType). */
export type DocType =
  | 'hospital_bill'
  | 'discharge_summary'
  | 'prescription'
  | 'lab_report'
  | 'medical_report'
  | 'death_certificate'
  | 'police_report'
  | 'repair_estimate'
  | 'vehicle_registration'
  | 'photo_of_damage'
  | 'id_document'
  | 'policy_document'
  | 'receipt'
  | 'other'
  | 'unknown';

export interface DocRequirement {
  key: string;
  label: string;
  /** Any one of these document types satisfies the requirement. */
  anyOf: DocType[];
  required: boolean;
  hint?: string;
}

/** The policy's line, or a best guess from the product name for policies activated before lines were sent. */
export function productLineOf(
  line: string | null | undefined,
  productName?: string | null,
): ProductLine | null {
  if (line && (PRODUCT_LINES as readonly string[]).includes(line)) return line as ProductLine;
  const n = (productName ?? '').toLowerCase();
  if (/health|medical|hospital/.test(n)) return 'health';
  if (/\blife\b|term/.test(n)) return 'life';
  if (/auto|motor|car|vehicle/.test(n)) return 'auto';
  if (/home|house|property|contents/.test(n)) return 'home';
  if (/travel|trip/.test(n)) return 'travel';
  return null;
}

const isTheft = (coverage: { code: string; name?: string | undefined }) =>
  /theft|steal|stolen/i.test(`${coverage.code} ${coverage.name ?? ''}`);

/** The document checklist for a claim on this line and coverage. */
/** Photo ID for the identity (KYC) check (AC-SAF-05); optional where the product does not already require it. */
export const IDENTITY_REQUIREMENT: DocRequirement = {
  key: 'id',
  label: 'Your photo ID (passport, driving licence or national ID card)',
  anyOf: ['id_document'],
  required: false,
  hint: 'Used to verify your identity against your profile',
};

export function requiredDocuments(
  line: ProductLine | null,
  coverage: { code: string; name?: string | undefined },
): DocRequirement[] {
  const reqs = productRequirements(line, coverage);
  return reqs.some((r) => r.anyOf.includes('id_document')) ? reqs : [...reqs, IDENTITY_REQUIREMENT];
}

function productRequirements(
  line: ProductLine | null,
  coverage: { code: string; name?: string | undefined },
): DocRequirement[] {
  switch (line) {
    case 'health':
      return [
        {
          key: 'bill',
          label: 'Itemised hospital bill or payment receipt',
          anyOf: ['hospital_bill', 'receipt'],
          required: true,
        },
        {
          key: 'medical',
          label: 'Discharge summary or medical report',
          anyOf: ['discharge_summary', 'medical_report'],
          required: true,
        },
        {
          key: 'prescription',
          label: "Doctor's prescriptions and pharmacy bills",
          anyOf: ['prescription'],
          required: false,
          hint: 'Needed for medicine costs you are claiming',
        },
        {
          key: 'investigations',
          label: 'Lab, X-ray or scan reports',
          anyOf: ['lab_report'],
          required: false,
        },
      ];
    case 'life':
      return [
        {
          key: 'death',
          label: 'Death certificate issued by the local authority',
          anyOf: ['death_certificate'],
          required: true,
        },
        { key: 'id', label: "Claimant's photo ID", anyOf: ['id_document'], required: true },
        {
          key: 'medical',
          label: 'Medical cause-of-death certificate or hospital records',
          anyOf: ['medical_report', 'discharge_summary'],
          required: false,
        },
        {
          key: 'police',
          label: 'Police report and post-mortem report',
          anyOf: ['police_report'],
          required: false,
          hint: 'Required for accidental or unnatural death',
        },
      ];
    case 'auto':
      return isTheft(coverage)
        ? [
            { key: 'police', label: 'Police report (FIR)', anyOf: ['police_report'], required: true },
            {
              key: 'registration',
              label: 'Vehicle registration certificate',
              anyOf: ['vehicle_registration'],
              required: true,
            },
            { key: 'id', label: 'Your photo ID', anyOf: ['id_document'], required: false },
          ]
        : [
            {
              key: 'estimate',
              label: 'Repair estimate or garage invoice',
              anyOf: ['repair_estimate', 'receipt'],
              required: true,
            },
            {
              key: 'photos',
              label: 'Photos of the damage',
              anyOf: ['photo_of_damage'],
              required: true,
            },
            {
              key: 'registration',
              label: 'Vehicle registration certificate',
              anyOf: ['vehicle_registration'],
              required: true,
            },
            {
              key: 'police',
              label: 'Police report',
              anyOf: ['police_report'],
              required: false,
              hint: 'Needed for injuries, hit-and-run or vandalism',
            },
          ];
    case 'home':
      return [
        { key: 'photos', label: 'Photos of the damage or loss', anyOf: ['photo_of_damage'], required: true },
        {
          key: 'estimate',
          label: 'Repair estimate, invoice or purchase receipts',
          anyOf: ['repair_estimate', 'receipt'],
          required: true,
        },
        {
          key: 'police',
          label: 'Police report',
          anyOf: ['police_report'],
          required: isTheft(coverage),
          ...(isTheft(coverage) ? {} : { hint: 'Needed for theft or vandalism' }),
        },
      ];
    case 'travel':
      return [
        {
          key: 'receipts',
          label: 'Receipts or bills for the costs you claim',
          anyOf: ['receipt', 'hospital_bill'],
          required: true,
        },
        {
          key: 'medical',
          label: 'Medical report',
          anyOf: ['medical_report', 'discharge_summary'],
          required: false,
          hint: 'Needed for medical expenses abroad',
        },
        { key: 'id', label: 'Passport or photo ID', anyOf: ['id_document'], required: false },
      ];
    default:
      return [
        {
          key: 'evidence',
          label: 'Bills, receipts or reports that support your claim',
          anyOf: ['hospital_bill', 'receipt', 'repair_estimate', 'medical_report', 'police_report', 'other'],
          required: true,
        },
      ];
  }
}

export interface ChecklistDoc {
  documentId: string;
  /** null while the AI has not read the document yet. */
  status: 'analyzed' | 'unreadable' | 'not_analyzed' | 'failed' | null;
  documentType: DocType;
}

export interface ChecklistItem {
  key: string;
  label: string;
  required: boolean;
  hint?: string;
  /** satisfied: a matching document was read; pending: documents still being read or could not be classified. */
  state: 'satisfied' | 'missing' | 'pending';
  documentIds: string[];
}

/**
 * Matches the uploaded documents against the requirements. Documents that could not be classified (still being
 * read, not analysed, failed, or read but not recognised as a specific type) leave missing requirements as
 * "pending" for a human to check, rather than "missing": the AI's reading never blocks a claim on its own.
 */
export function documentChecklist(reqs: DocRequirement[], docs: ChecklistDoc[]): ChecklistItem[] {
  const unclassified = docs.some(
    (d) =>
      d.status === null ||
      d.status === 'not_analyzed' ||
      d.status === 'failed' ||
      (d.status === 'analyzed' && (d.documentType === 'other' || d.documentType === 'unknown')),
  );
  return reqs.map((r) => {
    const matching = docs.filter((d) => d.status === 'analyzed' && r.anyOf.includes(d.documentType));
    return {
      key: r.key,
      label: r.label,
      required: r.required,
      ...(r.hint ? { hint: r.hint } : {}),
      state: matching.length ? 'satisfied' : unclassified ? 'pending' : 'missing',
      documentIds: matching.map((d) => d.documentId),
    };
  });
}
