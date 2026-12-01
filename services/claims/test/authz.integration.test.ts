// Authorization matrix for the claims service: 401 without token, 403 for wrong roles,
// 404 across accounts, admin allowed, suspended accounts rejected, assignment removal revokes access.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, USERS, type Harness } from './helpers.js';

let h: Harness;
let erinClaim: string;
let daveClaim: string;
let erinPolicy: string;
let erinDoc: string;

beforeAll(async () => {
  h = await setup();
  erinClaim = (await h.submitClaim('erin', 'bob')).id;
  daveClaim = (await h.submitClaim('dave')).id;
  erinPolicy = (await h.activatePolicy(USERS.erin.userId)).policyId;
  erinDoc = await h.uploadDocument(USERS.erin.userId);
});
afterAll(() => h.close());

async function deniedAudits(action: string, resourceId: string) {
  const res = await h.call('GET', `/v1/audit-logs?outcome=denied&action=${action}&pageSize=100`, 'admin');
  return (res.body!.data as { resourceId: string; actorId: string }[]).filter(
    (r) => r.resourceId === resourceId,
  );
}

describe('claims authorization', () => {
  it('[AC-AUTHZ-01] every endpoint requires a valid access token', async () => {
    const id = randomUUID();
    const calls: ['GET' | 'POST' | 'PATCH', string][] = [
      ['POST', '/v1/claims'],
      ['GET', '/v1/claims'],
      ['GET', `/v1/claims/${id}`],
      ['PATCH', `/v1/claims/${id}`],
      ['POST', `/v1/claims/${id}/evidence`],
      ['POST', `/v1/claims/${id}/notes`],
      ['POST', `/v1/claims/${id}/assign`],
      ['POST', `/v1/claims/${id}/decision`],
      ['GET', `/v1/claims/${id}/history`],
      ['GET', '/v1/audit-logs'],
    ];
    for (const [method, url] of calls) {
      const res = await h.call(method, url, undefined, method === 'GET' ? undefined : {});
      expect(res.status, `${method} ${url}`).toBe(401);
      expect(res.body!.code).toBe('UNAUTHENTICATED');
    }
    const bad = await h.app.inject({
      method: 'GET',
      url: '/v1/claims',
      headers: { authorization: 'Bearer not-a-jwt' },
    });
    expect(bad.statusCode).toBe(401);
    const expired = await h.auth.token(USERS.admin, { expiresIn: '-1m' });
    expect(
      (
        await h.app.inject({
          method: 'GET',
          url: '/v1/claims',
          headers: { authorization: `Bearer ${expired}` },
        })
      ).statusCode,
    ).toBe(401);
  });

  it('[AC-AUTHZ-03] agents and clients cannot assign or decide (403, audited as denied)', async () => {
    for (const who of ['alice', 'carol'] as const) {
      const a = await h.call('POST', `/v1/claims/${daveClaim}/assign`, who, {
        assessorId: USERS.admin.userId,
      });
      expect(a.status).toBe(403);
      expect(a.body!.code).toBe('FORBIDDEN');
      const d = await h.call('POST', `/v1/claims/${daveClaim}/decision`, who, {
        decision: 'approve',
        approvedAmountMinor: 1,
        reason: 'x',
      });
      expect(d.status).toBe(403);
    }
    expect((await deniedAudits('claim.assign', daveClaim)).map((r) => r.actorId).sort()).toEqual(
      [USERS.alice.userId, USERS.carol.userId].sort(),
    );
    expect(await deniedAudits('claim.decide', daveClaim)).toHaveLength(2);
  });

  it('[AC-AUTHZ-03] clients cannot post notes (403)', async () => {
    const res = await h.call('POST', `/v1/claims/${daveClaim}/notes`, 'dave', { message: 'hello' });
    expect(res.status).toBe(403);
    expect(await deniedAudits('claim.note.add', daveClaim)).toHaveLength(1);
  });

  it('[AC-AUTHZ-03] only admins read audit logs', async () => {
    for (const who of ['alice', 'carol'] as const)
      expect((await h.call('GET', '/v1/audit-logs', who)).status).toBe(403);
    expect((await h.call('GET', '/v1/audit-logs', 'admin')).status).toBe(200);
  });

  it("[AC-AUTHZ-04] a client cannot read or change another client's claim (404)", async () => {
    for (const url of [`/v1/claims/${erinClaim}`, `/v1/claims/${erinClaim}/history`]) {
      const res = await h.call('GET', url, 'carol');
      expect(res.status).toBe(404);
      expect(res.body!.code).toBe('NOT_FOUND');
    }
    expect(
      (await h.call('PATCH', `/v1/claims/${erinClaim}`, 'carol', { description: 'mine now' })).status,
    ).toBe(404);
    expect(
      (await h.call('POST', `/v1/claims/${erinClaim}/evidence`, 'carol', { documentId: erinDoc })).status,
    ).toBe(404);
    expect((await h.call('POST', '/v1/claims', 'carol', h.claimBody(erinPolicy))).status).toBe(404);
    const list = await h.call('GET', `/v1/claims?clientId=${USERS.erin.userId}`, 'carol');
    expect(list.body!.data).toEqual([]);
    expect(await deniedAudits('claim.update', erinClaim)).toHaveLength(1);
    expect(await deniedAudits('claim.submit', erinPolicy)).toHaveLength(1);
  });

  it('[AC-AUTHZ-02] an agent only sees claims of assigned clients (404 otherwise)', async () => {
    expect((await h.call('GET', `/v1/claims/${daveClaim}`, 'alice')).status).toBe(200);
    expect((await h.call('GET', `/v1/claims/${erinClaim}`, 'alice')).status).toBe(404);
    expect((await h.call('POST', `/v1/claims/${erinClaim}/notes`, 'alice', { message: 'x' })).status).toBe(
      404,
    );
    expect((await h.call('POST', '/v1/claims', 'alice', h.claimBody(erinPolicy))).status).toBe(404);
    const list = await h.call('GET', '/v1/claims?pageSize=100', 'alice');
    const clients = new Set((list.body!.data as { clientId: string }[]).map((c) => c.clientId));
    expect(clients.has(USERS.erin.userId)).toBe(false);
    expect(clients.has(USERS.dave.userId)).toBe(true);
    expect((await h.call('GET', `/v1/claims/${erinClaim}`, 'bob')).status).toBe(200);
  });

  it('[AC-AUTHZ-02] admins can read and act on every claim', async () => {
    expect((await h.call('GET', `/v1/claims/${erinClaim}`, 'admin')).status).toBe(200);
    expect(
      (await h.call('POST', `/v1/claims/${erinClaim}/notes`, 'admin', { message: 'checked' })).status,
    ).toBe(201);
    const list = await h.call('GET', '/v1/claims?pageSize=100', 'admin');
    expect((list.body!.page as { totalItems: number }).totalItems).toBeGreaterThanOrEqual(2);
  });

  it('[AC-IAM-05] a suspended account is rejected with 403 even with a valid token', async () => {
    const res = await h.call('GET', '/v1/claims', 'sam');
    expect(res.status).toBe(403);
    expect(res.body!.code).toBe('FORBIDDEN');
  });

  it("[AC-AUTHZ-05] removing an assignment revokes the agent's access", async () => {
    const claim = await h.submitClaim('dave');
    expect((await h.call('GET', `/v1/claims/${claim.id}`, 'alice')).status).toBe(200);
    await h.identity('alice', 'active', [USERS.carol.userId]);
    expect((await h.call('GET', `/v1/claims/${claim.id}`, 'alice')).status).toBe(404);
    const list = await h.call('GET', `/v1/claims?clientId=${USERS.dave.userId}`, 'alice');
    expect(list.body!.data).toEqual([]);
    await h.identity('alice', 'active', [USERS.carol.userId, USERS.dave.userId]);
  });
});
