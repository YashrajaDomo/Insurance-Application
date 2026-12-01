// Delivers pending notifications: in-app is marked sent at once, email goes through the EmailProvider.
// Each outcome emits NotificationSent / NotificationFailed via the outbox. Failed emails are retried
// up to 3 times (4 attempts in total) with a growing delay, then marked failed.
import { enqueueEvent, makeEvent, type Db, type Logger } from '@insurance/service-kit';
import type { EmailProvider } from './email.js';
import { isQuietTime } from './domain/quiet-hours.js';
import { loadSettings, recipientEmail } from './notify.js';
import type { Category } from './domain/templates.js';

export const MAX_EMAIL_RETRIES = 3;
const RETRY_DELAY_MS = 60_000;
const BATCH = 100;

interface PendingRow {
  id: string;
  user_id: string;
  channel: 'email' | 'in_app';
  category: Category;
  template_key: string;
  subject: string;
  body: string;
  recipient_email: string | null;
  attempts: number;
  version: number;
  source_event_id: string;
  correlation_id: string;
}

export class NotificationDispatcher {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly email: EmailProvider,
    private readonly logger: Logger,
  ) {}

  start(intervalMs: number) {
    const tick = async () => {
      try {
        await this.flush();
      } catch (err) {
        this.logger.error({ err }, 'notification dispatcher tick failed');
      }
      this.timer = setTimeout(tick, intervalMs);
    };
    this.timer = setTimeout(tick, intervalMs);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Processes everything that is due now. Returns the number of notifications whose status changed. */
  async flush(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const settings = await loadSettings(this.db);
      const quiet = isQuietTime(now, settings.quietHoursUtc);
      const rows = await this.db.query<PendingRow>(
        `SELECT id, user_id, channel, category, template_key, subject, body, recipient_email, attempts, version,
                source_event_id, correlation_id
         FROM notifications WHERE status = 'pending' AND next_attempt_at <= $1
         ORDER BY created_at, id LIMIT ${BATCH}`,
        [now.toISOString()],
      );
      let changed = 0;
      for (const n of rows) {
        if (n.channel === 'in_app') {
          await this.markSent(n, now);
          changed++;
          continue;
        }
        // Emails wait while email is globally disabled or during quiet hours.
        if (!settings.emailEnabled || quiet) continue;
        try {
          const to = n.recipient_email ?? (await recipientEmail(this.db, n.user_id, n.category));
          if (!to) throw new Error('recipient has no email address');
          await this.email.send({ from: settings.senderAddress, to, subject: n.subject, html: n.body });
          await this.markSent(n, now);
        } catch (err) {
          await this.markAttemptFailed(n, now, err instanceof Error ? err.message : String(err));
        }
        changed++;
      }
      return changed;
    } finally {
      this.running = false;
    }
  }

  private payload(n: PendingRow) {
    return {
      notificationId: n.id,
      userId: n.user_id,
      channel: n.channel,
      category: n.category,
      templateKey: n.template_key,
      sourceEventId: n.source_event_id,
    };
  }

  private context(n: PendingRow) {
    return {
      producer: 'notification-document',
      actor: { userId: 'system', role: 'system' } as const,
      correlationId: n.correlation_id,
      causationId: n.source_event_id,
    };
  }

  private async markSent(n: PendingRow, now: Date) {
    await this.db.tx(async (tx) => {
      const updated = await tx.query<{ version: number }>(
        `UPDATE notifications SET status = 'sent', sent_at = $2, attempts = attempts + 1, version = version + 1, updated_at = now()
         WHERE id = $1 AND status = 'pending' RETURNING version`,
        [n.id, now.toISOString()],
      );
      if (!updated[0]) return;
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'NotificationSent',
            aggregateType: 'notification',
            aggregateId: n.id,
            aggregateVersion: updated[0].version,
            payload: this.payload(n),
          },
          this.context(n),
        ),
      );
    });
  }

  private async markAttemptFailed(n: PendingRow, now: Date, error: string) {
    const attempts = n.attempts + 1;
    const giveUp = attempts > MAX_EMAIL_RETRIES;
    this.logger.warn({ notificationId: n.id, attempts, giveUp }, 'email delivery failed');
    await this.db.tx(async (tx) => {
      if (!giveUp) {
        const retryAt = new Date(now.getTime() + RETRY_DELAY_MS * 2 ** (attempts - 1));
        await tx.query(
          `UPDATE notifications SET attempts = $2, last_error = $3, next_attempt_at = $4, updated_at = now()
           WHERE id = $1 AND status = 'pending'`,
          [n.id, attempts, error.slice(0, 500), retryAt.toISOString()],
        );
        return;
      }
      const updated = await tx.query<{ version: number }>(
        `UPDATE notifications SET status = 'failed', attempts = $2, last_error = $3, version = version + 1, updated_at = now()
         WHERE id = $1 AND status = 'pending' RETURNING version`,
        [n.id, attempts, error.slice(0, 500)],
      );
      if (!updated[0]) return;
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'NotificationFailed',
            aggregateType: 'notification',
            aggregateId: n.id,
            aggregateVersion: updated[0].version,
            payload: { ...this.payload(n), error: error.slice(0, 500) },
          },
          this.context(n),
        ),
      );
    });
  }
}
