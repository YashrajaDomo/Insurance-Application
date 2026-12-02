// Notifications: inbox and preferences for everyone; templates and operational settings for admins.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import { dateTime, label } from '../format';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { ErrorNote, PageState } from '../ui/PageState';

const CATEGORIES = ['account', 'quote', 'policy', 'claim', 'payment'];

interface Notification {
  id: string;
  category: string;
  channel: string;
  subject: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}
interface Preference {
  category: string;
  email: boolean;
  inApp: boolean;
}
interface Template {
  key: string;
  channel: string;
  category: string;
  subject: string;
  body: string;
  placeholders: string[];
  updatedAt: string;
}
interface Settings {
  emailEnabled: boolean;
  inAppEnabled: boolean;
  senderAddress: string;
  quietHoursUtc: { start: string; end: string } | null;
}

export function Notifications() {
  const [reloadKey, setReloadKey] = useState(0);
  const { busy, error, run } = useAction();
  const act = async (path: string, success?: string) => {
    if (await run(() => api(path, { method: 'POST' }), success)) setReloadKey((k) => k + 1);
  };
  return (
    <>
      <PageHeader
        title="Notifications"
        description="Updates about your quotes, policies, claims and payments."
        actions={
          <>
            <Button
              busy={busy}
              onClick={() => act('/api/v1/notifications/read-all', 'All notifications marked as read.')}
            >
              <Icon name="check" size={16} /> Mark all read
            </Button>
            <Link className="btn btn-secondary" to="/notifications/preferences">
              <Icon name="settings" size={16} /> Preferences
            </Link>
          </>
        }
      />
      <ErrorNote error={error} />
      <DataList<Notification>
        path="/api/v1/notifications"
        fixed={{ channel: 'in_app' }}
        reloadKey={reloadKey}
        filters={[
          { name: 'unread', label: 'Read state', options: ['true', 'false'] },
          { name: 'category', label: 'Category', options: CATEGORIES },
        ]}
        sorts={['-createdAt', 'createdAt']}
        emptyText="You have no notifications."
        columns={[
          { label: 'When', render: (n) => dateTime(n.createdAt) },
          { label: 'Category', render: (n) => label(n.category) },
          {
            label: 'Message',
            render: (n) => (
              <div className={n.readAt ? 'muted' : ''}>
                {n.readAt ? <span>{n.subject}</span> : <strong>{n.subject}</strong>}
                <div className="pre">{n.body}</div>
              </div>
            ),
          },
          {
            label: 'Action',
            render: (n) =>
              n.readAt ? (
                <span className="muted">Read</span>
              ) : (
                <Button size="sm" onClick={() => act(`/api/v1/notifications/${n.id}/read`)}>
                  Mark read
                </Button>
              ),
          },
        ]}
      />
    </>
  );
}

export function Preferences() {
  const { data, error, loading } = useApi<{ preferences: Preference[] }>('/api/v1/notification-preferences');
  return (
    <>
      <PageHeader
        back={{ to: '/notifications', label: 'Notifications' }}
        title="Notification preferences"
        description="Choose how we tell you about each kind of update."
      />
      <PageState loading={loading} error={error}>
        {data && <PreferencesForm initial={data.preferences} />}
      </PageState>
    </>
  );
}

function PreferencesForm({ initial }: { initial: Preference[] }) {
  const [prefs, setPrefs] = useState(() =>
    CATEGORIES.map(
      (category) => initial.find((p) => p.category === category) ?? { category, email: true, inApp: true },
    ),
  );
  const { busy, error, run } = useAction();
  const set = (category: string, field: 'email' | 'inApp', value: boolean) =>
    setPrefs(prefs.map((p) => (p.category === category ? { ...p, [field]: value } : p)));
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(
      () => api('/api/v1/notification-preferences', { method: 'PUT', body: { preferences: prefs } }),
      'Preferences saved.',
    );
  }
  return (
    <form className="card narrow" onSubmit={submit}>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Category</th>
              <th scope="col">Email</th>
              <th scope="col">In app</th>
            </tr>
          </thead>
          <tbody>
            {prefs.map((p) => (
              <tr key={p.category}>
                <td>{label(p.category)}</td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${p.category} email`}
                    checked={p.category === 'account' ? true : p.email}
                    disabled={p.category === 'account'}
                    onChange={(e) => set(p.category, 'email', e.target.checked)}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label={`${p.category} in app`}
                    checked={p.inApp}
                    onChange={(e) => set(p.category, 'inApp', e.target.checked)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted form-foot">Security emails about your account are always sent.</p>
      <ErrorNote error={error} />
      <Button kind="primary" type="submit" busy={busy}>
        Save preferences
      </Button>
    </form>
  );
}

export function Templates() {
  const [editing, setEditing] = useState<Template | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  return (
    <>
      <PageHeader
        title="Notification templates"
        description="The wording of emails and in-app messages sent to users."
      />
      {editing && (
        <TemplateForm
          key={`${editing.key}/${editing.channel}`}
          template={editing}
          onClose={() => {
            setEditing(null);
            setReloadKey((k) => k + 1);
          }}
        />
      )}
      <DataList<Template>
        path="/api/v1/notification-templates"
        reloadKey={reloadKey}
        rowKey={(t) => `${t.key}/${t.channel}`}
        filters={[
          { name: 'channel', label: 'Channel', options: ['email', 'in_app'] },
          { name: 'category', label: 'Category', options: CATEGORIES },
        ]}
        sorts={['key', '-key', '-updatedAt']}
        emptyText="No templates."
        columns={[
          { label: 'Key', render: (t) => t.key },
          { label: 'Channel', render: (t) => label(t.channel) },
          { label: 'Subject', render: (t) => t.subject },
          { label: 'Updated', render: (t) => dateTime(t.updatedAt) },
          {
            label: 'Action',
            render: (t) => (
              <Button size="sm" onClick={() => setEditing(t)}>
                Edit
              </Button>
            ),
          },
        ]}
      />
    </>
  );
}

function TemplateForm({ template, onClose }: { template: Template; onClose: () => void }) {
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const { busy, error, run, fields } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const path = `/api/v1/notification-templates/${template.key}/${template.channel}`;
    if (await run(() => api(path, { method: 'PUT', body: { subject, body } }), 'Template saved.')) onClose();
  }
  return (
    <Card title={`Edit ${template.key} (${label(template.channel)})`} className="admin-box">
      <form onSubmit={submit} noValidate>
        <p className="muted">
          Placeholders: {template.placeholders.map((p) => `{{${p}}}`).join(' ') || 'none'}. Values are
          HTML-escaped.
        </p>
        <Field label="Subject" required error={fields.subject}>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <Field label="Body" required error={fields.body}>
          <textarea rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
        <ErrorNote error={error} shownFields={['subject', 'body']} />
        <div className="actions">
          <Button kind="primary" type="submit" busy={busy} disabled={!subject.trim() || !body.trim()}>
            Save template
          </Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

export function NotificationSettings() {
  const { data, error, loading, reload } = useApi<Settings>('/api/v1/notification-settings');
  return (
    <>
      <PageHeader
        title="Notification settings"
        description="Turn delivery channels on or off and set quiet hours for everyone."
      />
      <PageState loading={loading && !data} error={error}>
        {data && <SettingsForm initial={data} onSaved={reload} />}
      </PageState>
    </>
  );
}

function SettingsForm({ initial, onSaved }: { initial: Settings; onSaved: () => void }) {
  const [form, setForm] = useState({
    emailEnabled: initial.emailEnabled,
    inAppEnabled: initial.inAppEnabled,
    senderAddress: initial.senderAddress,
    start: initial.quietHoursUtc?.start ?? '',
    end: initial.quietHoursUtc?.end ?? '',
  });
  const { busy, error, run, fields } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = {
      emailEnabled: form.emailEnabled,
      inAppEnabled: form.inAppEnabled,
      senderAddress: form.senderAddress,
      quietHoursUtc: form.start && form.end ? { start: form.start, end: form.end } : null,
    };
    if (await run(() => api('/api/v1/notification-settings', { method: 'PUT', body }), 'Settings saved.'))
      onSaved();
  }
  return (
    <form className="card narrow" onSubmit={submit}>
      <label className="check">
        <input
          type="checkbox"
          checked={form.emailEnabled}
          onChange={(e) => setForm({ ...form, emailEnabled: e.target.checked })}
        />
        Email channel enabled
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={form.inAppEnabled}
          onChange={(e) => setForm({ ...form, inAppEnabled: e.target.checked })}
        />
        In-app channel enabled
      </label>
      <Field label="Sender address" required error={fields.senderAddress}>
        <input
          type="email"
          value={form.senderAddress}
          onChange={(e) => setForm({ ...form, senderAddress: e.target.value })}
        />
      </Field>
      <div className="grid">
        <Field label="Quiet hours start (UTC)" error={fields['quietHoursUtc.start']}>
          <input
            type="time"
            value={form.start}
            onChange={(e) => setForm({ ...form, start: e.target.value })}
          />
        </Field>
        <Field label="Quiet hours end (UTC)" error={fields['quietHoursUtc.end']}>
          <input type="time" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} />
        </Field>
      </div>
      <ErrorNote error={error} shownFields={['senderAddress', 'quietHoursUtc.start', 'quietHoursUtc.end']} />
      <Button kind="primary" type="submit" busy={busy}>
        Save settings
      </Button>
    </form>
  );
}
