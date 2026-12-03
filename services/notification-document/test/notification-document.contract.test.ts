// Contract tests: consumer fixtures and produced events match contracts/events; responses match the OpenAPI contract.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eventContractErrors, openApiResponseErrors } from '@insurance/service-kit/testing';
import { CONSUMED_EVENTS } from '../src/consumers.js';
import {
  ID,
  PDF_BYTES,
  bearer,
  envelope,
  fixtures,
  identityChanged,
  multipart,
  startService,
  type TestService,
} from './helpers.js';

const SERVICE = 'notification-document';
let s: TestService;
beforeAll(async () => {
  s = await startService();
  await s.seedUsers();
});
afterAll(() => s.close());

async function check(
  method: string,
  url: string,
  template: string,
  token: string | undefined,
  payload?: object,
  expected?: number,
) {
  const res = await s.app.inject({
    method: method as 'GET',
    url,
    headers: token ? bearer(token) : {},
    ...(payload ? { payload } : {}),
  });
  if (expected) expect(res.statusCode, `${method} ${url}`).toBe(expected);
  const body = res.headers['content-type']?.toString().includes('json') ? res.json() : undefined;
  expect(
    await openApiResponseErrors(SERVICE, method, template, res.statusCode, body),
    `${method} ${template} ${res.statusCode}`,
  ).toEqual([]);
  return res;
}

describe('contracts', () => {
  it('[AC-EVT-04] every consumer fixture is schema-valid and accepted', async () => {
    const all = { ...fixtures(), IdentityChanged: undefined };
    for (const type of CONSUMED_EVENTS) {
      const ev =
        type === 'IdentityChanged'
          ? identityChanged(
              { id: ID.erin, email: 'erin.client@insure.local', name: 'Erin', role: 'client' },
              'updated',
              5,
            )
          : envelope(type, all[type as keyof typeof all]!);
      expect(await eventContractErrors(ev), type).toEqual([]);
      await s.publish(ev);
    }
    expect(s.broker.deadLetters).toEqual([]);
  });

  it('[AC-EVT-04] produced DocumentUploaded, NotificationSent and NotificationFailed events match their schemas', async () => {
    const body = multipart({ kind: 'claim_evidence', ownerClientId: ID.carol, relatedId: ID.carol }, [
      { filename: 'e.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    await s.app.inject({
      method: 'POST',
      url: '/v1/documents',
      headers: { ...bearer(s.tokens.admin), ...body.headers },
      payload: body.payload,
    });
    s.email.failNext = 1000;
    await s.dispatcher.flush();
    for (const ms of [61_000, 190_000, 600_000]) await s.dispatcher.flush(new Date(Date.now() + ms));
    s.email.failNext = 0;
    await s.runtime.relay.flush();
    const produced = s.broker.published.filter((e) => e.producer === SERVICE);
    for (const type of ['DocumentUploaded', 'NotificationSent', 'NotificationFailed']) {
      expect(
        produced.some((e) => e.eventType === type),
        type,
      ).toBe(true);
    }
    for (const e of produced) expect(await eventContractErrors(e), e.eventType).toEqual([]);
  });

  it('[AC-ERR-01] representative responses of every operation match the OpenAPI contract', async () => {
    const { carol, admin } = s.tokens;
    const notif = await check('GET', '/v1/notifications', '/v1/notifications', carol, undefined, 200);
    const id = notif.json().data[0].id;
    await check('GET', '/v1/notifications?sort=bad', '/v1/notifications', carol, undefined, 400);
    await check('GET', '/v1/notifications', '/v1/notifications', undefined, undefined, 401);
    await check('POST', `/v1/notifications/${id}/read`, '/v1/notifications/{id}/read', carol, undefined, 200);
    await check(
      'POST',
      `/v1/notifications/${id}/read`,
      '/v1/notifications/{id}/read',
      s.tokens.dave,
      undefined,
      404,
    );
    await check('POST', '/v1/notifications/read-all', '/v1/notifications/read-all', carol, undefined, 200);
    await check('GET', '/v1/notification-preferences', '/v1/notification-preferences', carol, undefined, 200);
    await check(
      'PUT',
      '/v1/notification-preferences',
      '/v1/notification-preferences',
      carol,
      { preferences: [{ category: 'quote', email: false, inApp: true }] },
      200,
    );
    await check(
      'PUT',
      '/v1/notification-preferences',
      '/v1/notification-preferences',
      carol,
      { preferences: [{ category: 'account', email: false, inApp: true }] },
      400,
    );
    const tpls = await check(
      'GET',
      '/v1/notification-templates',
      '/v1/notification-templates',
      admin,
      undefined,
      200,
    );
    expect(tpls.json().page.totalItems).toBe(34);
    await check('GET', '/v1/notification-templates', '/v1/notification-templates', carol, undefined, 403);
    const tplPath = '/v1/notification-templates/{key}/{channel}';
    await check(
      'PUT',
      '/v1/notification-templates/claim_paid/in_app',
      tplPath,
      admin,
      { subject: 'Paid', body: 'Claim {{claimNumber}}' },
      200,
    );
    await check(
      'PUT',
      '/v1/notification-templates/claim_paid/in_app',
      tplPath,
      admin,
      { subject: 'Paid', body: '{{bad' },
      400,
    );
    await check(
      'PUT',
      '/v1/notification-templates/nope/in_app',
      tplPath,
      admin,
      { subject: 'x', body: 'y' },
      404,
    );
    await check(
      'PUT',
      '/v1/notification-templates/claim_paid/in_app',
      tplPath,
      carol,
      { subject: 'x', body: 'y' },
      403,
    );
    await s.app
      .inject({
        method: 'PUT',
        url: '/v1/notification-templates/claim_paid/in_app',
        headers: { ...bearer(admin), 'if-match': '"99"' },
        payload: { subject: 'x', body: 'y' },
      })
      .then(async (r) =>
        expect(await openApiResponseErrors(SERVICE, 'PUT', tplPath, r.statusCode, r.json())).toEqual([]),
      );
    await check('GET', '/v1/notification-settings', '/v1/notification-settings', admin, undefined, 200);
    await check(
      'PUT',
      '/v1/notification-settings',
      '/v1/notification-settings',
      admin,
      {
        emailEnabled: true,
        inAppEnabled: true,
        senderAddress: 'no-reply@insure.local',
        quietHoursUtc: { start: '22:00', end: '06:00' },
      },
      200,
    );
    await check(
      'PUT',
      '/v1/notification-settings',
      '/v1/notification-settings',
      admin,
      { emailEnabled: true },
      400,
    );

    const body = multipart({ kind: 'other' }, [
      { filename: 'a.pdf', contentType: 'application/pdf', data: PDF_BYTES },
    ]);
    const up = await s.app.inject({
      method: 'POST',
      url: '/v1/documents',
      headers: { ...bearer(carol), ...body.headers },
      payload: body.payload,
    });
    expect(up.statusCode).toBe(201);
    expect(await openApiResponseErrors(SERVICE, 'POST', '/v1/documents', 201, up.json())).toEqual([]);
    const bad = multipart({ kind: 'other' }, [
      { filename: 'a.txt', contentType: 'text/plain', data: Buffer.from('x') },
    ]);
    const r415 = await s.app.inject({
      method: 'POST',
      url: '/v1/documents',
      headers: { ...bearer(carol), ...bad.headers },
      payload: bad.payload,
    });
    expect(
      await openApiResponseErrors(SERVICE, 'POST', '/v1/documents', r415.statusCode, r415.json()),
    ).toEqual([]);
    await check('GET', '/v1/documents', '/v1/documents', carol, undefined, 200);
    await check('GET', `/v1/documents/${up.json().id}`, '/v1/documents/{id}', carol, undefined, 200);
    await check('GET', `/v1/documents/${up.json().id}`, '/v1/documents/{id}', s.tokens.erin, undefined, 404);
    await check('GET', '/v1/documents/not-a-uuid', '/v1/documents/{id}', carol, undefined, 400);
    await check(
      'GET',
      `/v1/documents/${up.json().id}/content`,
      '/v1/documents/{id}/content',
      carol,
      undefined,
      200,
    );
    await check(
      'GET',
      `/v1/documents/${up.json().id}/content`,
      '/v1/documents/{id}/content',
      s.tokens.erin,
      undefined,
      404,
    );
    await check('GET', '/v1/audit-logs', '/v1/audit-logs', admin, undefined, 200);
    await check('GET', '/v1/audit-logs', '/v1/audit-logs', carol, undefined, 403);
  });
});
