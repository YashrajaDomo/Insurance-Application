// Creates pending notifications for an event: picks recipients, applies settings and preferences, renders templates.
import { randomUUID } from 'node:crypto';
import type { EventEnvelope, Queryable } from '@insurance/service-kit';
import {
  CATEGORIES,
  TEMPLATES,
  findTemplate,
  renderTemplate,
  type Category,
  type Channel,
} from './domain/templates.js';

export interface Settings {
  emailEnabled: boolean;
  inAppEnabled: boolean;
  senderAddress: string;
  quietHoursUtc: { start: string; end: string } | null;
  version: number;
  updatedAt: string;
}

export async function loadSettings(db: Queryable): Promise<Settings> {
  const rows = await db.query<{
    email_enabled: boolean;
    in_app_enabled: boolean;
    sender_address: string;
    quiet_start: string | null;
    quiet_end: string | null;
    version: number;
    updated_at: Date;
  }>('SELECT * FROM notification_settings WHERE id = 1');
  const r = rows[0]!;
  return {
    emailEnabled: r.email_enabled,
    inAppEnabled: r.in_app_enabled,
    senderAddress: r.sender_address,
    quietHoursUtc: r.quiet_start && r.quiet_end ? { start: r.quiet_start, end: r.quiet_end } : null,
    version: r.version,
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

export interface Preference {
  category: Category;
  email: boolean;
  inApp: boolean;
}

/** All categories for a user; missing rows mean "everything on". */
export async function loadPreferences(db: Queryable, userId: string): Promise<Preference[]> {
  const rows = await db.query<{ category: Category; email: boolean; in_app: boolean }>(
    'SELECT category, email, in_app FROM notification_preferences WHERE user_id = $1',
    [userId],
  );
  return CATEGORIES.map((category) => {
    const r = rows.find((x) => x.category === category);
    return { category, email: r ? r.email : true, inApp: r ? r.in_app : true };
  });
}

/** Inserts any missing default templates. Runs on every boot, so the service works without seeding. */
export async function ensureDefaultTemplates(db: Queryable): Promise<void> {
  for (const t of TEMPLATES) {
    for (const [channel, body] of [
      ['email', t.emailBody],
      ['in_app', t.inAppBody],
    ] as const) {
      await db.query(
        `INSERT INTO notification_templates (template_key, channel, subject, body) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`,
        [t.key, channel, t.subject, body],
      );
    }
  }
}

interface UserInfo {
  name: string;
  accountEmail: string | null;
  contactEmail: string | null;
}

async function userInfo(db: Queryable, userId: string): Promise<UserInfo> {
  const rows = await db.query<{
    display_name: string | null;
    email: string | null;
    full_name: string | null;
    c_email: string | null;
  }>(
    `SELECT u.display_name, u.email, c.full_name, c.email AS c_email
     FROM (SELECT $1::text AS id) x
     LEFT JOIN user_directory u ON u.user_id = x.id
     LEFT JOIN customer_contacts c ON c.client_id = x.id`,
    [userId],
  );
  const r = rows[0];
  return {
    name: r?.full_name || r?.display_name || '',
    accountEmail: r?.email ?? null,
    contactEmail: r?.c_email ?? r?.email ?? null,
  };
}

/** Display name of a client: customer full name, else identity display name. */
export async function clientName(db: Queryable, clientId: string): Promise<string> {
  return (await userInfo(db, clientId)).name;
}

/** Email address used for a user: account mails go to the login email, others to the contact email. */
export async function recipientEmail(
  db: Queryable,
  userId: string,
  category: Category,
): Promise<string | null> {
  const u = await userInfo(db, userId);
  return category === 'account' ? u.accountEmail : u.contactEmail;
}

export interface NotifyInput {
  event: EventEnvelope;
  templateKey: string;
  clientId: string;
  /** Also notify agents currently assigned to the client (policy and claim events). */
  includeAgents: boolean;
  /** Also notify every active admin (claims needing an admin decision, AC-CLM-14). */
  includeAdmins?: boolean;
  /** Do not notify the client (admin-only notices such as the AI assessment, AC-CLM-13). */
  excludeClient?: boolean;
  vars: Record<string, string | undefined>;
  /** Override the recipient's email (welcome mail: the address comes in the event itself). */
  email?: string;
}

/** Inserts `pending` notifications inside the consumer transaction. Duplicates are ignored by the unique key. */
export async function createNotifications(tx: Queryable, input: NotifyInput): Promise<number> {
  const template = findTemplate(input.templateKey);
  if (!template) throw new Error(`unknown template ${input.templateKey}`);
  const category = template.category;
  const settings = await loadSettings(tx);

  const recipients = input.excludeClient ? [] : [input.clientId];
  if (input.includeAgents) {
    const agents = await tx.query<{ agent_id: string }>(
      'SELECT agent_id FROM agent_assignments WHERE client_id = $1 AND active = true ORDER BY agent_id',
      [input.clientId],
    );
    recipients.push(...agents.map((a) => a.agent_id));
  }
  if (input.includeAdmins) {
    const admins = await tx.query<{ user_id: string }>(
      `SELECT user_id FROM user_directory WHERE role = 'admin' AND status = 'active' ORDER BY user_id`,
    );
    for (const a of admins) if (!recipients.includes(a.user_id)) recipients.push(a.user_id);
  }
  const name = await clientName(tx, input.clientId);

  let created = 0;
  for (const userId of recipients) {
    const prefs = (await loadPreferences(tx, userId)).find((p) => p.category === category)!;
    const channels: Channel[] = [];
    if (settings.inAppEnabled && prefs.inApp) channels.push('in_app');
    // account emails cannot be disabled by the user (only by the admin's global switch)
    if (settings.emailEnabled && (prefs.email || category === 'account')) channels.push('email');

    const recipientName = (await clientName(tx, userId)) || name;
    const vars = { ...input.vars, recipientName, clientName: name };
    for (const channel of channels) {
      const rows = await tx.query<{ subject: string; body: string }>(
        'SELECT subject, body FROM notification_templates WHERE template_key = $1 AND channel = $2',
        [template.key, channel],
      );
      const tpl = rows[0] ?? {
        subject: template.subject,
        body: channel === 'email' ? template.emailBody : template.inAppBody,
      };
      const email =
        channel === 'email' ? (input.email ?? (await recipientEmail(tx, userId, category))) : null;
      const inserted = await tx.query(
        `INSERT INTO notifications (id, user_id, channel, category, template_key, subject, body, recipient_email,
           source_event_id, source_event_type, correlation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (source_event_id, user_id, channel) DO NOTHING RETURNING id`,
        [
          randomUUID(),
          userId,
          channel,
          category,
          template.key,
          renderTemplate(tpl.subject, vars),
          renderTemplate(tpl.body, vars),
          email,
          input.event.eventId,
          input.event.eventType,
          input.event.correlationId,
        ],
      );
      created += inserted.length;
    }
  }
  return created;
}
