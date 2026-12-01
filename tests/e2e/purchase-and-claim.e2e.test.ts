// E2E journeys 1 and 2: carol buys an auto policy, then files a claim on it that is paid out.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client, Json } from './client.js';
import {
  AUTO_QUOTE,
  USERS,
  expectEventContracts,
  invoiceFor,
  loginAs,
  ok,
  pay,
  published,
} from './helpers.js';
import { startStack, stopStack, type Stack } from './stack.js';

const today = () => new Date().toISOString().slice(0, 10);

let stack: Stack;
let carol: Client;
let alice: Client;
let admin: Client;

beforeAll(async () => {
  stack = await startStack();
  carol = await loginAs(stack, 'carol');
  alice = await loginAs(stack, 'alice');
  admin = await loginAs(stack, 'admin');
});
afterAll(() => stopStack(stack));

describe('client purchase', () => {
  let quoteA: Json;
  let quoteB: Json;
  let policyId: string;

  it('[AC-QTE-01][AC-QTE-03] carol sees active products, creates two quotes, compares them and re-verifies the price', async () => {
    const products = ok(await carol.get('/api/v1/products'));
    expect(products.data.length).toBeGreaterThan(0);
    expect(products.data.every((p: Json) => p.status === 'active')).toBe(true);

    quoteA = ok(await carol.post('/api/v1/quotes', AUTO_QUOTE), 201);
    quoteB = ok(
      await carol.post('/api/v1/quotes', { ...AUTO_QUOTE, coverageCodes: ['COLLISION', 'ROADSIDE'] }),
      201,
    );
    expect(quoteA.clientId).toBe(USERS.carol.id);
    expect(quoteB.totalPremiumMinor).toBeGreaterThan(quoteA.totalPremiumMinor);

    const compared = ok(await carol.get(`/api/v1/quotes/compare?ids=${quoteA.id},${quoteB.id}`));
    expect(compared.data.map((q: Json) => q.id)).toEqual([quoteA.id, quoteB.id]);

    const calc = ok(await carol.get(`/api/v1/quotes/${quoteA.id}/calculation`));
    expect(calc).toMatchObject({ reproducible: true, storedTotal: quoteA.totalPremiumMinor });
  });

  it('[AC-POL-01][AC-POL-02][AC-POL-03] carol converts and submits; admin sees the underwriting flags and approves', async () => {
    const draft = ok(await carol.post(`/api/v1/quotes/${quoteA.id}/convert`), 201);
    expect(draft.status).toBe('draft');
    policyId = draft.id;
    expect((await carol.post(`/api/v1/quotes/${quoteA.id}/convert`)).status).toBe(409);

    expect(ok(await carol.post(`/api/v1/policies/${policyId}/submit`)).status).toBe('under_review');

    const forAdmin = ok(await admin.get(`/api/v1/policies/${policyId}`));
    expect(forAdmin.underwritingFlags.length).toBeGreaterThan(0);
    expect(JSON.stringify(forAdmin.underwritingFlags)).toContain('young_driver');

    expect((await carol.post(`/api/v1/policies/${policyId}/decision`, { decision: 'approve' })).status).toBe(
      403,
    );
    const approved = ok(await admin.post(`/api/v1/policies/${policyId}/decision`, { decision: 'approve' }));
    expect(approved.status).toBe('approved');
    await stack.settle();
  });

  it('[AC-PAY-01][AC-PAY-02] an invoice is issued and carol pays it once; a retry replays the same response', async () => {
    const invoice = await invoiceFor(carol, policyId);
    expect(invoice).toMatchObject({ status: 'open', amountMinor: quoteA.totalPremiumMinor });

    const key = randomUUID();
    const first = await pay(carol, invoice.id, key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.status).toBe('succeeded');

    const retry = await pay(carol, invoice.id, key);
    expect(retry.status).toBe(first.status);
    expect(retry.body).toEqual(first.body);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');

    const payments = ok(await carol.get(`/api/v1/payments?invoiceId=${invoice.id}`));
    expect(payments.data).toHaveLength(1);
    await stack.settle();
  });

  it('[AC-POL-05][AC-DOC-01][AC-NTF-01] the policy is active with dates, its PDF downloads and carol is notified', async () => {
    const policy = ok(await carol.get(`/api/v1/policies/${policyId}`));
    expect(policy.status).toBe('active');
    expect(policy.effectiveDate).toBe(today());
    expect(policy.expiryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(policy.renewalDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(published(stack, 'PolicyActivated', policyId)).toHaveLength(1);

    const docs = ok(await carol.get(`/api/v1/documents?kind=policy_document&relatedId=${policyId}`));
    expect(docs.data).toHaveLength(1);
    const pdf = await carol.get(`/api/v1/documents/${docs.data[0].id}/content`);
    expect(pdf.status).toBe(200);
    expect(pdf.bytes.subarray(0, 4).toString('latin1')).toBe('%PDF');

    const notifications = ok(await carol.get('/api/v1/notifications'));
    expect(notifications.data.length).toBeGreaterThan(0);
  });
});

describe('claim payout', () => {
  let policy: Json;
  let claimId: string;

  it('[AC-CLM-01][AC-CLM-05] carol uploads evidence, submits a claim on her active policy and attaches the evidence', async () => {
    const policies = ok(await carol.get('/api/v1/policies?status=active'));
    policy = policies.data[0];
    expect(policy).toBeDefined();

    const evidence = ok(
      await carol.upload(
        '/api/v1/documents',
        { kind: 'claim_evidence' },
        { name: 'dent.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4\n% e2e evidence\n%%EOF\n') },
      ),
      201,
    );
    await stack.settle();

    const claim = ok(
      await carol.post('/api/v1/claims', {
        policyId: policy.id,
        coverageCode: 'COLLISION',
        incidentDate: today(),
        description: 'Rear bumper dented in a car park.',
        claimedAmountMinor: 120_000,
      }),
      201,
    );
    expect(claim.status).toBe('submitted');
    claimId = claim.id;

    ok(await carol.post(`/api/v1/claims/${claimId}/evidence`, { documentId: evidence.id }), 201);
    const withEvidence = ok(await carol.get(`/api/v1/claims/${claimId}`));
    expect(JSON.stringify(withEvidence.evidence)).toContain(evidence.id);
  });

  it('[AC-CLM-07] agent alice adds a note that carol can see', async () => {
    ok(await alice.post(`/api/v1/claims/${claimId}/notes`, { message: 'Photos received, thanks.' }), 201);
    const claim = ok(await carol.get(`/api/v1/claims/${claimId}`));
    expect(JSON.stringify(claim.notes)).toContain('Photos received');
  });

  it('[AC-CLM-03][AC-CLM-06] admin assigns an assessor and approves; the payout marks the claim paid and carol is notified', async () => {
    expect(
      (await alice.post(`/api/v1/claims/${claimId}/assign`, { assessorId: USERS.admin.id })).status,
    ).toBe(403);
    expect(
      ok(await admin.post(`/api/v1/claims/${claimId}/assign`, { assessorId: USERS.admin.id })).status,
    ).toBe('under_review');
    const approved = ok(
      await admin.post(`/api/v1/claims/${claimId}/decision`, {
        decision: 'approve',
        approvedAmountMinor: 100_000,
        reason: 'Covered collision damage.',
      }),
    );
    expect(approved.status).toBe('approved');
    await stack.settle();

    expect(ok(await carol.get(`/api/v1/claims/${claimId}`)).status).toBe('paid');
    const payouts = ok(await admin.get(`/api/v1/payments?kind=claim_payout&claimId=${claimId}`));
    expect(payouts.data).toHaveLength(1);
    expect(payouts.data[0]).toMatchObject({ status: 'succeeded', amountMinor: 100_000 });
    expect(published(stack, 'ClaimPaid', claimId)).toHaveLength(1);

    const notifications = ok(await carol.get('/api/v1/notifications?pageSize=100'));
    expect(JSON.stringify(notifications.data).toLowerCase()).toContain('claim');
  });
});

describe('events', () => {
  it('[AC-EVT-04] every event published in this run matches its contract, and nothing was dead-lettered', async () => {
    await expectEventContracts(stack);
    expect(stack.broker.deadLetters).toEqual([]);
  });
});
