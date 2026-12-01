// Integration tests for the policy lifecycle: submit + underwriting flags, admin decision, payment activation,
// cancellation, expiry job, invalid transitions, lists, underwriting rule admin and audit logs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IDS, paymentEvent } from './fixtures.js';
import {
  createApprovedPolicy,
  createDraftPolicy,
  expectStatus,
  startHarness,
  type Harness,
} from './harness.js';
import { expirePolicies } from '../src/jobs.js';
import { todayUtc } from '../src/domain/dates.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

const YOUNG = {
  inputs: { driverAge: 19, vehicleValueBand: 'high', region: 'urban' },
  coverageCodes: ['COLL', 'COMP', 'ROAD'],
};

describe('policy lifecycle', () => {
  it('[AC-POL-02][AC-UW-02] submit runs underwriting rules; flags visible to admins only; emits PolicySubmitted', async () => {
    const p = await createDraftPolicy(h, 'carol', YOUNG);
    await h.flush();
    const res = await h.call('carol', 'POST', `/v1/policies/${p.id}/submit`, undefined, {
      'if-match': '"1"',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'under_review', version: 2 });
    expect(res.body.submittedAt).toBeTruthy();
    expect(res.body.underwritingFlags).toBeUndefined();
    const asAdmin = await h.call('admin', 'GET', `/v1/policies/${p.id}`);
    expect(asAdmin.body.underwritingFlags).toEqual(['young_driver: driverAge 19 < 21']);
    const events = await h.flush();
    const submitted = events.find((e) => e.eventType === 'PolicySubmitted');
    expect(submitted).toMatchObject({ aggregateId: p.id, aggregateVersion: 2 });
    expect(submitted?.payload.underwritingFlags).toEqual(['young_driver: driverAge 19 < 21']);
  });

  it('[AC-UW-01][AC-POL-02] admin updates a rule (audited); new params apply on the next submit', async () => {
    const rules = await h.call('admin', 'GET', '/v1/underwriting-rules');
    expect(rules.status).toBe(200);
    expect(rules.body.data.map((r: { code: string }) => r.code)).toEqual([
      'max_coverage_limit',
      'max_total_premium',
      'young_driver',
    ]);
    const premiumRule = rules.body.data.find((r: { code: string }) => r.code === 'max_total_premium');
    const bad = await h.call('admin', 'PUT', `/v1/underwriting-rules/${premiumRule.id}`, {
      params: { maxMinor: -5 },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.errors[0].path).toBe('params.maxMinor');
    expect((await h.call('admin', 'PUT', `/v1/underwriting-rules/${premiumRule.id}`, {})).status).toBe(400);
    const upd = await h.call(
      'admin',
      'PUT',
      `/v1/underwriting-rules/${premiumRule.id}`,
      { params: { maxMinor: 100000 }, description: 'Lower threshold' },
      { 'if-match': '"1"' },
    );
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({
      version: 2,
      params: { maxMinor: 100000 },
      updatedBy: IDS.admin,
      enabled: true,
    });
    expect(
      (
        await h.call(
          'admin',
          'PUT',
          `/v1/underwriting-rules/${premiumRule.id}`,
          { enabled: true },
          { 'if-match': '"1"' },
        )
      ).status,
    ).toBe(409);

    const p = await createDraftPolicy(h, 'carol');
    const sub = await h.call('admin', 'POST', `/v1/policies/${p.id}/submit`);
    expect(sub.body.underwritingFlags).toEqual(['max_total_premium: 112625 > 100000']);

    const audit = await h.call('admin', 'GET', '/v1/audit-logs?action=underwriting_rule.update');
    expect(audit.body.data[0]).toMatchObject({
      actorId: IDS.admin,
      resourceId: premiumRule.id,
      outcome: 'success',
    });
    expect(audit.body.data[0].details.before.params).toEqual({ maxMinor: 300000 });
    expect(
      (
        await h.call('admin', 'PUT', `/v1/underwriting-rules/${premiumRule.id}`, {
          params: { maxMinor: 300000 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.call('admin', 'PUT', '/v1/underwriting-rules/30000000-0000-4000-8000-000000000999', {
          enabled: false,
        })
      ).status,
    ).toBe(404);
    expect((await h.call('admin', 'GET', '/v1/underwriting-rules?type=input_range')).body.data).toHaveLength(
      1,
    );
  });

  it('[AC-POL-03] admin approves under_review => approved + PolicyApproved', async () => {
    const p = await createDraftPolicy(h, 'carol');
    expectStatus(await h.call('carol', 'POST', `/v1/policies/${p.id}/submit`), 200);
    await h.flush();
    const res = await h.call('admin', 'POST', `/v1/policies/${p.id}/decision`, {
      decision: 'approve',
      reason: 'Looks fine',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'approved', decisionReason: 'Looks fine', version: 3 });
    const events = await h.flush();
    expect(events.find((e) => e.eventType === 'PolicyApproved')?.payload).toEqual({
      policyId: p.id,
      policyNumber: p.policyNumber,
      clientId: IDS.carol,
      productId: IDS.autoStd,
      productName: 'Standard Auto',
      premiumMinor: 112625,
      currency: 'USD',
      approvedBy: IDS.admin,
    });
  });

  it('[AC-POL-03] reject => cancelled with UNDERWRITING_REJECTED + PolicyCancelled(wasActive=false); reason required', async () => {
    const p = await createDraftPolicy(h, 'dave', { clientId: IDS.dave });
    expectStatus(await h.call('dave', 'POST', `/v1/policies/${p.id}/submit`), 200);
    expect(
      (await h.call('admin', 'POST', `/v1/policies/${p.id}/decision`, { decision: 'reject' })).status,
    ).toBe(400);
    expect(
      (await h.call('admin', 'POST', `/v1/policies/${p.id}/decision`, { decision: 'maybe', reason: 'x' }))
        .status,
    ).toBe(400);
    await h.flush();
    const res = await h.call('admin', 'POST', `/v1/policies/${p.id}/decision`, {
      decision: 'reject',
      reason: 'Too risky',
    });
    expect(res.body).toMatchObject({
      status: 'cancelled',
      cancellationReason: 'UNDERWRITING_REJECTED',
      decisionReason: 'Too risky',
    });
    const ev = (await h.flush()).find((e) => e.eventType === 'PolicyCancelled');
    expect(ev?.payload).toEqual({
      policyId: p.id,
      policyNumber: p.policyNumber,
      clientId: IDS.dave,
      previousStatus: 'under_review',
      cancellationReason: 'UNDERWRITING_REJECTED',
      wasActive: false,
      note: 'Too risky',
    });
  });

  it('[AC-POL-05][AC-POL-08] PaymentSucceeded(premium) activates an approved policy, sets dates, emits PolicyActivated once', async () => {
    const p = await createApprovedPolicy(h, 'carol');
    await h.flush();
    const pay = paymentEvent({ policyId: p.id, clientId: IDS.carol, amountMinor: 112625 });
    h.broker.duplicateDelivery = true;
    await h.publish(pay);
    await h.publish({ ...pay, eventId: crypto.randomUUID() }); // redelivery with a new envelope id: state guard makes it a no-op
    h.broker.duplicateDelivery = false;
    const detail = await h.call('carol', 'GET', `/v1/policies/${p.id}`);
    const today = todayUtc();
    expect(detail.body).toMatchObject({
      status: 'active',
      effectiveDate: today,
      paymentId: pay.payload.paymentId,
      version: 4,
    });
    expect(detail.body.expiryDate > today).toBe(true);
    expect(detail.body.renewalDate < detail.body.expiryDate).toBe(true);
    expect(detail.body.statusHistory.map((s: { to: string }) => s.to)).toEqual([
      'draft',
      'under_review',
      'approved',
      'active',
    ]);
    expect(detail.body.statusHistory[3]).toMatchObject({
      from: 'approved',
      actorId: 'system',
      actorRole: 'system',
    });
    const activated = (await h.flush()).filter((e) => e.eventType === 'PolicyActivated');
    expect(activated).toHaveLength(1);
    expect(activated[0]).toMatchObject({
      causationId: pay.eventId,
      correlationId: pay.correlationId,
      actor: { id: 'system', role: 'system' },
    });
    expect(activated[0]?.payload).toMatchObject({
      paymentId: pay.payload.paymentId,
      effectiveDate: today,
      coverages: [
        {
          code: 'LIAB',
          name: 'Third-party liability',
          limitMinor: 50000000,
          deductibleMinor: 0,
          premiumMinor: 20000,
        },
        { code: 'COLL', name: 'Collision', limitMinor: 3000000, deductibleMinor: 50000, premiumMinor: 15000 },
      ],
    });
  });

  it('[AC-POL-05] PaymentSucceeded for a non-approved policy, unknown policy or claim payout is ignored (no retry, no DLQ)', async () => {
    const p = await createDraftPolicy(h, 'carol');
    await h.publish(paymentEvent({ policyId: p.id, clientId: IDS.carol, amountMinor: 1 }));
    await h.publish(paymentEvent({ policyId: crypto.randomUUID(), clientId: IDS.carol, amountMinor: 1 }));
    await h.publish(paymentEvent({ clientId: IDS.carol, amountMinor: 1, kind: 'claim_payout' }));
    await h.publish(paymentEvent({ policyId: p.id, clientId: IDS.erin, amountMinor: 1 }));
    expect((await h.call('carol', 'GET', `/v1/policies/${p.id}`)).body.status).toBe('draft');
    expect(h.broker.deadLetters).toHaveLength(0);
  });

  it('[AC-POL-07] cancel from draft, under_review, approved and active; wasActive reflects the previous state', async () => {
    const draft = await createDraftPolicy(h, 'carol');
    const review = await createDraftPolicy(h, 'carol');
    expectStatus(await h.call('carol', 'POST', `/v1/policies/${review.id}/submit`), 200);
    const approved = await createApprovedPolicy(h, 'carol');
    const active = await createApprovedPolicy(h, 'carol');
    await h.publish(paymentEvent({ policyId: active.id, clientId: IDS.carol, amountMinor: 112625 }));
    await h.flush();

    expect((await h.call('carol', 'POST', `/v1/policies/${draft.id}/cancel`, {})).status).toBe(400);
    for (const [p, prev] of [
      [draft, 'draft'],
      [review, 'under_review'],
      [approved, 'approved'],
      [active, 'active'],
    ] as const) {
      const res = await h.call('alice', 'POST', `/v1/policies/${p.id}/cancel`, { reason: 'Changed my mind' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: 'cancelled',
        cancellationReason: 'CLIENT_REQUEST',
        cancellationNote: 'Changed my mind',
      });
      expect(res.body.statusHistory.at(-1)).toMatchObject({
        from: prev,
        to: 'cancelled',
        actorId: IDS.alice,
        reason: 'Changed my mind',
      });
    }
    const events = (await h.flush()).filter((e) => e.eventType === 'PolicyCancelled');
    expect(events.map((e) => [e.payload.previousStatus, e.payload.wasActive])).toEqual([
      ['draft', false],
      ['under_review', false],
      ['approved', false],
      ['active', true],
    ]);
    const byAdmin = await createDraftPolicy(h, 'carol');
    expect(
      (await h.call('admin', 'POST', `/v1/policies/${byAdmin.id}/cancel`, { reason: 'Fraud' })).body
        .cancellationReason,
    ).toBe('ADMIN_ACTION');
  });

  it('[AC-POL-04] invalid transitions return 409 INVALID_STATE_TRANSITION', async () => {
    const draft = await createDraftPolicy(h, 'carol');
    const approve = await h.call('admin', 'POST', `/v1/policies/${draft.id}/decision`, {
      decision: 'approve',
    });
    expect(approve.status).toBe(409);
    expect(approve.body.code).toBe('INVALID_STATE_TRANSITION');
    expectStatus(await h.call('carol', 'POST', `/v1/policies/${draft.id}/submit`), 200);
    expect((await h.call('carol', 'POST', `/v1/policies/${draft.id}/submit`)).status).toBe(409);
    expectStatus(await h.call('carol', 'POST', `/v1/policies/${draft.id}/cancel`, { reason: 'x' }), 200);
    expect((await h.call('carol', 'POST', `/v1/policies/${draft.id}/cancel`, { reason: 'x' })).status).toBe(
      409,
    );
    expect(
      (
        await h.call('admin', 'POST', `/v1/policies/${draft.id}/decision`, {
          decision: 'reject',
          reason: 'x',
        })
      ).status,
    ).toBe(409);
    expect(
      (await h.call('carol', 'POST', `/v1/policies/${draft.id}/submit`, undefined, { 'if-match': '"1"' }))
        .body.code,
    ).toBe('CONFLICT');
  });

  it('[AC-POL-06] expirePolicies moves active policies past expiryDate to expired and emits PolicyExpired', async () => {
    const p = await createApprovedPolicy(h, 'dave', { clientId: IDS.dave });
    await h.publish(paymentEvent({ policyId: p.id, clientId: IDS.dave, amountMinor: p.premiumMinor }));
    await h.flush();
    const detail = (await h.call('dave', 'GET', `/v1/policies/${p.id}`)).body;
    expect(await expirePolicies(h.runtime, detail.expiryDate)).toBe(0); // not yet past
    const dayAfter = new Date(Date.parse(detail.expiryDate) + 86_400_000).toISOString().slice(0, 10);
    expect(await expirePolicies(h.runtime, dayAfter)).toBe(2); // this policy + carol's active policy from the activation test
    expect(await expirePolicies(h.runtime, dayAfter)).toBe(0);
    const after = await h.call('dave', 'GET', `/v1/policies/${p.id}`);
    expect(after.body).toMatchObject({ status: 'expired' });
    expect(after.body.expiredAt).toBeTruthy();
    const ev = (await h.flush()).filter((e) => e.eventType === 'PolicyExpired' && e.aggregateId === p.id);
    expect(ev).toHaveLength(1);
    expect(ev[0]?.payload).toEqual({
      policyId: p.id,
      policyNumber: p.policyNumber,
      clientId: IDS.dave,
      expiryDate: detail.expiryDate,
    });
    expect((await h.call('dave', 'POST', `/v1/policies/${p.id}/cancel`, { reason: 'x' })).status).toBe(409);
  });

  it('[AC-LST-01] policy lists support pagination, filters and sort', async () => {
    const all = await h.call('admin', 'GET', '/v1/policies?pageSize=100&sort=policyNumber');
    expect(all.status).toBe(200);
    const numbers = all.body.data.map((p: { policyNumber: string }) => p.policyNumber);
    expect(numbers).toEqual([...numbers].sort());
    expect(all.body.data[0].underwritingFlags).toBeDefined();
    expect(all.body.data[0].statusHistory).toBeUndefined();
    const cancelled = await h.call('admin', 'GET', '/v1/policies?status=cancelled');
    expect(cancelled.body.data.length).toBeGreaterThan(0);
    expect(cancelled.body.data.every((p: { status: string }) => p.status === 'cancelled')).toBe(true);
    const dave = await h.call(
      'admin',
      'GET',
      `/v1/policies?clientId=${IDS.dave}&productId=${IDS.autoStd}&sort=-expiryDate`,
    );
    expect(dave.body.data.every((p: { clientId: string }) => p.clientId === IDS.dave)).toBe(true);
    const paged = await h.call('carol', 'GET', '/v1/policies?pageSize=1&page=2&sort=status');
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.data[0].underwritingFlags).toBeUndefined();
    expect((await h.call('admin', 'GET', '/v1/policies?sort=premiumMinor')).status).toBe(400);
  });

  it('[AC-AUD-01][AC-AUD-02] every policy transition is audited with actor and correlation id', async () => {
    const res = await h.call(
      'admin',
      'GET',
      '/v1/audit-logs?resourceType=policy&pageSize=100&outcome=success',
    );
    const actions = new Set(res.body.data.map((a: { action: string }) => a.action));
    for (const a of [
      'policy.submit',
      'policy.approve',
      'policy.reject',
      'policy.activate',
      'policy.cancel',
      'policy.expire',
    ])
      expect(actions).toContain(a);
    expect(res.body.data.every((a: { correlationId: string }) => a.correlationId.length > 0)).toBe(true);
  });
});
