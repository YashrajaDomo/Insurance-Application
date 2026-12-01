// Authorization matrix: 401 without token, 403 for wrong role, 404 cross-account for clients and agents,
// admins allowed, suspended accounts rejected, assignment removal revokes access, denials audited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDS, identityEvent } from './fixtures.js';
import { createDraftPolicy, createQuote, expectStatus, startHarness, type Harness } from './harness.js';

let h: Harness;
let erinQuote: { id: string };
let erinPolicy: { id: string };
let carolPolicy: { id: string };
let ruleId: string;

beforeAll(async () => {
  h = await startHarness();
  erinQuote = await createQuote(h, 'erin');
  erinPolicy = await createDraftPolicy(h, 'erin');
  carolPolicy = await createDraftPolicy(h, 'carol');
  ruleId = (await h.call('admin', 'GET', '/v1/underwriting-rules')).body.data[0].id;
});
afterAll(() => h.close());

describe('authorization', () => {
  it('[AC-AUTHZ-01] every endpoint requires a valid access token (401)', async () => {
    const id = erinQuote.id;
    const endpoints: [string, string][] = [
      ['POST', '/v1/quotes'],
      ['GET', '/v1/quotes'],
      ['GET', `/v1/quotes/compare?ids=${id},${id}`],
      ['GET', `/v1/quotes/${id}`],
      ['PATCH', `/v1/quotes/${id}`],
      ['GET', `/v1/quotes/${id}/calculation`],
      ['POST', `/v1/quotes/${id}/convert`],
      ['GET', '/v1/policies'],
      ['GET', `/v1/policies/${id}`],
      ['POST', `/v1/policies/${id}/submit`],
      ['POST', `/v1/policies/${id}/decision`],
      ['POST', `/v1/policies/${id}/cancel`],
      ['GET', '/v1/underwriting-rules'],
      ['PUT', `/v1/underwriting-rules/${id}`],
      ['GET', '/v1/audit-logs'],
    ];
    for (const [method, url] of endpoints) {
      const res = await h.call(null, method, url, method === 'GET' ? undefined : {});
      expect(res.status, `${method} ${url}`).toBe(401);
      expect(res.body.code).toBe('UNAUTHENTICATED');
    }
    const expired = await h.app.inject({
      method: 'GET',
      url: '/v1/quotes',
      headers: {
        authorization: `Bearer ${await h.auth.token({ userId: IDS.carol, role: 'client' }, { audience: 'other' })}`,
      },
    });
    expect(expired.statusCode).toBe(401);
    expect((await h.app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
  });

  it('[AC-AUTHZ-03] role-forbidden operations return 403 and denials on mutations are audited', async () => {
    for (const user of ['carol', 'alice'] as const) {
      expect(
        (await h.call(user, 'POST', `/v1/policies/${carolPolicy.id}/decision`, { decision: 'approve' }))
          .status,
      ).toBe(403);
      expect((await h.call(user, 'GET', '/v1/underwriting-rules')).status).toBe(403);
      expect((await h.call(user, 'PUT', `/v1/underwriting-rules/${ruleId}`, { enabled: false })).status).toBe(
        403,
      );
      expect((await h.call(user, 'GET', '/v1/audit-logs')).status).toBe(403);
    }
    const audit = await h.call('admin', 'GET', '/v1/audit-logs?outcome=denied&pageSize=100');
    const denied = audit.body.data.map(
      (a: { action: string; actorId: string }) => `${a.action}:${a.actorId}`,
    );
    expect(denied).toEqual(
      expect.arrayContaining([`policy.decision:${IDS.carol}`, `underwriting_rule.update:${IDS.alice}`]),
    );
  });

  it("[AC-AUTHZ-04] client cannot read or mutate another client's quotes/policies by id (404)", async () => {
    expect((await h.call('carol', 'GET', `/v1/quotes/${erinQuote.id}`)).status).toBe(404);
    expect((await h.call('carol', 'GET', `/v1/quotes/${erinQuote.id}/calculation`)).status).toBe(404);
    expect((await h.call('carol', 'PATCH', `/v1/quotes/${erinQuote.id}`, { coverageCodes: [] })).status).toBe(
      404,
    );
    expect((await h.call('carol', 'POST', `/v1/quotes/${erinQuote.id}/convert`)).status).toBe(404);
    expect((await h.call('carol', 'GET', `/v1/policies/${erinPolicy.id}`)).status).toBe(404);
    expect((await h.call('carol', 'POST', `/v1/policies/${erinPolicy.id}/submit`)).status).toBe(404);
    expect(
      (await h.call('carol', 'POST', `/v1/policies/${erinPolicy.id}/cancel`, { reason: 'x' })).status,
    ).toBe(404);
    const mine = await createQuote(h, 'carol');
    expect((await h.call('carol', 'GET', `/v1/quotes/compare?ids=${mine.id},${erinQuote.id}`)).status).toBe(
      404,
    );
    const forOther = await h.call('carol', 'POST', '/v1/quotes', {
      clientId: IDS.erin,
      productId: IDS.autoStd,
      inputs: h.defaultInputs,
    });
    expect(forOther.status).toBe(404);
    const lists = [
      await h.call('carol', 'GET', '/v1/quotes?pageSize=100'),
      await h.call('carol', 'GET', '/v1/policies?pageSize=100'),
    ];
    for (const l of lists)
      expect(l.body.data.every((x: { clientId: string }) => x.clientId === IDS.carol)).toBe(true);
    expect((await h.call('carol', 'GET', `/v1/quotes?clientId=${IDS.erin}`)).body.data).toEqual([]);
    const audit = await h.call(
      'admin',
      'GET',
      `/v1/audit-logs?outcome=denied&actorId=${IDS.carol}&pageSize=100`,
    );
    expect(audit.body.data.map((a: { action: string }) => a.action)).toEqual(
      expect.arrayContaining([
        'quote.update',
        'quote.convert',
        'policy.submit',
        'policy.cancel',
        'quote.create',
      ]),
    );
  });

  it("[AC-AUTHZ-02] agents see only assigned clients' quotes and policies (cross-account => 404)", async () => {
    expect((await h.call('alice', 'GET', `/v1/quotes/${erinQuote.id}`)).status).toBe(404);
    expect((await h.call('alice', 'GET', `/v1/policies/${erinPolicy.id}`)).status).toBe(404);
    expect((await h.call('alice', 'POST', `/v1/policies/${erinPolicy.id}/submit`)).status).toBe(404);
    expect(
      (
        await h.call('alice', 'POST', '/v1/quotes', {
          clientId: IDS.erin,
          productId: IDS.autoStd,
          inputs: h.defaultInputs,
        })
      ).status,
    ).toBe(404);
    expect((await h.call('alice', 'GET', `/v1/policies/${carolPolicy.id}`)).status).toBe(200);
    expect((await h.call('bob', 'GET', `/v1/quotes/${erinQuote.id}`)).status).toBe(200);
    expect((await h.call('bob', 'GET', `/v1/policies/${carolPolicy.id}`)).status).toBe(404);
    const list = await h.call('alice', 'GET', '/v1/policies?pageSize=100');
    expect(list.body.data.length).toBeGreaterThan(0);
    expect(
      list.body.data.every((p: { clientId: string }) => [IDS.carol, IDS.dave].includes(p.clientId as never)),
    ).toBe(true);
  });

  it("[AC-AUTHZ-02] admins can access every client's resources", async () => {
    expect((await h.call('admin', 'GET', `/v1/quotes/${erinQuote.id}`)).status).toBe(200);
    expect((await h.call('admin', 'GET', `/v1/policies/${erinPolicy.id}`)).status).toBe(200);
    const list = await h.call('admin', 'GET', '/v1/policies?pageSize=100');
    expect(new Set(list.body.data.map((p: { clientId: string }) => p.clientId))).toEqual(
      new Set([IDS.carol, IDS.erin]),
    );
  });

  it('[AC-AUTHZ-03][AC-IAM-05] suspended accounts are rejected (403) even with a valid token', async () => {
    const res = await h.call('sam', 'GET', '/v1/quotes');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
    // suspending carol takes effect after projection; reactivation restores access
    await h.publish(identityEvent(IDS.carol, 'client', 5, { status: 'suspended' }));
    expect((await h.call('carol', 'GET', '/v1/quotes')).status).toBe(403);
    await h.publish(identityEvent(IDS.carol, 'client', 6, { status: 'active' }));
    expect((await h.call('carol', 'GET', '/v1/quotes')).status).toBe(200);
  });

  it("[AC-AUTHZ-05] assignment removal revokes the agent's access after projection", async () => {
    expect((await h.call('alice', 'GET', `/v1/policies/${carolPolicy.id}`)).status).toBe(200);
    await h.publish(identityEvent(IDS.alice, 'agent', 2, { assignedClientIds: [IDS.dave] }));
    expect((await h.call('alice', 'GET', `/v1/policies/${carolPolicy.id}`)).status).toBe(404);
    expect(
      (await h.call('alice', 'POST', `/v1/policies/${carolPolicy.id}/cancel`, { reason: 'x' })).status,
    ).toBe(404);
    expect((await h.call('alice', 'GET', '/v1/policies')).body.data).toEqual([]);
    // a stale (older) event cannot restore the assignment
    await h.publish(identityEvent(IDS.alice, 'agent', 1, { assignedClientIds: [IDS.carol, IDS.dave] }));
    expect((await h.call('alice', 'GET', `/v1/policies/${carolPolicy.id}`)).status).toBe(404);
    await h.publish(identityEvent(IDS.alice, 'agent', 3, { assignedClientIds: [IDS.carol, IDS.dave] }));
    expectStatus(await h.call('alice', 'GET', `/v1/policies/${carolPolicy.id}`), 200);
  });
});
