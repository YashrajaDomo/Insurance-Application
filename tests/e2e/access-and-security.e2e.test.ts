// E2E journeys 3 and 4: agent and client data scoping, then admin actions, suspension, lockout and audit.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, type Json } from './client.js';
import { AUTO_QUOTE, PDF_FILE, USERS, activePolicy, expectEventContracts, loginAs, ok } from './helpers.js';
import { startStack, stopStack, type Stack } from './stack.js';

let stack: Stack;
let admin: Client;
let alice: Client;
let carol: Client;
let dave: Client;
let erin: Client;

/** IDs of one client's quote, policy, claim and document, plus the client id. */
interface Owned {
  clientId: string;
  quoteId: string;
  policyId: string;
  claimId?: string;
  documentId: string;
}
let erinData: Owned;
let daveData: Owned;

/** The by-id URLs of every resource in `o`. */
function urlsOf(o: Owned): string[] {
  return [
    `/api/v1/customers/${o.clientId}`,
    `/api/v1/quotes/${o.quoteId}`,
    `/api/v1/policies/${o.policyId}`,
    ...(o.claimId ? [`/api/v1/claims/${o.claimId}`] : []),
    `/api/v1/documents/${o.documentId}`,
  ];
}

async function statuses(client: Client, urls: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const url of urls) out[url] = (await client.get(url)).status;
  return out;
}

const all = (urls: string[], status: number) => Object.fromEntries(urls.map((u) => [u, status]));

beforeAll(async () => {
  stack = await startStack();
  admin = await loginAs(stack, 'admin');
  alice = await loginAs(stack, 'alice');
  carol = await loginAs(stack, 'carol');
  dave = await loginAs(stack, 'dave');
  erin = await loginAs(stack, 'erin');

  // erin (bob's client): an active policy with a claim and a document.
  const erinPolicy = await activePolicy(stack, erin, admin);
  const erinClaim = ok(
    await erin.post('/api/v1/claims', {
      policyId: erinPolicy,
      coverageCode: 'COLLISION',
      incidentDate: new Date().toISOString().slice(0, 10),
      description: 'Scratched door.',
      claimedAmountMinor: 5_000,
    }),
    201,
  );
  const erinQuote = ok(await erin.get('/api/v1/quotes')).data[0];
  const erinDoc = ok(await erin.upload('/api/v1/documents', { kind: 'other' }, PDF_FILE), 201);
  erinData = {
    clientId: USERS.erin.id,
    quoteId: erinQuote.id,
    policyId: erinPolicy,
    claimId: erinClaim.id,
    documentId: erinDoc.id,
  };
  await stack.settle();
});
afterAll(() => stopStack(stack));

describe('agent scope', () => {
  it('[AC-AUTHZ-02] alice lists only her clients carol and dave, and can quote and upload for dave', async () => {
    const customers = ok(await alice.get('/api/v1/customers'));
    expect(customers.data.map((c: Json) => c.clientId).sort()).toEqual(
      [USERS.carol.id, USERS.dave.id].sort(),
    );

    const quote = ok(await alice.post('/api/v1/quotes', { ...AUTO_QUOTE, clientId: USERS.dave.id }), 201);
    expect(quote.clientId).toBe(USERS.dave.id);
    const policy = ok(await alice.post(`/api/v1/quotes/${quote.id}/convert`), 201);
    const doc = ok(
      await alice.upload('/api/v1/documents', { kind: 'other', ownerClientId: USERS.dave.id }, PDF_FILE),
      201,
    );
    daveData = { clientId: USERS.dave.id, quoteId: quote.id, policyId: policy.id, documentId: doc.id };
    await stack.settle();
    expect(await statuses(alice, urlsOf(daveData))).toEqual(all(urlsOf(daveData), 200));
  });

  it("[AC-AUTHZ-02][AC-AUTHZ-04] alice gets 404 on erin's profile, quote, policy, claim and document", async () => {
    expect(await statuses(alice, urlsOf(erinData))).toEqual(all(urlsOf(erinData), 404));
    expect((await alice.post('/api/v1/quotes', { ...AUTO_QUOTE, clientId: USERS.erin.id })).status).toBe(404);
    for (const list of ['/api/v1/policies', '/api/v1/claims', '/api/v1/documents', '/api/v1/invoices']) {
      expect(JSON.stringify(ok(await alice.get(list)).data), list).not.toContain(USERS.erin.id);
    }
  });

  it("[AC-AUTHZ-04] carol gets 404 on dave's and erin's resources", async () => {
    expect(await statuses(carol, urlsOf(daveData))).toEqual(all(urlsOf(daveData), 404));
    expect(await statuses(carol, urlsOf(erinData))).toEqual(all(urlsOf(erinData), 404));
  });

  it('[AC-AUTHZ-05] after admin removes dave from alice, alice gets 404 on dave everywhere', async () => {
    ok(await admin.put(`/api/v1/agents/${USERS.alice.id}/assignments`, { clientIds: [USERS.carol.id] }));
    await stack.settle();
    expect(await statuses(alice, urlsOf(daveData))).toEqual(all(urlsOf(daveData), 404));
    const customers = ok(await alice.get('/api/v1/customers'));
    expect(customers.data.map((c: Json) => c.clientId)).toEqual([USERS.carol.id]);
    expect((await alice.post('/api/v1/quotes', { ...AUTO_QUOTE, clientId: USERS.dave.id })).status).toBe(404);
  });
});

describe('admin and security', () => {
  const newEmail = `new.client.${randomUUID().slice(0, 8)}@insure.local`;
  const newPassword = 'Correct-Horse-42!';
  let newUserId: string;

  it('[AC-IAM-01] a visitor registers as a client and the profile stub appears in customer-product', async () => {
    const visitor = new Client(stack.gatewayUrl);
    const body = { email: newEmail, password: newPassword, displayName: 'New Client' };
    const created = ok(await visitor.post('/api/v1/registrations', body), 201);
    newUserId = created.id;
    expect((await visitor.post('/api/v1/registrations', body)).status).toBe(409);
    expect(
      (await visitor.post('/api/v1/registrations', { ...body, email: `x${newEmail}`, password: 'short' }))
        .status,
    ).toBe(400);
    await stack.settle();

    const profile = ok(await admin.get(`/api/v1/customers/${newUserId}`));
    expect(profile).toMatchObject({ clientId: newUserId, email: newEmail, profileComplete: false });
    await new Client(stack.gatewayUrl).login(newEmail, newPassword);
  });

  it("[AC-IAM-05][AC-IAM-09] admin suspends dave; dave's existing session is rejected by the services", async () => {
    expect(ok(await dave.get('/api/v1/customers/me')).clientId).toBe(USERS.dave.id);
    ok(
      await admin.post(`/api/v1/users/${USERS.dave.id}/status`, { status: 'suspended', reason: 'e2e check' }),
    );
    await stack.settle();
    for (const url of ['/api/v1/customers/me', '/api/v1/quotes', '/api/v1/policies', '/api/v1/claims']) {
      expect([401, 403], url).toContain((await dave.get(url)).status);
    }
    for (const url of ['/api/v1/invoices', '/api/v1/notifications', '/api/v1/me']) {
      expect([401, 403], url).toContain((await dave.get(url)).status);
    }
    expect(await new Client(stack.gatewayUrl).tryLogin(USERS.dave.email, stack.seedPassword)).toBe(false);
  });

  it('[AC-IAM-05] sam (seeded as suspended) cannot sign in', async () => {
    expect(await new Client(stack.gatewayUrl).tryLogin(USERS.sam.email, stack.seedPassword)).toBe(false);
  });

  it('[AC-IAM-04][AC-AUD-03] five wrong passwords lock the account, even for the right password', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await new Client(stack.gatewayUrl).tryLogin(newEmail, 'Wrong-Password-1!')).toBe(false);
    }
    expect(await new Client(stack.gatewayUrl).tryLogin(newEmail, newPassword)).toBe(false);
  });

  it('[AC-AUD-01][AC-AUD-03] admin audit logs show these actions and denials', async () => {
    const identity = ok(await admin.get('/api/v1/audit/identity?pageSize=100')).data as Json[];
    const has = (action: string, resourceId: string) =>
      identity.some((r) => r.action === action && r.resourceId === resourceId);
    expect(has('USER_STATUS_CHANGED', USERS.dave.id)).toBe(true);
    expect(has('ASSIGNMENTS_SET', USERS.alice.id)).toBe(true);
    expect(has('SECURITY_LOCKOUT', newUserId)).toBe(true);
    expect(has('LOGIN_FAILED', USERS.sam.id)).toBe(true);
    const statusChange = identity.find((r) => r.action === 'USER_STATUS_CHANGED');
    expect(statusChange).toMatchObject({ actorId: USERS.admin.id, outcome: 'success' });
    expect(statusChange.correlationId).toBeTruthy();

    const quoteDenials = ok(await admin.get('/api/v1/audit/quote?outcome=denied')).data as Json[];
    expect(quoteDenials.some((r) => r.actorId === USERS.alice.id)).toBe(true);
    const approvals = ok(await admin.get('/api/v1/audit/quote?pageSize=100')).data as Json[];
    expect(approvals.some((r) => r.actorId === USERS.admin.id && r.resourceId === erinData.policyId)).toBe(
      true,
    );
  });

  it('[AC-AUD-02][AC-AUD-03] a non-admin calling the audit route gets 403', async () => {
    expect((await carol.get('/api/v1/audit/identity')).status).toBe(403);
    expect((await alice.get('/api/v1/audit/quote')).status).toBe(403);
  });
});

describe('events', () => {
  it('[AC-EVT-04] every event published in this run matches its contract, and nothing was dead-lettered', async () => {
    await expectEventContracts(stack);
    expect(stack.broker.deadLetters).toEqual([]);
  });
});
