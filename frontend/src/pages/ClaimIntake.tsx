// Guided claim (AC-CLM-09/10): an assistant walks the claimant through one question at a time -
// identity verification first (photo ID + KYC check, AC-SAF-05), then policy, personal details, policy review, what happened, supporting documents (tailored to the policy type and
// read by the AI), previous claims, then a readiness check with follow-up questions and the declaration.
// The draft is saved on the server after every answer, so a refresh resumes it. The claimant never sees an
// approve/reject verdict: that is for the claims team, and an admin always makes the final decision.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { date, label, money, toMinor } from '../format';
import type {
  Claim,
  ClaimIntake,
  Customer,
  IntakeCheck,
  IntakeDocument,
  IntakeStep,
  KycStatus,
  Page,
  Policy,
} from '../types';
import { Button } from '../ui/Button';
import { PageHeader } from '../ui/Card';
import { Field } from '../ui/Field';
import { FileDrop } from '../ui/FileDrop';
import { Icon } from '../ui/Icon';
import { ErrorNote, Notice, PageState } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';

const STEP_LABELS: Record<IntakeStep | 'review', string> = {
  identity: 'Identity',
  policy: 'Policy',
  personal_info: 'Your details',
  policy_review: 'Policy review',
  incident: 'What happened',
  documents: 'Documents',
  history: 'Claim history',
  review: 'Review & submit',
};
const ORDER: IntakeStep[] = [
  'identity',
  'policy',
  'personal_info',
  'policy_review',
  'incident',
  'documents',
  'history',
];

export function ClaimIntakePage() {
  const [params, setParams] = useSearchParams();
  const intakeId = params.get('intake');
  return (
    <>
      <PageHeader
        back={{ to: '/claims', label: 'Claims' }}
        title="Make a claim"
        description="Our claims assistant will guide you step by step. Your answers are saved as you go."
      />
      {intakeId ? (
        <IntakeChat id={intakeId} onRestart={() => setParams({})} />
      ) : (
        <StartIntake onStarted={(id) => setParams({ intake: id })} />
      )}
    </>
  );
}

/* ---------- Chat building blocks ---------- */

function Bot({ children, card = false }: { children: ReactNode; card?: boolean }) {
  return (
    <div className={`msg msg-assistant${card ? ' msg-card' : ''}`}>
      <span className="msg-avatar" aria-hidden="true">
        <Icon name="sparkle" size={14} />
      </span>
      <div className="msg-body">{children}</div>
    </div>
  );
}

function Me({ children, onChange }: { children: ReactNode; onChange?: () => void }) {
  return (
    <div className="msg msg-user">
      <div>{children}</div>
      {onChange && (
        <button type="button" className="msg-change" onClick={onChange}>
          Change
        </button>
      )}
    </div>
  );
}

function Stepper({ intake, reviewing }: { intake: ClaimIntake | null; reviewing: boolean }) {
  const done = new Set(intake?.steps.filter((s) => s.done).map((s) => s.step));
  const current =
    intake?.status === 'submitted' ? null : reviewing ? 'review' : (intake?.nextStep ?? 'identity');
  return (
    <ol className="stepper" aria-label="Claim steps">
      {[...ORDER, 'review' as const].map((s, i) => {
        const state =
          intake?.status === 'submitted' || done.has(s as IntakeStep)
            ? 'done'
            : s === current
              ? 'current'
              : 'todo';
        return (
          <li
            key={s}
            className={`step step-${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            <span className="step-dot">{state === 'done' ? <Icon name="check" size={12} /> : i + 1}</span>
            <span className="step-label">{STEP_LABELS[s]}</span>
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- Start: resume a draft or choose the policy ---------- */

function StartIntake({ onStarted }: { onStarted: (id: string) => void }) {
  const user = useUser();
  const open = useApi<Page<ClaimIntake>>('/api/v1/claim-intakes?status=open&pageSize=3&sort=-updatedAt');
  const { busy, error, run } = useAction();

  // A client starts with identity verification and picks the policy afterwards.
  async function startOwn() {
    const created = await run(() => api<ClaimIntake>('/api/v1/claim-intakes', { method: 'POST', body: {} }));
    if (created) onStarted(created.id);
  }

  // Staff file for a client, so the policy (which names the client) comes first; identity is still step 1.
  async function start(policy: Policy, coverageCode: string) {
    const created = await run(async () => {
      const intake = await api<ClaimIntake>('/api/v1/claim-intakes', {
        method: 'POST',
        body: { policyId: policy.id, ...(user.role === 'client' ? {} : { clientId: policy.clientId }) },
      });
      return api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}`, {
        method: 'PATCH',
        body: { coverageCode },
      });
    });
    if (created) onStarted(created.id);
  }

  const drafts = open.data?.data ?? [];
  return (
    <section className="assistant card intake" aria-label="Claim assistant">
      <Stepper intake={null} reviewing={false} />
      <div className="assistant-log">
        <Bot>
          <p>
            Hi {user.name.split(' ')[0]}! I&apos;m the claims assistant. I&apos;ll help you{' '}
            {user.role === 'client' ? 'make your claim' : 'file a claim for your client'} in a few short
            steps. We start by verifying {user.role === 'client' ? 'your' : "the client's"} identity with a
            photo ID, then confirm details, review the policy, describe what happened and collect the right
            documents.
          </p>
        </Bot>
        {drafts.length > 0 && (
          <Bot card>
            <p>
              <strong>You have a claim in progress.</strong> Would you like to continue where you left off?
            </p>
            <ul className="choice-list">
              {drafts.map((d) => (
                <li key={d.id}>
                  <button type="button" className="choice" onClick={() => onStarted(d.id)}>
                    <span>
                      <strong>{d.productName ?? 'Claim'}</strong>
                      <small className="muted">
                        {d.policyNumber ? `${d.policyNumber} · ` : ''}
                        {d.coverageName ?? 'cover not chosen yet'} · started {date(d.createdAt)}
                      </small>
                    </span>
                    <span className="choice-cta">Continue →</span>
                  </button>
                </li>
              ))}
            </ul>
          </Bot>
        )}
        {user.role === 'client' ? (
          <Bot card>
            <p>
              {drafts.length ? 'Or start a new claim. ' : ''}First I&apos;ll ask for a photo of your passport,
              driving licence or national ID card, so we can confirm it is really you.
            </p>
            <div className="actions">
              <Button kind="primary" busy={busy} onClick={() => void startOwn()}>
                <Icon name="lock" size={16} /> Start a new claim
              </Button>
            </div>
            <ErrorNote error={error} />
          </Bot>
        ) : (
          <Bot card>
            <p>
              {drafts.length ? 'Or start a new claim: which' : 'Which'} policy and cover is this claim for?
            </p>
            <PolicyPicker onPick={start} busy={busy} />
            <ErrorNote error={error} />
          </Bot>
        )}
      </div>
    </section>
  );
}

function PolicyPicker({
  onPick,
  busy,
  current,
}: {
  onPick: (policy: Policy, coverageCode: string) => void;
  busy: boolean;
  current?: { policyId: string | null; coverageCode: string | null };
}) {
  const policies = useApi<Page<Policy>>('/api/v1/policies?status=active&pageSize=100');
  const [chosen, setChosen] = useState<string>(current?.policyId ?? '');
  const policy = policies.data?.data.find((p) => p.id === chosen);
  return (
    <PageState
      loading={policies.loading}
      error={policies.error}
      empty={policies.data?.data.length === 0}
      emptyText="There is no active policy to claim against."
      emptyAction={<Link to="/policies">View policies</Link>}
    >
      <ul className="choice-list" aria-label="Active policies">
        {policies.data?.data.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className={`choice${p.id === chosen ? ' choice-on' : ''}`}
              aria-pressed={p.id === chosen}
              onClick={() => setChosen(p.id)}
            >
              <span>
                <strong>{p.productName}</strong>
                <small className="muted">
                  {p.policyNumber}
                  {p.clientName ? ` · ${p.clientName}` : ''} · {date(p.effectiveDate)} – {date(p.expiryDate)}
                </small>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {policy && (
        <>
          <p className="muted small">What is the claim for?</p>
          <div className="suggestions left" role="group" aria-label="Coverages">
            {policy.coverages.map((c) => (
              <button
                key={c.code}
                type="button"
                className={`suggestion${current?.coverageCode === c.code && current.policyId === policy.id ? ' chip-on' : ''}`}
                disabled={busy}
                onClick={() => onPick(policy, c.code)}
              >
                {c.name} <span className="muted">· up to {money(c.limitMinor, policy.currency)}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </PageState>
  );
}

/* ---------- The conversation for one intake ---------- */

function IntakeChat({ id, onRestart }: { id: string; onRestart: () => void }) {
  const user = useUser();
  const loaded = useApi<ClaimIntake>(`/api/v1/claim-intakes/${id}`);
  const [intake, setIntake] = useState<ClaimIntake | null>(null);
  const [editing, setEditing] = useState<IntakeStep | null>(null);
  const [docsDone, setDocsDone] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const { busy, error, run, fields } = useAction();

  useEffect(() => {
    if (loaded.data) {
      setIntake(loaded.data);
      // A resumed draft that already moved past documents keeps going.
      if (loaded.data.priorClaimsAnswer !== null) setDocsDone(true);
    }
  }, [loaded.data]);

  // While the AI is reading uploaded files, refresh every few seconds.
  const reading = intake?.documents.some((d) => d.readStatus === 'reading');
  useEffect(() => {
    if (!reading) return;
    const t = setInterval(() => {
      void api<ClaimIntake>(`/api/v1/claim-intakes/${id}`).then(setIntake, () => undefined);
    }, 3000);
    return () => clearInterval(t);
  }, [reading, id]);

  const stepKey = `${intake?.nextStep}-${docsDone}-${editing}-${intake?.status}`;
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, [stepKey]);

  async function save(body: Record<string, unknown>, success?: string) {
    const next = await run(
      () => api<ClaimIntake>(`/api/v1/claim-intakes/${id}`, { method: 'PATCH', body }),
      success,
    );
    if (next) {
      setIntake(next);
      setEditing(null);
    }
    return next;
  }

  async function abandon() {
    const done = await run(
      () => api(`/api/v1/claim-intakes/${id}/abandon`, { method: 'POST' }),
      'Draft discarded.',
    );
    if (done) onRestart();
  }

  if (!intake) {
    return (
      <PageState loading={loaded.loading} error={loaded.error}>
        {null}
      </PageState>
    );
  }

  const done = new Set(intake.steps.filter((s) => s.done).map((s) => s.step));
  const you = user.role === 'client';
  const firstOpen = intake.nextStep ? ORDER.indexOf(intake.nextStep) : ORDER.length;
  const reached = (s: IntakeStep) => ORDER.indexOf(s) <= firstOpen;
  const showHistory = reached('history') && (docsDone || done.has('history'));
  const reviewing = intake.status === 'open' && intake.nextStep === null && docsDone;
  const open = intake.status === 'open';
  const currency = intake.currency ?? 'USD';

  return (
    <section className="assistant card intake" aria-label="Claim assistant">
      <Stepper intake={intake} reviewing={reviewing} />
      <div className="assistant-log" aria-live="polite">
        <Bot>
          <p>
            Let&apos;s make {you ? 'your' : 'the'} claim
            {intake.policyNumber ? (
              <>
                {' '}
                on <strong>{intake.productName ?? 'the policy'}</strong> ({intake.policyNumber})
              </>
            ) : null}
            . First, {you ? 'we need to confirm who you are' : "we need to confirm the client's identity"}.
          </p>
        </Bot>

        {/* 1. Identity verification (KYC) */}
        <Identity intake={intake} onChange={setIntake} />

        {/* 2. Policy and cover */}
        {reached('policy') &&
          (editing === 'policy' || !done.has('policy') ? (
            <Bot card>
              <p>{done.has('policy') ? 'Which' : 'Thanks. Now, which'} policy and cover is the claim for?</p>
              <PolicyPicker
                busy={busy}
                current={{ policyId: intake.policyId, coverageCode: intake.coverageCode }}
                onPick={(p, coverageCode) => void save({ policyId: p.id, coverageCode })}
              />
            </Bot>
          ) : (
            <Me onChange={open ? () => setEditing('policy') : undefined}>
              {intake.coverageName ?? intake.coverageCode} on {intake.policyNumber}
            </Me>
          ))}

        {/* 3. Personal details */}
        {reached('personal_info') &&
          (done.has('personal_info') ? (
            <Me>{you ? 'My details are correct.' : "The client's details are correct."}</Me>
          ) : (
            <PersonalInfo
              intake={intake}
              busy={busy}
              onConfirm={() => void save({ personalInfoConfirmed: true })}
            />
          ))}

        {/* 4. Policy review */}
        {reached('policy_review') &&
          (done.has('policy_review') ? (
            <Me>I have reviewed the policy cover.</Me>
          ) : (
            <PolicyReview intake={intake} busy={busy} onConfirm={() => void save({ policyReviewed: true })} />
          ))}

        {/* 5. What happened */}
        {reached('incident') &&
          (done.has('incident') && editing !== 'incident' ? (
            <Me onChange={open ? () => setEditing('incident') : undefined}>
              On {date(intake.incidentDate)}: {intake.description}
              <br />
              <strong>Claiming {money(intake.claimedAmountMinor, currency)}</strong>
            </Me>
          ) : (
            <Incident intake={intake} busy={busy} fields={fields} onSave={(b) => void save(b)} />
          ))}

        {/* 6. Documents */}
        {reached('documents') && (
          <Documents
            intake={intake}
            onChange={setIntake}
            canContinue={done.has('documents') && !docsDone}
            onContinue={() => setDocsDone(true)}
          />
        )}

        {/* 7. Previous claims */}
        {showHistory &&
          (done.has('history') && editing !== 'history' ? (
            <Me onChange={open ? () => setEditing('history') : undefined}>
              {intake.priorClaimsAnswer === 'none'
                ? 'I have not claimed for this incident before.'
                : intake.priorClaimsAnswer === 'related'
                  ? 'I claimed for this incident before.'
                  : 'I have other, unrelated claims.'}
              {intake.priorClaimsNote ? ` ${intake.priorClaimsNote}` : ''}
            </Me>
          ) : (
            <History intake={intake} busy={busy} onSave={(b) => void save(b)} />
          ))}

        {/* 8. Review and submit */}
        {reviewing && <Review intake={intake} onChange={setIntake} />}

        {intake.status === 'submitted' && (
          <Bot card>
            <Notice>
              <strong>Claim {intake.claimNumber} submitted.</strong> Thank you
              {you ? '' : ' - the client has been notified'}.
            </Notice>
            <p>What happens next:</p>
            <ol className="next-steps">
              <li>Our claims team reviews the claim and the documents{you ? ' you sent' : ''}.</li>
              <li>
                We may add a note to the claim if anything else is needed - you&apos;ll get a notification.
              </li>
              <li>Once a decision is made, an approved amount is paid out automatically.</li>
            </ol>
            <Link className="btn btn-primary" to={`/claims/${intake.claimId}`}>
              View claim
            </Link>
          </Bot>
        )}

        {intake.status === 'abandoned' && (
          <Bot>
            <p>This draft was discarded.</p>
            <Button kind="primary" onClick={onRestart}>
              Start a new claim
            </Button>
          </Bot>
        )}

        <ErrorNote error={error} shownFields={['incidentDate', 'description', 'claimedAmountMinor']} />
        <div ref={endRef} />
      </div>
      {open && (
        <div className="intake-foot">
          <small className="muted">Saved automatically · you can come back later.</small>
          <Button size="sm" kind="ghost" onClick={() => void abandon()} disabled={busy}>
            <Icon name="trash" size={14} /> Discard draft
          </Button>
        </div>
      )}
    </section>
  );
}

/* ---------- Steps ---------- */

const KYC_TEXT: Record<KycStatus, { title: string; body: string }> = {
  verified: {
    title: 'Identity verified',
    body: 'The details on the ID match the account.',
  },
  failed: {
    title: 'Some details did not match',
    body: 'You can carry on with the claim: our claims team will check the identity by hand.',
  },
  needs_manual_review: {
    title: 'ID received',
    body: 'Our claims team will check the ID by hand. You can carry on with the claim.',
  },
};

/** Step 1 (AC-SAF-05): upload a photo ID; once it is read, show the KYC result (matches only, never values). */
function Identity({ intake, onChange }: { intake: ClaimIntake; onChange: (i: ClaimIntake) => void }) {
  const user = useUser();
  const you = user.role === 'client';
  const { busy, error, run } = useAction();
  const open = intake.status === 'open';
  const { progress, kyc } = intake.identity;
  const ids = intake.documents.filter((d) => d.purpose === 'identity');
  const latest = ids.at(-1);
  const reload = () => api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}`).then(onChange, () => undefined);
  async function remove(documentId: string) {
    const next = await run(() =>
      api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}/documents/${documentId}`, { method: 'DELETE' }),
    );
    if (next) onChange(next);
  }

  if (progress === 'done') {
    const text = KYC_TEXT[kyc?.status ?? 'needs_manual_review'];
    return (
      <>
        <Me>
          <Icon name="lock" size={14} /> {you ? 'My' : "The client's"} photo ID
          {latest ? `: ${latest.fileName}` : ''}
        </Me>
        <Bot card>
          <div className="kyc-result">
            <p>
              <strong>{text.title}</strong> {kyc && <StatusBadge status={kyc.status} />}
            </p>
            <p className="muted small">{text.body}</p>
            {kyc && kyc.checks.length > 0 && (
              <ul className="checks" aria-label="Identity checks">
                {kyc.checks.map((c) => (
                  <li key={c.key} className={`check-${c.result}`}>
                    <Icon
                      name={c.result === 'pass' ? 'check' : c.result === 'fail' ? 'x' : 'alert'}
                      size={16}
                    />
                    <span>
                      <strong>{c.label}</strong> <small className="muted">{c.detail}</small>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {kyc && <small className="muted block">{kyc.note}</small>}
          </div>
        </Bot>
      </>
    );
  }

  return (
    <Bot card>
      <p>
        <strong>Step 1: verify {you ? 'your' : "the client's"} identity.</strong> Please upload a clear photo
        or scan of {you ? 'your' : 'their'} passport, driving licence or national ID card, showing the full
        name, date of birth and expiry date.
      </p>
      {progress === 'reading' && (
        <p className="msg-pending">
          <span className="typing" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="muted">Reading the ID…</span>
        </p>
      )}
      {progress === 'retry' && (
        <Notice tone="warning">
          {latest?.readStatus === 'unreadable'
            ? 'We could not read that file. Please upload a sharper photo of the whole ID.'
            : 'That does not look like an identity document. Please upload a passport, driving licence or national ID card.'}
        </Notice>
      )}
      {ids.length > 0 && (
        <ul className="doc-list doc-findings">
          {ids.map((d) => (
            <li key={d.documentId} className={`read-${d.readStatus}`}>
              <Icon name="lock" />
              <span>
                <strong>{d.fileName}</strong>
                <small className="block">
                  {d.readStatus === 'reading' ? 'Reading the ID…' : docFinding(d)}
                </small>
              </span>
              {open && (
                <Button
                  size="sm"
                  kind="ghost"
                  aria-label={`Remove ${d.fileName}`}
                  busy={busy}
                  onClick={() => void remove(d.documentId)}
                >
                  <Icon name="trash" size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && progress !== 'reading' && (
        <FileDrop
          fields={{
            kind: 'claim_evidence',
            relatedId: intake.id,
            ...(you ? {} : { ownerClientId: intake.clientId }),
          }}
          attach={(documentId) =>
            api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}/documents`, {
              method: 'POST',
              body: { documentId, purpose: 'identity' },
            }).then(onChange)
          }
          onAttached={() => void reload()}
          label="Drop the photo ID here or click to browse"
        />
      )}
      <p className="muted small">
        <Icon name="lock" size={12} /> The ID is only used to confirm identity for this claim. Its details are
        compared with the account and are only seen by the claims team.
      </p>
      <ErrorNote error={error} />
    </Bot>
  );
}

function PersonalInfo({
  intake,
  busy,
  onConfirm,
}: {
  intake: ClaimIntake;
  busy: boolean;
  onConfirm: () => void;
}) {
  const user = useUser();
  const you = user.role === 'client';
  const customer = useApi<Customer>(you ? '/api/v1/customers/me' : `/api/v1/customers/${intake.clientId}`);
  const c = customer.data;
  return (
    <Bot card>
      <p>Next, please check {you ? 'your' : "the client's"} personal details. Are they correct?</p>
      <PageState loading={customer.loading} error={customer.error}>
        {c && (
          <>
            <dl className="facts compact">
              <dt>Name</dt>
              <dd>{c.fullName || '—'}</dd>
              <dt>Email</dt>
              <dd>{c.email}</dd>
              <dt>Phone</dt>
              <dd>{c.phone ?? '—'}</dd>
              <dt>Date of birth</dt>
              <dd>{date(c.dateOfBirth)}</dd>
              <dt>Address</dt>
              <dd>
                {c.address
                  ? [
                      c.address.line1,
                      c.address.line2,
                      c.address.city,
                      c.address.postalCode,
                      c.address.country,
                    ]
                      .filter(Boolean)
                      .join(', ')
                  : '—'}
              </dd>
            </dl>
            {!c.profileComplete && (
              <Notice tone="warning">
                The profile is incomplete. Completing it helps the claims team pay the claim without delay.
              </Notice>
            )}
          </>
        )}
      </PageState>
      <div className="actions">
        <Button kind="primary" busy={busy} onClick={onConfirm} disabled={!c}>
          <Icon name="check" size={16} /> Yes, these are correct
        </Button>
        <Link className="btn btn-secondary" to={you ? '/profile' : `/clients/${intake.clientId}`}>
          Update details
        </Link>
      </div>
    </Bot>
  );
}

function PolicyReview({
  intake,
  busy,
  onConfirm,
}: {
  intake: ClaimIntake;
  busy: boolean;
  onConfirm: () => void;
}) {
  const policy = useApi<Policy>(intake.policyId ? `/api/v1/policies/${intake.policyId}` : null);
  const currency = intake.currency ?? 'USD';
  return (
    <Bot card>
      <p>Here is the cover that applies. Please review it before we continue.</p>
      <dl className="facts compact">
        <dt>Policy</dt>
        <dd>
          {intake.productName} ({intake.policyNumber})
        </dd>
        <dt>Cover</dt>
        <dd>{intake.coverageName ?? intake.coverageCode}</dd>
        <dt>Limit</dt>
        <dd>{money(intake.coverageLimitMinor, currency)}</dd>
        <dt>Deductible</dt>
        <dd>
          {intake.deductibleMinor == null ? 'None' : money(intake.deductibleMinor, currency)}
          {intake.deductibleMinor ? (
            <small className="muted"> (the part of each claim you pay yourself)</small>
          ) : null}
        </dd>
        <dt>Period</dt>
        <dd>
          {date(policy.data?.effectiveDate)} – {date(policy.data?.expiryDate)}
        </dd>
      </dl>
      <p className="muted small">
        Questions about what is covered? Ask the <Link to="/assistant">AI assistant</Link> about your policy
        wording.
      </p>
      <Button kind="primary" busy={busy} onClick={onConfirm}>
        <Icon name="check" size={16} /> I&apos;ve reviewed the cover
      </Button>
    </Bot>
  );
}

function Incident({
  intake,
  busy,
  fields,
  onSave,
}: {
  intake: ClaimIntake;
  busy: boolean;
  fields: Record<string, string>;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [incidentDate, setIncidentDate] = useState(intake.incidentDate ?? '');
  const [description, setDescription] = useState(intake.description ?? '');
  const [amount, setAmount] = useState(
    intake.claimedAmountMinor ? (intake.claimedAmountMinor / 100).toFixed(2) : '',
  );
  const currency = intake.currency ?? 'USD';
  const minor = toMinor(amount);
  const overLimit = intake.coverageLimitMinor !== null && minor > intake.coverageLimitMinor;
  const amountError =
    fields.claimedAmountMinor ??
    (amount && !(minor > 0)
      ? 'Enter an amount like 250 or 250.50.'
      : overLimit
        ? `This is more than the cover limit of ${money(intake.coverageLimitMinor, currency)}.`
        : undefined);
  function submit(e: FormEvent) {
    e.preventDefault();
    onSave({ incidentDate, description: description.trim(), claimedAmountMinor: minor });
  }
  return (
    <Bot card>
      <p>Now tell me what happened: when it happened, what happened, and how much you are claiming.</p>
      <form onSubmit={submit} noValidate>
        <Field label="Date of the incident" required error={fields.incidentDate}>
          <input
            type="date"
            value={incidentDate}
            max={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setIncidentDate(e.target.value)}
          />
        </Field>
        <Field label="What happened" required error={fields.description}>
          <textarea
            value={description}
            maxLength={5000}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Where and how it happened, what was damaged or what treatment was needed."
          />
        </Field>
        <Field
          label="Amount claimed"
          required
          error={amountError}
          hint={`Cover limit ${money(intake.coverageLimitMinor, currency)}`}
        >
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="250.00"
          />
        </Field>
        <Button
          kind="primary"
          type="submit"
          busy={busy}
          disabled={!incidentDate || !description.trim() || !(minor > 0) || overLimit}
        >
          Continue
        </Button>
      </form>
    </Bot>
  );
}

function docFinding(d: IntakeDocument): string {
  if (d.readStatus === 'reading') return 'Reading the document…';
  if (d.readStatus === 'unreadable')
    return 'We could not read this file. Please upload a clearer photo or scan.';
  if (d.readStatus === 'not_analyzed' || d.readStatus === 'failed')
    return 'Received. The claims team will review it.';
  const parts = [
    `Looks like ${/^[aeiou]/.test(d.documentType) ? 'an' : 'a'} ${label(d.documentType).toLowerCase()}`,
  ];
  if (d.documentDate) parts.push(date(d.documentDate));
  if (d.totalAmountMinor != null) parts.push(money(d.totalAmountMinor, d.currency ?? 'USD'));
  return parts.join(' · ');
}

function Documents({
  intake,
  onChange,
  canContinue,
  onContinue,
}: {
  intake: ClaimIntake;
  onChange: (i: ClaimIntake) => void;
  canContinue: boolean;
  onContinue: () => void;
}) {
  const user = useUser();
  const { busy, error, run } = useAction();
  const open = intake.status === 'open';
  // The photo ID was handled in step 1, so this step lists supporting evidence only.
  const checklist = intake.checklist.filter((c) => c.key !== 'id');
  const evidence = intake.documents.filter((d) => d.purpose === 'evidence');
  const required = checklist.filter((c) => c.required);
  const reload = () => api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}`).then(onChange, () => undefined);
  async function remove(documentId: string) {
    const next = await run(() =>
      api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}/documents/${documentId}`, { method: 'DELETE' }),
    );
    if (next) onChange(next);
  }
  return (
    <Bot card>
      <p>
        Please upload the supporting documents. For {label(intake.productLine ?? 'this').toLowerCase()} claims
        {intake.coverageName ? ` (${intake.coverageName})` : ''} we need:
      </p>
      <ul className="checklist" aria-label="Required documents">
        {checklist.map((c) => (
          <li key={c.key} className={`check-${c.state}`}>
            <Icon
              name={c.state === 'satisfied' ? 'check' : c.state === 'pending' ? 'refresh' : 'info'}
              size={16}
            />
            <span>
              {c.label}
              {!c.required && <small className="muted"> (if applicable)</small>}
              {c.hint && <small className="muted block">{c.hint}</small>}
            </span>
            {c.state === 'satisfied' ? (
              <StatusBadge status="satisfied" />
            ) : c.state === 'pending' ? (
              <span className="badge badge-info">Checking</span>
            ) : c.required ? (
              <span className="badge badge-warning">Needed</span>
            ) : null}
          </li>
        ))}
      </ul>
      {evidence.length > 0 && (
        <ul className="doc-list doc-findings">
          {evidence.map((d) => (
            <li key={d.documentId} className={`read-${d.readStatus}`}>
              <Icon name={d.readStatus === 'unreadable' ? 'alert' : 'quote'} />
              <span>
                <strong>{d.fileName}</strong>
                <small className="block">{docFinding(d)}</small>
                {d.issues.map((issue) => (
                  <small key={issue} className="block warn-text">
                    {issue}
                  </small>
                ))}
              </span>
              {open && (
                <Button
                  size="sm"
                  kind="ghost"
                  aria-label={`Remove ${d.fileName}`}
                  onClick={() => void remove(d.documentId)}
                >
                  <Icon name="trash" size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <FileDrop
          fields={{
            kind: 'claim_evidence',
            relatedId: intake.id,
            ...(user.role === 'client' ? {} : { ownerClientId: intake.clientId }),
          }}
          attach={(documentId) =>
            api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}/documents`, {
              method: 'POST',
              body: { documentId, purpose: 'evidence' },
            }).then(onChange)
          }
          onAttached={() => void reload()}
          label="Drop your documents here or click to browse"
        />
      )}
      <ErrorNote error={error} />
      {canContinue && (
        <div className="actions">
          <Button kind="primary" busy={busy} onClick={onContinue}>
            I&apos;ve added everything
          </Button>
        </div>
      )}
      {!canContinue && open && required.some((c) => c.state === 'missing') && evidence.length > 0 && (
        <p className="muted small">Some required documents are still missing.</p>
      )}
    </Bot>
  );
}

function History({
  intake,
  busy,
  onSave,
}: {
  intake: ClaimIntake;
  busy: boolean;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const user = useUser();
  const you = user.role === 'client';
  const claims = useApi<Page<Claim>>(
    `/api/v1/claims?pageSize=10&sort=-createdAt${you ? '' : `&clientId=${intake.clientId}`}`,
  );
  const [answer, setAnswer] = useState<'none' | 'related' | 'unrelated' | ''>(intake.priorClaimsAnswer ?? '');
  const [note, setNote] = useState(intake.priorClaimsNote ?? '');
  const prior = claims.data?.data ?? [];
  return (
    <Bot card>
      {prior.length > 0 ? (
        <>
          <p>I can see these earlier claims on {you ? 'your' : "the client's"} account:</p>
          <ul className="doc-list">
            {prior.map((c) => (
              <li key={c.id}>
                <Icon name="claim" size={16} />
                <span>
                  {c.claimNumber} · {date(c.incidentDate)} · {money(c.claimedAmountMinor, c.currency)}
                </span>
                <StatusBadge status={c.status} />
              </li>
            ))}
          </ul>
        </>
      ) : (
        !claims.loading && (
          <p>I don&apos;t see any earlier claims on {you ? 'your' : "the client's"} account.</p>
        )
      )}
      <p>Has a claim been made for this same incident before, here or with another insurer?</p>
      <div className="suggestions left" role="radiogroup" aria-label="Previous claims">
        {(
          [
            ['none', 'No, this is the first claim for it'],
            ['related', 'Yes, it was claimed before'],
            ['unrelated', 'Only other, unrelated claims'],
          ] as const
        ).map(([value, text]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={answer === value}
            className={`suggestion${answer === value ? ' chip-on' : ''}`}
            onClick={() => setAnswer(value)}
          >
            {text}
          </button>
        ))}
      </div>
      <Field label="Anything else the claims team should know? (optional)">
        <textarea value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button
        kind="primary"
        busy={busy}
        disabled={!answer}
        onClick={() => onSave({ priorClaimsAnswer: answer, priorClaimsNote: note.trim() })}
      >
        Continue
      </Button>
    </Bot>
  );
}

function Review({ intake, onChange }: { intake: ClaimIntake; onChange: (i: ClaimIntake) => void }) {
  const [check, setCheck] = useState<IntakeCheck | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [declared, setDeclared] = useState(false);
  const checking = useAction();
  const submitting = useAction();
  const currency = intake.currency ?? 'USD';

  async function runCheck() {
    const result = await checking.run(() =>
      api<IntakeCheck>(`/api/v1/claim-intakes/${intake.id}/check`, { method: 'POST' }),
    );
    if (result) setCheck(result);
  }
  useEffect(() => {
    void runCheck();
    // Run once when the review step opens.
  }, []);

  async function saveAnswers() {
    const followUpAnswers = Object.entries(answers)
      .filter(([, a]) => a.trim())
      .map(([question, answer]) => ({ question, answer: answer.trim() }));
    const next = await checking.run(() =>
      api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}`, { method: 'PATCH', body: { followUpAnswers } }),
    );
    if (next) {
      onChange(next);
      setAnswers({});
      await runCheck();
    }
  }

  async function submit() {
    const next = await submitting.run(
      () =>
        api<ClaimIntake>(`/api/v1/claim-intakes/${intake.id}/submit`, {
          method: 'POST',
          body: { declaration: true },
        }),
      'Claim submitted.',
    );
    if (next) onChange(next);
  }

  const unanswered = check?.followUps ?? [];
  const problems = check?.checks.filter((c) => c.result !== 'pass') ?? [];
  return (
    <Bot card>
      {!check ? (
        <p className="msg-pending">
          <span className="typing" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="muted">Checking your claim…</span>
        </p>
      ) : (
        <>
          <p>
            <strong>Almost done.</strong> Here is a summary of the claim.
          </p>
          <dl className="facts compact">
            <dt>Cover</dt>
            <dd>
              {intake.coverageName} · {intake.productName}
            </dd>
            <dt>Incident</dt>
            <dd>{date(intake.incidentDate)}</dd>
            <dt>Claimed</dt>
            <dd>{money(intake.claimedAmountMinor, currency)}</dd>
            <dt>Identity</dt>
            <dd>{intake.identity.progress === 'done' ? 'Photo ID received' : 'Not verified yet'}</dd>
            <dt>Documents</dt>
            <dd>{intake.documents.filter((d) => d.purpose === 'evidence').length} file(s)</dd>
          </dl>
          {problems.length > 0 && (
            <ul className="checks" aria-label="Things to check">
              {problems.map((c) => (
                <li key={c.key} className={`check-${c.result}`}>
                  <Icon name={c.result === 'fail' ? 'x' : 'alert'} size={16} />
                  <span>{c.detail}</span>
                </li>
              ))}
            </ul>
          )}
          {unanswered.length > 0 && (
            <div className="follow-ups">
              <p>A few quick questions to help the claims team:</p>
              {unanswered.map((q) => (
                <Field key={q} label={q}>
                  <textarea
                    rows={2}
                    maxLength={1000}
                    value={answers[q] ?? ''}
                    onChange={(e) => setAnswers({ ...answers, [q]: e.target.value })}
                  />
                </Field>
              ))}
              <Button
                busy={checking.busy}
                disabled={!Object.values(answers).some((a) => a.trim())}
                onClick={() => void saveAnswers()}
              >
                Save answers
              </Button>
            </div>
          )}
          {check.blockers.length > 0 && (
            <Notice tone="warning">
              {check.blockers.map((b) => (
                <span key={b.path} className="block">
                  {b.message}
                </span>
              ))}
            </Notice>
          )}
          <label className="checkbox declaration">
            <input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} />
            <span>
              I confirm that the information and documents in this claim are true and complete to the best of
              my knowledge.
            </span>
          </label>
          <div className="actions">
            <Button
              kind="primary"
              busy={submitting.busy}
              disabled={!declared || !check.ready}
              onClick={() => void submit()}
            >
              <Icon name="send" size={16} /> Submit claim
            </Button>
            <Button kind="ghost" busy={checking.busy} onClick={() => void runCheck()}>
              <Icon name="refresh" size={14} /> Check again
            </Button>
          </div>
        </>
      )}
      <ErrorNote error={checking.error ?? submitting.error} />
    </Bot>
  );
}
