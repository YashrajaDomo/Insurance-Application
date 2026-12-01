// Contract tests: produced events match contracts/events, HTTP responses match
// contracts/openapi/claims.yaml, and consumers accept schema-valid fixtures.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEvent, type EventEnvelope } from '@insurance/service-kit';
import { eventContractErrors, openApiResponseErrors } from '@insurance/service-kit/testing';
import { isoDate, setup, USERS, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(() => h.close());

const check = async (method: string, path: string, res: { status: number; body: unknown }) =>
  expect(
    await openApiResponseErrors('claims', method, path, res.status, res.body),
    `${method} ${path} ${res.status}`,
  ).toEqual([]);

describe('claims contracts', () => {
  it('[AC-EVT-04] every produced event validates against its schema (submit, assign, approve, reject, paid)', async () => {
    const paidClaim = await h.submitClaim();
    await h.assign(paidClaim.id);
    await h.approve(paidClaim.id);
    await h.paymentSucceeded(paidClaim.id, USERS.carol.userId, 250_000);
    const rejected = await h.submitClaim();
    await h.assign(rejected.id);
    await h.call('POST', `/v1/claims/${rejected.id}/decision`, 'admin', {
      decision: 'reject',
      reason: 'Excluded peril',
    });

    const events = await h.producedEvents();
    const types = new Set(events.map((e) => e.eventType));
    expect([...types].sort()).toEqual(['ClaimPaid', 'ClaimStatusChanged', 'ClaimSubmitted']);
    const transitions = new Set(
      events.filter((e) => e.eventType === 'ClaimStatusChanged').map((e) => (e.payload as { to: string }).to),
    );
    expect([...transitions].sort()).toEqual(['approved', 'paid', 'rejected', 'under_review']);
    for (const e of events) expect(await eventContractErrors(e), `${e.eventType}`).toEqual([]);
  });

  it('[AC-EVT-04] consumers accept schema-valid fixtures of every consumed event', async () => {
    const ctx = {
      producer: 'fixture',
      actor: { userId: 'system', role: 'system' } as const,
      correlationId: 'fixture-correlation',
    };
    const policy = h.policyActivatedPayload(USERS.carol.userId);
    const doc = h.documentPayload(USERS.carol.userId);
    const userId = randomUUID();
    const fixtures: EventEnvelope[] = [
      makeEvent(
        {
          eventType: 'IdentityChanged',
          aggregateType: 'user',
          aggregateId: userId,
          aggregateVersion: 1,
          payload: {
            userId,
            role: 'admin',
            status: 'active',
            email: 'new.admin@insure.local',
            displayName: 'New Admin',
            change: 'created',
          },
        },
        ctx,
      ),
      makeEvent(
        {
          eventType: 'PolicyActivated',
          aggregateType: 'policy',
          aggregateId: policy.policyId,
          aggregateVersion: 4,
          payload: policy,
        },
        ctx,
      ),
      makeEvent(
        {
          eventType: 'DocumentUploaded',
          aggregateType: 'document',
          aggregateId: doc.documentId,
          aggregateVersion: 1,
          payload: doc,
        },
        ctx,
      ),
    ] as EventEnvelope[];
    for (const f of fixtures) {
      expect(await eventContractErrors(f), f.eventType).toEqual([]);
      await h.broker.bus().publish(f);
    }
    await h.broker.drain();

    // The projections are usable: claim with evidence, assigned to the new admin.
    const claim = await h.call('POST', '/v1/claims', 'carol', h.claimBody(policy.policyId));
    expect(claim.status).toBe(201);
    const id = claim.body!.id as string;
    expect(
      (await h.call('POST', `/v1/claims/${id}/evidence`, 'carol', { documentId: doc.documentId })).status,
    ).toBe(201);
    expect((await h.call('POST', `/v1/claims/${id}/assign`, 'admin', { assessorId: userId })).status).toBe(
      200,
    );
    await h.approve(id);

    const end = [
      makeEvent(
        {
          eventType: 'PaymentSucceeded',
          aggregateType: 'payment',
          aggregateId: randomUUID(),
          aggregateVersion: 1,
          payload: {
            paymentId: randomUUID(),
            kind: 'claim_payout',
            clientId: USERS.carol.userId,
            amountMinor: 250_000,
            currency: 'USD',
            claimId: id,
            providerRef: 'mock_1',
          },
        },
        ctx,
      ),
      makeEvent(
        {
          eventType: 'PolicyCancelled',
          aggregateType: 'policy',
          aggregateId: policy.policyId,
          aggregateVersion: 5,
          payload: {
            policyId: policy.policyId,
            policyNumber: policy.policyNumber,
            clientId: USERS.carol.userId,
            previousStatus: 'active',
            cancellationReason: 'CLIENT_REQUEST',
            wasActive: true,
            note: 'moving abroad',
          },
        },
        ctx,
      ),
      makeEvent(
        {
          eventType: 'PolicyExpired',
          aggregateType: 'policy',
          aggregateId: policy.policyId,
          aggregateVersion: 6,
          payload: {
            policyId: policy.policyId,
            policyNumber: policy.policyNumber,
            clientId: USERS.carol.userId,
            expiryDate: isoDate(-1),
          },
        },
        ctx,
      ),
    ] as EventEnvelope[];
    for (const f of end) {
      expect(await eventContractErrors(f), f.eventType).toEqual([]);
      await h.broker.bus().publish(f);
    }
    await h.broker.drain();
    expect((await h.call('GET', `/v1/claims/${id}`, 'carol')).body!.status).toBe('paid');
    expect(h.broker.deadLetters).toEqual([]);
  });

  it('[AC-ERR-01] responses of every operation match the OpenAPI contract', async () => {
    const { policyId } = await h.activatePolicy(USERS.carol.userId);
    const created = await h.call('POST', '/v1/claims', 'carol', h.claimBody(policyId));
    await check('post', '/v1/claims', created);
    const id = created.body!.id as string;
    await check('post', '/v1/claims', await h.call('POST', '/v1/claims', 'carol', { policyId }));
    await check('post', '/v1/claims', await h.call('POST', '/v1/claims', undefined, {}));
    await check('post', '/v1/claims', await h.call('POST', '/v1/claims', 'carol', h.claimBody(randomUUID())));

    await check('get', '/v1/claims', await h.call('GET', '/v1/claims?sort=-incidentDate', 'carol'));
    await check('get', '/v1/claims', await h.call('GET', '/v1/claims?sort=nope', 'carol'));
    await check('get', '/v1/claims', await h.call('GET', '/v1/claims', 'sam'));

    await check(
      'patch',
      '/v1/claims/{id}',
      await h.call('PATCH', `/v1/claims/${id}`, 'carol', { description: 'More detail' }),
    );
    await check(
      'patch',
      '/v1/claims/{id}',
      await h.call('PATCH', `/v1/claims/${id}`, 'carol', { description: 'x' }, { 'if-match': '"99"' }),
    );
    await check(
      'patch',
      '/v1/claims/{id}',
      await h.call('PATCH', `/v1/claims/${id}`, 'erin', { description: 'x' }),
    );

    const docId = await h.uploadDocument(USERS.carol.userId);
    await check(
      'post',
      '/v1/claims/{id}/evidence',
      await h.call('POST', `/v1/claims/${id}/evidence`, 'carol', { documentId: docId }),
    );
    await check(
      'post',
      '/v1/claims/{id}/evidence',
      await h.call('POST', `/v1/claims/${id}/evidence`, 'carol', { documentId: docId }),
    );
    await check(
      'post',
      '/v1/claims/{id}/evidence',
      await h.call('POST', `/v1/claims/${id}/evidence`, 'carol', { documentId: randomUUID() }),
    );

    await check(
      'post',
      '/v1/claims/{id}/notes',
      await h.call('POST', `/v1/claims/${id}/notes`, 'alice', { message: 'Update' }),
    );
    await check(
      'post',
      '/v1/claims/{id}/notes',
      await h.call('POST', `/v1/claims/${id}/notes`, 'carol', { message: 'Update' }),
    );

    await check(
      'post',
      '/v1/claims/{id}/assign',
      await h.call('POST', `/v1/claims/${id}/assign`, 'alice', { assessorId: USERS.admin.userId }),
    );
    await check('post', '/v1/claims/{id}/assign', await h.assign(id));
    await check('post', '/v1/claims/{id}/assign', await h.assign(id));

    await check(
      'post',
      '/v1/claims/{id}/decision',
      await h.call('POST', `/v1/claims/${id}/decision`, 'admin', { decision: 'approve', reason: 'x' }),
    );
    await check('post', '/v1/claims/{id}/decision', await h.approve(id));
    await check(
      'post',
      '/v1/claims/{id}/decision',
      await h.call('POST', `/v1/claims/${randomUUID()}/decision`, 'admin', {
        decision: 'reject',
        reason: 'x',
      }),
    );

    await h.call('POST', `/v1/claims/${id}/notes`, 'admin', { message: 'Paid soon' });
    const detail = await h.call('GET', `/v1/claims/${id}`, 'carol');
    expect((detail.body!.evidence as unknown[]).length).toBe(1);
    expect((detail.body!.notes as unknown[]).length).toBe(2);
    await check('get', '/v1/claims/{id}', detail);
    await check('get', '/v1/claims/{id}', await h.call('GET', '/v1/claims/bad-id', 'carol'));
    await check('get', '/v1/claims/{id}', await h.call('GET', `/v1/claims/${id}`, 'erin'));

    await check('get', '/v1/claims/{id}/history', await h.call('GET', `/v1/claims/${id}/history`, 'carol'));
    await check('get', '/v1/claims/{id}/history', await h.call('GET', `/v1/claims/${id}/history`, 'erin'));

    await check('get', '/v1/audit-logs', await h.call('GET', '/v1/audit-logs?pageSize=5', 'admin'));
    await check('get', '/v1/audit-logs', await h.call('GET', '/v1/audit-logs', 'carol'));
    await check('get', '/v1/audit-logs', await h.call('GET', '/v1/audit-logs?outcome=maybe', 'admin'));
  });

  it('[AC-ERR-01] idempotent replay responses match the contract', async () => {
    const { policyId } = await h.activatePolicy(USERS.carol.userId);
    const headers = { 'idempotency-key': `contract-${randomUUID()}` };
    await h.call('POST', '/v1/claims', 'carol', h.claimBody(policyId), headers);
    await check(
      'post',
      '/v1/claims',
      await h.call('POST', '/v1/claims', 'carol', h.claimBody(policyId), headers),
    );
    await check(
      'post',
      '/v1/claims',
      await h.call('POST', '/v1/claims', 'carol', h.claimBody(policyId, { claimedAmountMinor: 5 }), headers),
    );
  });
});
