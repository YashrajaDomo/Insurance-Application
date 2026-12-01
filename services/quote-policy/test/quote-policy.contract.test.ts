// Contract tests: every produced event matches its JSON schema; representative responses of every
// operation match contracts/openapi/quote-policy.yaml; consumers accept schema-valid fixtures.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventContractErrors, openApiResponseErrors } from '@insurance/service-kit/testing';
import type { EventEnvelope } from '@insurance/service-kit';
import { autoStd, event, IDS, identityEvent, paymentEvent, productEvent } from './fixtures.js';
import {
  createApprovedPolicy,
  createDraftPolicy,
  createQuote,
  startHarness,
  type Harness,
} from './harness.js';
import { expirePolicies } from '../src/jobs.js';

let h: Harness;
const produced: EventEnvelope[] = [];

beforeAll(async () => {
  h = await startHarness();
});
afterAll(() => h.close());

async function check(
  user: Parameters<Harness['call']>[0],
  method: string,
  url: string,
  template: string,
  body?: unknown,
  headers?: Record<string, string>,
) {
  const res = await h.call(user, method, url, body, headers);
  const errors = await openApiResponseErrors('quote-policy', method, template, res.status, res.body);
  expect(errors, `${method} ${template} ${res.status}`).toEqual([]);
  return res;
}

describe('consumer contracts', () => {
  it('[AC-EVT-04] fixtures fed to consumers are schema-valid', async () => {
    const fixtures = [
      identityEvent(IDS.carol, 'client', 1),
      identityEvent(IDS.alice, 'agent', 1, { assignedClientIds: [IDS.carol] }),
      productEvent(autoStd()),
      event('CustomerUpdated', IDS.carol, 1, {
        clientId: IDS.carol,
        email: 'c@insure.local',
        fullName: 'C',
        profileComplete: true,
        change: 'created',
      }),
      paymentEvent({ policyId: IDS.autoStd, clientId: IDS.carol, amountMinor: 100 }),
      paymentEvent({ clientId: IDS.carol, amountMinor: 100, kind: 'claim_payout' }),
    ];
    for (const f of fixtures) expect(await eventContractErrors(f), f.eventType).toEqual([]);
  });
});

describe('HTTP and event contracts', () => {
  it('[AC-EVT-04][AC-LST-01] quote operations conform to the OpenAPI contract', async () => {
    const created = await check('carol', 'POST', '/v1/quotes', '/v1/quotes', {
      productId: IDS.autoStd,
      inputs: h.defaultInputs,
      coverageCodes: ['COLL'],
    });
    const id = created.body.id;
    const other = await createQuote(h, 'carol');
    await check('carol', 'POST', '/v1/quotes', '/v1/quotes', { productId: IDS.autoStd, inputs: {} });
    await check('carol', 'POST', '/v1/quotes', '/v1/quotes', {
      clientId: IDS.erin,
      productId: IDS.autoStd,
      inputs: h.defaultInputs,
    });
    await check(null, 'POST', '/v1/quotes', '/v1/quotes', {});
    await check('sam', 'POST', '/v1/quotes', '/v1/quotes', {});
    await check('carol', 'GET', '/v1/quotes?sort=-validUntil', '/v1/quotes');
    await check('carol', 'GET', '/v1/quotes?sort=nope', '/v1/quotes');
    await check('carol', 'GET', `/v1/quotes/compare?ids=${id},${other.id}`, '/v1/quotes/compare');
    await check('carol', 'GET', `/v1/quotes/compare?ids=${id}`, '/v1/quotes/compare');
    await check('erin', 'GET', `/v1/quotes/compare?ids=${id},${other.id}`, '/v1/quotes/compare');
    await check('carol', 'GET', `/v1/quotes/${id}`, '/v1/quotes/{id}');
    await check('carol', 'GET', '/v1/quotes/not-a-uuid', '/v1/quotes/{id}');
    await check('erin', 'GET', `/v1/quotes/${id}`, '/v1/quotes/{id}');
    await check('carol', 'GET', `/v1/quotes/${id}/calculation`, '/v1/quotes/{id}/calculation');
    await check('carol', 'PATCH', `/v1/quotes/${id}`, '/v1/quotes/{id}', { coverageCodes: ['COMP'] });
    await check(
      'carol',
      'PATCH',
      `/v1/quotes/${id}`,
      '/v1/quotes/{id}',
      { coverageCodes: ['COMP'] },
      { 'if-match': '"1"' },
    );
    await check('carol', 'POST', `/v1/quotes/${id}/convert`, '/v1/quotes/{id}/convert');
    await check('carol', 'POST', `/v1/quotes/${id}/convert`, '/v1/quotes/{id}/convert');
  });

  it('[AC-EVT-04][AC-POL-08] policy, underwriting and audit operations conform to the OpenAPI contract', async () => {
    const draft = await createDraftPolicy(h, 'carol');
    await check('carol', 'GET', '/v1/policies?sort=expiryDate', '/v1/policies');
    await check('admin', 'GET', '/v1/policies?status=draft', '/v1/policies');
    await check('carol', 'GET', `/v1/policies/${draft.id}`, '/v1/policies/{id}');
    await check('erin', 'GET', `/v1/policies/${draft.id}`, '/v1/policies/{id}');
    await check('carol', 'POST', `/v1/policies/${draft.id}/submit`, '/v1/policies/{id}/submit');
    await check('carol', 'POST', `/v1/policies/${draft.id}/submit`, '/v1/policies/{id}/submit');
    await check('carol', 'POST', `/v1/policies/${draft.id}/decision`, '/v1/policies/{id}/decision', {
      decision: 'approve',
    });
    await check('admin', 'POST', `/v1/policies/${draft.id}/decision`, '/v1/policies/{id}/decision', {
      decision: 'reject',
    });
    await check('admin', 'POST', `/v1/policies/${draft.id}/decision`, '/v1/policies/{id}/decision', {
      decision: 'approve',
    });
    await check('admin', 'GET', `/v1/policies/${draft.id}`, '/v1/policies/{id}');
    await check('carol', 'POST', `/v1/policies/${draft.id}/cancel`, '/v1/policies/{id}/cancel', {
      reason: 'No longer needed',
    });
    await check('carol', 'POST', `/v1/policies/${draft.id}/cancel`, '/v1/policies/{id}/cancel', {
      reason: 'again',
    });
    await check('carol', 'POST', `/v1/policies/${draft.id}/cancel`, '/v1/policies/{id}/cancel', {});
    const rejected = await createDraftPolicy(h, 'carol');
    await h.call('carol', 'POST', `/v1/policies/${rejected.id}/submit`);
    await check('admin', 'POST', `/v1/policies/${rejected.id}/decision`, '/v1/policies/{id}/decision', {
      decision: 'reject',
      reason: 'Risk',
    });

    const rules = await check('admin', 'GET', '/v1/underwriting-rules', '/v1/underwriting-rules');
    await check('carol', 'GET', '/v1/underwriting-rules', '/v1/underwriting-rules');
    const ruleId = rules.body.data[0].id;
    await check('admin', 'PUT', `/v1/underwriting-rules/${ruleId}`, '/v1/underwriting-rules/{id}', {
      enabled: true,
    });
    await check('admin', 'PUT', `/v1/underwriting-rules/${ruleId}`, '/v1/underwriting-rules/{id}', {
      params: { nope: 1 },
    });
    await check(
      'admin',
      'PUT',
      `/v1/underwriting-rules/${ruleId}`,
      '/v1/underwriting-rules/{id}',
      { enabled: true },
      { 'if-match': '"1"' },
    );
    await check(
      'admin',
      'PUT',
      '/v1/underwriting-rules/30000000-0000-4000-8000-000000000999',
      '/v1/underwriting-rules/{id}',
      { enabled: true },
    );
    await check('carol', 'PUT', `/v1/underwriting-rules/${ruleId}`, '/v1/underwriting-rules/{id}', {
      enabled: true,
    });
    await check('admin', 'GET', '/v1/audit-logs?outcome=denied', '/v1/audit-logs');
    await check('carol', 'GET', '/v1/audit-logs', '/v1/audit-logs');
  });

  it('[AC-EVT-04] every event produced by quote-policy validates against its contract schema', async () => {
    const young = { inputs: { driverAge: 19, vehicleValueBand: 'high', region: 'urban' } };
    const p = await createApprovedPolicy(h, 'carol', young);
    await h.publish(paymentEvent({ policyId: p.id, clientId: IDS.carol, amountMinor: p.premiumMinor }));
    const active = await createApprovedPolicy(h, 'carol');
    await h.publish(
      paymentEvent({ policyId: active.id, clientId: IDS.carol, amountMinor: active.premiumMinor }),
    );
    await h.call('carol', 'POST', `/v1/policies/${active.id}/cancel`, { reason: 'Sold the car' });
    await expirePolicies(h.runtime, '9999-12-31');
    await h.runtime.relay.flush();
    await h.broker.drain();
    produced.push(...h.broker.published.filter((e) => e.producer === 'quote-policy'));
    const types = new Set(produced.map((e) => e.eventType));
    expect(types).toEqual(
      new Set([
        'QuoteCreated',
        'QuoteConverted',
        'PolicySubmitted',
        'PolicyApproved',
        'PolicyActivated',
        'PolicyCancelled',
        'PolicyExpired',
      ]),
    );
    for (const e of produced)
      expect(await eventContractErrors(e), `${e.eventType} ${JSON.stringify(e.payload)}`).toEqual([]);
  });
});
