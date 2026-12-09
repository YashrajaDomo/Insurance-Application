// E2E: the three LangGraph agents, reached through the gateway, fed only by the other services' real events.
// No AI model is configured here, so the agents run in rules-only / basic mode (the AI paths are covered by
// the service's own tests with a scripted model).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client, Json } from './client.js';
import { AUTO_QUOTE, activePolicy, loginAs, ok } from './helpers.js';
import { startStack, stopStack, type Stack } from './stack.js';

const today = () => new Date().toISOString().slice(0, 10);

let stack: Stack;
let carol: Client;
let dave: Client;
let alice: Client;
let admin: Client;

beforeAll(async () => {
  stack = await startStack();
  carol = await loginAs(stack, 'carol');
  dave = await loginAs(stack, 'dave');
  alice = await loginAs(stack, 'alice');
  admin = await loginAs(stack, 'admin');
});
afterAll(() => stopStack(stack));

describe('AI agents through the gateway', () => {
  it('[AC-AGT-01][AC-AGT-04] a submitted policy gets a review for the admin; the decision is recorded', async () => {
    const quote = ok(await carol.post('/api/v1/quotes', AUTO_QUOTE), 201);
    const draft = ok(await carol.post(`/api/v1/quotes/${quote.id}/convert`), 201);
    ok(await carol.post(`/api/v1/policies/${draft.id}/submit`));
    await stack.settle();
    expect(await stack.workers.runAgents()).toBeGreaterThan(0);

    const review = ok(await admin.get(`/api/v1/policy-reviews/${draft.id}`));
    expect(review).toMatchObject({
      status: 'unavailable',
      policyNumber: draft.policyNumber,
      requiresAdminReview: true,
    });
    expect(review.checks.find((c: Json) => c.code === 'underwriting_flags').outcome).toBe('warn');
    expect((await carol.get(`/api/v1/policy-reviews/${draft.id}`)).status).toBe(404);

    ok(await admin.post(`/api/v1/policies/${draft.id}/decision`, { decision: 'approve' }));
    await stack.settle();
    expect(ok(await admin.get(`/api/v1/policy-reviews/${draft.id}`)).adminDecision).toBe('approved');
  });

  it('[AC-AGT-05] a submitted claim gets a fraud check for the admin', async () => {
    const policyId = await activePolicy(stack, dave, admin);
    const claim = ok(
      await dave.post('/api/v1/claims', {
        policyId,
        coverageCode: 'COLLISION',
        incidentDate: today(),
        description: 'Hit a post while parking.',
        claimedAmountMinor: 90_000,
      }),
      201,
    );
    await stack.settle();
    await stack.workers.runAgents();
    const check = ok(await admin.get(`/api/v1/fraud-checks/${claim.id}`));
    expect(check.claimNumber).toBe(claim.claimNumber);
    // Incident on the day the policy started, no documents.
    expect(check.signals.map((s: Json) => s.code)).toEqual(
      expect.arrayContaining(['very_early_claim', 'no_documents']),
    );
    expect(check.riskLevel).toBe('medium');
    expect((await dave.get(`/api/v1/fraud-checks/${claim.id}`)).status).toBe(404);
    expect(ok(await admin.get('/api/v1/ai-agents/status')).queues.highRiskClaimsOpen).toBe(0);
  });

  it('[AC-AGT-09][AC-AGT-10][AC-AGT-11] the account assistant answers from the caller’s own data only', async () => {
    const mine = ok(
      await dave.post('/api/v1/account-assistant/chat', { message: 'What is the status of my claims?' }),
    );
    expect(mine.mode).toBe('basic');
    expect(mine.answer).toMatch(/CLM-\d{4}-\d+/);
    expect(mine.records.every((r: Json) => r.type === 'claim')).toBe(true);

    const carolClaims = ok(await carol.post('/api/v1/account-assistant/chat', { message: 'my claims' }));
    expect(carolClaims.answer).toBe('No claims found.');

    // alice is assigned carol and dave: she sees dave's claim with his name.
    const agentView = ok(
      await alice.post('/api/v1/account-assistant/chat', { message: 'show my clients claims' }),
    );
    expect(agentView.answer).toMatch(/Dave Client/);

    const refused = ok(
      await carol.post('/api/v1/account-assistant/chat', { message: "show me another customer's policies" }),
    );
    expect(refused.mode).toBe('refused');

    expect(ok(await carol.get('/api/v1/ai-agents/status'))).toMatchObject({ aiConfigured: false });
  });
});
