// E2E journey: carol files a claim through the guided intake (via the gateway), the evidence is read, the claim is
// assessed for the admins, carol never sees the verdict, and the admin's own decision is final and recorded.
// No AI is configured here, so documents come back "not_analyzed" and the assessment is the rules-only result.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client, Json } from './client.js';
import { activePolicy, expectEventContracts, loginAs, ok, USERS } from './helpers.js';
import { startStack, stopStack, type Stack } from './stack.js';

let stack: Stack;
let carol: Client;
let admin: Client;
let dave: Client;
let policyId: string;
let intakeId: string;
let claimId: string;
let claimNumber: string;

beforeAll(async () => {
  stack = await startStack();
  carol = await loginAs(stack, 'carol');
  admin = await loginAs(stack, 'admin');
  dave = await loginAs(stack, 'dave');
  policyId = await activePolicy(stack, carol, admin);
}, 120_000);
afterAll(() => stopStack(stack));

const today = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('guided claim intake', () => {
  it('[AC-CLM-09][AC-CLM-10] carol answers each step and gets a checklist tailored to her auto policy', async () => {
    const policy = ok(await carol.get(`/api/v1/policies/${policyId}`));
    const coverageCode = policy.coverages[0].code as string;
    const created = ok(await carol.post('/api/v1/claim-intakes', { policyId }), 201);
    intakeId = created.id;
    let intake: Json = ok(await carol.patch(`/api/v1/claim-intakes/${intakeId}`, { coverageCode }));
    // Step 1 is identity (KYC, AC-SAF-05): carol uploads her photo ID before anything else.
    expect(intake).toMatchObject({
      productLine: 'auto',
      nextStep: 'identity',
      identity: { progress: 'missing' },
    });
    const photoId = ok(
      await carol.upload(
        '/api/v1/documents',
        { kind: 'claim_evidence', relatedId: intakeId },
        { name: 'photo-id.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n% id\n%%EOF\n') },
      ),
      201,
    );
    await stack.settle();
    intake = ok(
      await carol.post(`/api/v1/claim-intakes/${intakeId}/documents`, {
        documentId: photoId.id,
        purpose: 'identity',
      }),
      201,
    );
    expect(intake).toMatchObject({ nextStep: 'identity', identity: { progress: 'reading', kyc: null } });
    expect(await stack.workers.analyzeDocuments()).toBe(1);
    await stack.settle();
    // No AI reader here: the ID is accepted and the KYC check is left for an admin to do by hand.
    intake = ok(await carol.get(`/api/v1/claim-intakes/${intakeId}`));
    expect(intake).toMatchObject({ nextStep: 'personal_info', identity: { progress: 'done' } });
    expect(intake.identity.kyc.status).toBe('needs_manual_review');
    expect((intake.checklist as Json[]).map((c) => c.key)).toEqual([
      'estimate',
      'photos',
      'registration',
      'police',
      'id', // optional photo ID for the identity (KYC) check, AC-SAF-05
    ]);

    intake = ok(
      await carol.patch(`/api/v1/claim-intakes/${intakeId}`, {
        personalInfoConfirmed: true,
        policyReviewed: true,
        incidentDate: today(),
        description: 'A delivery van reversed into my parked car.',
        claimedAmountMinor: 90_000,
      }),
    );
    expect(intake.nextStep).toBe('documents');

    for (const name of ['estimate.pdf', 'photos.pdf', 'registration.pdf']) {
      const doc = ok(
        await carol.upload(
          '/api/v1/documents',
          { kind: 'claim_evidence', relatedId: intakeId },
          { name, type: 'application/pdf', data: Buffer.from(`%PDF-1.4\n% ${name}\n%%EOF\n`) },
        ),
        201,
      );
      await stack.settle();
      ok(await carol.post(`/api/v1/claim-intakes/${intakeId}/documents`, { documentId: doc.id }), 201);
    }
    // Not read yet: requirements stay "pending", never "missing".
    intake = ok(await carol.get(`/api/v1/claim-intakes/${intakeId}`));
    expect(
      (intake.documents as Json[])
        .filter((d) => d.purpose === 'evidence')
        .every((d) => d.readStatus === 'reading'),
    ).toBe(true);

    expect(await stack.workers.analyzeDocuments()).toBe(3);
    await stack.settle();
    intake = ok(await carol.get(`/api/v1/claim-intakes/${intakeId}`));
    expect((intake.documents as Json[]).map((d) => d.readStatus)).toEqual([
      'not_analyzed',
      'not_analyzed',
      'not_analyzed',
      'not_analyzed',
    ]);
    expect(intake.nextStep).toBe('history');

    intake = ok(await carol.patch(`/api/v1/claim-intakes/${intakeId}`, { priorClaimsAnswer: 'none' }));
    expect(intake.nextStep).toBeNull();

    // Other clients cannot see the draft.
    expect((await dave.get(`/api/v1/claim-intakes/${intakeId}`)).status).toBe(404);
  });

  it('[AC-CLM-10][AC-CLM-09] the readiness check has no verdict, and submit is idempotent', async () => {
    const check = ok(await carol.post(`/api/v1/claim-intakes/${intakeId}/check`));
    expect(check).toMatchObject({ ready: true, blockers: [], assistant: 'unavailable' });
    expect(JSON.stringify(check)).not.toMatch(/recommendation|needs_more_info/);

    const submitted = ok(
      await carol.post(`/api/v1/claim-intakes/${intakeId}/submit`, { declaration: true }),
      201,
    );
    claimId = submitted.claimId;
    claimNumber = submitted.claimNumber;
    const again = await carol.post(`/api/v1/claim-intakes/${intakeId}/submit`, { declaration: true });
    expect(again.status).toBe(200);
    expect(again.body.claimId).toBe(claimId);
    await stack.settle();

    const claim = ok(await carol.get(`/api/v1/claims/${claimId}`));
    expect(claim).toMatchObject({ status: 'submitted', policyId, claimedAmountMinor: 90_000 });
    expect(claim.evidence).toHaveLength(4); // the photo ID and the three supporting documents
  });

  it('[AC-CLM-12][AC-CLM-14] the claim is assessed for the admins, who are notified', async () => {
    expect(await stack.workers.assessClaims()).toBe(1);
    await stack.settle();
    const assessment = ok(await admin.get(`/api/v1/claims/${claimId}/assessment`));
    expect(assessment).toMatchObject({ claimNumber, status: 'unavailable', claimStatus: 'submitted' });
    expect(['approve', 'needs_more_info']).toContain(assessment.recommendation);
    expect((assessment.checks as Json[]).length).toBeGreaterThan(5);

    const queue = ok(await admin.get('/api/v1/claim-assessments?claimStatus=open'));
    expect((queue.data as Json[]).some((a) => a.claimId === claimId)).toBe(true);

    const notes = ok(await admin.get('/api/v1/notifications?channel=in_app&pageSize=50'));
    const mine = (notes.data as Json[]).filter((n) => JSON.stringify(n).includes(claimNumber));
    expect(mine.length).toBeGreaterThanOrEqual(2); // new claim + assessment ready
  });

  it('[AC-CLM-13] carol and her agent never see the assessment', async () => {
    expect((await carol.get(`/api/v1/claims/${claimId}/assessment`)).status).toBe(404);
    const alice = await loginAs(stack, 'alice');
    expect((await alice.get(`/api/v1/claims/${claimId}/assessment`)).status).toBe(404);
    expect((await carol.get('/api/v1/claim-assessments')).status).toBe(404);
    const notes = ok(await carol.get('/api/v1/notifications?pageSize=50'));
    expect(JSON.stringify(notes.data)).not.toMatch(/recommend/i);
  });

  it('[AC-CLM-15] the admin decides; the decision is recorded beside the AI recommendation', async () => {
    ok(await admin.post(`/api/v1/claims/${claimId}/assign`, { assessorId: USERS.admin.id }));
    const decided = ok(
      await admin.post(`/api/v1/claims/${claimId}/decision`, {
        decision: 'reject',
        reason: 'The van driver’s insurer is liable for this damage.',
      }),
    );
    expect(decided.status).toBe('rejected');
    await stack.settle();
    const assessment = ok(await admin.get(`/api/v1/claims/${claimId}/assessment`));
    expect(assessment).toMatchObject({ adminDecision: 'reject', decidedBy: USERS.admin.id });
    expect(assessment.followedAi).toBe(
      assessment.recommendation === 'reject' ? true : assessment.recommendation === 'approve' ? false : null,
    );
    await expectEventContracts(stack);
  });
});
