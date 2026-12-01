// Integration tests for the claims lifecycle: submission, updates, evidence, notes, assignment,
// decisions, payout saga, history, lists, idempotency and projections.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isoDate, setup, USERS, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(() => h.close());

const eventsFor = async (claimId: string, type?: string) =>
  (await h.producedEvents()).filter((e) => e.aggregateId === claimId && (!type || e.eventType === type));

describe('submit claim', () => {
  it('[AC-CLM-01] client submits a claim against own active policy', async () => {
    const policy = await h.activatePolicy(USERS.carol.userId);
    const res = await h.call('POST', '/v1/claims', 'carol', h.claimBody(policy.policyId));
    expect(res.status).toBe(201);
    expect(res.headers['x-correlation-id']).toBeTruthy();
    expect(res.body).toMatchObject({
      status: 'submitted',
      clientId: USERS.carol.userId,
      policyNumber: policy.policyNumber,
      coverageLimitMinor: 1_000_000,
      claimedAmountMinor: 300_000,
      currency: 'USD',
      version: 1,
      assessorId: null,
      evidence: [],
      notes: [],
    });
    expect(res.body!.claimNumber).toMatch(/^CLM-\d{4}-\d{6}$/);
    const events = await eventsFor(res.body!.id as string, 'ClaimSubmitted');
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      claimId: res.body!.id,
      clientId: USERS.carol.userId,
      claimedAmountMinor: 300_000,
    });
    expect(events[0]!.correlationId).toBe(res.headers['x-correlation-id']);
  });

  it('[AC-CLM-01] agent submits for an assigned client and admin for anyone', async () => {
    const byAgent = await h.submitClaim('carol', 'alice');
    expect(byAgent).toMatchObject({ clientId: USERS.carol.userId, createdBy: USERS.alice.userId });
    const byAdmin = await h.submitClaim('erin', 'admin');
    expect(byAdmin).toMatchObject({ clientId: USERS.erin.userId, createdBy: USERS.admin.userId });
  });

  it('[AC-CLM-01] claim numbers are unique and sequential', async () => {
    const a = await h.submitClaim();
    const b = await h.submitClaim();
    const n = (c: { [k: string]: unknown }) => Number(String(c.claimNumber).slice(-6));
    expect(n(b)).toBe(n(a) + 1);
  });

  it('[AC-CLM-01] rejects coverage not on the policy, amount over the limit, zero amount and bad dates', async () => {
    const { policyId } = await h.activatePolicy(USERS.carol.userId);
    const cases: [object, string][] = [
      [{ coverageCode: 'FLOOD' }, 'coverageCode'],
      [{ coverageCode: 'THEFT', claimedAmountMinor: 200_001 }, 'claimedAmountMinor'],
      [{ claimedAmountMinor: 0 }, 'claimedAmountMinor'],
      [{ incidentDate: isoDate(-31) }, 'incidentDate'],
      [{ incidentDate: isoDate(1) }, 'incidentDate'],
      [{ incidentDate: '2026-02-30' }, 'incidentDate'],
      [{ unexpected: true }, ''],
    ];
    for (const [extra, path] of cases) {
      const res = await h.call('POST', '/v1/claims', 'carol', h.claimBody(policyId, extra));
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body!.code).toBe('VALIDATION_FAILED');
      if (path) expect(JSON.stringify(res.body!.errors)).toContain(path);
    }
  });

  it('[AC-CLM-01] accepts the coverage limit exactly and the effective date as incident date', async () => {
    const { policyId } = await h.activatePolicy(USERS.carol.userId);
    const res = await h.call(
      'POST',
      '/v1/claims',
      'carol',
      h.claimBody(policyId, {
        coverageCode: 'THEFT',
        claimedAmountMinor: 200_000,
        incidentDate: isoDate(-30),
      }),
    );
    expect(res.status).toBe(201);
  });

  it('[AC-CLM-01] rejects claims on cancelled or expired policies and unknown policies', async () => {
    const cancelled = await h.activatePolicy(USERS.carol.userId);
    await h.publish(
      'PolicyCancelled',
      'policy',
      cancelled.policyId,
      {
        policyId: cancelled.policyId,
        policyNumber: cancelled.policyNumber,
        clientId: USERS.carol.userId,
        previousStatus: 'active',
        cancellationReason: 'CLIENT_REQUEST',
        wasActive: true,
      },
      6,
    );
    let res = await h.call('POST', '/v1/claims', 'carol', h.claimBody(cancelled.policyId));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body!.errors)).toContain('policy is not active');

    const expired = await h.activatePolicy(USERS.carol.userId);
    await h.publish(
      'PolicyExpired',
      'policy',
      expired.policyId,
      {
        policyId: expired.policyId,
        policyNumber: expired.policyNumber,
        clientId: USERS.carol.userId,
        expiryDate: isoDate(-1),
      },
      6,
    );
    res = await h.call('POST', '/v1/claims', 'carol', h.claimBody(expired.policyId));
    expect(res.status).toBe(400);

    res = await h.call('POST', '/v1/claims', 'carol', h.claimBody(randomUUID()));
    expect(res.status).toBe(404);
  });

  it('[AC-CLM-01] Idempotency-Key replays the response and rejects reuse with a different body', async () => {
    const { policyId } = await h.activatePolicy(USERS.carol.userId);
    const headers = { 'idempotency-key': `claim-${randomUUID()}` };
    const first = await h.call('POST', '/v1/claims', 'carol', h.claimBody(policyId), headers);
    const second = await h.call('POST', '/v1/claims', 'carol', h.claimBody(policyId), headers);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body!.id).toBe(first.body!.id);
    const list = await h.call('GET', `/v1/claims?policyId=${policyId}`, 'admin');
    expect((list.body!.page as { totalItems: number }).totalItems).toBe(1);
    const reused = await h.call(
      'POST',
      '/v1/claims',
      'carol',
      h.claimBody(policyId, { claimedAmountMinor: 1 }),
      headers,
    );
    expect(reused.status).toBe(422);
    expect(reused.body!.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });
});

describe('update claim', () => {
  it('[AC-CLM-04] updates description, amount and incident date while submitted', async () => {
    const claim = await h.submitClaim();
    const res = await h.call(
      'PATCH',
      `/v1/claims/${claim.id}`,
      'carol',
      {
        description: 'Updated description',
        claimedAmountMinor: 400_000,
        incidentDate: isoDate(-3),
      },
      { 'if-match': '"1"' },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      description: 'Updated description',
      claimedAmountMinor: 400_000,
      incidentDate: isoDate(-3),
      version: 2,
    });
  });

  it('[AC-CLM-04] If-Match mismatch returns 409 CONFLICT', async () => {
    const claim = await h.submitClaim();
    const res = await h.call(
      'PATCH',
      `/v1/claims/${claim.id}`,
      'carol',
      { description: 'x' },
      { 'if-match': '"7"' },
    );
    expect(res.status).toBe(409);
    expect(res.body!.code).toBe('CONFLICT');
  });

  it('[AC-CLM-04] rejects invalid updates (over limit, out-of-period date, empty body, status field)', async () => {
    const claim = await h.submitClaim();
    for (const body of [
      { claimedAmountMinor: 1_000_001 },
      { incidentDate: isoDate(2) },
      {},
      { status: 'approved' },
    ]) {
      const res = await h.call('PATCH', `/v1/claims/${claim.id}`, 'carol', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it('[AC-CLM-04] claims are not editable after leaving submitted', async () => {
    const claim = await h.submitClaim();
    expect((await h.assign(claim.id)).status).toBe(200);
    const res = await h.call('PATCH', `/v1/claims/${claim.id}`, 'carol', { description: 'late edit' });
    expect(res.status).toBe(409);
    expect(res.body!.code).toBe('INVALID_STATE_TRANSITION');
  });
});

describe('evidence', () => {
  it('[AC-CLM-05] attaches a claim_evidence document of the same client', async () => {
    const claim = await h.submitClaim();
    const docId = await h.uploadDocument(USERS.carol.userId);
    const res = await h.call('POST', `/v1/claims/${claim.id}/evidence`, 'carol', { documentId: docId });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      documentId: docId,
      fileName: 'photo.png',
      contentType: 'image/png',
      sizeBytes: 1234,
    });
    const detail = await h.call('GET', `/v1/claims/${claim.id}`, 'carol');
    expect(detail.body!.evidence).toHaveLength(1);
    const dup = await h.call('POST', `/v1/claims/${claim.id}/evidence`, 'carol', { documentId: docId });
    expect(dup.status).toBe(409);
  });

  it('[AC-CLM-05] rejects unknown documents, wrong kind and documents of another client', async () => {
    const claim = await h.submitClaim();
    const wrongKind = await h.uploadDocument(USERS.carol.userId, 'policy_document');
    const otherClient = await h.uploadDocument(USERS.erin.userId);
    for (const documentId of [randomUUID(), wrongKind, otherClient]) {
      const res = await h.call('POST', `/v1/claims/${claim.id}/evidence`, 'admin', { documentId });
      expect(res.status).toBe(400);
      expect(res.body!.code).toBe('VALIDATION_FAILED');
    }
  });

  it('[AC-CLM-04] evidence cannot be added after the claim left submitted', async () => {
    const claim = await h.submitClaim();
    await h.assign(claim.id);
    const docId = await h.uploadDocument(USERS.carol.userId);
    const res = await h.call('POST', `/v1/claims/${claim.id}/evidence`, 'carol', { documentId: docId });
    expect(res.status).toBe(409);
  });
});

describe('notes', () => {
  it('[AC-CLM-07] assigned agent and admin post notes visible to the client; no event is emitted', async () => {
    const claim = await h.submitClaim();
    const before = (await eventsFor(claim.id)).length;
    const a = await h.call('POST', `/v1/claims/${claim.id}/notes`, 'alice', {
      message: 'Garage report requested',
    });
    const b = await h.call('POST', `/v1/claims/${claim.id}/notes`, 'admin', {
      message: 'Assessor visit booked',
    });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body).toMatchObject({ authorId: USERS.alice.userId, authorRole: 'agent', claimId: claim.id });
    const detail = await h.call('GET', `/v1/claims/${claim.id}`, 'carol');
    expect((detail.body!.notes as { message: string }[]).map((n) => n.message)).toEqual([
      'Garage report requested',
      'Assessor visit booked',
    ]);
    expect((await eventsFor(claim.id)).length).toBe(before);
  });

  it('[AC-CLM-07] rejects empty and over-long notes', async () => {
    const claim = await h.submitClaim();
    for (const message of ['', 'x'.repeat(2001)]) {
      expect((await h.call('POST', `/v1/claims/${claim.id}/notes`, 'admin', { message })).status).toBe(400);
    }
    expect(
      (await h.call('POST', `/v1/claims/${claim.id}/notes`, 'admin', { message: 'x'.repeat(2000) })).status,
    ).toBe(201);
  });
});

describe('assign and decide', () => {
  it('[AC-CLM-03] assign requires an active admin assessor and moves submitted -> under_review', async () => {
    const claim = await h.submitClaim();
    for (const assessorId of [USERS.alice.userId, USERS.carol.userId, randomUUID()]) {
      const res = await h.call('POST', `/v1/claims/${claim.id}/assign`, 'admin', { assessorId });
      expect(res.status).toBe(400);
    }
    const res = await h.assign(claim.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'under_review', assessorId: USERS.admin.userId, version: 2 });
    const events = await eventsFor(claim.id, 'ClaimStatusChanged');
    expect(events.map((e) => e.payload)).toEqual([
      expect.objectContaining({
        from: 'submitted',
        to: 'under_review',
        assessorId: USERS.admin.userId,
        currency: 'USD',
      }),
    ]);
    expect(events[0]!.aggregateVersion).toBe(2);
  });

  it('[AC-CLM-02] assigning twice is an invalid transition', async () => {
    const claim = await h.submitClaim();
    await h.assign(claim.id);
    const res = await h.assign(claim.id);
    expect(res.status).toBe(409);
    expect(res.body!.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('[AC-CLM-02] deciding a submitted claim is an invalid transition', async () => {
    const claim = await h.submitClaim();
    expect((await h.approve(claim.id)).status).toBe(409);
  });

  it('[AC-CLM-03] approve validates amount and emits ClaimStatusChanged with approvedAmountMinor', async () => {
    const claim = await h.submitClaim();
    await h.assign(claim.id);
    const decide = (body: object) => h.call('POST', `/v1/claims/${claim.id}/decision`, 'admin', body);
    expect((await decide({ decision: 'approve', reason: 'ok' })).status).toBe(400);
    expect((await decide({ decision: 'approve', approvedAmountMinor: 300_001, reason: 'ok' })).status).toBe(
      400,
    );
    expect((await decide({ decision: 'approve', approvedAmountMinor: 0, reason: 'ok' })).status).toBe(400);
    expect((await decide({ decision: 'approve', approvedAmountMinor: 100 })).status).toBe(400);
    const res = await h.approve(claim.id, 250_000);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'approved',
      approvedAmountMinor: 250_000,
      decisionReason: 'Covered loss',
    });
    const changed = await eventsFor(claim.id, 'ClaimStatusChanged');
    expect(changed.at(-1)!.payload).toMatchObject({
      from: 'under_review',
      to: 'approved',
      approvedAmountMinor: 250_000,
    });
    expect((await h.approve(claim.id)).status).toBe(409);
  });

  it('[AC-CLM-03] approved amount cannot exceed the coverage limit even if the claim equals it', async () => {
    const claim = await h.submitClaim('carol', 'carol', {
      coverageCode: 'THEFT',
      claimedAmountMinor: 200_000,
    });
    await h.assign(claim.id);
    expect((await h.approve(claim.id, 200_001)).status).toBe(400);
    expect((await h.approve(claim.id, 200_000)).status).toBe(200);
  });

  it('[AC-CLM-03] reject requires a reason, forbids an amount and is terminal', async () => {
    const claim = await h.submitClaim();
    await h.assign(claim.id);
    const decide = (body: object) => h.call('POST', `/v1/claims/${claim.id}/decision`, 'admin', body);
    expect((await decide({ decision: 'reject' })).status).toBe(400);
    expect((await decide({ decision: 'reject', approvedAmountMinor: 5, reason: 'x' })).status).toBe(400);
    const res = await decide({ decision: 'reject', reason: 'Not covered' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'rejected', decisionReason: 'Not covered' });
    const changed = await eventsFor(claim.id, 'ClaimStatusChanged');
    expect(changed.at(-1)!.payload).toMatchObject({
      from: 'under_review',
      to: 'rejected',
      reason: 'Not covered',
    });
    expect((await decide({ decision: 'approve', approvedAmountMinor: 1, reason: 'x' })).status).toBe(409);
    expect((await h.assign(claim.id)).status).toBe(409);
  });
});

describe('payout saga', () => {
  it('[AC-CLM-06] PaymentSucceeded(claim_payout) moves approved -> paid and emits ClaimStatusChanged + ClaimPaid', async () => {
    const claim = await h.submitClaim();
    await h.assign(claim.id);
    await h.approve(claim.id, 250_000);
    h.broker.duplicateDelivery = true;
    const payment = await h.paymentSucceeded(claim.id, USERS.carol.userId, 250_000);
    h.broker.duplicateDelivery = false;

    const detail = await h.call('GET', `/v1/claims/${claim.id}`, 'carol');
    expect(detail.body).toMatchObject({
      status: 'paid',
      paymentId: (payment.payload as { paymentId: string }).paymentId,
      version: 4,
    });
    const paid = await eventsFor(claim.id, 'ClaimPaid');
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({
      causationId: payment.eventId,
      correlationId: payment.correlationId,
      actor: { id: 'system', role: 'system' },
    });
    expect(paid[0]!.payload).toMatchObject({
      amountMinor: 250_000,
      paymentId: (payment.payload as { paymentId: string }).paymentId,
    });
    const changed = (await eventsFor(claim.id, 'ClaimStatusChanged')).filter(
      (e) => (e.payload as { to: string }).to === 'paid',
    );
    expect(changed).toHaveLength(1);
    expect(changed[0]!.causationId).toBe(payment.eventId);

    // A second payout event for an already-paid claim is a no-op.
    await h.paymentSucceeded(claim.id, USERS.carol.userId, 250_000);
    expect(await eventsFor(claim.id, 'ClaimPaid')).toHaveLength(1);
    expect(h.broker.deadLetters).toHaveLength(0);
  });

  it('[AC-CLM-06] payout events for non-approved claims and premium payments are ignored', async () => {
    const claim = await h.submitClaim();
    await h.paymentSucceeded(claim.id, USERS.carol.userId, 100);
    await h.paymentSucceeded(claim.id, USERS.carol.userId, 100, 'premium');
    await h.paymentSucceeded(randomUUID(), USERS.carol.userId, 100);
    const detail = await h.call('GET', `/v1/claims/${claim.id}`, 'carol');
    expect(detail.body!.status).toBe('submitted');
    expect(h.broker.deadLetters).toHaveLength(0);
  });

  it('[AC-CLM-02] a paid claim cannot move back to under_review or be decided', async () => {
    const claim = await h.submitClaim();
    await h.assign(claim.id);
    await h.approve(claim.id);
    await h.paymentSucceeded(claim.id, USERS.carol.userId, 250_000);
    expect((await h.assign(claim.id)).status).toBe(409);
    expect((await h.approve(claim.id)).status).toBe(409);
  });
});

describe('history and audit', () => {
  it('[AC-CLM-08] history lists every transition with actor and timestamp', async () => {
    const claim = await h.submitClaim('carol', 'alice');
    await h.assign(claim.id);
    await h.approve(claim.id);
    await h.paymentSucceeded(claim.id, USERS.carol.userId, 250_000);
    const res = await h.call('GET', `/v1/claims/${claim.id}/history`, 'carol');
    expect(res.status).toBe(200);
    const rows = res.body!.data as {
      fromStatus: string | null;
      toStatus: string;
      actorId: string;
      actorRole: string;
      reason: string | null;
      occurredAt: string;
    }[];
    expect(rows.map((r) => [r.fromStatus, r.toStatus, r.actorRole])).toEqual([
      [null, 'submitted', 'agent'],
      ['submitted', 'under_review', 'admin'],
      ['under_review', 'approved', 'admin'],
      ['approved', 'paid', 'system'],
    ]);
    expect(rows[0]!.actorId).toBe(USERS.alice.userId);
    expect(rows[2]!.reason).toBe('Covered loss');
    for (const r of rows) expect(Number.isNaN(Date.parse(r.occurredAt))).toBe(false);
  });

  it('[AC-AUD-01] every transition is audited with actor, outcome and correlation id', async () => {
    const claim = await h.submitClaim();
    const assigned = await h.assign(claim.id);
    const res = await h.call(
      'GET',
      `/v1/audit-logs?resourceType=claim&action=claim.assign&outcome=success`,
      'admin',
    );
    expect(res.status).toBe(200);
    const record = (res.body!.data as { resourceId: string; correlationId: string; actorId: string }[]).find(
      (r) => r.resourceId === claim.id,
    );
    expect(record).toMatchObject({
      actorId: USERS.admin.userId,
      correlationId: assigned.headers['x-correlation-id'],
    });
  });
});

describe('list claims', () => {
  it('[AC-LST-01] paginates, filters and sorts with the standard envelope', async () => {
    const client = 'dave';
    const amounts = [10_000, 30_000, 20_000];
    const ids: string[] = [];
    for (const claimedAmountMinor of amounts)
      ids.push((await h.submitClaim(client, client, { claimedAmountMinor })).id);
    await h.assign(ids[0]!);

    const page1 = await h.call('GET', '/v1/claims?pageSize=2&sort=claimedAmountMinor', client);
    expect(page1.status).toBe(200);
    expect(page1.body!.page).toEqual({ page: 1, pageSize: 2, totalItems: 3, totalPages: 2 });
    expect((page1.body!.data as { claimedAmountMinor: number }[]).map((c) => c.claimedAmountMinor)).toEqual([
      10_000, 20_000,
    ]);
    const page2 = await h.call('GET', '/v1/claims?pageSize=2&page=2&sort=claimedAmountMinor', client);
    expect((page2.body!.data as { claimedAmountMinor: number }[]).map((c) => c.claimedAmountMinor)).toEqual([
      30_000,
    ]);

    const desc = await h.call('GET', '/v1/claims?sort=-claimedAmountMinor', client);
    expect((desc.body!.data as { claimedAmountMinor: number }[])[0]!.claimedAmountMinor).toBe(30_000);

    const underReview = await h.call(
      'GET',
      `/v1/claims?status=under_review&clientId=${USERS.dave.userId}`,
      'admin',
    );
    expect((underReview.body!.data as { id: string }[]).map((c) => c.id)).toEqual([ids[0]]);
    const byAssessor = await h.call(
      'GET',
      `/v1/claims?assessorId=${USERS.admin.userId}&clientId=${USERS.dave.userId}`,
      'admin',
    );
    expect((byAssessor.body!.data as { id: string }[]).map((c) => c.id)).toEqual([ids[0]]);

    for (const sort of ['incidentDate', '-createdAt', 'status']) {
      expect((await h.call('GET', `/v1/claims?sort=${sort}`, client)).status).toBe(200);
    }
  });

  it('[AC-LST-01] rejects unknown sort fields, filter values and parameters', async () => {
    for (const qs of ['sort=description', 'status=open', 'policyId=nope', 'pageSize=101', 'foo=bar']) {
      const res = await h.call('GET', `/v1/claims?${qs}`, 'admin');
      expect(res.status, qs).toBe(400);
      expect(res.body!.code).toBe('VALIDATION_FAILED');
    }
  });
});

describe('projections', () => {
  it('[AC-EVT-02] duplicate PolicyActivated delivery is harmless and stale events are ignored', async () => {
    const payload = h.policyActivatedPayload(USERS.carol.userId);
    h.broker.duplicateDelivery = true;
    await h.publish('PolicyActivated', 'policy', payload.policyId, payload, 5);
    h.broker.duplicateDelivery = false;
    // A cancellation (v6) followed by a stale re-activation (v5) keeps the policy cancelled.
    await h.publish(
      'PolicyCancelled',
      'policy',
      payload.policyId,
      {
        policyId: payload.policyId,
        policyNumber: payload.policyNumber,
        clientId: USERS.carol.userId,
        previousStatus: 'active',
        cancellationReason: 'ADMIN_ACTION',
        wasActive: true,
      },
      6,
    );
    await h.publish('PolicyActivated', 'policy', payload.policyId, payload, 5);
    const res = await h.call('POST', '/v1/claims', 'carol', h.claimBody(payload.policyId));
    expect(res.status).toBe(400);
    expect(h.broker.deadLetters).toHaveLength(0);
  });

  it('[AC-EVT-02] a cancellation that arrives before the activation wins', async () => {
    const payload = h.policyActivatedPayload(USERS.carol.userId);
    await h.publish(
      'PolicyCancelled',
      'policy',
      payload.policyId,
      {
        policyId: payload.policyId,
        policyNumber: payload.policyNumber,
        clientId: USERS.carol.userId,
        previousStatus: 'active',
        cancellationReason: 'CLIENT_REQUEST',
        wasActive: true,
      },
      7,
    );
    await h.publish('PolicyActivated', 'policy', payload.policyId, payload, 5);
    expect((await h.call('POST', '/v1/claims', 'carol', h.claimBody(payload.policyId))).status).toBe(400);
  });

  it('[AC-CLM-03] an assessor demoted from admin can no longer be assigned', async () => {
    const extraAdmin = randomUUID();
    const identity = (role: string, version: number) =>
      h.publish(
        'IdentityChanged',
        'user',
        extraAdmin,
        {
          userId: extraAdmin,
          role,
          status: 'active',
          email: 'x@insure.local',
          displayName: 'X',
          change: 'role_changed',
        },
        version,
      );
    await identity('admin', 1);
    const claim = await h.submitClaim();
    await identity('client', 2);
    await identity('admin', 1); // stale, ignored
    const res = await h.call('POST', `/v1/claims/${claim.id}/assign`, 'admin', { assessorId: extraAdmin });
    expect(res.status).toBe(400);
  });
});

describe('health', () => {
  it('[AC-OBS-01] exposes liveness and readiness without auth', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);
  });

  it('[AC-ERR-01] unknown routes and bad ids return problem+json with a correlation id', async () => {
    const res = await h.call('GET', '/v1/claims/not-a-uuid', 'admin');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED', correlationId: expect.any(String) });
    expect((await h.call('GET', `/v1/claims/${randomUUID()}`, 'admin')).status).toBe(404);
  });
});
