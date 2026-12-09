// Claims: list, new claim against an active policy (plain form; the guided chat is ClaimIntake.tsx), detail with
// timeline/history/notes/evidence, edit while submitted, and for admins the advisory AI assessment, assign and decide.
import { FraudCheckCard } from './Agents';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, newIdempotencyKey } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { date, dateTime, label, money, toMinor } from '../format';
import type {
  AccountUser,
  Claim,
  ClaimAssessment,
  ClaimDetail as ClaimRecord,
  KycResult,
  KycStatus,
  Page,
  Policy,
} from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { FileDrop } from '../ui/FileDrop';
import { ConfirmDialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorNote, Notice, PageState } from '../ui/PageState';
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
            <div className="actions">
              {user.role === 'agent' && (
                <Link className="btn btn-secondary" to="/claims/new?form=1">
                  Quick form
                </Link>
              )}
              <Link className="btn btn-primary" to="/claims/new">
                <Icon name="plus" size={16} /> New claim
              </Link>
            </div>
          )
        }
      />
      <ClaimList />
    </>
  );
}

/** The claims table, also used on the client detail page. */
export function ClaimList({ fixed }: { fixed?: Record<string, string> }) {
  const user = useUser();
  return (
    <DataList<Claim>
      path="/api/v1/claims"
      fixed={fixed}
      filters={[{ name: 'status', label: 'Status', options: STATUSES }]}
      sorts={['-createdAt', 'createdAt', 'incidentDate', '-claimedAmountMinor', 'status']}
      emptyText={
        user.role === 'admin'
          ? 'No claims yet.'
          : 'No claims yet. If something happens, we will guide you through a claim.'
      }
      emptyAction={
        user.role !== 'admin' && !fixed ? (
          <Link className="btn btn-primary" to="/claims/new">
            Start a claim
          </Link>
        ) : undefined
      }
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

/** /claims/new: the guided chat, or the plain form with ?form=1 (quick entry for agents; admins always). */
export function ClaimNewRoute({ guided }: { guided: ReactNode }) {
  const [params] = useSearchParams();
  const user = useUser();
  return params.get('form') === '1' || user.role === 'admin' ? <ClaimNew /> : <>{guided}</>;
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
  // One key per form, so a double click or a retry after a network error never files the claim twice.
  const [idempotencyKey] = useState(newIdempotencyKey);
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
    const claim = await run(
      () => api<Claim>('/api/v1/claims', { method: 'POST', body, idempotencyKey }),
      'Claim submitted.',
    );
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
  const policy = useApi<Policy>(c ? `/api/v1/policies/${c.policyId}` : null);
  const admin = user.role === 'admin';
  const assessment = useAssessment(admin ? id : null);
  const coverageName =
    policy.data?.coverages.find((x) => x.code === c?.coverageCode)?.name ?? c?.coverageCode;
  const decided = c?.status === 'approved' || c?.status === 'rejected' || c?.status === 'paid';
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
          <ClaimTimeline status={c.status} />
          {admin && <AssessmentCard claim={c} state={assessment} />}
          {admin && <FraudCheckCard claimId={c.id} />}
          {admin && c.status === 'submitted' && <AssignAssessor claim={c} onChange={reload} />}
          {admin && c.status === 'under_review' && (
            <Decide
              claim={c}
              assessment={assessment.data}
              onChange={() => {
                reload();
                assessment.reload();
              }}
            />
          )}
          <Card title="Summary">
            <dl className="facts">
              <dt>Policy</dt>
              <dd>
                <Link to={`/policies/${c.policyId}`}>{c.policyNumber}</Link> · {coverageName} (limit{' '}
                {money(c.coverageLimitMinor, c.currency)})
              </dd>
              <dt>Incident</dt>
              <dd>{date(c.incidentDate)}</dd>
              <dt>Claimed</dt>
              <dd>{money(c.claimedAmountMinor, c.currency)}</dd>
              {decided && c.approvedAmountMinor != null && (
                <>
                  <dt>Approved</dt>
                  <dd>{money(c.approvedAmountMinor, c.currency)}</dd>
                </>
              )}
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
              {c.status === 'submitted' && (
                <EvidenceUpload
                  claim={c}
                  onChange={() => {
                    reload();
                    assessment.reload();
                  }}
                />
              )}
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

/** Upload one or more files as claim_evidence documents and attach them to the claim. */
function EvidenceUpload({ claim, onChange }: { claim: ClaimRecord; onChange: () => void }) {
  const user = useUser();
  return (
    <FileDrop
      label="Add evidence: drop files here or browse"
      fields={{
        kind: 'claim_evidence',
        relatedId: claim.id,
        ...(user.role === 'client' ? {} : { ownerClientId: claim.clientId }),
      }}
      attach={(documentId) =>
        api(`/api/v1/claims/${claim.id}/evidence`, { method: 'POST', body: { documentId } })
      }
      onAttached={onChange}
    />
  );
}

/** Submitted -> In review -> Decision -> Paid, so the client always sees where the claim is. */
function ClaimTimeline({ status }: { status: string }) {
  const decisionText =
    status === 'rejected' ? 'Rejected' : status === 'approved' || status === 'paid' ? 'Approved' : 'Decision';
  const steps = ['Submitted', 'In review', decisionText, 'Paid'].slice(0, status === 'rejected' ? 3 : 4);
  const at =
    ({ submitted: 0, under_review: 1, approved: 2, rejected: 2, paid: 3 } as Record<string, number>)[
      status
    ] ?? 0;
  const final = status === 'approved' || status === 'rejected' || status === 'paid';
  return (
    <ol className="stepper timeline" aria-label="Claim progress">
      {steps.map((text, i) => {
        const state =
          status === 'rejected' && i === 2
            ? 'rejected'
            : i < at || (i === at && final)
              ? 'done'
              : i === at
                ? 'current'
                : 'todo';
        return (
          <li
            key={text}
            className={`step step-${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="step-dot">
              {state === 'done' ? (
                <Icon name="check" size={12} />
              ) : state === 'rejected' ? (
                <Icon name="close" size={12} />
              ) : (
                i + 1
              )}
            </span>
            <span className="step-label">{text}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** The claim's AI assessment (admins only), polled while it is being produced. */
function useAssessment(claimId: string | null) {
  const [tick, setTick] = useState(0);
  const state = useApi<ClaimAssessment>(claimId ? `/api/v1/claims/${claimId}/assessment` : null, tick);
  const pending = state.data?.status === 'queued' || state.data?.status === 'running';
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setTick((x) => x + 1), 4000);
    return () => clearInterval(t);
  }, [pending]);
  const missing = state.error instanceof ApiError && state.error.status === 404;
  return { ...state, missing, pending, reload: () => setTick((x) => x + 1) };
}

const RECOMMENDATION_TEXT: Record<string, string> = {
  approve: 'Approve',
  reject: 'Reject',
  needs_more_info: 'Needs more information',
};

const recommendationTone = (r: string | null) =>
  r === 'approve' ? 'success' : r === 'reject' ? 'danger' : 'warning';

function AssessmentCard({ claim, state }: { claim: ClaimRecord; state: ReturnType<typeof useAssessment> }) {
  const { busy, error, run } = useAction();
  const a = state.data;
  const open = claim.status === 'submitted' || claim.status === 'under_review';
  async function rerun() {
    const ok = await run(
      () => api(`/api/v1/claims/${claim.id}/assessment/rerun`, { method: 'POST' }),
      'AI assessment queued.',
    );
    if (ok) state.reload();
  }
  return (
    <Card
      className="admin-box ai-assessment"
      title={
        <>
          <Icon name="sparkle" size={18} /> AI assessment
        </>
      }
      actions={
        open &&
        !state.pending && (
          <Button size="sm" busy={busy} onClick={() => void rerun()}>
            <Icon name="refresh" size={14} /> {a ? 'Re-run' : 'Run AI assessment'}
          </Button>
        )
      }
    >
      {state.missing ? (
        <EmptyState compact text="No AI assessment for this claim yet (it was filed with the plain form)." />
      ) : !a ? (
        state.error ? (
          <ErrorNote error={state.error} />
        ) : (
          <p className="muted">Loading…</p>
        )
      ) : state.pending ? (
        <p className="msg-pending">
          <span className="typing" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="muted">
            The AI is reviewing the claim, its documents and the client&apos;s history…
          </span>
        </p>
      ) : (
        <>
          <div className="ai-head">
            <span className={`badge badge-lg badge-${recommendationTone(a.recommendation)}`}>
              Recommends: {RECOMMENDATION_TEXT[a.recommendation ?? ''] ?? '—'}
            </span>
            {a.confidence != null && (
              <span className="muted">Confidence {Math.round(a.confidence * 100)}%</span>
            )}
            {a.suggestedAmountMinor != null && (
              <span className="muted">Suggested payout {money(a.suggestedAmountMinor, a.currency)}</span>
            )}
            {a.status === 'unavailable' && (
              <span className="badge badge-neutral">Rules only: AI unavailable</span>
            )}
          </div>
          {a.summary && <p>{a.summary}</p>}
          {a.validation.length > 0 && (
            <Notice tone="warning">
              The AI&apos;s answer was checked and corrected before it was shown (
              {a.validation.map(label).join(', ')}).
            </Notice>
          )}
          <div className="grid-2 tight">
            {a.evidence.length > 0 && (
              <div>
                <h3>Supporting evidence</h3>
                <ul>
                  {a.evidence.map((e) => (
                    <li key={`${e.source}:${e.fact}`}>
                      <span className="muted">{label(e.source)}:</span> {e.fact}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {a.missingInformation.length > 0 && (
              <div>
                <h3>Missing information</h3>
                <ul>
                  {a.missingInformation.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
            {a.reasons.length > 0 && (
              <div>
                <h3>Reasons</h3>
                <ul>
                  {a.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            )}
            {a.concerns.length > 0 && (
              <div>
                <h3>Concerns</h3>
                <ul>
                  {a.concerns.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <KycPanel kyc={a.kyc} onChange={state.reload} />
          <details>
            <summary>Automatic checks ({a.checks.filter((c) => c.result !== 'pass').length} flagged)</summary>
            <ul className="checks">
              {a.checks.map((c) => (
                <li key={c.key} className={`check-${c.result}`}>
                  <Icon
                    name={c.result === 'pass' ? 'check' : c.result === 'warn' ? 'alert' : 'x'}
                    size={16}
                  />
                  <span>
                    <strong>{c.label}:</strong> {c.detail}
                  </span>
                </li>
              ))}
            </ul>
          </details>
          {a.documents.length > 0 && (
            <details>
              <summary>What the AI read in the documents ({a.documents.length})</summary>
              <ul className="doc-list doc-findings">
                {a.documents.map((d) => (
                  <li key={d.documentId}>
                    <Icon name="quote" />
                    <span>
                      <a href={`/api/v1/documents/${d.documentId}/content`} download>
                        {d.fileName}
                      </a>{' '}
                      <StatusBadge status={d.readStatus} />{' '}
                      <span className="muted">{label(d.documentType)}</span>
                      <small className="block">
                        {[
                          d.facts.personName,
                          d.facts.issuer,
                          d.facts.documentDate ? date(d.facts.documentDate) : null,
                          d.facts.totalAmountMinor != null
                            ? money(d.facts.totalAmountMinor, d.facts.currency ?? a.currency)
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                      {d.facts.summary && <small className="block muted">{d.facts.summary}</small>}
                      {d.issues.map((i) => (
                        <small key={i} className="block warn-text">
                          {i}
                        </small>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <details>
            <summary>Claim history and the client&apos;s answers</summary>
            {a.history.intake && (
              <dl className="facts compact">
                <dt>Details confirmed</dt>
                <dd>{a.history.intake.personalInfoConfirmed ? 'Yes' : 'No'}</dd>
                <dt>Policy reviewed</dt>
                <dd>{a.history.intake.policyReviewed ? 'Yes' : 'No'}</dd>
                <dt>Claimed before</dt>
                <dd>
                  {label(a.history.intake.priorClaimsAnswer)}
                  {a.history.intake.priorClaimsNote ? ` (${a.history.intake.priorClaimsNote})` : ''}
                </dd>
                {a.history.intake.followUps?.map((f) => (
                  <FollowUp key={f.question} q={f.question} a={f.answer} />
                ))}
              </dl>
            )}
            {a.history.priorClaims?.length ? (
              <ul className="doc-list">
                {a.history.priorClaims.map((p) => (
                  <li key={p.claimNumber}>
                    <Icon name="claim" size={16} />
                    <span>
                      {p.claimNumber} · {p.coverageCode} · {date(p.incidentDate)} ·{' '}
                      {money(p.claimedAmountMinor, a.currency)}
                    </span>
                    <StatusBadge status={p.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">No earlier claims.</p>
            )}
          </details>
          {a.adminDecision && (
            <p className="muted small">
              Final decision: {label(a.adminDecision)}
              {a.followedAi === false ? ' (differs from the AI recommendation)' : ''}.
            </p>
          )}
          <p className="ai-disclaimer">
            <Icon name="info" size={14} /> AI recommendation only. Requires admin review:{' '}
            {a.requiresAdminReview ? 'yes' : 'no'}; the decision is yours. It is based only on the policy, the
            claim, the documents and the evidence above. The client does not see this.
            {a.model ? ` Model: ${a.model}.` : ''}
          </p>
        </>
      )}
      <ErrorNote error={error} />
    </Card>
  );
}

function FollowUp({ q, a }: { q: string; a: string }) {
  return (
    <>
      <dt>{q}</dt>
      <dd>{a}</dd>
    </>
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

const KYC_TEXT: Record<KycStatus, string> = {
  verified: 'Verified',
  failed: 'Failed',
  needs_manual_review: 'Needs manual review',
};

/** Identity (KYC) result with the admin's manual review (AC-SAF-05). */
function KycPanel({ kyc, onChange }: { kyc: KycResult; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<KycStatus>(kyc.status === 'verified' ? 'failed' : 'verified');
  const [reason, setReason] = useState('');
  const { busy, error, run, fields } = useAction();
  if (!kyc.computedStatus) return null;
  async function save() {
    const ok = await run(
      () => api(`/api/v1/claims/${kyc.claimId}/kyc/override`, { method: 'POST', body: { status, reason } }),
      'Identity check updated.',
    );
    if (ok) {
      setEditing(false);
      setReason('');
      onChange();
    }
  }
  return (
    <details className="kyc" open={kyc.status !== 'verified'}>
      <summary>
        Identity check (KYC): <StatusBadge status={kyc.status} />
        {kyc.override ? <span className="muted"> · reviewed by an admin</span> : null}
      </summary>
      <ul className="checks">
        {kyc.checks.map((c) => (
          <li key={c.key} className={`check-${c.result}`}>
            <Icon name={c.result === 'pass' ? 'check' : c.result === 'warn' ? 'alert' : 'x'} size={16} />
            <span>
              <strong>{c.label}:</strong> {c.detail}
            </span>
          </li>
        ))}
      </ul>
      {kyc.override && (
        <p className="muted small">
          Manual review: {KYC_TEXT[kyc.override.status]} (computed: {KYC_TEXT[kyc.computedStatus]}) on{' '}
          {dateTime(kyc.override.at)}: {kyc.override.reason}
        </p>
      )}
      <p className="muted small">{kyc.note}</p>
      {editing ? (
        <div className="kyc-override">
          <Field label="Result after manual review" required>
            <select value={status} onChange={(e) => setStatus(e.target.value as KycStatus)}>
              {(Object.keys(KYC_TEXT) as KycStatus[]).map((k) => (
                <option key={k} value={k}>
                  {KYC_TEXT[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reason (recorded in the audit log)" required error={fields.reason}>
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <ErrorNote error={error} shownFields={['reason']} />
          <Button size="sm" busy={busy} disabled={reason.trim().length < 5} onClick={() => void save()}>
            Save review
          </Button>{' '}
          <Button size="sm" kind="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button size="sm" onClick={() => setEditing(true)}>
          Review identity manually
        </Button>
      )}
    </details>
  );
}

function Decide({
  claim,
  assessment,
  onChange,
}: {
  claim: ClaimRecord;
  assessment?: ClaimAssessment | undefined;
  onChange: () => void;
}) {
  const suggested = assessment?.recommendation;
  const [decision, setDecision] = useState<'approve' | 'reject'>(
    suggested === 'reject' ? 'reject' : 'approve',
  );
  const [amount, setAmount] = useState(
    (
      (assessment?.suggestedAmountMinor ?? Math.min(claim.claimedAmountMinor, claim.coverageLimitMinor)) / 100
    ).toFixed(2),
  );
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run, fields } = useAction();
  const approve = decision === 'approve';
  const amountInvalid = approve && !(toMinor(amount) > 0);
  const overriding = (suggested === 'approve' || suggested === 'reject') && suggested !== decision;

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
      {overriding && (
        <Notice tone="warning">
          You are going against the AI recommendation ({RECOMMENDATION_TEXT[suggested!]}). That is fine, your
          decision is final, but please explain why in the reason.
        </Notice>
      )}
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
