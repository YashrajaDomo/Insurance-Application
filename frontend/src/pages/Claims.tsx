// Claims: list, new claim against an active policy, detail with history/notes/evidence, edit while submitted, assign and decide (admin).
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { date, dateTime, label, money, toMinor } from '../format';
import type { AccountUser, Claim, ClaimDetail as ClaimRecord, Page, Policy } from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { ConfirmDialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorNote, PageState } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';
import { Table } from '../ui/Table';

const STATUSES = ['submitted', 'under_review', 'approved', 'rejected', 'paid'];

export function Claims() {
  const user = useUser();
  return (
    <>
      <PageHeader
        title={user.role === 'client' ? 'My claims' : 'Claims'}
        description={
          user.role === 'admin'
            ? 'Assign new claims to an assessor, then approve or reject them.'
            : 'File a claim against an active policy and follow its progress.'
        }
        actions={
          user.role !== 'admin' && (
            <Link className="btn btn-primary" to="/claims/new">
              <Icon name="plus" size={16} /> New claim
            </Link>
          )
        }
      />
      <ClaimList />
    </>
  );
}

/** The claims table, also used on the client detail page. */
export function ClaimList({ fixed }: { fixed?: Record<string, string> }) {
  return (
    <DataList<Claim>
      path="/api/v1/claims"
      fixed={fixed}
      filters={[{ name: 'status', label: 'Status', options: STATUSES }]}
      sorts={['-createdAt', 'createdAt', 'incidentDate', '-claimedAmountMinor', 'status']}
      emptyText="No claims."
      columns={[
        { label: 'Claim', render: (c) => <Link to={`/claims/${c.id}`}>{c.claimNumber}</Link> },
        { label: 'Policy', render: (c) => <Link to={`/policies/${c.policyId}`}>{c.policyNumber}</Link> },
        { label: 'Incident', render: (c) => date(c.incidentDate) },
        { label: 'Claimed', render: (c) => money(c.claimedAmountMinor, c.currency) },
        { label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
      ]}
    />
  );
}

export function ClaimNew() {
  const navigate = useNavigate();
  const policies = useApi<Page<Policy>>('/api/v1/policies?status=active&pageSize=100');
  const [form, setForm] = useState({
    policyId: '',
    coverageCode: '',
    incidentDate: '',
    description: '',
    amount: '',
  });
  const [local, setLocal] = useState<Record<string, string>>({});
  const { busy, error, run, fields } = useAction();
  const policy = policies.data?.data.find((p) => p.id === form.policyId);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problems: Record<string, string> = {};
    if (!form.policyId) problems.policyId = 'Choose a policy.';
    if (!form.coverageCode) problems.coverageCode = 'Choose what the claim is for.';
    if (!form.incidentDate) problems.incidentDate = 'Enter the date it happened.';
    if (!form.description.trim()) problems.description = 'Describe what happened.';
    if (!(toMinor(form.amount) > 0)) problems.claimedAmountMinor = 'Enter an amount like 250 or 250.50.';
    setLocal(problems);
    if (Object.keys(problems).length) return;
    const body = {
      policyId: form.policyId,
      coverageCode: form.coverageCode,
      incidentDate: form.incidentDate,
      description: form.description,
      claimedAmountMinor: toMinor(form.amount),
    };
    const claim = await run(() => api<Claim>('/api/v1/claims', { method: 'POST', body }), 'Claim submitted.');
    if (claim) navigate(`/claims/${claim.id}`);
  }
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [name]: e.target.value });
  const err = (name: string) => local[name] ?? fields[name];

  return (
    <>
      <PageHeader
        back={{ to: '/claims', label: 'Claims' }}
        title="New claim"
        description="Tell us what happened. You can add photos or receipts on the next page."
      />
      <PageState
        loading={policies.loading}
        error={policies.error}
        empty={policies.data?.data.length === 0}
        emptyText="You need an active policy to make a claim."
        emptyAction={<Link to="/policies">View your policies</Link>}
      >
        <form className="card narrow" onSubmit={submit} noValidate>
          <Field label="Policy" required error={err('policyId')}>
            <select
              value={form.policyId}
              onChange={(e) => setForm({ ...form, policyId: e.target.value, coverageCode: '' })}
            >
              <option value="">Choose…</option>
              {policies.data?.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.policyNumber} – {p.productName}
                  {p.clientName ? ` (${p.clientName})` : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Coverage"
            required
            error={err('coverageCode')}
            hint={policy ? undefined : 'Choose a policy first.'}
          >
            <select value={form.coverageCode} onChange={set('coverageCode')} disabled={!policy}>
              <option value="">Choose…</option>
              {policy?.coverages.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} (limit {money(c.limitMinor, policy.currency)})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Incident date" required error={err('incidentDate')}>
            <input
              type="date"
              value={form.incidentDate}
              onChange={set('incidentDate')}
              max={new Date().toISOString().slice(0, 10)}
            />
          </Field>
          <Field label="What happened" required error={err('description')}>
            <textarea
              value={form.description}
              onChange={set('description')}
              maxLength={5000}
              placeholder="Where and when it happened, and what was damaged or lost."
            />
          </Field>
          <Field label="Amount claimed" required error={err('claimedAmountMinor')}>
            <input inputMode="decimal" value={form.amount} onChange={set('amount')} placeholder="250.00" />
          </Field>
          <ErrorNote
            error={error}
            shownFields={['policyId', 'coverageCode', 'incidentDate', 'description', 'claimedAmountMinor']}
          />
          <Button kind="primary" type="submit" busy={busy}>
            Submit claim
          </Button>
        </form>
      </PageState>
    </>
  );
}

export function ClaimDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const { data: c, error, loading, reload } = useApi<ClaimRecord>(`/api/v1/claims/${id}`);
  return (
    <PageState loading={loading && !c} error={error}>
      {c && (
        <>
          <PageHeader
            back={{ to: '/claims', label: 'Claims' }}
            title={
              <>
                {c.claimNumber} <StatusBadge status={c.status} />
              </>
            }
            description={`Filed ${date(c.createdAt)}`}
          />
          {user.role === 'admin' && c.status === 'submitted' && (
            <AssignAssessor claim={c} onChange={reload} />
          )}
          {user.role === 'admin' && c.status === 'under_review' && <Decide claim={c} onChange={reload} />}
          <Card title="Summary">
            <dl className="facts">
              <dt>Policy</dt>
              <dd>
                <Link to={`/policies/${c.policyId}`}>{c.policyNumber}</Link> · {c.coverageCode} (limit{' '}
                {money(c.coverageLimitMinor, c.currency)})
              </dd>
              <dt>Incident</dt>
              <dd>{date(c.incidentDate)}</dd>
              <dt>Claimed</dt>
              <dd>{money(c.claimedAmountMinor, c.currency)}</dd>
              <dt>Approved</dt>
              <dd>{money(c.approvedAmountMinor, c.currency)}</dd>
              {c.decisionReason && (
                <>
                  <dt>Decision note</dt>
                  <dd>{c.decisionReason}</dd>
                </>
              )}
              <dt>Description</dt>
              <dd className="pre">{c.description}</dd>
            </dl>
          </Card>

          {c.status === 'submitted' && user.role !== 'admin' && <ClaimEdit claim={c} onChange={reload} />}

          <div className="grid-2">
            <Card title="Evidence">
              {c.evidence.length === 0 ? (
                <EmptyState compact text="No evidence attached." />
              ) : (
                <ul className="doc-list">
                  {c.evidence.map((e) => (
                    <li key={e.documentId}>
                      <Icon name="quote" />
                      <a href={`/api/v1/documents/${e.documentId}/content`} download>
                        {e.fileName}
                      </a>
                      <small className="muted">{dateTime(e.addedAt)}</small>
                    </li>
                  ))}
                </ul>
              )}
              {c.status === 'submitted' && <EvidenceUpload claim={c} onChange={reload} />}
            </Card>

            <Card title="Notes">
              {c.notes.length === 0 ? (
                <EmptyState compact text="No notes yet." />
              ) : (
                <ul className="notes">
                  {c.notes.map((n) => (
                    <li key={n.id}>
                      <small className="muted">
                        {dateTime(n.createdAt)} · {n.authorRole}
                      </small>
                      <p className="pre">{n.message}</p>
                    </li>
                  ))}
                </ul>
              )}
              {user.role !== 'client' && <AddNote claimId={c.id} onChange={reload} />}
            </Card>
          </div>

          <h2 className="section-title">History</h2>
          <Table
            rows={c.history}
            rowKey={(h) => h.id}
            columns={[
              { label: 'When', render: (h) => dateTime(h.occurredAt) },
              {
                label: 'Change',
                render: (h) => `${h.fromStatus ? label(h.fromStatus) : 'created'} → ${label(h.toStatus)}`,
              },
              { label: 'By', render: (h) => h.actorRole },
              { label: 'Reason', render: (h) => h.reason ?? '' },
            ]}
          />
        </>
      )}
    </PageState>
  );
}

function ClaimEdit({ claim, onChange }: { claim: ClaimRecord; onChange: () => void }) {
  const [description, setDescription] = useState(claim.description);
  const [amount, setAmount] = useState((claim.claimedAmountMinor / 100).toFixed(2));
  const [incidentDate, setIncidentDate] = useState(claim.incidentDate.slice(0, 10));
  const { busy, error, run, fields } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = { description, incidentDate, claimedAmountMinor: toMinor(amount) };
    if (await run(() => api(`/api/v1/claims/${claim.id}`, { method: 'PATCH', body }), 'Claim updated.'))
      onChange();
  }
  return (
    <details className="card">
      <summary>Edit claim (allowed until review starts)</summary>
      <form onSubmit={submit} noValidate>
        <Field label="What happened" required error={fields.description}>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Incident date" required error={fields.incidentDate}>
          <input type="date" value={incidentDate} onChange={(e) => setIncidentDate(e.target.value)} />
        </Field>
        <Field
          label="Amount claimed"
          required
          error={
            fields.claimedAmountMinor ??
            (Number.isNaN(toMinor(amount)) ? 'Enter an amount like 250.50' : undefined)
          }
        >
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <ErrorNote error={error} shownFields={['description', 'incidentDate', 'claimedAmountMinor']} />
        <Button kind="primary" type="submit" busy={busy} disabled={Number.isNaN(toMinor(amount))}>
          Save changes
        </Button>
      </form>
    </details>
  );
}

/** Upload a file as a claim_evidence document, then attach it to the claim. */
function EvidenceUpload({ claim, onChange }: { claim: ClaimRecord; onChange: () => void }) {
  const user = useUser();
  const [file, setFile] = useState<File | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const { busy, error, run } = useAction();
  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    const form = new FormData();
    form.append('kind', 'claim_evidence');
    form.append('relatedId', claim.id);
    if (user.role !== 'client') form.append('ownerClientId', claim.clientId);
    form.append('file', file);
    const done = await run(async () => {
      const doc = await api<{ id: string }>('/api/v1/documents', { method: 'POST', body: form });
      return api(`/api/v1/claims/${claim.id}/evidence`, { method: 'POST', body: { documentId: doc.id } });
    }, 'Evidence uploaded.');
    if (done) {
      setFile(null);
      onChange();
    }
  }
  return (
    <form className="inline-form" onSubmit={upload}>
      <Field
        label="Add evidence (PDF, PNG or JPEG, up to 10 MB)"
        error={tooBig ? 'That file is larger than 10 MB.' : undefined}
      >
        <input
          type="file"
          accept="application/pdf,image/png,image/jpeg"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setTooBig(!!f && f.size > 10 * 1024 * 1024);
            setFile(f);
          }}
        />
      </Field>
      <Button type="submit" busy={busy} disabled={!file || tooBig}>
        <Icon name="download" size={16} /> Upload
      </Button>
      <ErrorNote error={error} />
    </form>
  );
}

function AddNote({ claimId, onChange }: { claimId: string; onChange: () => void }) {
  const [message, setMessage] = useState('');
  const { busy, error, run, fields } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (
      await run(
        () => api(`/api/v1/claims/${claimId}/notes`, { method: 'POST', body: { message } }),
        'Note posted.',
      )
    ) {
      setMessage('');
      onChange();
    }
  }
  return (
    <form className="inline-form" onSubmit={submit}>
      <Field label="Add a note for the client" error={fields.message}>
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={2000}
          placeholder="Visible to the client."
        />
      </Field>
      <ErrorNote error={error} shownFields={['message']} />
      <Button type="submit" busy={busy} disabled={!message.trim()}>
        Post note
      </Button>
    </form>
  );
}

function AssignAssessor({ claim, onChange }: { claim: ClaimRecord; onChange: () => void }) {
  const admins = useApi<Page<AccountUser>>('/api/v1/users?role=admin&status=active&pageSize=100');
  const [assessorId, setAssessorId] = useState('');
  const { busy, error, run } = useAction();
  async function assign() {
    const body = { assessorId };
    const ok = await run(
      () => api(`/api/v1/claims/${claim.id}/assign`, { method: 'POST', body }),
      'Assessor assigned. Review has started.',
    );
    if (ok) onChange();
  }
  return (
    <Card title="Assign an assessor" className="admin-box">
      <PageState loading={admins.loading} error={admins.error}>
        <Field label="Assessor" required>
          <select value={assessorId} onChange={(e) => setAssessorId(e.target.value)}>
            <option value="">Choose…</option>
            {admins.data?.data.map((u) => (
              <option key={u.id} value={u.id}>
                {u.displayName} ({u.email})
              </option>
            ))}
          </select>
        </Field>
        <ErrorNote error={error} />
        <Button kind="primary" busy={busy} disabled={!assessorId} onClick={assign}>
          Assign and start review
        </Button>
      </PageState>
    </Card>
  );
}

function Decide({ claim, onChange }: { claim: ClaimRecord; onChange: () => void }) {
  const [decision, setDecision] = useState<'approve' | 'reject'>('approve');
  const [amount, setAmount] = useState((claim.claimedAmountMinor / 100).toFixed(2));
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run, fields } = useAction();
  const approve = decision === 'approve';
  const amountInvalid = approve && !(toMinor(amount) > 0);

  async function send() {
    const body = { decision, reason, ...(approve ? { approvedAmountMinor: toMinor(amount) } : {}) };
    const ok = await run(
      () => api(`/api/v1/claims/${claim.id}/decision`, { method: 'POST', body }),
      approve ? 'Claim approved. The payout is on its way.' : 'Claim rejected.',
    );
    setConfirming(false);
    if (ok) onChange();
  }
  return (
    <form
      className="card admin-box"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        setConfirming(true);
      }}
    >
      <h2>Decision</h2>
      <Field label="Decision" required>
        <select value={decision} onChange={(e) => setDecision(e.target.value as 'approve' | 'reject')}>
          <option value="approve">Approve</option>
          <option value="reject">Reject</option>
        </select>
      </Field>
      {approve && (
        <Field
          label="Approved amount"
          required
          error={fields.approvedAmountMinor ?? (amountInvalid ? 'Enter an amount like 250.00' : undefined)}
          hint={`At most ${money(Math.min(claim.claimedAmountMinor, claim.coverageLimitMinor), claim.currency)}`}
        >
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
      )}
      <Field label="Reason" required error={fields.reason}>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Shown to the client" />
      </Field>
      <ErrorNote error={error} shownFields={['approvedAmountMinor', 'reason']} />
      <Button
        kind={approve ? 'primary' : 'danger'}
        type="submit"
        disabled={busy || !reason.trim() || amountInvalid}
      >
        {approve ? 'Approve claim' : 'Reject claim'}
      </Button>
      {confirming && (
        <ConfirmDialog
          title={approve ? 'Approve this claim?' : 'Reject this claim?'}
          confirmLabel={approve ? 'Approve and pay' : 'Reject claim'}
          tone={approve ? 'primary' : 'danger'}
          busy={busy}
          onConfirm={send}
          onCancel={() => setConfirming(false)}
        >
          <p>
            <strong>{claim.claimNumber}</strong> · claimed {money(claim.claimedAmountMinor, claim.currency)}
          </p>
          <p>
            {approve
              ? `A payout of ${money(toMinor(amount), claim.currency)} will be sent to the client. This cannot be undone.`
              : 'The client will be told the claim was rejected, with your reason. This cannot be undone.'}
          </p>
        </ConfirmDialog>
      )}
    </form>
  );
}
