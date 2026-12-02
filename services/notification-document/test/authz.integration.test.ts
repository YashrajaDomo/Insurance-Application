// Authorization matrix: 401 without token, 403 wrong role, 404 cross-account (client + agent), admin allowed,
// suspended accounts rejected, assignment removal revokes access, denied mutations audited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ID,
  PDF_BYTES,
  bearer,
  identityChanged,
  multipart,
  startService,
  type TestService,
} from './helpers.js';

let s: TestService;
let erinDoc: string;
let daveDoc: string;
let erinNotification: string;

beforeAll(async () => {
  s = await startService();
  await s.seedUsers();
  const up = async (token: string, fields: Record<string, string>) => {
    const body = multipart(fields, [{ filename: 'e.pdf', contentType: 'application/pdf', data: PDF_BYTES }]);
    const res = await s.app.inject({
      method: 'POST',
      url: '/v1/documents',
      headers: { ...bearer(token), ...body.headers },
      payload: body.payload,
    });
    return res.json().id as string;
  };
  erinDoc = await up(s.tokens.erin, { kind: 'other' });
  daveDoc = await up(s.tokens.dave, { kind: 'other' });
  erinNotification = (await s.db.one<{ id: string }>(
    'SELECT id FROM notifications WHERE user_id = $1 LIMIT 1',
    [ID.erin],
  ))!.id;
});
afterAll(() => s.close());

const req = (method: 'GET' | 'POST' | 'PUT', url: string, token?: string, payload?: object) =>
  s.app.inject({ method, url, headers: token ? bearer(token) : {}, ...(payload ? { payload } : {}) });

describe('authorization matrix', () => {
  it('[AC-AUTHZ-01] every endpoint requires a valid token', async () => {
    for (const [method, url] of [
      ['GET', '/v1/notifications'],
      ['POST', `/v1/notifications/${erinNotification}/read`],
      ['POST', '/v1/notifications/read-all'],
      ['GET', '/v1/notification-preferences'],
      ['PUT', '/v1/notification-preferences'],
      ['GET', '/v1/notification-templates'],
      ['PUT', '/v1/notification-templates/payment_failed/email'],
      ['GET', '/v1/notification-settings'],
      ['PUT', '/v1/notification-settings'],
      ['GET', '/v1/documents'],
      ['POST', '/v1/documents'],
      ['GET', `/v1/documents/${erinDoc}`],
      ['GET', `/v1/documents/${erinDoc}/content`],
      ['GET', '/v1/audit-logs'],
    ] as const) {
      const res = await req(method, url);
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      expect(res.json().code).toBe('UNAUTHENTICATED');
    }
    const expired = await s.auth.token({ userId: ID.carol, role: 'client' }, { expiresIn: '-1m' });
    expect((await req('GET', '/v1/notifications', expired)).statusCode).toBe(401);
  });

  it('[AC-AUTHZ-03] non-admins get 403 on admin endpoints and denied mutations are audited', async () => {
    for (const token of [s.tokens.carol, s.tokens.alice]) {
      expect((await req('GET', '/v1/notification-templates', token)).statusCode).toBe(403);
      expect((await req('GET', '/v1/notification-settings', token)).statusCode).toBe(403);
      expect((await req('GET', '/v1/audit-logs', token)).statusCode).toBe(403);
      expect(
        (
          await req('PUT', '/v1/notification-templates/payment_failed/email', token, {
            subject: 'x',
            body: 'y',
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await req('PUT', '/v1/notification-settings', token, {
            emailEnabled: false,
            inAppEnabled: false,
            senderAddress: 'a@b.co',
          })
        ).statusCode,
      ).toBe(403);
    }
    const audit = await req('GET', '/v1/audit-logs?outcome=denied&actorId=' + ID.alice, s.tokens.admin);
    expect(
      audit
        .json()
        .data.map((a: { action: string }) => a.action)
        .sort(),
    ).toEqual(['notification_settings.update', 'notification_template.update']);
  });

  it("[AC-AUTHZ-04] a client cannot read another client's documents or notifications (404)", async () => {
    expect((await req('GET', `/v1/documents/${erinDoc}`, s.tokens.carol)).statusCode).toBe(404);
    expect((await req('GET', `/v1/documents/${erinDoc}/content`, s.tokens.carol)).statusCode).toBe(404);
    expect((await req('POST', `/v1/notifications/${erinNotification}/read`, s.tokens.carol)).statusCode).toBe(
      404,
    );
    const list = await req('GET', '/v1/documents', s.tokens.carol);
    expect(list.json().data).toEqual([]);
    const filtered = await req('GET', `/v1/documents?ownerClientId=${ID.erin}`, s.tokens.carol);
    expect(filtered.json().data).toEqual([]);
    // even admins cannot mark another user's notification read: notifications are strictly own
    expect((await req('POST', `/v1/notifications/${erinNotification}/read`, s.tokens.admin)).statusCode).toBe(
      404,
    );
  });

  it("[AC-AUTHZ-02] an agent sees only assigned clients' documents (cross-account 404)", async () => {
    expect((await req('GET', `/v1/documents/${daveDoc}`, s.tokens.alice)).statusCode).toBe(200);
    expect((await req('GET', `/v1/documents/${erinDoc}`, s.tokens.alice)).statusCode).toBe(404);
    expect((await req('GET', `/v1/documents/${erinDoc}/content`, s.tokens.alice)).statusCode).toBe(404);
    const list = await req('GET', '/v1/documents', s.tokens.alice);
    expect(list.json().data.map((d: { id: string }) => d.id)).toEqual([daveDoc]);
  });

  it('[AC-AUTHZ-03] uploads for inaccessible clients are 404 and audited as denied', async () => {
    for (const [token, owner] of [
      [s.tokens.carol, ID.erin],
      [s.tokens.alice, ID.erin],
    ] as const) {
      const body = multipart({ kind: 'other', ownerClientId: owner }, [
        { filename: 'x.pdf', contentType: 'application/pdf', data: PDF_BYTES },
      ]);
      const res = await s.app.inject({
        method: 'POST',
        url: '/v1/documents',
        headers: { ...bearer(token), ...body.headers },
        payload: body.payload,
      });
      expect(res.statusCode).toBe(404);
    }
    const audit = await req('GET', '/v1/audit-logs?outcome=denied&action=document.upload', s.tokens.admin);
    expect(audit.json().page.totalItems).toBe(2);
  });

  it("[AC-AUTHZ-02] admin can access any client's documents", async () => {
    expect((await req('GET', `/v1/documents/${erinDoc}`, s.tokens.admin)).statusCode).toBe(200);
    expect((await req('GET', `/v1/documents/${erinDoc}/content`, s.tokens.admin)).statusCode).toBe(200);
    expect((await req('GET', '/v1/documents', s.tokens.admin)).json().page.totalItems).toBe(2);
  });

  it('[AC-AUTHZ-05] assignment removal revokes agent access after projection', async () => {
    await s.publish(
      identityChanged(
        {
          id: ID.alice,
          email: 'alice.agent@insure.local',
          name: 'Alice',
          role: 'agent',
          assigned: [ID.carol],
        },
        'assignment_changed',
        2,
      ),
    );
    expect((await req('GET', `/v1/documents/${daveDoc}`, s.tokens.alice)).statusCode).toBe(404);
    expect((await req('GET', '/v1/documents', s.tokens.alice)).json().data).toEqual([]);
  });

  it('[AC-IAM-05] suspended accounts are rejected even with a valid token', async () => {
    expect((await req('GET', '/v1/notifications', s.tokens.sam)).statusCode).toBe(403);
    await s.publish(
      identityChanged(
        { id: ID.dave, email: 'dave.client@insure.local', name: 'Dave', role: 'client', status: 'suspended' },
        'status_changed',
        2,
      ),
    );
    expect((await req('GET', `/v1/documents/${daveDoc}`, s.tokens.dave)).statusCode).toBe(403);
  });
});
