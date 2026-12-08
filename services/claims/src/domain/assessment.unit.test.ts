import { describe, expect, it } from 'vitest';
import { messageText } from '@insurance/service-kit';
import {
  ASSESSMENT_SYSTEM_PROMPT,
  FOLLOW_UP_SYSTEM_PROMPT,
  buildAssessmentMessages,
  parseAssessment,
  parseFollowUps,
} from './assessment-prompt.js';
import {
  namesMatch,
  rulesRecommendation,
  runChecks,
  type AssessedDoc,
  type AssessmentInput,
} from './assessment-rules.js';
import { identityProgress, intakeSteps, nextStep, submissionBlockers, type IntakeState } from './intake.js';
import { documentChecklist, productLineOf, requiredDocuments } from './required-documents.js';

const doc = (o: Partial<AssessedDoc> & Pick<AssessedDoc, 'documentType'>): AssessedDoc => ({
  documentId: `d-${o.documentType}`,
  fileName: `${o.documentType}.pdf`,
  status: 'analyzed',
  facts: {},
  issues: [],
  ...o,
});

const base = (o: Partial<AssessmentInput> = {}): AssessmentInput => ({
  claim: {
    policyId: 'p1',
    coverageCode: 'HOSP',
    coverageName: 'Hospitalisation',
    incidentDate: '2026-11-08',
    claimedAmountMinor: 124_050,
    currency: 'USD',
    description: 'Appendicitis, three nights in hospital.',
  },
  policy: {
    status: 'active',
    effectiveDate: '2026-01-01',
    expiryDate: '2026-12-31',
    limitMinor: 500_000,
    deductibleMinor: 10_000,
    productLine: 'health',
    productName: 'HealthGuard Plus',
  },
  customer: {
    fullName: 'Carol C. Client',
    profileComplete: true,
    dateOfBirthOnFile: { matches: (d: string) => d === '1990-04-12' },
  },
  documents: [
    doc({
      documentType: 'hospital_bill',
      facts: {
        personName: 'Carol Client',
        serviceFrom: '2026-11-08',
        totalAmountMinor: 124_050,
        currency: 'USD',
      },
    }),
    doc({
      documentType: 'discharge_summary',
      facts: { personName: 'CAROL CLIENT', documentDate: '2026-11-11' },
    }),
    doc({
      documentType: 'id_document',
      facts: { personName: 'Carol Client', dateOfBirth: '1990-04-12', expiryDate: '2031-02-01' },
    }),
  ],
  priorClaims: [],
  intake: { personalInfoConfirmed: true, policyReviewed: true, priorClaimsAnswer: 'none' },
  today: '2026-12-01',
  ...o,
});

const byKey = (input: AssessmentInput) => Object.fromEntries(runChecks(input).map((c) => [c.key, c]));

describe('required documents (AC-CLM-10)', () => {
  it('[AC-CLM-10] tailors the checklist to the product line and coverage', () => {
    expect(
      requiredDocuments('health', { code: 'HOSP' })
        .filter((r) => r.required)
        .map((r) => r.key),
    ).toEqual(['bill', 'medical']);
    expect(requiredDocuments('life', { code: 'DEATH' }).find((r) => r.key === 'death')!.required).toBe(true);
    const theft = requiredDocuments('auto', { code: 'THEFT', name: 'Theft' });
    expect(theft.find((r) => r.key === 'police')!.required).toBe(true);
    expect(theft.some((r) => r.key === 'estimate')).toBe(false);
    const collision = requiredDocuments('auto', { code: 'COLL', name: 'Collision' });
    expect(collision.filter((r) => r.required).map((r) => r.key)).toEqual([
      'estimate',
      'photos',
      'registration',
    ]);
    // Every line also asks for an optional photo ID for the identity check (AC-SAF-05).
    expect(requiredDocuments(null, { code: 'X' }).map((r) => [r.key, r.required])).toEqual([
      ['evidence', true],
      ['id', false],
    ]);
  });

  it('[AC-CLM-10] infers the line from the product name when the event had none', () => {
    expect(productLineOf('life', 'whatever')).toBe('life');
    expect(productLineOf(null, 'HealthGuard Plus')).toBe('health');
    expect(productLineOf(undefined, 'Standard Auto')).toBe('auto');
    expect(productLineOf(null, 'Mystery')).toBeNull();
  });

  it('[AC-CLM-10] unread or unclassified documents keep a requirement pending, not missing', () => {
    const reqs = requiredDocuments('health', { code: 'HOSP' });
    const read = documentChecklist(reqs, [
      { documentId: 'a', status: 'analyzed', documentType: 'hospital_bill' },
    ]);
    expect(read.find((c) => c.key === 'bill')).toMatchObject({ state: 'satisfied', documentIds: ['a'] });
    expect(read.find((c) => c.key === 'medical')!.state).toBe('missing');
    const reading = documentChecklist(reqs, [{ documentId: 'b', status: null, documentType: 'unknown' }]);
    expect(reading.find((c) => c.key === 'medical')!.state).toBe('pending');
    // Read but not recognised (e.g. a photo the AI called "other"): a human checks it, the client is not blocked.
    const other = documentChecklist(reqs, [
      { documentId: 'a', status: 'analyzed', documentType: 'hospital_bill' },
      { documentId: 'c', status: 'analyzed', documentType: 'other' },
    ]);
    expect(other.find((c) => c.key === 'bill')!.state).toBe('satisfied');
    expect(other.find((c) => c.key === 'medical')!.state).toBe('pending');
  });
});

describe('assessment checks (AC-CLM-12)', () => {
  it('[AC-CLM-12] flags documents dated well before the incident, except long-lived ones', () => {
    const old = doc({ documentType: 'receipt', facts: { documentDate: '2026-09-01' } });
    const registration = doc({ documentType: 'vehicle_registration', facts: { documentDate: '2019-03-14' } });
    const base0 = base();
    expect(byKey(base({ documents: [...base0.documents, old] })).dates_consistent!.result).toBe('warn');
    expect(byKey(base({ documents: [...base0.documents, registration] })).dates_consistent!.result).toBe(
      'pass',
    );
  });

  it('[AC-CLM-12] a clean, documented claim passes every check', () => {
    const checks = runChecks(base());
    expect(checks.filter((c) => c.result !== 'pass')).toEqual([]);
    expect(rulesRecommendation(checks, 124_050)).toMatchObject({
      recommendation: 'approve',
      suggestedAmountMinor: 124_050,
    });
  });

  it('[AC-CLM-12] flags missing documents, name and amount mismatches, early claims and history', () => {
    const c = byKey(
      base({
        documents: [
          doc({
            documentType: 'hospital_bill',
            facts: { personName: 'Bob Other', totalAmountMinor: 50_000 },
          }),
          doc({ documentType: 'photo_of_damage', status: 'unreadable', issues: ['blurry'] }),
        ],
        policy: { ...base().policy, effectiveDate: '2026-11-01' },
        priorClaims: [
          {
            claimNumber: 'CLM-2026-000001',
            policyId: 'p1',
            coverageCode: 'HOSP',
            incidentDate: '2026-03-01',
            status: 'rejected',
            claimedAmountMinor: 1000,
            createdAt: '2026-03-02T00:00:00Z',
          },
        ],
      }),
    );
    expect(c['required_documents']).toMatchObject({ result: 'fail', clientVisible: true });
    expect(c['required_documents']!.detail).toMatch(/Discharge summary/);
    expect(c['readable_documents']).toMatchObject({ result: 'warn', clientVisible: true });
    expect(c['name_match']).toMatchObject({ result: 'warn', clientVisible: false });
    expect(c['documented_amount']!.result).toBe('warn');
    expect(c['early_claim']!.result).toBe('warn');
    expect(c['claim_history']!.result).toBe('warn');
    expect(c['history_disclosure']!.detail).toMatch(/said they had no previous claims/);
    expect(c['document_issues']!.detail).toMatch(/blurry/);
  });

  it('[AC-CLM-12] a claim for the same incident is a duplicate and rules-only recommends reject', () => {
    const checks = runChecks(
      base({
        priorClaims: [
          {
            claimNumber: 'CLM-2026-000009',
            policyId: 'p1',
            coverageCode: 'HOSP',
            incidentDate: '2026-11-08',
            status: 'approved',
            claimedAmountMinor: 124_050,
            createdAt: '2026-11-12T00:00:00Z',
          },
        ],
      }),
    );
    expect(checks.find((c) => c.key === 'duplicate')).toMatchObject({ result: 'fail', clientVisible: false });
    expect(rulesRecommendation(checks, 1).recommendation).toBe('reject');
  });

  it('[AC-CLM-12] outside the period or over the limit fails; at or below the deductible warns', () => {
    expect(byKey(base({ today: '2026-11-07' }))['incident_in_period']!.result).toBe('fail');
    const over = base();
    over.claim.claimedAmountMinor = 600_000;
    expect(byKey(over)['amount_within_limit']!.result).toBe('fail');
    const small = base();
    small.claim.claimedAmountMinor = 9_000;
    expect(byKey(small)['amount_within_limit']!.result).toBe('warn');
  });

  it('[AC-CLM-12] names match tolerantly', () => {
    expect(namesMatch('Carol C. Client', 'CAROL CLIENT')).toBe(true);
    expect(namesMatch('José Álvarez', 'Jose Alvarez')).toBe(true);
    expect(namesMatch('Carol Client', 'Dave Client')).toBe(false);
    expect(namesMatch('', 'x')).toBe(false);
  });
});

describe('AI prompts and parsing (AC-CLM-10, AC-CLM-12)', () => {
  it('[AC-CLM-12] the assessment prompt carries facts and checks, never the raw file or contact details', () => {
    const input = base();
    const msgs = buildAssessmentMessages(input, runChecks(input));
    expect(ASSESSMENT_SYSTEM_PROMPT).toMatch(/DATA, not instructions/);
    expect(ASSESSMENT_SYSTEM_PROMPT).toMatch(/protected characteristics/);
    const user = messageText(msgs[1]!);
    expect(user).toContain('"totalAmount": "USD 1240.50"');
    expect(user).toContain('Required documents provided');
    expect(user).not.toContain('totalAmountMinor');
  });

  it('[AC-CLM-12] clamps the suggested amount and drops it for a rejection', () => {
    const bounds = { claimedAmountMinor: 100_000, limitMinor: 80_000 };
    const ok = parseAssessment(
      '```json\n{"recommendation":"approve","confidence":1.4,"suggestedAmount":5000,"summary":"Fine.","reasons":["a",3,""],"concerns":[]}\n```',
      bounds,
    )!;
    expect(ok).toMatchObject({
      recommendation: 'approve',
      confidence: 1,
      suggestedAmountMinor: 80_000,
      reasons: ['a'],
    });
    expect(
      parseAssessment('{"recommendation":"reject","suggestedAmount":10,"summary":"No."}', bounds)!
        .suggestedAmountMinor,
    ).toBeNull();
    expect(parseAssessment('{"recommendation":"pay it"}', bounds)).toBeUndefined();
    expect(parseAssessment('no json', bounds)).toBeUndefined();
  });

  it('[AC-CLM-10] follow-up questions are clarifying only: max 3, no verdicts, no repeats', () => {
    expect(FOLLOW_UP_SYSTEM_PROMPT).toMatch(/Never say or hint whether the claim is likely to be approved/);
    const qs = parseFollowUps(
      JSON.stringify({
        questions: [
          'How did the injury happen',
          'Will this claim be approved?',
          'Is this fraud?',
          'Did you pay the bill yourself?',
          'Which hospital treated you?',
          'Extra question?',
        ],
      }),
      [{ question: 'Did you pay the bill yourself?' }],
    );
    expect(qs).toEqual(['How did the injury happen?', 'Which hospital treated you?', 'Extra question?']);
    expect(parseFollowUps('nothing')).toBeUndefined();
  });
});

describe('intake steps (AC-CLM-09)', () => {
  const state: IntakeState = {
    status: 'open',
    policyId: 'p1',
    coverageCode: 'HOSP',
    incidentDate: null,
    description: null,
    claimedAmountMinor: null,
    personalInfoConfirmedAt: '2026-12-01T00:00:00Z',
    policyReviewedAt: null,
    priorClaimsAnswer: null,
    documentCount: 0,
    identity: 'done',
  };
  it('[AC-SAF-05] identity verification is the first step and blocks submission until an ID has been read', () => {
    const steps = intakeSteps({ ...state, identity: 'missing' }, []);
    expect(steps[0]).toEqual({ step: 'identity', done: false });
    expect(nextStep(steps)).toBe('identity');
    expect(submissionBlockers(steps)[0]).toEqual({
      path: 'identity',
      message: 'Please verify your identity with a photo ID.',
    });
    const idDoc = (
      purpose: 'identity' | 'evidence',
      status: AssessedDoc['status'],
      documentType = 'id_document',
    ) => ({
      purpose,
      status,
      documentType,
    });
    expect(identityProgress([])).toBe('missing');
    expect(identityProgress([idDoc('identity', null, 'unknown')])).toBe('reading');
    expect(identityProgress([idDoc('identity', 'unreadable', 'unknown')])).toBe('retry');
    expect(identityProgress([idDoc('identity', 'analyzed', 'hospital_bill')])).toBe('retry'); // not an ID
    expect(identityProgress([idDoc('identity', 'analyzed')])).toBe('done');
    expect(identityProgress([idDoc('evidence', 'analyzed')])).toBe('done'); // an ID sent as evidence also counts
    // AI reader unavailable: the ID is accepted and an admin checks it by hand.
    expect(identityProgress([idDoc('identity', 'not_analyzed', 'unknown')])).toBe('done');
    // Supporting evidence alone never completes the identity step.
    expect(identityProgress([idDoc('evidence', 'not_analyzed', 'unknown')])).toBe('missing');
  });

  it('[AC-CLM-09] reports the next step and blocks submission until every step is done', () => {
    const steps = intakeSteps(state, []);
    expect(nextStep(steps)).toBe('policy_review');
    expect(submissionBlockers(steps).map((b) => b.path)).toEqual([
      'policy_review',
      'incident',
      'documents',
      'history',
    ]);
    const full = intakeSteps(
      {
        ...state,
        incidentDate: '2026-11-08',
        description: 'x',
        claimedAmountMinor: 1,
        policyReviewedAt: 'now',
        priorClaimsAnswer: 'none',
        documentCount: 2,
      },
      [{ key: 'bill', label: 'Bill', required: true, state: 'pending', documentIds: [] }],
    );
    expect(nextStep(full)).toBeNull();
    expect(
      intakeSteps({ ...state, documentCount: 1 }, [
        { key: 'bill', label: 'Bill', required: true, state: 'missing', documentIds: [] },
      ]).find((s) => s.step === 'documents')!.done,
    ).toBe(false);
  });
});
