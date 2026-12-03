// Integration tests for event consumers: recipients, duplicates, preferences, settings, policy document generation.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EXPECTED,
  ID,
  bearer,
  envelope,
  fixtures,
  identityChanged,
  startService,
  type TestService,
} from './helpers.js';

// One service per file (booting PGlite is slow); tests use separate clients/policies where state matters.
let s: TestService;
beforeAll(async () => {
  s = await startService();
  await s.seedUsers();
});
afterAll(() => s.close());

async function notificationsFor(eventId: string) {
  return s.db.query<{
    user_id: string;
    channel: string;
    template_key: string;
    category: string;
    status: string;
    subject: string;
    body: string;
  }>(
    'SELECT user_id, channel, template_key, category, status, subject, body FROM notifications WHERE source_event_id = $1 ORDER BY user_id, channel',
    [eventId],
  );
}

describe('event consumers', () => {
  it('[AC-NTF-01] IdentityChanged created sends a welcome (account) notification on both channels', async () => {
    const rows = await s.db.query<{ channel: string; category: string; recipient_email: string }>(
      `SELECT channel, category, recipient_email FROM notifications WHERE user_id = $1 AND template_key = 'account_welcome' ORDER BY channel`,
      [ID.carol],
    );
    expect(rows.map((r) => [r.channel, r.category])).toEqual([
      ['email', 'account'],
      ['in_app', 'account'],
    ]);
    expect(rows[0]!.recipient_email).toBe('carol.client@insure.local');
  });

  it('[AC-NTF-01] IdentityChanged status_changed sends an account notice', async () => {
    // sam (suspended) is reactivated
    const ev = identityChanged(
      { id: ID.sam, email: 'sam.suspended@insure.local', name: 'Sam', role: 'client', status: 'active' },
      'status_changed',
      2,
    );
    await s.publish(ev);
    const rows = await notificationsFor(ev.eventId);
    expect(rows.map((r) => r.template_key)).toEqual(['account_status_changed', 'account_status_changed']);
    expect(rows[0]!.body).toContain('<strong>active</strong>');
  });

  for (const [eventType, [templateKey, withAgents, withAdmins]] of Object.entries(EXPECTED)) {
    const who = `${withAgents ? ' and assigned agents' : ''}${withAdmins ? ' and admins' : ''}`;
    it(`[AC-NTF-01] ${withAdmins ? '[AC-CLM-14] ' : ''}${eventType} notifies the client${who}`, async () => {
      const ev = envelope(eventType, fixtures()[eventType]!);
      await s.publish(ev);
      const rows = await notificationsFor(ev.eventId);
      const recipients = [...new Set(rows.map((r) => r.user_id))].sort();
      // carol is assigned to alice (not bob)
      expect(recipients).toEqual(
        [ID.carol, ...(withAgents ? [ID.alice] : []), ...(withAdmins ? [ID.admin] : [])].sort(),
      );
      expect(rows.every((r) => r.template_key === templateKey && r.status === 'pending')).toBe(true);
      expect(rows.filter((r) => r.user_id === ID.carol).map((r) => r.channel)).toEqual(['email', 'in_app']);
    });
  }

  it('[AC-NTF-04] duplicate delivery never creates duplicate notifications', async () => {
    s.broker.duplicateDelivery = true;
    const ev = envelope('ClaimSubmitted', fixtures().ClaimSubmitted!);
    await s.publish(ev);
    await s.publish(ev); // redelivered again later
    s.broker.duplicateDelivery = false;
    expect(await notificationsFor(ev.eventId)).toHaveLength(6); // carol + alice + admin, 2 channels each
  });

  it('[AC-NTF-01] uses projected client names and HTML-escapes them', async () => {
    await s.publish(
      envelope(
        'CustomerUpdated',
        { ...fixtures().CustomerUpdated!, fullName: '<b>Carol</b> & Co' },
        ID.carol,
        2,
      ),
    );
    const ev = envelope('PolicyApproved', fixtures().PolicyApproved!);
    await s.publish(ev);
    const row = (await notificationsFor(ev.eventId)).find(
      (r) => r.user_id === ID.alice && r.channel === 'email',
    )!;
    expect(row.body).toContain('&lt;b&gt;Carol&lt;/b&gt; &amp; Co');
    const carolMail = await s.db.one<{ recipient_email: string }>(
      `SELECT recipient_email FROM notifications WHERE source_event_id = $1 AND user_id = $2 AND channel = 'email'`,
      [ev.eventId, ID.carol],
    );
    expect(carolMail!.recipient_email).toBe('carol.contact@example.com');
  });

  it('[AC-NTF-03] preferences turn channels off per category', async () => {
    const res = await s.app.inject({
      method: 'PUT',
      url: '/v1/notification-preferences',
      headers: bearer(s.tokens.dave),
      payload: {
        preferences: [
          { category: 'payment', email: false, inApp: true },
          { category: 'quote', email: true, inApp: false },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const pay = envelope('InvoiceIssued', fixtures(ID.dave).InvoiceIssued!);
    const quote = envelope('QuoteCreated', fixtures(ID.dave).QuoteCreated!);
    await s.publish(pay, quote);
    expect((await notificationsFor(pay.eventId)).map((r) => r.channel)).toEqual(['in_app']);
    expect((await notificationsFor(quote.eventId)).map((r) => r.channel)).toEqual(['email']);
  });

  it('[AC-NTF-07] a globally disabled channel is skipped, account emails included', async () => {
    const res = await s.app.inject({
      method: 'PUT',
      url: '/v1/notification-settings',
      headers: bearer(s.tokens.admin),
      payload: { emailEnabled: false, inAppEnabled: true, senderAddress: 'ops@insure.local' },
    });
    expect(res.statusCode).toBe(200);
    const ev = envelope('PaymentFailed', fixtures().PaymentFailed!);
    const status = identityChanged(
      { id: ID.dave, email: 'dave.client@insure.local', name: 'Dave', role: 'client' },
      'status_changed',
      3,
    );
    await s.publish(ev, status);
    expect((await notificationsFor(ev.eventId)).map((r) => r.channel)).toEqual(['in_app']);
    expect((await notificationsFor(status.eventId)).map((r) => r.channel)).toEqual(['in_app']);
    await s.app.inject({
      method: 'PUT',
      url: '/v1/notification-settings',
      headers: bearer(s.tokens.admin),
      payload: { emailEnabled: true, inAppEnabled: true, senderAddress: 'no-reply@insure.local' },
    });
  });

  it('[AC-NTF-01] removed assignments stop agent notifications', async () => {
    await s.publish(
      identityChanged(
        { id: ID.bob, email: 'bob.agent@insure.local', name: 'Bob', role: 'agent', assigned: [] },
        'assignment_changed',
        2,
      ),
    );
    const ev = envelope('ClaimPaid', fixtures(ID.erin).ClaimPaid!);
    await s.publish(ev);
    expect([...new Set((await notificationsFor(ev.eventId)).map((r) => r.user_id))]).toEqual([ID.erin]);
  });

  it('[AC-DOC-01][AC-DOC-02] PolicyActivated generates an accessible PDF policy document and emits DocumentUploaded', async () => {
    s.broker.duplicateDelivery = true;
    const policyId = randomUUID();
    await s.publish(
      envelope(
        'CustomerUpdated',
        { ...fixtures().CustomerUpdated!, fullName: '<b>Carol</b> & Co' },
        ID.carol,
        2,
      ),
    );
    const first = envelope('PolicyActivated', fixtures(ID.carol, policyId).PolicyActivated!);
    const second = envelope('PolicyActivated', fixtures(ID.carol, policyId).PolicyActivated!); // another event, same policy
    await s.publish(first, second);
    s.broker.duplicateDelivery = false;
    const docs = await s.db.query<{
      id: string;
      owner_client_id: string;
      kind: string;
      content_type: string;
      file_name: string;
    }>('SELECT id, owner_client_id, kind, content_type, file_name FROM documents WHERE related_id = $1', [
      policyId,
    ]);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      owner_client_id: ID.carol,
      kind: 'policy_document',
      content_type: 'application/pdf',
    });
    const metadataUrl = `/v1/documents/${docs[0]!.id}`;
    expect(
      (await s.app.inject({ method: 'GET', url: metadataUrl, headers: bearer(s.tokens.carol) })).statusCode,
    ).toBe(200);
    expect(
      (await s.app.inject({ method: 'GET', url: metadataUrl, headers: bearer(s.tokens.alice) })).statusCode,
    ).toBe(200);
    expect(
      (await s.app.inject({ method: 'GET', url: metadataUrl, headers: bearer(s.tokens.admin) })).statusCode,
    ).toBe(200);
    expect(
      (await s.app.inject({ method: 'GET', url: metadataUrl, headers: bearer(s.tokens.dave) })).statusCode,
    ).toBe(404);
    expect(
      (await s.app.inject({ method: 'GET', url: metadataUrl, headers: bearer(s.tokens.bob) })).statusCode,
    ).toBe(404);
    await s.runtime.relay.flush();
    const uploaded = s.broker.published.filter(
      (e) => e.eventType === 'DocumentUploaded' && e.payload['relatedId'] === policyId,
    );
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.causationId).toBe(first.eventId);

    const res = await s.app.inject({
      method: 'GET',
      url: `/v1/documents/${docs[0]!.id}/content`,
      headers: bearer(s.tokens.carol),
    });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    expect(res.rawPayload.toString('latin1')).toContain('POL-2026-000001');
    expect(res.rawPayload.toString('latin1')).toContain('Policyholder: <b>Carol</b> & Co'); // projected CustomerUpdated name
  });

  it('[AC-EVT-03] malformed payloads are dead-lettered, not silently dropped', async () => {
    const before = s.broker.deadLetters.length;
    await s.publish(envelope('ClaimPaid', { clientId: 'not-a-uuid' }));
    expect(s.broker.deadLetters).toHaveLength(before + 1);
  });
});
