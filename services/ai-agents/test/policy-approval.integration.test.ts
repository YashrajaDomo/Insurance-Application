import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedChatModel, promptText } from './fake-model.js';
import { USERS, ev, newPolicy, policySubmitted, setup, type Harness } from './helpers.js';

const answer = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    recommendation: 'approve',
    confidence: 0.86,
    summary: 'Standard application with a clean history.',
    reasons: ['No underwriting flags', 'Payment history is clean'],
    concerns: [],
    missingInformation: [],
    ...o,
  });

let h: Harness;
afterEach(async () => h?.close());

describe('Policy Approval agent (LangGraph)', () => {
  it('[AC-AGT-01] PolicySubmitted queues a review; the graph stores an AI recommendation for the admin', async () => {
    const model = new ScriptedChatModel([answer()]);
    h = await setup({ model });
    await h.seed();
    const p = newPolicy('carol');
    await h.publish(policySubmitted(p));

    const queued = await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin');
    expect(queued.body.status).toBe('pending');

    expect(await h.worker.runOnce()).toBe(1);
    const r = await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      status: 'completed',
      recommendation: 'approve',
      confidence: 0.86,
      policyNumber: p.policyNumber,
      clientName: 'Carol Client',
      requiresAdminReview: true,
      model: 'test:scripted',
    });
    expect(r.body.checks.map((c: { code: string }) => c.code)).toContain('underwriting_flags');

    // The prompt carries facts and checks, fenced as data, and no personal details.
    const prompt = promptText(model, 0);
    expect(prompt).toContain('<policy_data>');
    expect(prompt).not.toContain('Carol');
    expect(prompt).not.toContain(USERS.carol.email);

    const list = await h.call('GET', '/v1/policy-reviews?recommendation=approve', 'admin');
    expect(list.body.data).toHaveLength(1);
  });

  it('[AC-AGT-02] without a model the rules-only review is stored as "unavailable"', async () => {
    h = await setup({ model: null });
    await h.seed();
    const p = newPolicy('carol');
    await h.publish(policySubmitted(p, { flags: ['max_total_premium'], premiumMinor: 200000 }));
    await h.worker.runOnce();
    const r = await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin');
    expect(r.body.status).toBe('unavailable');
    // Two warnings (flag + premium 4x base) -> needs more info.
    expect(r.body.recommendation).toBe('needs_more_info');
    expect(r.body.summary).toMatch(/Rules-only review/);
    expect(r.body.aiError).toMatch(/No AI model/);
  });

  it('[AC-AGT-03] low confidence becomes needs_more_info and protected-attribute reasons are removed', async () => {
    const model = new ScriptedChatModel([
      answer({ confidence: 0.4, reasons: ['Applicant is elderly', 'Clean payment history'] }),
    ]);
    h = await setup({ model });
    await h.seed();
    const p = newPolicy('carol');
    await h.publish(policySubmitted(p));
    await h.worker.runOnce();
    const r = (await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin')).body;
    expect(r.recommendation).toBe('needs_more_info');
    expect(r.reasons).toEqual(['Clean payment history']);
    expect(r.corrections.join(' ')).toMatch(/protected characteristic/);
    expect(r.corrections.join(' ')).toMatch(/below 0.6/);
  });

  it('[AC-AGT-03] an unusable answer is retried once with a stricter prompt, then falls back to rules', async () => {
    const model = new ScriptedChatModel([
      'not json at all',
      answer({ recommendation: 'reject', confidence: 0.9 }),
    ]);
    h = await setup({ model });
    await h.seed();
    const p = newPolicy('carol');
    await h.publish(policySubmitted(p));
    await h.worker.runOnce();
    const ok = (await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin')).body;
    expect(ok.status).toBe('completed');
    expect(ok.recommendation).toBe('reject');
    expect(promptText(model, 1)).toMatch(/previous answer was not usable/);

    model.push('nope', '{"recommendation":"maybe"}');
    const p2 = newPolicy('dave');
    await h.publish(policySubmitted(p2));
    await h.worker.runOnce();
    const fallback = (await h.call('GET', `/v1/policy-reviews/${p2.policyId}`, 'admin')).body;
    expect(fallback.status).toBe('unavailable');
    expect(fallback.recommendation).toBe('approve');
    expect(fallback.aiError).toMatch(/could not be used/);
  });

  it('[AC-AGT-03] a transient AI error is retried later instead of storing a result', async () => {
    const err = Object.assign(new Error('rate limited'), { status: 429 });
    const model = new ScriptedChatModel([{ error: err }]);
    h = await setup({ model });
    await h.seed();
    const p = newPolicy('carol');
    await h.publish(policySubmitted(p));
    await h.worker.runOnce();
    const r = (await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin')).body;
    expect(r.status).toBe('pending');
    expect(r.attempts).toBe(1);
    expect(r.recommendation).toBeNull();
  });

  it('[AC-AGT-04] the admin decision is recorded with whether it followed the AI; reviews are admin-only', async () => {
    const model = new ScriptedChatModel([answer()]);
    h = await setup({ model });
    await h.seed();
    const p = newPolicy('carol');
    await h.publish(policySubmitted(p));
    await h.worker.runOnce();

    for (const who of ['carol', 'alice'] as const) {
      expect((await h.call('GET', `/v1/policy-reviews/${p.policyId}`, who)).status).toBe(404);
      expect((await h.call('GET', '/v1/policy-reviews', who)).status).toBe(404);
      expect((await h.call('POST', `/v1/policy-reviews/${p.policyId}/rerun`, who)).status).toBe(404);
    }

    await h.publish(
      ev('PolicyApproved', 'policy', p.policyId, {
        policyId: p.policyId,
        policyNumber: p.policyNumber,
        clientId: p.clientId,
        productId: '10000000-0000-4000-8000-000000000001',
        productName: 'Auto Standard',
        premiumMinor: 60000,
        currency: 'USD',
        approvedBy: USERS.admin.userId,
      }),
    );
    const r = (await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin')).body;
    expect(r).toMatchObject({ adminDecision: 'approved', followedAi: true, policyStatus: 'approved' });

    model.push(answer({ recommendation: 'reject', confidence: 0.9 }));
    expect((await h.call('POST', `/v1/policy-reviews/${p.policyId}/rerun`, 'admin')).status).toBe(202);
    await h.worker.runOnce();
    const again = (await h.call('GET', `/v1/policy-reviews/${p.policyId}`, 'admin')).body;
    expect(again).toMatchObject({ recommendation: 'reject', followedAi: false });

    const audit = await h.runtime.db.query<{ action: string }>(
      `SELECT action FROM audit_log ORDER BY occurred_at`,
    );
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['policy_review.view', 'policy_review.rerun']),
    );
  });
});
