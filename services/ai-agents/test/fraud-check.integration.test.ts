import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedChatModel, promptText } from './fake-model.js';
import {
  USERS,
  claimSubmitted,
  documentAnalyzed,
  documentUploaded,
  ev,
  newClaim,
  newPolicy,
  policyActivated,
  setup,
  type Harness,
} from './helpers.js';

let h: Harness;
afterEach(async () => h?.close());

const SHA = (c: string) => c.repeat(64);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('Fraud Check agent (LangGraph)', () => {
  it('[AC-AGT-05] finds warning signs (duplicate file, early claim, amount above documents) and scores the claim', async () => {
    const model = new ScriptedChatModel([
      JSON.stringify({
        riskLevel: 'low', // below what the rules found: must be raised back
        summary: 'Several things need checking before a decision.',
        concerns: ['Estimate reused'],
        recommendedActions: ['Ask for the original repair invoice'],
      }),
    ]);
    h = await setup({ model });
    await h.seed();

    // Dave already used this exact file.
    const pd = newPolicy('dave');
    await h.publish(documentUploaded(USERS.dave.userId, randomUUID(), SHA('a')));

    const p = newPolicy('carol');
    const c = newClaim(p);
    const docId = randomUUID();
    await h.publish(
      policyActivated(p, daysAgo(12)),
      documentUploaded(USERS.carol.userId, c.intakeId, SHA('a'), docId),
      documentAnalyzed(docId, USERS.carol.userId, c.intakeId, {
        personName: 'Carol Client',
        totalAmountMinor: 100000,
        currency: 'USD',
        summary: 'Repair estimate',
      }),
      claimSubmitted(c, p, { incidentDate: daysAgo(10), amountMinor: 250000 }),
    );
    void pd;

    await h.worker.runOnce();
    const r = (await h.call('GET', `/v1/fraud-checks/${c.claimId}`, 'admin')).body;
    const codes = r.signals.map((s: { code: string }) => s.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'duplicate_document_other_client',
        'very_early_claim',
        'amount_above_documents',
      ]),
    );
    expect(codes).not.toContain('name_mismatch');
    expect(r.score).toBe(90);
    expect(r.riskLevel).toBe('high');
    expect(r.status).toBe('completed');
    expect(r.corrections.join(' ')).toMatch(/higher level is kept/);
    expect(r.recommendedActions).toEqual(['Ask for the original repair invoice']);

    // Names are compared by the rules and never sent to the model.
    const prompt = promptText(model, 0);
    expect(prompt).toContain('<claim_data>');
    expect(prompt).not.toContain('Carol');
  });

  it('[AC-AGT-06] without a model the rules-only check lists signals and suggested actions', async () => {
    h = await setup({ model: null });
    await h.seed();
    const p = newPolicy('carol');
    const c = newClaim(p);
    await h.publish(policyActivated(p, daysAgo(200)), claimSubmitted(c, p, { incidentDate: daysAgo(20) }));
    await h.worker.runOnce();
    const r = (await h.call('GET', `/v1/fraud-checks/${c.claimId}`, 'admin')).body;
    expect(r.status).toBe('unavailable');
    expect(r.signals.map((s: { code: string }) => s.code)).toEqual(['no_documents']);
    expect(r.riskLevel).toBe('low');
    expect(r.recommendedActions).toEqual(['Ask the client for supporting documents.']);
  });

  it('[AC-AGT-07] evidence read after the check re-queues it; instructions inside a document are flagged', async () => {
    h = await setup({ model: null });
    await h.seed();
    const p = newPolicy('carol');
    const c = newClaim(p);
    await h.publish(policyActivated(p, daysAgo(200)), claimSubmitted(c, p, { incidentDate: daysAgo(20) }));
    await h.worker.runOnce();
    expect((await h.call('GET', `/v1/fraud-checks/${c.claimId}`, 'admin')).body.runs).toBe(1);

    const docId = randomUUID();
    await h.publish(
      documentUploaded(USERS.carol.userId, c.claimId, SHA('b'), docId),
      documentAnalyzed(
        docId,
        USERS.carol.userId,
        c.claimId,
        { personName: 'Someone Else', summary: 'Invoice' },
        { documentType: 'receipt', embeddedInstructions: true },
      ),
    );
    expect((await h.call('GET', `/v1/fraud-checks/${c.claimId}`, 'admin')).body.status).toBe('pending');
    await h.worker.runOnce();
    const r = (await h.call('GET', `/v1/fraud-checks/${c.claimId}`, 'admin')).body;
    expect(r.runs).toBe(2);
    expect(r.signals.map((s: { code: string }) => s.code)).toEqual(
      expect.arrayContaining(['instructions_in_document', 'name_mismatch']),
    );
    expect(r.riskLevel).toBe('medium');
  });

  it('[AC-AGT-08] fraud checks are admin-only, filterable, re-runnable, and record the admin decision', async () => {
    h = await setup({ model: null });
    await h.seed();
    const p = newPolicy('carol');
    const c = newClaim(p);
    await h.publish(policyActivated(p, daysAgo(200)), claimSubmitted(c, p, { incidentDate: daysAgo(20) }));
    await h.worker.runOnce();

    for (const who of ['carol', 'alice'] as const) {
      expect((await h.call('GET', `/v1/fraud-checks/${c.claimId}`, who)).status).toBe(404);
      expect((await h.call('GET', '/v1/fraud-checks', who)).status).toBe(404);
    }
    expect((await h.call('GET', '/v1/fraud-checks?riskLevel=low', 'admin')).body.data).toHaveLength(1);
    expect((await h.call('GET', '/v1/fraud-checks?riskLevel=high', 'admin')).body.data).toHaveLength(0);
    expect((await h.call('POST', `/v1/fraud-checks/${randomUUID()}/rerun`, 'admin')).status).toBe(404);
    expect((await h.call('POST', `/v1/fraud-checks/${c.claimId}/rerun`, 'admin')).status).toBe(202);

    await h.publish(
      ev('ClaimStatusChanged', 'claim', c.claimId, {
        claimId: c.claimId,
        claimNumber: c.claimNumber,
        clientId: c.clientId,
        policyId: c.policyId,
        from: 'under_review',
        to: 'rejected',
        currency: 'USD',
        reason: 'Not covered',
      }),
    );
    const r = (await h.call('GET', `/v1/fraud-checks/${c.claimId}`, 'admin')).body;
    expect(r).toMatchObject({ adminDecision: 'rejected', claimStatus: 'rejected' });
  });
});
