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
      makeEvent(
        {
          eventType: 'CustomerUpdated',
          aggregateType: 'customer',
          aggregateId: USERS.carol.userId,
          aggregateVersion: 3,
          payload: {
            clientId: USERS.carol.userId,
            email: 'carol@insure.local',
            fullName: 'Carol Client',
            profileComplete: true,
            change: 'updated',
          },
        },
        ctx,
      ),
      makeEvent(
        {
          eventType: 'ClaimDocumentAnalyzed',
          aggregateType: 'document',
          aggregateId: doc.documentId,
          aggregateVersion: 2,
          payload: {
            documentId: doc.documentId,
            ownerClientId: USERS.carol.userId,
            status: 'analyzed',
            documentType: 'repair_estimate',
            facts: {
              personName: 'Carol Client',
              totalAmountMinor: 120_000,
              currency: 'USD',
              documentDate: isoDate(-2),
            },
            issues: [],
            confidence: 0.9,
            model: 'fixture-model',
          },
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

  it('[AC-CLM-09] intake and assessment responses and the ClaimAssessed event match the contracts', async () => {
    const { policyId } = await h.activatePolicy(USERS.carol.userId);
    const created = await h.call('POST', '/v1/claim-intakes', 'carol', {});
    await check('post', '/v1/claim-intakes', created);
    await check('post', '/v1/claim-intakes', await h.call('POST', '/v1/claim-intakes', 'admin', {}));
    await check('post', '/v1/claim-intakes', await h.call('POST', '/v1/claim-intakes', 'alice', {}));
    const id = created.body!.id as string;
    await check('get', '/v1/claim-intakes/{id}', await h.call('GET', `/v1/claim-intakes/${id}`, 'carol'));
    await check('get', '/v1/claim-intakes/{id}', await h.call('GET', `/v1/claim-intakes/${id}`, 'dave'));
    await check('get', '/v1/claim-intakes', await h.call('GET', '/v1/claim-intakes?status=open', 'admin'));
    const patch = (body: object) => h.call('PATCH', `/v1/claim-intakes/${id}`, 'carol', body);
    await check('patch', '/v1/claim-intakes/{id}', await patch({ policyId, coverageCode: 'COLL' }));
    await check('patch', '/v1/claim-intakes/{id}', await patch({ coverageCode: 'NOPE' }));
    await check(
      'patch',
      '/v1/claim-intakes/{id}',
      await patch({
        personalInfoConfirmed: true,
        policyReviewed: true,
        incidentDate: isoDate(-3),
        description: 'Hail damage to the roof of the car',
        claimedAmountMinor: 90_000,
        priorClaimsAnswer: 'none',
      }),
    );
    await check(
      'post',
      '/v1/claim-intakes/{id}/submit',
      await h.call('POST', `/v1/claim-intakes/${id}/submit`, 'carol', { declaration: true }),
    );
    const photoId = await h.uploadDocument(USERS.carol.userId, 'claim_evidence', id);
    await h.analyzeDocument(photoId, USERS.carol.userId, 'id_document', { personName: 'Carol Client' });
    await check(
      'post',
      '/v1/claim-intakes/{id}/documents',
      await h.call('POST', `/v1/claim-intakes/${id}/documents`, 'carol', {
        documentId: photoId,
        purpose: 'identity',
      }),
    );
    for (const type of ['repair_estimate', 'photo_of_damage', 'vehicle_registration']) {
      const documentId = await h.uploadDocument(USERS.carol.userId, 'claim_evidence', id);
      await h.analyzeDocument(documentId, USERS.carol.userId, type, { personName: 'Carol Client' });
      await check(
        'post',
        '/v1/claim-intakes/{id}/documents',
        await h.call('POST', `/v1/claim-intakes/${id}/documents`, 'carol', { documentId }),
      );
    }
    const extra = await h.uploadDocument(USERS.carol.userId, 'claim_evidence', id);
    await h.call('POST', `/v1/claim-intakes/${id}/documents`, 'carol', { documentId: extra });
    await check(
      'delete',
      '/v1/claim-intakes/{id}/documents/{documentId}',
      await h.call('DELETE', `/v1/claim-intakes/${id}/documents/${extra}`, 'carol'),
    );
    await check(
      'post',
      '/v1/claim-intakes/{id}/check',
      await h.call('POST', `/v1/claim-intakes/${id}/check`, 'carol'),
    );
    const submitted = await h.call('POST', `/v1/claim-intakes/${id}/submit`, 'carol', { declaration: true });
    expect(submitted.status).toBe(201);
    await check('post', '/v1/claim-intakes/{id}/submit', submitted);
    await check(
      'post',
      '/v1/claim-intakes/{id}/submit',
      await h.call('POST', `/v1/claim-intakes/${id}/submit`, 'carol', { declaration: true }),
    );

    const other = (await h.call('POST', '/v1/claim-intakes', 'carol', {})).body!.id as string;
    await check(
      'post',
      '/v1/claim-intakes/{id}/abandon',
      await h.call('POST', `/v1/claim-intakes/${other}/abandon`, 'carol'),
    );
    await check(
      'post',
      '/v1/claim-intakes/{id}/abandon',
      await h.call('POST', `/v1/claim-intakes/${other}/abandon`, 'carol'),
    );

    // No AI configured in this harness: the assessor stores the rules-only result.
    const claimId = submitted.body!.claimId as string;
    await h.assessor.runOnce();
    await check(
      'get',
      '/v1/claims/{id}/assessment',
      await h.call('GET', `/v1/claims/${claimId}/assessment`, 'admin'),
    );
    await check(
      'get',
      '/v1/claims/{id}/assessment',
      await h.call('GET', `/v1/claims/${claimId}/assessment`, 'carol'),
    );
    await check(
      'get',
      '/v1/claim-assessments',
      await h.call('GET', '/v1/claim-assessments?claimStatus=open', 'admin'),
    );
    await check('get', '/v1/claim-assessments', await h.call('GET', '/v1/claim-assessments', 'carol'));
    await check(
      'post',
      '/v1/claims/{id}/assessment/rerun',
      await h.call('POST', `/v1/claims/${claimId}/assessment/rerun`, 'admin'),
    );
    await check(
      'post',
      '/v1/claims/{id}/assessment/rerun',
      await h.call('POST', `/v1/claims/${claimId}/assessment/rerun`, 'admin'),
    );

    const assessed = (await h.producedEvents()).filter((e) => e.eventType === 'ClaimAssessed');
    expect(assessed.length).toBeGreaterThan(0);
    for (const e of assessed) expect(await eventContractErrors(e), e.eventType).toEqual([]);
  });
});
