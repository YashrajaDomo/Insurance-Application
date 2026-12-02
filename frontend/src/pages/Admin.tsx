// Admin pages: users (create, role, status, agent assignments), underwriting rules, audit logs and security events.
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { dateTime, label } from '../format';
import type { AccountUser, AuditRecord, Page } from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { ConfirmDialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { JsonEditor } from '../ui/JsonEditor';
import { EmptyState, ErrorNote, PageState } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';

const ROLES = ['client', 'agent', 'admin'];
const USER_STATUSES = ['active', 'suspended', 'deactivated'];

export function Users() {
  const [reloadKey, setReloadKey] = useState(0);
  return (
    <>
      <PageHeader
        title="Users"
        description="Accounts, roles and access. Open a user to change their role or status."
      />
      <CreateUser onCreated={() => setReloadKey((k) => k + 1)} />
      <DataList<AccountUser>
        path="/api/v1/users"
        reloadKey={reloadKey}
        filters={[
          { name: 'q', label: 'Search' },
          { name: 'role', label: 'Role', options: ROLES },
          { name: 'status', label: 'Status', options: USER_STATUSES },
        ]}
        sorts={['-createdAt', 'email', 'displayName']}
        emptyText="No users match."
        columns={[
          { label: 'Name', render: (u) => <Link to={`/admin/users/${u.id}`}>{u.displayName}</Link> },
          { label: 'Email', render: (u) => u.email },
          { label: 'Role', render: (u) => <span className="badge">{u.role}</span> },
          { label: 'Status', render: (u) => <StatusBadge status={u.status} /> },
          { label: 'Created', render: (u) => dateTime(u.createdAt) },
        ]}
      />
    </>
  );
}

function CreateUser({ onCreated }: { onCreated: () => void }) {
  const empty = { email: '', displayName: '', role: 'agent', password: '' };
  const [form, setForm] = useState(empty);
  const { busy, error, run, fields } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api('/api/v1/users', { method: 'POST', body: form }), 'User created.')) {
      setForm(empty);
      onCreated();
    }
  }
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [name]: e.target.value });
  return (
    <details className="card">
      <summary>Create an agent or admin</summary>
      <form onSubmit={submit} noValidate>
        <div className="grid">
          <Field label="Email" required error={fields.email}>
            <input type="email" value={form.email} onChange={set('email')} placeholder="name@insure.local" />
          </Field>
          <Field label="Name" required error={fields.displayName}>
            <input value={form.displayName} onChange={set('displayName')} />
          </Field>
          <Field label="Role" required error={fields.role}>
            <select value={form.role} onChange={set('role')}>
              <option value="agent">agent</option>
              <option value="admin">admin</option>
            </select>
          </Field>
          <Field label="Temporary password" required error={fields.password} hint="At least 12 characters.">
            <input
              type="password"
              value={form.password}
              onChange={set('password')}
              autoComplete="new-password"
            />
          </Field>
        </div>
        <ErrorNote error={error} shownFields={['email', 'displayName', 'role', 'password']} />
        <Button
          kind="primary"
          type="submit"
          busy={busy}
          disabled={!form.email.includes('@') || !form.displayName.trim() || form.password.length < 12}
        >
          Create user
        </Button>
      </form>
    </details>
  );
}

export function UserDetail() {
  const { id = '' } = useParams();
  const me = useUser();
  const { data: u, error, loading, reload } = useApi<AccountUser>(`/api/v1/users/${id}`);
  return (
    <PageState loading={loading && !u} error={error}>
      {u && (
        <>
          <PageHeader
            back={{ to: '/admin/users', label: 'Users' }}
            title={
              <>
                {u.displayName} <StatusBadge status={u.status} />
              </>
            }
            description={`${u.email} · ${u.role}${u.statusReason ? ` · ${u.statusReason}` : ''}`}
          />
          {u.id === me.id ? (
            <EmptyState compact text="You cannot change your own role or status." />
          ) : (
            <>
              <RoleForm user={u} onChange={reload} />
              {u.status !== 'deactivated' && <StatusForm user={u} onChange={reload} />}
            </>
          )}
          {u.role === 'agent' && <Assignments agentId={u.id} />}
        </>
      )}
    </PageState>
  );
}

function RoleForm({ user, onChange }: { user: AccountUser; onChange: () => void }) {
  const [role, setRole] = useState<string>(user.role);
  const { busy, error, run } = useAction();
  async function save() {
    const ok = await run(
      () => api(`/api/v1/users/${user.id}`, { method: 'PATCH', body: { role } }),
      `Role changed to ${role}.`,
    );
    if (ok) onChange();
  }
  return (
    <Card title="Role">
      <div className="inline-form">
        <Field label="Role" hint="Moving an agent to another role clears their assigned clients.">
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </Field>
        <Button busy={busy} disabled={role === user.role} onClick={save}>
          Change role
        </Button>
      </div>
      <ErrorNote error={error} />
    </Card>
  );
}

const statusText: Record<string, { title: string; button: string; body: string; done: string }> = {
  suspended: {
    title: 'Suspend this user?',
    button: 'Suspend user',
    body: 'They are signed out and cannot sign in until reactivated.',
    done: 'User suspended.',
  },
  active: {
    title: 'Reactivate this user?',
    button: 'Reactivate',
    body: 'They can sign in again.',
    done: 'User reactivated.',
  },
  deactivated: {
    title: 'Deactivate this user permanently?',
    button: 'Deactivate',
    body: 'They are signed out and can never sign in again. This cannot be undone.',
    done: 'User deactivated.',
  },
};

function StatusForm({ user, onChange }: { user: AccountUser; onChange: () => void }) {
  const [reason, setReason] = useState('');
  const [next, setNext] = useState<string | null>(null);
  const { busy, error, run, fields } = useAction();
  async function change() {
    if (!next) return;
    const body = { status: next, reason };
    const ok = await run(
      () => api(`/api/v1/users/${user.id}/status`, { method: 'POST', body }),
      statusText[next]!.done,
    );
    setNext(null);
    if (ok) {
      setReason('');
      onChange();
    }
  }
  return (
    <Card title="Account status">
      <Field label="Reason for status change" required error={fields.reason}>
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Recorded in the audit log"
        />
      </Field>
      <div className="actions">
        {user.status === 'active' && (
          <Button disabled={busy || !reason.trim()} onClick={() => setNext('suspended')}>
            Suspend
          </Button>
        )}
        {user.status === 'suspended' && (
          <Button disabled={busy || !reason.trim()} onClick={() => setNext('active')}>
            Reactivate
          </Button>
        )}
        <Button kind="danger" disabled={busy || !reason.trim()} onClick={() => setNext('deactivated')}>
          Deactivate (permanent)
        </Button>
      </div>
      <ErrorNote error={error} shownFields={['reason']} />
      {next && (
        <ConfirmDialog
          title={statusText[next]!.title}
          confirmLabel={statusText[next]!.button}
          tone={next === 'active' ? 'primary' : 'danger'}
          busy={busy}
          onConfirm={change}
          onCancel={() => setNext(null)}
        >
          <p>
            <strong>{user.displayName}</strong> ({user.email})
          </p>
          <p>{statusText[next]!.body}</p>
          <p>Reason: {reason}</p>
        </ConfirmDialog>
      )}
    </Card>
  );
}

interface AssignmentSet {
  clientIds: string[];
  clients: { id: string; email: string; displayName: string; status: string }[];
}

function Assignments({ agentId }: { agentId: string }) {
  const current = useApi<AssignmentSet>(`/api/v1/agents/${agentId}/assignments`);
  const clients = useApi<Page<AccountUser>>(
    '/api/v1/users?role=client&status=active&pageSize=100&sort=displayName',
  );
  const [adding, setAdding] = useState('');
  const { busy, error, run } = useAction();
  const ids = current.data?.clientIds ?? [];
  async function save(clientIds: string[]) {
    if (
      await run(
        () => api(`/api/v1/agents/${agentId}/assignments`, { method: 'PUT', body: { clientIds } }),
        'Assignments updated.',
      )
    ) {
      setAdding('');
      current.reload();
    }
  }
  return (
    <Card title="Assigned clients">
      <PageState
        loading={current.loading && !current.data}
        error={current.error}
        empty={ids.length === 0}
        emptyText="No clients assigned."
      >
        <ul className="rows">
          {current.data?.clients.map((c) => (
            <li key={c.id}>
              <span className="row-main">
                <span>{c.displayName}</span>
                <small>{c.email}</small>
              </span>
              <Button
                size="sm"
                kind="ghost"
                disabled={busy}
                onClick={() => save(ids.filter((x) => x !== c.id))}
                aria-label={`Remove ${c.displayName}`}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      </PageState>
      <PageState loading={clients.loading} error={clients.error}>
        <div className="inline-form">
          <Field label="Assign a client">
            <select value={adding} onChange={(e) => setAdding(e.target.value)}>
              <option value="">Choose…</option>
              {clients.data?.data
                .filter((c) => !ids.includes(c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName} ({c.email})
                  </option>
                ))}
            </select>
          </Field>
          <Button kind="primary" busy={busy} disabled={!adding} onClick={() => save([...ids, adding])}>
            Assign
          </Button>
        </div>
      </PageState>
      <ErrorNote error={error} />
    </Card>
  );
}

interface Rule {
  id: string;
  code: string;
  description: string;
  type: string;
  params: Record<string, unknown>;
  enabled: boolean;
  updatedAt: string;
}

export function UnderwritingRules() {
  const [editing, setEditing] = useState<Rule | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const close = () => {
    setEditing(null);
    setReloadKey((k) => k + 1);
  };
  return (
    <>
      <PageHeader
        title="Underwriting rules"
        description="Rules flag submitted policies for a closer look; they never block on their own."
      />
      {editing && <RuleForm key={editing.id} rule={editing} onClose={close} />}
      <DataList<Rule>
        path="/api/v1/underwriting-rules"
        reloadKey={reloadKey}
        filters={[
          {
            name: 'type',
            label: 'Type',
            options: ['max_total_premium', 'max_coverage_limit', 'input_range'],
          },
          { name: 'enabled', label: 'Enabled', options: ['true', 'false'] },
        ]}
        sorts={['code', '-code', '-updatedAt']}
        emptyText="No underwriting rules."
        columns={[
          { label: 'Code', render: (r) => r.code },
          { label: 'Description', render: (r) => r.description },
          { label: 'Type', render: (r) => label(r.type) },
          { label: 'Params', render: (r) => <code>{JSON.stringify(r.params)}</code> },
          {
            label: 'Enabled',
            render: (r) => (
              <span className={`badge ${r.enabled ? 'badge-success' : ''}`}>{r.enabled ? 'On' : 'Off'}</span>
            ),
          },
          {
            label: 'Action',
            render: (r) => (
              <Button size="sm" onClick={() => setEditing(r)}>
                Edit
              </Button>
            ),
          },
        ]}
      />
    </>
  );
}

function RuleForm({ rule, onClose }: { rule: Rule; onClose: () => void }) {
  const [description, setDescription] = useState(rule.description);
  const [enabled, setEnabled] = useState(rule.enabled);
  const { busy, error, run, fields } = useAction();
  const path = `/api/v1/underwriting-rules/${rule.id}`;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api(path, { method: 'PUT', body: { description, enabled } }), 'Rule saved.'))
      onClose();
  }
  return (
    <Card title={`Edit ${rule.code}`} className="admin-box">
      <form onSubmit={save} noValidate>
        <Field label="Description" required error={fields.description}>
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled
        </label>
        <ErrorNote error={error} shownFields={['description']} />
        <div className="actions">
          <Button kind="primary" type="submit" busy={busy}>
            Save
          </Button>
          <Button onClick={onClose}>Close</Button>
        </div>
      </form>
      <JsonEditor
        label="Params"
        value={rule.params}
        onSave={(params) => api(path, { method: 'PUT', body: { params } })}
      />
    </Card>
  );
}

const AUDIT_SERVICES = ['identity', 'customer', 'quote', 'claims', 'payments', 'notification'];

const auditColumns = [
  { label: 'When', render: (a: AuditRecord) => dateTime(a.occurredAt) },
  { label: 'Action', render: (a: AuditRecord) => a.action },
  { label: 'Actor', render: (a: AuditRecord) => `${a.actorRole} ${a.actorId.slice(0, 8)}` },
  { label: 'Resource', render: (a: AuditRecord) => `${a.resourceType} ${a.resourceId?.slice(0, 8) ?? ''}` },
  { label: 'Outcome', render: (a: AuditRecord) => <StatusBadge status={a.outcome} /> },
  { label: 'Correlation', render: (a: AuditRecord) => <small>{a.correlationId}</small> },
];

const auditFilters = [
  { name: 'outcome', label: 'Outcome', options: ['success', 'denied', 'failure'] },
  { name: 'actorId', label: 'Actor ID' },
  { name: 'from', label: 'From', type: 'date' as const },
  { name: 'to', label: 'To', type: 'date' as const },
];

export function AuditLogs() {
  const [service, setService] = useState('');
  return (
    <>
      <PageHeader
        title="Audit logs"
        description="Every admin action and access decision, per service. Records cannot be edited."
      />
      <div className="filters">
        <Field label="Service">
          <select value={service} onChange={(e) => setService(e.target.value)}>
            <option value="">Choose a service…</option>
            {AUDIT_SERVICES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </Field>
      </div>
      {service ? (
        <DataList<AuditRecord>
          key={service}
          path={`/api/v1/audit/${service}`}
          filters={[
            { name: 'action', label: 'Action' },
            { name: 'resourceType', label: 'Resource type' },
            ...auditFilters,
          ]}
          sorts={['-occurredAt', 'occurredAt', 'action']}
          emptyText="No audit records match."
          columns={auditColumns}
        />
      ) : (
        <EmptyState icon="list" text="Pick a service to see its audit log." />
      )}
    </>
  );
}

export function SecurityEvents() {
  return (
    <>
      <PageHeader
        title="Security events"
        description="Sign-ins, lockouts, token reuse and password changes."
      />
      <DataList<AuditRecord>
        path="/api/v1/security-events"
        filters={[
          {
            name: 'action',
            label: 'Event',
            options: [
              'LOGIN_SUCCEEDED',
              'LOGIN_FAILED',
              'SECURITY_LOCKOUT',
              'REFRESH_TOKEN_REUSE',
              'AUTH_CODE_REUSE',
              'TOKEN_REVOKED',
              'PASSWORD_CHANGED',
              'PASSWORD_CHANGE_FAILED',
            ],
          },
          ...auditFilters,
        ]}
        sorts={['-occurredAt', 'occurredAt']}
        emptyText="No security events match."
        columns={auditColumns}
      />
    </>
  );
}
