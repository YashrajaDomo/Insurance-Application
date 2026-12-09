// Policies: list, detail (coverages, dates, history, documents) with submit / cancel / approve / reject,
// the admin review queue, and the documents page.
import { PolicyReviewCard } from './Agents';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { date, dateTime, label, money } from '../format';
import type { DocumentMeta, Page, Policy } from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { ConfirmDialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { ErrorNote, Notice, PageState } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';
import { Table } from '../ui/Table';

const STATUSES = ['draft', 'under_review', 'approved', 'active', 'cancelled', 'expired'];

export function Policies() {
  const user = useUser();
  return (
    <>
      <PageHeader
        title={user.role === 'client' ? 'My policies' : 'Policies'}
        description={
          user.role === 'client'
            ? 'Your cover, its status and renewal dates.'
            : 'Policies for the clients you can see.'
        }
        actions={
          user.role !== 'admin' && (
            <Link className="btn btn-primary" to="/quotes/new">
              <Icon name="plus" size={16} /> New quote
            </Link>
          )
        }
      />
      <PolicyList />
    </>
  );
}

/** The policies table, also used on the client detail page. */
export function PolicyList({ fixed }: { fixed?: Record<string, string> }) {
  const user = useUser();
  return (
    <DataList<Policy>
      path="/api/v1/policies"
      fixed={fixed}
      filters={[{ name: 'status', label: 'Status', options: STATUSES }]}
      sorts={['-createdAt', 'createdAt', 'policyNumber', 'expiryDate', 'status']}
      emptyText="No policies yet. Get a quote to buy one."
      columns={[
        { label: 'Policy', render: (p) => <Link to={`/policies/${p.id}`}>{p.policyNumber}</Link> },
        { label: 'Product', render: (p) => p.productName },
        ...(user.role !== 'client'
          ? [{ label: 'Client', render: (p: Policy) => p.clientName ?? p.clientId }]
          : []),
        { label: 'Premium', render: (p) => money(p.premiumMinor, p.currency) },
        { label: 'Expires', render: (p) => date(p.expiryDate) },
        { label: 'Status', render: (p) => <StatusBadge status={p.status} /> },
      ]}
    />
  );
}

export function PolicyDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const { data: p, error, loading, reload } = useApi<Policy>(`/api/v1/policies/${id}`);
  return (
    <PageState loading={loading && !p} error={error}>
      {p && (
        <>
          <PageHeader
            back={
              user.role === 'admin' && p.status === 'under_review'
                ? { to: '/admin/review', label: 'Review queue' }
                : { to: '/policies', label: 'Policies' }
            }
            title={
              <>
                {p.policyNumber} <StatusBadge status={p.status} />
              </>
            }
            description={`${p.productName}${p.clientName ? ` · ${p.clientName}` : ''}`}
          />
          {user.role === 'admin' &&
            p.underwritingFlags &&
            (p.underwritingFlags.length ? (
              <div className="alert alert-warning">
                <Icon name="alert" />
                <div>
                  <strong>Underwriting flags:</strong> {p.underwritingFlags.join(', ')}
                </div>
              </div>
            ) : (
              <Notice>No underwriting flags.</Notice>
            ))}
          {user.role === 'admin' && p.status !== 'draft' && <PolicyReviewCard policyId={p.id} />}
          <PolicyActions policy={p} onChange={reload} />
          <Card title="Summary">
            <dl className="facts">
              <dt>Premium</dt>
              <dd>
                {money(p.premiumMinor, p.currency)} for {p.termMonths} months
              </dd>
              <dt>Effective</dt>
              <dd>{date(p.effectiveDate)}</dd>
              <dt>Expires</dt>
              <dd>{date(p.expiryDate)}</dd>
              <dt>Renewal</dt>
              <dd>{date(p.renewalDate)}</dd>
              {p.decisionReason && (
                <>
                  <dt>Decision note</dt>
                  <dd>{p.decisionReason}</dd>
                </>
              )}
              {p.cancellationReason && (
                <>
                  <dt>Cancelled because</dt>
                  <dd>{label(p.cancellationReason)}</dd>
                </>
              )}
            </dl>
          </Card>
          <h2 className="section-title">Coverages</h2>
          <Table
            rows={p.coverages}
            rowKey={(c) => c.code}
            columns={[
              { label: 'Coverage', render: (c) => c.name },
              { label: 'Limit', render: (c) => money(c.limitMinor, p.currency) },
              { label: 'Deductible', render: (c) => money(c.deductibleMinor, p.currency) },
              { label: 'Premium', render: (c) => money(c.premiumMinor, p.currency) },
            ]}
          />
          <h2 className="section-title">Documents</h2>
          <Card>
            <DocumentList relatedId={p.id} />
          </Card>
          <h2 className="section-title">History</h2>
          <PageState empty={!p.statusHistory?.length} emptyText="No changes yet.">
            <Table
              rows={(p.statusHistory ?? []).map((h, i) => ({ ...h, id: String(i) }))}
              rowKey={(h) => h.id}
              columns={[
                { label: 'When', render: (h) => dateTime(h.at) },
                { label: 'Change', render: (h) => `${h.from ? label(h.from) : 'created'} → ${label(h.to)}` },
                { label: 'By', render: (h) => h.actorRole },
                { label: 'Reason', render: (h) => h.reason ?? '' },
              ]}
            />
          </PageState>
        </>
      )}
    </PageState>
  );
}

type PolicyAction = 'approve' | 'reject' | 'cancel';

const confirmText: Record<PolicyAction, { title: string; button: string; body: string; done: string }> = {
  approve: {
    title: 'Approve this policy?',
    button: 'Approve policy',
    body: 'An invoice will be issued to the client. The policy becomes active once it is paid.',
    done: 'Policy approved.',
  },
  reject: {
    title: 'Reject this policy?',
    button: 'Reject policy',
    body: 'The client will be told it was rejected, with your reason. This cannot be undone.',
    done: 'Policy rejected.',
  },
  cancel: {
    title: 'Cancel this policy?',
    button: 'Cancel policy',
    body: 'Cover ends and the policy cannot be reinstated. This cannot be undone.',
    done: 'Policy cancelled.',
  },
};

/** The buttons a role may press on a policy in its current state. The API still decides (409 if not allowed). */
function PolicyActions({ policy: p, onChange }: { policy: Policy; onChange: () => void }) {
  const user = useUser();
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState<PolicyAction | null>(null);
  const { busy, error, run, fields } = useAction();
  const act = async (path: string, body: unknown, success: string) => {
    const ok = await run(() => api(`/api/v1/policies/${p.id}/${path}`, { method: 'POST', body }), success);
    setConfirming(null);
    if (ok) {
      setReason('');
      onChange();
    }
  };
  function confirm() {
    if (confirming === 'approve')
      void act('decision', { decision: 'approve', ...(reason ? { reason } : {}) }, confirmText.approve.done);
    if (confirming === 'reject')
      void act('decision', { decision: 'reject', reason }, confirmText.reject.done);
    if (confirming === 'cancel') void act('cancel', { reason }, confirmText.cancel.done);
  }
  const canDecide = user.role === 'admin' && p.status === 'under_review';
  const canCancel = ['draft', 'under_review', 'approved', 'active'].includes(p.status);
  const awaitingPayment = p.status === 'approved' && user.role === 'client';

  if (p.status !== 'draft' && !canDecide && !canCancel && !awaitingPayment) return null;
  return (
    <Card title={canDecide ? 'Decision' : 'Actions'} className={canDecide ? 'admin-box' : ''}>
      {awaitingPayment && (
        <Notice tone="info">
          Approved! <Link to="/billing">Pay the invoice</Link> to activate your policy.
        </Notice>
      )}
      {(canDecide || canCancel) && (
        <Field
          label="Reason"
          error={fields.reason}
          hint={canDecide ? 'Required to reject or cancel; optional when approving.' : 'Required to cancel.'}
        >
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Customer request"
          />
        </Field>
      )}
      <div className="actions">
        {p.status === 'draft' && (
          <Button
            kind="primary"
            busy={busy}
            onClick={() => act('submit', undefined, 'Policy submitted for review.')}
          >
            Submit for review
          </Button>
        )}
        {canDecide && (
          <>
            <Button kind="primary" disabled={busy} onClick={() => setConfirming('approve')}>
              Approve
            </Button>
            <Button kind="danger" disabled={busy || !reason.trim()} onClick={() => setConfirming('reject')}>
              Reject
            </Button>
          </>
        )}
        {canCancel && (
          <Button disabled={busy || !reason.trim()} onClick={() => setConfirming('cancel')}>
            Cancel policy
          </Button>
        )}
      </div>
      <ErrorNote error={error} shownFields={['reason']} />
      {confirming && (
        <ConfirmDialog
          title={confirmText[confirming].title}
          confirmLabel={confirmText[confirming].button}
          tone={confirming === 'approve' ? 'primary' : 'danger'}
          busy={busy}
          onConfirm={confirm}
          onCancel={() => setConfirming(null)}
        >
          <p>
            <strong>{p.policyNumber}</strong> · {p.productName}
            {p.clientName && ` · ${p.clientName}`}
          </p>
          <p>{confirmText[confirming].body}</p>
          {reason && <p>Reason: {reason}</p>}
        </ConfirmDialog>
      )}
    </Card>
  );
}

/** Documents linked to a record, with download links (the gateway streams them as attachments). */
export function DocumentList({ relatedId }: { relatedId: string }) {
  const { data, error, loading } = useApi<Page<DocumentMeta>>(
    `/api/v1/documents?relatedId=${relatedId}&pageSize=50`,
  );
  return (
    <PageState loading={loading} error={error} empty={data?.data.length === 0} emptyText="No documents yet.">
      <ul className="doc-list">
        {data?.data.map((d) => (
          <li key={d.id}>
            <Icon name="quote" />
            <a href={`/api/v1/documents/${d.id}/content`} download>
              {d.fileName}
            </a>
            <small className="muted">
              {label(d.kind)} · {Math.ceil(d.sizeBytes / 1024)} KB · {date(d.createdAt)}
            </small>
          </li>
        ))}
      </ul>
    </PageState>
  );
}

/** Every document the caller may see (own / assigned clients / all for admins). */
export function Documents() {
  return (
    <>
      <PageHeader title="Documents" description="Policy documents, claim letters and uploaded evidence." />
      <DataList<DocumentMeta>
        path="/api/v1/documents"
        filters={[
          {
            name: 'kind',
            label: 'Type',
            options: ['policy_document', 'claim_document', 'claim_evidence', 'other'],
          },
        ]}
        sorts={['-createdAt', 'createdAt', 'fileName', '-fileName']}
        emptyText="No documents yet. Policy documents appear here once a policy is active."
        columns={[
          {
            label: 'File',
            render: (d) => (
              <a href={`/api/v1/documents/${d.id}/content`} download>
                {d.fileName}
              </a>
            ),
          },
          { label: 'Type', render: (d) => label(d.kind) },
          { label: 'Size', render: (d) => `${Math.ceil(d.sizeBytes / 1024)} KB` },
          { label: 'Added', render: (d) => date(d.createdAt) },
        ]}
      />
    </>
  );
}

export function ReviewQueue() {
  return (
    <>
      <PageHeader
        title="Policy review queue"
        description="Submitted policies waiting for a decision, oldest first. Open one to approve or reject it."
      />
      <DataList<Policy>
        path="/api/v1/policies"
        fixed={{ status: 'under_review' }}
        sorts={['createdAt', '-createdAt']}
        emptyText="Nothing waiting for review."
        columns={[
          { label: 'Policy', render: (p) => <Link to={`/policies/${p.id}`}>{p.policyNumber}</Link> },
          { label: 'Client', render: (p) => p.clientName ?? p.clientId },
          { label: 'Product', render: (p) => p.productName },
          { label: 'Premium', render: (p) => money(p.premiumMinor, p.currency) },
          {
            label: 'Underwriting flags',
            render: (p) =>
              p.underwritingFlags?.length ? (
                <span className="badge badge-warning">{p.underwritingFlags.join(', ')}</span>
              ) : (
                <span className="muted">None</span>
              ),
          },
          {
            label: 'Action',
            render: (p) => (
              <Link className="btn btn-sm" to={`/policies/${p.id}`}>
                Review
              </Link>
            ),
          },
        ]}
      />
    </>
  );
}
