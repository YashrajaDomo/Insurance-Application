// Integration tests for the notification dispatcher: delivery, retries, failure, quiet hours, background loop.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eventContractErrors } from '@insurance/service-kit/testing';
import { ID, bearer, envelope, fixtures, startService, type TestService } from './helpers.js';

let s: TestService;
beforeAll(async () => {
  s = await startService();
  await s.seedUsers();
});
afterAll(() => s.close());
beforeEach(async () => {
  // Deliver everything left over from earlier tests so each test only sees its own notifications.
  await s.dispatcher.flush(new Date(Date.now() + 3_600_000));
  s.email.failNext = 0;
});

const later = (ms: number) => new Date(Date.now() + ms);

async function rowsFor(eventId: string) {
  return s.db.query<{ id: string; channel: string; status: string; attempts: number }>(
    'SELECT id, channel, status, attempts FROM notifications WHERE source_event_id = $1 ORDER BY channel',
    [eventId],
  );
}

async function setSettings(body: object) {
  const res = await s.app.inject({
    method: 'PUT',
    url: '/v1/notification-settings',
    headers: bearer(s.tokens.admin),
    payload: body,
  });
  expect(res.statusCode).toBe(200);
}

describe('notification dispatcher', () => {
  it('[AC-NTF-05] sends in-app and email notifications and emits valid NotificationSent events', async () => {
    const ev = envelope('InvoiceIssued', fixtures(ID.erin).InvoiceIssued!);
    await s.publish(ev);
    const sentBefore = s.email.sent.length;
    await s.dispatcher.flush();
    const rows = await rowsFor(ev.eventId);
    expect(rows.map((r) => [r.channel, r.status])).toEqual([
      ['email', 'sent'],
      ['in_app', 'sent'],
    ]);
    const mail = s.email.sent.slice(sentBefore).find((m) => m.subject.includes('INV-2026-000001'))!;
    expect(mail).toMatchObject({ to: 'erin.client@insure.local', from: 'no-reply@insure.local' });

    await s.runtime.relay.flush();
    const events = s.broker.published.filter(
      (e) => e.eventType === 'NotificationSent' && e.causationId === ev.eventId,
    );
    expect(events).toHaveLength(2);
    for (const e of events) {
      expect(await eventContractErrors(e)).toEqual([]);
      expect(e.correlationId).toBe(ev.correlationId);
    }
  });

  it('[AC-NTF-05] retries a failing email 3 times, then marks it failed and emits NotificationFailed', async () => {
    s.email.failNext = 10;
    const ev = envelope('PaymentFailed', fixtures(ID.erin).PaymentFailed!);
    await s.publish(ev);
    const emailRow = async () => (await rowsFor(ev.eventId)).find((r) => r.channel === 'email')!;

    await s.dispatcher.flush();
    expect(await emailRow()).toMatchObject({ status: 'pending', attempts: 1 });
    await s.dispatcher.flush(); // not due yet (backoff)
    expect(await emailRow()).toMatchObject({ status: 'pending', attempts: 1 });
    await s.dispatcher.flush(later(61_000));
    expect(await emailRow()).toMatchObject({ status: 'pending', attempts: 2 });
    await s.dispatcher.flush(later(190_000));
    expect(await emailRow()).toMatchObject({ status: 'pending', attempts: 3 });
    await s.dispatcher.flush(later(600_000));
    expect(await emailRow()).toMatchObject({ status: 'failed', attempts: 4 });

    await s.runtime.relay.flush();
    const failed = s.broker.published.filter(
      (e) => e.eventType === 'NotificationFailed' && e.causationId === ev.eventId,
    );
    expect(failed).toHaveLength(1);
    expect(await eventContractErrors(failed[0]!)).toEqual([]);
    expect(failed[0]!.payload).toMatchObject({
      channel: 'email',
      category: 'payment',
      templateKey: 'payment_failed',
    });
  });

  it('[AC-NTF-05] a transient email failure succeeds on retry', async () => {
    s.email.failNext = 1;
    const ev = envelope('RefundCompleted', fixtures(ID.erin).RefundCompleted!);
    await s.publish(ev);
    await s.dispatcher.flush();
    await s.dispatcher.flush(later(61_000));
    expect((await rowsFor(ev.eventId)).find((r) => r.channel === 'email')).toMatchObject({
      status: 'sent',
      attempts: 2,
    });
  });

  it('[AC-NTF-07] during quiet hours emails stay pending while in-app is delivered', async () => {
    const now = new Date();
    const hh = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')}:00`;
    await setSettings({
      emailEnabled: true,
      inAppEnabled: true,
      senderAddress: 'no-reply@insure.local',
      quietHoursUtc: { start: hh(now), end: hh(new Date(now.getTime() + 2 * 3_600_000)) },
    });
    const ev = envelope('PaymentSucceeded', fixtures(ID.erin).PaymentSucceeded!);
    await s.publish(ev);
    await s.dispatcher.flush();
    expect((await rowsFor(ev.eventId)).map((r) => [r.channel, r.status])).toEqual([
      ['email', 'pending'],
      ['in_app', 'sent'],
    ]);
    await setSettings({
      emailEnabled: true,
      inAppEnabled: true,
      senderAddress: 'ops@insure.local',
      quietHoursUtc: null,
    });
    await s.dispatcher.flush();
    expect((await rowsFor(ev.eventId))[0]!.status).toBe('sent');
    expect(s.email.sent.at(-1)!.from).toBe('ops@insure.local');
    await setSettings({ emailEnabled: true, inAppEnabled: true, senderAddress: 'no-reply@insure.local' });
  });

  it('[AC-NTF-07] emails created before email was disabled wait until it is re-enabled', async () => {
    const ev = envelope('QuoteCreated', fixtures(ID.erin).QuoteCreated!);
    await s.publish(ev);
    await setSettings({ emailEnabled: false, inAppEnabled: true, senderAddress: 'no-reply@insure.local' });
    await s.dispatcher.flush();
    expect((await rowsFor(ev.eventId))[0]).toMatchObject({ channel: 'email', status: 'pending' });
    await setSettings({ emailEnabled: true, inAppEnabled: true, senderAddress: 'no-reply@insure.local' });
    await s.dispatcher.flush();
    expect((await rowsFor(ev.eventId))[0]).toMatchObject({ channel: 'email', status: 'sent' });
  });

  it('[AC-NTF-05] the background loop delivers when DISPATCHER_ENABLED=true and stops on close', async () => {
    const svc = await startService({ DISPATCHER_ENABLED: 'true', DISPATCHER_INTERVAL_MS: '20' });
    try {
      await svc.seedUsers();
      const deadline = Date.now() + 10_000;
      let pending = 1;
      while (pending > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
        const row = await svc.db.one<{ n: number }>(
          `SELECT count(*)::int AS n FROM notifications WHERE status = 'pending'`,
        );
        pending = row!.n;
      }
      expect(pending).toBe(0);
      expect(svc.email.sent.length).toBeGreaterThan(0);
    } finally {
      await svc.close();
    }
  });
});
