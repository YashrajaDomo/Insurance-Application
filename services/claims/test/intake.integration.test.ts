// Integration tests for the AI claim intake and the advisory assessment: the guided draft, tailored documents,
// access rules, idempotent submit, the assessor (AI, retries, rules-only fallback) and the admin's final decision.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AiError } from '@insurance/service-kit';
import { isoDate, setup, USERS, type Harness, type UserKey } from './helpers.js';
import { FakeAi } from './fake-ai.js';

let h: Harness;
let ai: FakeAi;
beforeAll(async () => {
  ai = new FakeAi();
  h = await setup({ ai });
  await h.customerUpdated('carol', 'Carol Client');
});
afterAll(() => h.close());
beforeEach(() => {
  ai.fail = undefined;
  ai.configured = true;
});

type Body = Record<string, unknown> & { [k: string]: unknown };
const AUTO_DOCS = ['repair_estimate', 'photo_of_damage', 'vehicle_registration'] as const;

async function newIntake(as: UserKey = 'carol', client: UserKey = 'carol', coverageCode = 'COLL') {
  const policy = await h.activatePolicy(USERS[client].userId);
  const created = await h.call(
    'POST',
    '/v1/claim-intakes',
    as,
    as === client ? {} : { clientId: USERS[client].userId },
  );
  expect(created.status).toBe(201);
  const id = created.body!.id as string;
  const res = await h.call('PATCH', `/v1/claim-intakes/${id}`, as, {
    policyId: policy.policyId,
    coverageCode,
  });
  expect(res.status).toBe(200);
  return { id, policy };
}

async function attach(id: string, client: UserKey, documentType: string | null, facts: object = {}) {
  const documentId = await h.uploadDocument(USERS[client].userId, 'claim_evidence', id);
  if (documentType) await h.analyzeDocument(documentId, USERS[client].userId, documentType, facts);
  const res = await h.call('POST', `/v1/claim-intakes/${id}/documents`, client, { documentId });
  expect(res.status).toBe(201);
  return documentId;
}

/** Step 1 (KYC, AC-SAF-05): the client's photo ID, read by the document reader. */
async function attachId(id: string, client: UserKey = 'carol', name = 'Carol Client') {
  const documentId = await h.uploadDocument(USERS[client].userId, 'claim_evidence', id);
  await h.analyzeDocument(documentId, USERS[client].userId, 'id_document', {
    personName: name,
    expiryDate: isoDate(900),
  });
  const res = await h.call('POST', `/v1/claim-intakes/${id}/documents`, client, {
    documentId,
    purpose: 'identity',
  });
  expect(res.status).toBe(201);
  return res.body as Body;
}

/** An intake with every step done, ready to submit. */
async function readyIntake(client: UserKey = 'carol') {
  const { id, policy } = await newIntake(client, client);
  await attachId(id, client);
  await h.call('PATCH', `/v1/claim-intakes/${id}`, client, {
    personalInfoConfirmed: true,
    policyReviewed: true,
    incidentDate: isoDate(-5),
    description: 'Rear-ended at a traffic light',
    claimedAmountMinor: 250_000,
    priorClaimsAnswer: 'none',
  });
  for (const type of AUTO_DOCS) {
    await attach(id, client, type, {
      personName: 'Carol Client',
      documentDate: isoDate(-4),
      ...(type === 'repair_estimate' ? { totalAmountMinor: 250_000, currency: 'USD' } : {}),
    });
  }
  return { id, policy };
}

async function submit(id: string, as: UserKey = 'carol') {
  return h.call('POST', `/v1/claim-intakes/${id}/submit`, as, { declaration: true });
}

const sql = <T>(q: string, p: unknown[] = []) => h.runtime.db.query<T>(q, p);

describe('guided intake', () => {
  it('[AC-CLM-09] walks the steps and reports the next one', async () => {
    const { id } = await newIntake();
    let dto = (await h.call('GET', `/v1/claim-intakes/${id}`, 'carol')).body as Body;
    expect(dto).toMatchObject({
      status: 'open',
      productLine: 'auto',
      coverageName: 'Collision',
      coverageLimitMinor: 1_000_000,
      deductibleMinor: 50_000,
      nextStep: 'identity',
      identity: { progress: 'missing', kyc: null },
    });
    // Step 1: identity. Once the ID is read the KYC result is shown, and the claim moves on.
    dto = await attachId(id);
    expect(dto.nextStep).toBe('personal_info');
    expect(dto.identity).toMatchObject({ progress: 'done', kyc: { status: expect.any(String) } });
    expect((dto.documents as Body[])[0]).toMatchObject({ purpose: 'identity', documentType: 'id_document' });
    // The ID is not supporting evidence: the documents step still needs the claim's own documents.
    expect((dto.steps as Body[]).find((s) => s.step === 'documents')).toMatchObject({ done: false });
    const res = await h.call('PATCH', `/v1/claim-intakes/${id}`, 'carol', {
      personalInfoConfirmed: true,
      policyReviewed: true,
    });
    dto = res.body as Body;
    expect(dto.nextStep).toBe('incident');
    expect(res.headers.etag).toBe(`"${dto.version as number}"`);
    // Optimistic concurrency with If-Match.
    const stale = await h.call(
      'PATCH',
      `/v1/claim-intakes/${id}`,
      'carol',
      { description: 'x' },
      { 'if-match': '"1"' },
    );
    expect(stale.status).toBe(409);
  });

  it('[AC-CLM-10] tailors the document checklist to the policy line and coverage', async () => {
    const coll = await newIntake();
    const checklist = (await h.call('GET', `/v1/claim-intakes/${coll.id}`, 'carol')).body!
      .checklist as Body[];
    expect(checklist.map((c) => c.key)).toEqual(['estimate', 'photos', 'registration', 'police', 'id']);
    const theft = await newIntake('carol', 'carol', 'THEFT');
    const theftList = (await h.call('GET', `/v1/claim-intakes/${theft.id}`, 'carol')).body!
      .checklist as Body[];
    expect(theftList.filter((c) => c.required).map((c) => c.key)).toEqual(['police', 'registration']);

    // A document still being read leaves requirements pending, a classified one satisfies its requirement.
    await attach(coll.id, 'carol', null);
    let dto = (await h.call('GET', `/v1/claim-intakes/${coll.id}`, 'carol')).body as Body;
    expect((dto.checklist as Body[])[0]!.state).toBe('pending');
    expect((dto.documents as Body[])[0]!.readStatus).toBe('reading');
    await attach(coll.id, 'carol', 'repair_estimate', { totalAmountMinor: 120_000, currency: 'USD' });
    dto = (await h.call('GET', `/v1/claim-intakes/${coll.id}`, 'carol')).body as Body;
    expect((dto.checklist as Body[]).find((c) => c.key === 'estimate')!.state).toBe('satisfied');
    expect((dto.documents as Body[])[1]).toMatchObject({
      documentType: 'repair_estimate',
      totalAmountMinor: 120_000,
    });
  });

  it('[AC-CLM-10] the readiness check shows client-visible checks and follow-ups, never a verdict', async () => {
    ai.followUps = [
      JSON.stringify({ questions: ['Was anyone injured in the collision?', 'Will this claim be approved?'] }),
    ];
    const { id } = await readyIntake();
    const res = await h.call('POST', `/v1/claim-intakes/${id}/check`, 'carol');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ready: true, blockers: [], assistant: 'ai' });
    expect(res.body!.followUps).toEqual(['Was anyone injured in the collision?']);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/recommendation|needs_more_info|name_match|claim_history|duplicate/);
    for (const c of res.body!.checks as Body[]) {
      expect([
        'policy_active',
        'incident_in_period',
        'amount_within_limit',
        'required_documents',
        'readable_documents',
        'identity',
      ]).toContain(c.key);
    }
    expect(ai.calls.at(-1)!.options).toEqual({ json: true });

    const answered = await h.call('PATCH', `/v1/claim-intakes/${id}`, 'carol', {
      followUpAnswers: [{ question: 'Was anyone injured in the collision?', answer: 'No, nobody was hurt.' }],
    });
    expect(answered.body!.followUps).toEqual([
      { question: 'Was anyone injured in the collision?', answer: 'No, nobody was hurt.' },
    ]);
    const unknown = await h.call('PATCH', `/v1/claim-intakes/${id}`, 'carol', {
      followUpAnswers: [{ question: 'Something else?', answer: 'x' }],
    });
    expect(unknown.status).toBe(400);
  });

  it('[AC-CLM-10] the readiness check works without AI', async () => {
    ai.configured = false;
    const { id } = await readyIntake();
    const before = ai.calls.length;
    const res = await h.call('POST', `/v1/claim-intakes/${id}/check`, 'carol');
    expect(res.body).toMatchObject({ ready: true, assistant: 'unavailable', followUps: [] });
    expect(ai.calls.length).toBe(before);
  });

  it('[AC-CLM-09] submit creates an ordinary claim with the evidence and is idempotent', async () => {
    const { id, policy } = await readyIntake();
    const res = await submit(id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'submitted' });
    expect(res.body!.claimNumber).toMatch(/^CLM-\d{4}-\d{6}$/);
    const claimId = res.body!.claimId as string;
    const claim = (await h.call('GET', `/v1/claims/${claimId}`, 'carol')).body as Body;
    expect(claim).toMatchObject({
      status: 'submitted',
      policyId: policy.policyId,
      claimedAmountMinor: 250_000,
    });
    expect(claim.evidence as Body[]).toHaveLength(4); // the photo ID and the three supporting documents
    const events = (await h.producedEvents()).filter(
      (e) => e.aggregateId === claimId && e.eventType === 'ClaimSubmitted',
    );
    expect(events).toHaveLength(1);

    const again = await submit(id);
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body!.claimId).toBe(claimId);
    expect(
      (await h.producedEvents()).filter((e) => e.eventType === 'ClaimSubmitted' && e.aggregateId === claimId),
    ).toHaveLength(1);
    expect((await h.call('PATCH', `/v1/claim-intakes/${id}`, 'carol', { description: 'late' })).status).toBe(
      409,
    );
  });

  it('[AC-CLM-09] submit is blocked until every step is done', async () => {
    const { id } = await newIntake();
    const res = await submit(id);
    expect(res.status).toBe(400);
    const paths = (res.body!.errors as { path: string }[]).map((e) => e.path);
    expect(paths).toEqual(['identity', 'personal_info', 'policy_review', 'incident', 'documents', 'history']);
    expect((await h.call('POST', `/v1/claim-intakes/${id}/submit`, 'carol', {})).status).toBe(400);
  });

  it('[AC-CLM-09] an abandoned intake cannot be changed or submitted', async () => {
    const { id } = await newIntake();
    expect((await h.call('POST', `/v1/claim-intakes/${id}/abandon`, 'carol')).body!.status).toBe('abandoned');
    expect((await h.call('PATCH', `/v1/claim-intakes/${id}`, 'carol', { description: 'x' })).status).toBe(
      409,
    );
    expect((await submit(id)).status).toBe(409);
  });

  it("[AC-CLM-16] documents must be this client's claim evidence for this intake", async () => {
    const { id } = await newIntake();
    const other = await h.uploadDocument(USERS.dave.userId, 'claim_evidence', id);
    expect(
      (await h.call('POST', `/v1/claim-intakes/${id}/documents`, 'carol', { documentId: other })).status,
    ).toBe(409);
    const missing = await h.call('POST', `/v1/claim-intakes/${id}/documents`, 'carol', {
      documentId: randomUUID(),
    });
    expect(missing.status).toBe(409);
    const policyDoc = await h.uploadDocument(USERS.carol.userId, 'policy_document');
    expect(
      (await h.call('POST', `/v1/claim-intakes/${id}/documents`, 'carol', { documentId: policyDoc })).status,
    ).toBe(400);
    const forOther = await h.uploadDocument(USERS.carol.userId, 'claim_evidence', randomUUID());
    expect(
      (await h.call('POST', `/v1/claim-intakes/${id}/documents`, 'carol', { documentId: forOther })).status,
    ).toBe(400);

    const ok = await attach(id, 'carol', 'photo_of_damage');
    const removed = await h.call('DELETE', `/v1/claim-intakes/${id}/documents/${ok}`, 'carol');
    expect(removed.status).toBe(200);
    expect(removed.body!.documents).toEqual([]);
    expect((await h.call('DELETE', `/v1/claim-intakes/${id}/documents/${ok}`, 'carol')).status).toBe(404);
  });

  it("[AC-CLM-16] clients see their own intakes, agents their clients', admins read only", async () => {
    const { id } = await newIntake();
    expect((await h.call('GET', `/v1/claim-intakes/${id}`, 'dave')).status).toBe(404);
    expect((await h.call('PATCH', `/v1/claim-intakes/${id}`, 'dave', { description: 'x' })).status).toBe(404);
    expect((await h.call('GET', `/v1/claim-intakes/${id}`, 'bob')).status).toBe(404);
    expect(
      (await h.call('PATCH', `/v1/claim-intakes/${id}`, 'alice', { description: 'Filed by agent' })).status,
    ).toBe(200);
    expect((await h.call('GET', `/v1/claim-intakes/${id}`, 'admin')).status).toBe(200);
    expect((await h.call('PATCH', `/v1/claim-intakes/${id}`, 'admin', { description: 'x' })).status).toBe(
      403,
    );
    expect(
      (await h.call('POST', '/v1/claim-intakes', 'admin', { clientId: USERS.carol.userId })).status,
    ).toBe(403);
    expect((await h.call('POST', '/v1/claim-intakes', 'alice', {})).status).toBe(400);
    expect((await h.call('POST', '/v1/claim-intakes', 'bob', { clientId: USERS.carol.userId })).status).toBe(
      404,
    );
    expect((await h.call('POST', '/v1/claim-intakes', 'dave', { clientId: USERS.carol.userId })).status).toBe(
      404,
    );
    const daveOwn = await h.call('GET', '/v1/claim-intakes', 'dave');
    expect((daveOwn.body!.data as Body[]).every((i) => i.clientId === USERS.dave.userId)).toBe(true);
    const byAgent = await newIntake('alice', 'carol');
    expect((await h.call('GET', `/v1/claim-intakes/${byAgent.id}`, 'carol')).body!.createdBy).toBe(
      USERS.alice.userId,
    );
    // Another client's policy cannot be used.
    const davePolicy = await h.activatePolicy(USERS.dave.userId);
    expect(
      (await h.call('PATCH', `/v1/claim-intakes/${id}`, 'carol', { policyId: davePolicy.policyId })).status,
    ).toBe(400);
  });

  it('[AC-CLM-14] admins list the intakes in progress', async () => {
    const { id } = await newIntake();
    const res = await h.call('GET', '/v1/claim-intakes?status=open', 'admin');
    expect((res.body!.data as Body[]).some((i) => i.id === id)).toBe(true);
  });
});

describe('AI assessment', () => {
  async function submitted() {
    const { id } = await readyIntake();
    return (await submit(id)).body!.claimId as string;
  }
  const assessment = async (claimId: string) =>
    (
      await sql<Record<string, unknown>>('SELECT * FROM claim_assessments WHERE claim_id = $1', [claimId])
    )[0]!;
  const makeDue = (claimId: string) =>
    sql('UPDATE claim_assessments SET next_attempt_at = now() WHERE claim_id = $1', [claimId]);

  it('[AC-CLM-12] assesses a submitted claim with the AI and emits ClaimAssessed', async () => {
    const claimId = await submitted();
    expect((await assessment(claimId)).status).toBe('queued');
    await h.assessor.runOnce();
    const res = await h.call('GET', `/v1/claims/${claimId}/assessment`, 'admin');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'completed',
      recommendation: 'approve',
      confidence: 0.82,
      suggestedAmountMinor: 250_000,
      claimStatus: 'submitted',
      adminDecision: null,
    });
    const checks = res.body!.checks as Body[];
    expect(checks.map((c) => c.key)).toEqual(
      expect.arrayContaining(['policy_active', 'name_match', 'claim_history']),
    );
    expect(checks.find((c) => c.key === 'name_match')!.result).toBe('pass');
    expect(res.body!.documents as Body[]).toHaveLength(4); // the photo ID and the three supporting documents
    const prompt = ai.prompts('assessment').at(-1)!;
    expect(prompt).toContain('Rear-ended at a traffic light');
    const events = (await h.producedEvents()).filter(
      (e) => e.eventType === 'ClaimAssessed' && e.aggregateId === claimId,
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      claimId,
      clientId: USERS.carol.userId,
      status: 'completed',
      recommendation: 'approve',
    });
    // Advisory only: the claim is unchanged.
    expect((await h.call('GET', `/v1/claims/${claimId}`, 'admin')).body!.status).toBe('submitted');
  });

  it('[AC-CLM-13] only admins can see an assessment', async () => {
    const claimId = await submitted();
    await h.assessor.runOnce();
    for (const who of ['carol', 'alice', 'dave'] as const) {
      expect((await h.call('GET', `/v1/claims/${claimId}/assessment`, who)).status).toBe(404);
      expect((await h.call('POST', `/v1/claims/${claimId}/assessment/rerun`, who)).status).toBe(404);
      expect((await h.call('GET', '/v1/claim-assessments', who)).status).toBe(404);
    }
    // The client's claim view carries no AI fields.
    expect(JSON.stringify((await h.call('GET', `/v1/claims/${claimId}`, 'carol')).body)).not.toMatch(
      /recommendation|assessment/i,
    );
  });

  it('[AC-CLM-12] waits for documents still being read, then assesses without them', async () => {
    const { id } = await readyIntake();
    await attach(id, 'carol', null);
    const claimId = (await submit(id)).body!.claimId as string;
    await h.assessor.runOnce();
    expect((await assessment(claimId)).status).toBe('queued');
    await sql(
      "UPDATE claim_assessments SET requested_at = now() - interval '11 minutes', next_attempt_at = now() WHERE claim_id = $1",
      [claimId],
    );
    await h.assessor.runOnce();
    const a = await assessment(claimId);
    expect(a.status).toBe('completed');
    expect((a.documents as Body[]).filter((d) => d.readStatus === 'reading')).toHaveLength(1);
  });

  it('[AC-CLM-12] retries transient AI errors, then falls back to the rules', async () => {
    const claimId = await submitted();
    ai.fail = new AiError('busy', 'rate_limited', true, 429);
    await h.assessor.runOnce();
    let a = await assessment(claimId);
    expect(a).toMatchObject({ status: 'queued', attempts: 1, last_error: 'busy' });
    await makeDue(claimId);
    await h.assessor.runOnce();
    await makeDue(claimId);
    await h.assessor.runOnce();
    a = await assessment(claimId);
    expect(a.status).toBe('unavailable');
    // Rules-only: conservative (carol's earlier claims in this file are flagged for a human look).
    expect(a.recommendation).toBe('needs_more_info');
    expect(String(a.summary)).toMatch(/rules-only/i);
    expect((a.concerns as string[]).length).toBeGreaterThan(0);
    const ev = (await h.producedEvents()).filter(
      (e) => e.eventType === 'ClaimAssessed' && e.aggregateId === claimId,
    );
    expect(ev[0]!.payload).toMatchObject({ status: 'unavailable' });
  });

  it('[AC-CLM-12] unusable AI output twice and missing AI configuration give a rules-only result', async () => {
    ai.assessment = ['not json', 'still not json', ai.assessment.at(-1)!];
    const bad = await submitted();
    await h.assessor.runOnce();
    expect((await assessment(bad)).status).toBe('unavailable');

    ai.configured = false;
    const calls = ai.calls.length;
    const off = await submitted();
    await h.assessor.runOnce();
    expect((await assessment(off)).status).toBe('unavailable');
    expect(ai.calls.length).toBe(calls);
  });

  it('[AC-CLM-12] admins can re-run an assessment, also for claims filed with the form', async () => {
    const plain = await h.submitClaim();
    expect((await h.call('GET', `/v1/claims/${plain.id}/assessment`, 'admin')).status).toBe(404);
    const rerun = await h.call('POST', `/v1/claims/${plain.id}/assessment/rerun`, 'admin');
    expect(rerun.status).toBe(202);
    expect(rerun.body!.status).toBe('queued');
    expect((await h.call('POST', `/v1/claims/${plain.id}/assessment/rerun`, 'admin')).status).toBe(409);
    await h.assessor.runOnce();
    const res = await h.call('GET', `/v1/claims/${plain.id}/assessment`, 'admin');
    expect(res.body!.status).toBe('completed');
    expect((await h.call('POST', `/v1/claims/${plain.id}/assessment/rerun`, 'admin')).status).toBe(202);
  });

  it('[AC-CLM-14] the admin queue lists open claims with the AI recommendation', async () => {
    const claimId = await submitted();
    await h.assessor.runOnce();
    const res = await h.call('GET', '/v1/claim-assessments?claimStatus=open&pageSize=100', 'admin');
    expect(res.status).toBe(200);
    const row = (res.body!.data as Body[]).find((r) => r.claimId === claimId)!;
    expect(row).toMatchObject({ recommendation: 'approve', claimStatus: 'submitted' });
    expect(row.checks).toBeUndefined();
  });

  it('[AC-CLM-15] the admin decides; going against the AI is recorded', async () => {
    const claimId = await submitted();
    await h.assessor.runOnce();
    await h.assign(claimId);
    const res = await h.call('POST', `/v1/claims/${claimId}/decision`, 'admin', {
      decision: 'reject',
      reason: 'Damage predates the policy',
    });
    expect(res.status).toBe(200);
    expect(res.body!.status).toBe('rejected');
    const a = (await h.call('GET', `/v1/claims/${claimId}/assessment`, 'admin')).body as Body;
    expect(a).toMatchObject({ adminDecision: 'reject', followedAi: false, decidedBy: USERS.admin.userId });

    const agreed = await submitted();
    await h.assessor.runOnce();
    await h.assign(agreed);
    await h.approve(agreed, 200_000);
    expect((await h.call('GET', `/v1/claims/${agreed}/assessment`, 'admin')).body).toMatchObject({
      adminDecision: 'approve',
      followedAi: true,
    });
  });
});
