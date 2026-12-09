import { describe, expect, it } from 'vitest';
import { detectIntent } from '../agents/assistant-basic.js';
import { extractJson, isTransientModelError } from '../llm.js';
import { fraudSignals, guardFraudAnswer, levelOf, namesMatch, scoreOf, type FraudInput } from './fraud.js';
import {
  guardPolicyAnswer,
  rulesRecommendation,
  runPolicyChecks,
  type PolicyReviewInput,
} from './policy-review.js';

const policyInput = (
  o: Partial<PolicyReviewInput['history']> = {},
  flags: string[] = [],
): PolicyReviewInput => ({
  policy: {
    policyNumber: 'POL-2026-000001',
    productName: 'Auto',
    productLine: 'auto',
    premiumMinor: 60000,
    currency: 'USD',
    underwritingFlags: flags,
  },
  product: { basePremiumMinor: 50000, status: 'active', termMonths: 12 },
  client: { profileComplete: true, accountStatus: 'active' },
  history: {
    otherOpenPolicies: [],
    sameProductOpen: 0,
    cancelledForNonPayment: 0,
    activePolicies: 0,
    failedPayments90d: 0,
    claims12m: 0,
    rejectedClaims12m: 0,
    paidClaims12m: 0,
    overdueInvoices: 0,
    ...o,
  },
});

describe('Policy Approval rules', () => {
  it('[AC-AGT-02] a clean application passes every check and is recommended for approval', () => {
    const checks = runPolicyChecks(policyInput());
    expect(checks.every((c) => c.outcome === 'pass')).toBe(true);
    expect(rulesRecommendation(checks)).toEqual({ recommendation: 'approve', confidence: 0.8 });
  });

  it('[AC-AGT-02] payment and claim problems become warnings; two warnings need more information', () => {
    const checks = runPolicyChecks(policyInput({ cancelledForNonPayment: 1, claims12m: 4 }));
    expect(checks.filter((c) => c.outcome === 'warn').map((c) => c.code)).toEqual([
      'payment_history',
      'claim_history',
    ]);
    expect(rulesRecommendation(checks).recommendation).toBe('needs_more_info');
  });

  it('[AC-AGT-03] the model can never approve past a failed check', () => {
    const i = policyInput();
    i.client.accountStatus = 'suspended';
    const checks = runPolicyChecks(i);
    const g = guardPolicyAnswer(
      {
        recommendation: 'approve',
        confidence: 0.95,
        summary: 'ok',
        reasons: [],
        concerns: [],
        missingInformation: [],
      },
      checks,
    );
    expect(g.ok && g.result.recommendation).toBe('needs_more_info');
  });

  it('[AC-AGT-03] output containing a secret is rejected', () => {
    const g = guardPolicyAnswer(
      {
        recommendation: 'approve',
        confidence: 0.9,
        summary: 'password=hunter22secret',
        reasons: [],
        concerns: [],
        missingInformation: [],
      },
      [],
    );
    expect(g).toEqual({ ok: false, problem: 'unsafe_output' });
  });
});

const fraudInput = (o: Partial<FraudInput> = {}): FraudInput => ({
  claim: {
    claimNumber: 'CLM-2026-000001',
    coverageCode: 'COLL',
    incidentDate: '2026-06-01',
    claimedAmountMinor: 100000,
    currency: 'USD',
    submittedAt: '2026-06-05T10:00:00Z',
  },
  policy: { effectiveDate: '2026-01-01', coverageLimitMinor: 1000000, productLine: 'auto' },
  clientName: 'Carol Client',
  documents: [
    {
      documentId: 'd1',
      fileName: 'a.pdf',
      sha256: 'x',
      analysisStatus: 'analyzed',
      documentType: 'repair_estimate',
      facts: { totalAmountMinor: 100000, personName: 'carol CLIENT' },
      embeddedInstructions: false,
    },
  ],
  duplicates: { otherClients: 0, otherClaims: 0 },
  history: { claims12m: 0, rejectedClaims12m: 0 },
  ...o,
});

describe('Fraud Check rules', () => {
  it('[AC-AGT-05] a normal claim has no warning signs', () => {
    expect(fraudSignals(fraudInput())).toEqual([]);
    expect(levelOf(0)).toBe('low');
  });

  it('[AC-AGT-05] incident before cover and frequent claims are scored; levels follow the score', () => {
    const s = fraudSignals(
      fraudInput({
        claim: { ...fraudInput().claim, incidentDate: '2025-12-20' },
        history: { claims12m: 5, rejectedClaims12m: 2 },
      }),
    );
    expect(s.map((x) => x.code)).toEqual(['incident_before_cover', 'frequent_claims', 'rejected_claims']);
    expect(scoreOf(s)).toBe(75);
    expect(levelOf(75)).toBe('high');
    expect(levelOf(30)).toBe('medium');
  });

  it('[AC-AGT-05] names match loosely (case, order, accents, middle names)', () => {
    expect(namesMatch('Carol Client', 'CLIENT, carol')).toBe(true);
    expect(namesMatch('José Álvarez', 'Jose Maria Alvarez')).toBe(true);
    expect(namesMatch('Carol Client', 'Dave Client')).toBe(false);
  });

  it('[AC-AGT-07] the model may raise the risk level but never lower it', () => {
    const s = [{ code: 'x', weight: 35, detail: 'd' }];
    const up = guardFraudAnswer({ riskLevel: 'high', summary: 's', concerns: [], recommendedActions: [] }, s);
    expect(up.ok && up.result.riskLevel).toBe('high');
    const down = guardFraudAnswer(
      { riskLevel: 'low', summary: 's', concerns: [], recommendedActions: [] },
      s,
    );
    expect(down.ok && down.result.riskLevel).toBe('medium');
  });
});

describe('Assistant basic mode and model helpers', () => {
  it('[AC-AGT-11] recognises common questions', () => {
    expect(detectIntent('status of clm-2026-000012?')).toEqual({ kind: 'claim', number: 'CLM-2026-000012' });
    expect(detectIntent('show POL-2026-000003')).toEqual({ kind: 'policy', number: 'POL-2026-000003' });
    expect(detectIntent('why is my bill unpaid')).toEqual({ kind: 'invoices' });
    expect(detectIntent('which travel products do you offer')).toEqual({ kind: 'products', line: 'travel' });
    expect(detectIntent('my rejected claims')).toEqual({ kind: 'claims', status: 'rejected' });
    expect(detectIntent('my active policies')).toEqual({ kind: 'policies', status: 'active' });
    expect(detectIntent('good morning')).toEqual({ kind: 'help' });
  });

  it('[AC-AGT-03] extracts JSON from fenced or chatty replies and classifies transient errors', () => {
    expect(extractJson('Here:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('{"a": {"b": 2}} thanks')).toEqual({ a: { b: 2 } });
    expect(extractJson('no json')).toBeUndefined();
    expect(isTransientModelError({ status: 429 })).toBe(true);
    expect(isTransientModelError({ status: 400 })).toBe(false);
    expect(isTransientModelError(new Error('Request timed out'))).toBe(true);
  });
});
