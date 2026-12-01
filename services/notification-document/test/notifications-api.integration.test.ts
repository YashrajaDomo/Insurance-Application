// Integration tests for the notification HTTP API: own notifications, preferences, templates, settings, audit log.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ID, bearer, envelope, fixtures, startService, type TestService } from './helpers.js';

let s: TestService;
beforeAll(async () => {
  s = await startService();
  await s.seedUsers();
  // carol: welcome (2) + quote (2) + invoice (2) notifications
  await s.publish(
    envelope('QuoteCreated', fixtures(ID.carol).QuoteCreated!),
    envelope('InvoiceIssued', fixtures(ID.carol).InvoiceIssued!),
  );
});
afterAll(() => s.close());

const get = (url: string, token: string) => s.app.inject({ method: 'GET', url, headers: bearer(token) });
const send = (
  method: 'POST' | 'PUT',
  url: string,
  token: string,
  payload?: object,
  headers: Record<string, string> = {},
) =>
  s.app.inject({ method, url, headers: { ...bearer(token), ...headers }, ...(payload ? { payload } : {}) });

describe('notifications API', () => {
  it('[AC-NTF-02] [AC-LST-01] lists only own notifications with filters, sort and pagination', async () => {
    const all = await get('/v1/notifications', s.tokens.carol);
    expect(all.statusCode).toBe(200);
    expect(all.json().page).toMatchObject({ page: 1, pageSize: 20, totalItems: 6, totalPages: 1 });
    expect(all.json().data.every((n: { userId: string }) => n.userId === ID.carol)).toBe(true);

    const filtered = await get('/v1/notifications?category=payment&channel=in_app', s.tokens.carol);
    expect(filtered.json().data).toHaveLength(1);
    expect(filtered.json().data[0]).toMatchObject({
      category: 'payment',
      channel: 'in_app',
      templateKey: 'invoice_issued',
    });

    const paged = await get('/v1/notifications?pageSize=4&page=2&sort=createdAt', s.tokens.carol);
    expect(paged.json().data).toHaveLength(2);
    expect(paged.json().page.totalPages).toBe(2);

    expect((await get('/v1/notifications?sort=subject', s.tokens.carol)).statusCode).toBe(400);
    expect((await get('/v1/notifications?category=nope', s.tokens.carol)).statusCode).toBe(400);
    expect((await get('/v1/notifications?unknown=1', s.tokens.carol)).statusCode).toBe(400);
  });

  it('[AC-NTF-02] marks one notification read (idempotent) and filters unread', async () => {
    const first = (await get('/v1/notifications?channel=in_app', s.tokens.carol)).json().data[0];
    const res = await send('POST', `/v1/notifications/${first.id}/read`, s.tokens.carol);
    expect(res.statusCode).toBe(200);
    expect(res.json().readAt).not.toBeNull();
    const again = await send('POST', `/v1/notifications/${first.id}/read`, s.tokens.carol);
    expect(again.json().readAt).toBe(res.json().readAt);
    expect(
      (await get('/v1/notifications?unread=false', s.tokens.carol))
        .json()
        .data.map((n: { id: string }) => n.id),
    ).toEqual([first.id]);
    expect((await get('/v1/notifications?unread=true', s.tokens.carol)).json().page.totalItems).toBe(5);
    expect((await send('POST', '/v1/notifications/not-a-uuid/read', s.tokens.carol)).statusCode).toBe(400);
  });

  it('[AC-NTF-02] marks all own notifications read', async () => {
    const res = await send('POST', '/v1/notifications/read-all', s.tokens.carol);
    expect(res.json()).toEqual({ updated: 5 });
    expect((await get('/v1/notifications?unread=true', s.tokens.carol)).json().page.totalItems).toBe(0);
    // dave's notifications are untouched
    expect((await get('/v1/notifications?unread=true', s.tokens.dave)).json().page.totalItems).toBe(2);
  });

  it('[AC-NTF-03] returns default preferences and updates them', async () => {
    const def = await get('/v1/notification-preferences', s.tokens.erin);
    expect(def.json().preferences).toHaveLength(5);
    expect(def.json().preferences.every((p: { email: boolean; inApp: boolean }) => p.email && p.inApp)).toBe(
      true,
    );
    const res = await send('PUT', '/v1/notification-preferences', s.tokens.erin, {
      preferences: [
        { category: 'claim', email: false, inApp: true },
        { category: 'account', email: true, inApp: false },
      ],
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().preferences).toContainEqual({ category: 'claim', email: false, inApp: true });
    expect(res.json().preferences).toContainEqual({ category: 'account', email: true, inApp: false });
  });

  it('[AC-NTF-03] rejects disabling account emails and invalid preference bodies', async () => {
    const res = await send('PUT', '/v1/notification-preferences', s.tokens.erin, {
      preferences: [{ category: 'account', email: false, inApp: true }],
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('VALIDATION_FAILED');
    const dup = await send('PUT', '/v1/notification-preferences', s.tokens.erin, {
      preferences: [
        { category: 'quote', email: false, inApp: true },
        { category: 'quote', email: true, inApp: true },
      ],
    });
    expect(dup.statusCode).toBe(400);
    const extra = await send('PUT', '/v1/notification-preferences', s.tokens.erin, {
      preferences: [{ category: 'quote', email: false, inApp: true, sms: true }],
    });
    expect(extra.statusCode).toBe(400);
  });

  it('[AC-NTF-06] admin lists templates and edits one (audited); edited template is used for new notifications', async () => {
    const list = await get('/v1/notification-templates?channel=email&category=payment', s.tokens.admin);
    expect(list.statusCode).toBe(200);
    expect(list.json().data.map((t: { key: string }) => t.key)).toEqual([
      'invoice_issued',
      'payment_failed',
      'payment_succeeded',
      'refund_completed',
    ]);
    const tpl = list.json().data.find((t: { key: string }) => t.key === 'payment_succeeded');

    const res = await send(
      'PUT',
      '/v1/notification-templates/payment_succeeded/email',
      s.tokens.admin,
      { subject: 'Paid {{amount}}', body: '<p>Thanks {{recipientName}} {{unknownThing}}</p>' },
      { 'if-match': `"${tpl.version}"` },
    );
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      key: 'payment_succeeded',
      channel: 'email',
      version: tpl.version + 1,
      updatedBy: ID.admin,
    });

    const stale = await send(
      'PUT',
      '/v1/notification-templates/payment_succeeded/email',
      s.tokens.admin,
      { subject: 'x', body: 'y' },
      { 'if-match': `"${tpl.version}"` },
    );
    expect(stale.statusCode).toBe(409);

    const ev = envelope('PaymentSucceeded', fixtures(ID.dave).PaymentSucceeded!);
    await s.publish(ev);
    const row = await s.db.one<{ subject: string; body: string }>(
      `SELECT subject, body FROM notifications WHERE source_event_id = $1 AND channel = 'email'`,
      [ev.eventId],
    );
    expect(row).toEqual({ subject: 'Paid USD 987.65', body: '<p>Thanks Dave Client </p>' });

    const audit = await get('/v1/audit-logs?action=notification_template.update', s.tokens.admin);
    expect(audit.json().data[0]).toMatchObject({
      actorId: ID.admin,
      resourceId: 'payment_succeeded/email',
      outcome: 'success',
    });
  });

  it('[AC-NTF-06] rejects malformed placeholders, oversize text and unknown templates', async () => {
    const url = '/v1/notification-templates/payment_succeeded/in_app';
    expect((await send('PUT', url, s.tokens.admin, { subject: 'Hi {{name', body: 'x' })).statusCode).toBe(
      400,
    );
    expect(
      (await send('PUT', url, s.tokens.admin, { subject: 'x', body: 'a'.repeat(10_001) })).statusCode,
    ).toBe(400);
    expect((await send('PUT', url, s.tokens.admin, { subject: 'x', body: 'y', extra: 1 })).statusCode).toBe(
      400,
    );
    expect(
      (
        await send('PUT', '/v1/notification-templates/no_such_key/email', s.tokens.admin, {
          subject: 'x',
          body: 'y',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await send('PUT', '/v1/notification-templates/payment_succeeded/sms', s.tokens.admin, {
          subject: 'x',
          body: 'y',
        })
      ).statusCode,
    ).toBe(400);
  });

  it('[AC-NTF-07] admin reads and updates settings with validation and If-Match', async () => {
    const cur = await get('/v1/notification-settings', s.tokens.admin);
    expect(cur.json()).toMatchObject({
      emailEnabled: true,
      inAppEnabled: true,
      senderAddress: 'no-reply@insure.local',
      quietHoursUtc: null,
    });
    const body = {
      emailEnabled: true,
      inAppEnabled: false,
      senderAddress: 'ops@insure.local',
      quietHoursUtc: { start: '22:00', end: '06:00' },
    };
    const res = await send('PUT', '/v1/notification-settings', s.tokens.admin, body, {
      'if-match': `"${cur.json().version}"`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ...body, version: cur.json().version + 1 });
    expect(
      (await send('PUT', '/v1/notification-settings', s.tokens.admin, body, { 'if-match': '"1"' }))
        .statusCode,
    ).toBe(409);
    for (const bad of [
      { ...body, senderAddress: 'not-an-email' },
      { ...body, quietHoursUtc: { start: '25:00', end: '06:00' } },
      { ...body, quietHoursUtc: { start: '06:00', end: '06:00' } },
      { emailEnabled: true },
    ]) {
      expect((await send('PUT', '/v1/notification-settings', s.tokens.admin, bad)).statusCode).toBe(400);
    }
    await send('PUT', '/v1/notification-settings', s.tokens.admin, {
      emailEnabled: true,
      inAppEnabled: true,
      senderAddress: 'no-reply@insure.local',
    });
    const audit = await get(
      '/v1/audit-logs?action=notification_settings.update&outcome=success',
      s.tokens.admin,
    );
    expect(audit.json().page.totalItems).toBe(2);
  });

  it('[AC-AUD-02] audit log is filterable and paginated for admins', async () => {
    const res = await get('/v1/audit-logs?pageSize=1&sort=-occurredAt', s.tokens.admin);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toHaveLength(1);
    expect((await get('/v1/audit-logs?outcome=bad', s.tokens.admin)).statusCode).toBe(400);
  });
});
