// The three LangGraph agents of the ai-agents service:
//   - AccountAssistant: chat for every role over their own policies, claims, invoices, payments and products.
//   - PolicyReviewCard / FraudCheckCard: admin-only advisory panels on the policy and claim pages.
//   - AgentsHub: admin overview of the agents, their queues and every review / fraud check.
// The agents only recommend; decisions stay with the admin on the policy and claim pages.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { date, label, money } from '../format';
import type {
  AccountAssistantReply,
  AgentCheck,
  AgentRecordRef,
  AgentsStatus,
  FraudCheck,
  PolicyReview,
  Role,
} from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader, StatCard } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { Icon } from '../ui/Icon';
import { EmptyState, ErrorNote, Notice } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';
import { RichText } from './Assistant';

// ---------------------------------------------------------------------------------------------------------------
// Account Assistant
// ---------------------------------------------------------------------------------------------------------------

interface Turn {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  reply?: AccountAssistantReply;
  error?: string;
}

const SUGGESTIONS: Record<Role, string[]> = {
  client: [
    'What is the status of my claims?',
    'Do I have any unpaid invoices?',
    'Which of my policies are active?',
    'What travel insurance products do you offer?',
  ],
  agent: [
    'List my clients',
    'Which of my clients have unpaid invoices?',
    'Show open claims for my clients',
    'Which policies are waiting for review?',
  ],
  admin: [
    'Which claims are under review?',
    'Show overdue invoices',
    'Which policies were cancelled?',
    'What products are on sale?',
  ],
};

const RECORD_LINK: Record<AgentRecordRef['type'], (id: string) => string | null> = {
  policy: (id) => `/policies/${id}`,
  claim: (id) => `/claims/${id}`,
  invoice: () => '/billing',
  payment: () => '/billing',
  product: (id) => `/products/${id}`,
  client: (id) => `/clients/${id}`,
};

const STORE_KEY = 'account-assistant.conversation.v1';

function loadTurns(): Turn[] {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    return raw ? (JSON.parse(raw) as Turn[]) : [];
  } catch {
    return [];
  }
}

export function AccountAssistant() {
  const user = useUser();
  const status = useApi<AgentsStatus>('/api/v1/ai-agents/status');
  const [turns, setTurns] = useState<Turn[]>(loadTurns);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(turns.slice(-30)));
    } catch {
      /* storage unavailable: the conversation is just not kept across reloads */
    }
    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, [turns, busy]);

  async function send(question: string, base: Turn[] = turns) {
    const q = question.trim();
    if (!q || busy) return;
    const history = base
      .filter((t) => !t.error && t.reply?.mode !== 'refused')
      .slice(-8)
      .map((t) => ({ role: t.role, content: t.content }));
    const next = [...base, { id: Date.now(), role: 'user' as const, content: q }];
    setTurns(next);
    setDraft('');
    setBusy(true);
    try {
      const reply = await api<AccountAssistantReply>('/api/v1/account-assistant/chat', {
        method: 'POST',
        body: { message: q, history },
      });
      setTurns([...next, { id: Date.now() + 1, role: 'assistant', content: reply.answer, reply }]);
    } catch (err) {
      const message =
        err instanceof ApiError && err.status === 429
          ? 'Too many questions right now. Please wait a moment and try again.'
          : err instanceof Error
            ? err.message
            : 'Something went wrong.';
      setTurns([...next, { id: Date.now() + 1, role: 'assistant', content: '', error: message }]);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  function retry(index: number) {
    const question = turns[index - 1];
    if (question?.role === 'user') void send(question.content, turns.slice(0, index - 1));
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void send(draft);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(draft);
    }
  }

  const scope =
    user.role === 'client'
      ? 'your own policies, claims, invoices and payments'
      : user.role === 'agent'
        ? 'the clients assigned to you'
        : 'every client';

  return (
    <>
      <PageHeader
        title="Account assistant"
        description={`Ask about ${scope}, or the products on sale. The assistant looks the answers up live and cannot change anything.`}
        actions={
          turns.length > 0 && (
            <Button onClick={() => setTurns([])} disabled={busy}>
              <Icon name="refresh" size={16} /> New conversation
            </Button>
          )
        }
      />
      {status.data && !status.data.aiConfigured && (
        <Notice tone="info">
          No AI model is connected, so the assistant runs in <strong>basic mode</strong>: it answers common
          questions (claims, policies, invoices, payments, products) directly from your records.
        </Notice>
      )}
      <section className="assistant card" aria-label="Conversation">
        <div className="assistant-log" aria-live="polite" aria-busy={busy}>
          {turns.length === 0 && (
            <div className="assistant-empty">
              <span className="assistant-empty-icon">
                <Icon name="sparkle" size={22} />
              </span>
              <p>
                Hi {user.name.split(' ')[0]}, I can check {scope}. Try one of these, or mention a number like
                CLM-2026-000001 or POL-2026-000001.
              </p>
              <div className="suggestions" role="group" aria-label="Suggested questions">
                {SUGGESTIONS[user.role].map((s) => (
                  <button key={s} type="button" className="suggestion" onClick={() => void send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((t, i) =>
            t.role === 'user' ? (
              <div key={t.id} className="msg msg-user">
                <p className="pre">{t.content}</p>
              </div>
            ) : t.error ? (
              <div key={t.id} className="msg msg-assistant msg-error" role="alert">
                <p>
                  <Icon name="alert" size={16} /> {t.error}
                </p>
                <Button size="sm" onClick={() => retry(i)} disabled={busy}>
                  <Icon name="refresh" size={14} /> Retry
                </Button>
              </div>
            ) : (
              <ReplyBubble key={t.id} reply={t.reply!} />
            ),
          )}
          {busy && (
            <div className="msg msg-assistant msg-pending">
              <span className="typing" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              <span className="muted">Looking up your records…</span>
            </div>
          )}
          <div ref={endRef} />
        </div>
        <form className="assistant-input" onSubmit={onSubmit}>
          <div className="assistant-compose">
            <label htmlFor="account-question" className="sr-only">
              Your question
            </label>
            <textarea
              id="account-question"
              ref={inputRef}
              rows={2}
              maxLength={2000}
              placeholder={turns.length ? 'Ask a follow-up…' : 'e.g. Why is my invoice unpaid?'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <Button type="submit" kind="primary" busy={busy} disabled={!draft.trim()} aria-label="Send">
              <Icon name="send" size={16} />
            </Button>
          </div>
          <p className="muted small">
            Read-only. To pay, file a claim or change a policy, use the Billing, Claims and Policies pages.
          </p>
        </form>
      </section>
    </>
  );
}

function ReplyBubble({ reply }: { reply: AccountAssistantReply }) {
  return (
    <div className={`msg msg-assistant${reply.mode === 'refused' ? ' msg-error' : ''}`}>
      <RichText text={reply.answer} />
      {reply.records.length > 0 && (
        <div className="chips record-chips" aria-label="Records used">
          {reply.records.slice(0, 8).map((r) => {
            const to = RECORD_LINK[r.type](r.id);
            const body = (
              <>
                {r.label}
                {r.status && <span className="muted"> · {label(r.status)}</span>}
              </>
            );
            return to ? (
              <Link key={`${r.type}:${r.id}`} className="chip" to={to}>
                {body}
              </Link>
            ) : (
              <span key={`${r.type}:${r.id}`} className="chip">
                {body}
              </span>
            );
          })}
        </div>
      )}
      <p className="msg-meta muted small">
        {reply.mode === 'ai'
          ? 'AI agent'
          : reply.mode === 'basic'
            ? 'Basic mode (no AI)'
            : 'Not sent to the AI'}
        {reply.toolsUsed.length > 0 && ` · looked up ${reply.toolsUsed.map((t) => label(t)).join(', ')}`}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Admin panels: Policy Approval and Fraud Check
// ---------------------------------------------------------------------------------------------------------------

/** GETs an agent result, polling while it is queued or running; 404 = no result yet. */
function useAgentResult<T extends { status: string }>(path: string | null) {
  const [tick, setTick] = useState(0);
  const raw = useApi<T>(path, tick);
  // Anything that is not an agent result (e.g. the agents service is not deployed yet) counts as "no result".
  const valid = typeof raw.data?.status === 'string';
  const state = { ...raw, data: valid ? raw.data : undefined };
  const pending = state.data?.status === 'pending' || state.data?.status === 'running';
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setTick((x) => x + 1), 4000);
    return () => clearInterval(t);
  }, [pending]);
  const missing =
    (raw.error instanceof ApiError && (raw.error.status === 404 || raw.error.status === 502)) ||
    (!!raw.data && !valid);
  return { ...state, missing, pending, reload: () => setTick((x) => x + 1) };
}

function Pending({ text }: { text: string }) {
  return (
    <p className="msg-pending">
      <span className="typing" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
      <span className="muted">{text}</span>
    </p>
  );
}

function Bullets({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <h3>{title}</h3>
      <ul>
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

function ChecksList({ checks }: { checks: AgentCheck[] }) {
  if (!checks.length) return null;
  return (
    <details>
      <summary>Automatic checks ({checks.filter((c) => c.outcome !== 'pass').length} flagged)</summary>
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.code} className={`check-${c.outcome}`}>
            <Icon name={c.outcome === 'pass' ? 'check' : c.outcome === 'warn' ? 'alert' : 'x'} size={14} />{' '}
            {c.detail}
          </li>
        ))}
      </ul>
    </details>
  );
}

const REC_TEXT: Record<string, string> = {
  approve: 'Approve',
  reject: 'Reject',
  needs_more_info: 'Needs more information',
};
const recTone = (r: string | null) => (r === 'approve' ? 'success' : r === 'reject' ? 'danger' : 'warning');
const riskTone = (r: string | null) => (r === 'high' ? 'danger' : r === 'medium' ? 'warning' : 'success');

function ModeBadge({ status, model }: { status: string; model: string | null }) {
  return status === 'unavailable' ? (
    <span className="badge badge-neutral">Rules only</span>
  ) : model ? (
    <span className="muted small">{model}</span>
  ) : null;
}

/** Policy Approval agent's recommendation for one policy (admins). */
export function PolicyReviewCard({ policyId }: { policyId: string }) {
  const state = useAgentResult<PolicyReview>(`/api/v1/policy-reviews/${policyId}`);
  const { busy, run } = useAction();
  const r = state.data;
  async function rerun() {
    if (
      await run(
        () => api(`/api/v1/policy-reviews/${policyId}/rerun`, { method: 'POST' }),
        'Policy review queued.',
      )
    )
      state.reload();
  }
  return (
    <Card
      className="admin-box ai-assessment"
      title={
        <>
          <Icon name="sparkle" size={18} /> Policy Approval agent
        </>
      }
      actions={
        r &&
        !state.pending && (
          <Button size="sm" busy={busy} onClick={() => void rerun()}>
            <Icon name="refresh" size={14} /> Re-run
          </Button>
        )
      }
    >
      {state.missing ? (
        <EmptyState compact text="No AI review yet. Reviews are made when a policy is submitted." />
      ) : !r ? (
        state.error ? (
          <ErrorNote error={state.error} />
        ) : (
          <p className="muted">Loading…</p>
        )
      ) : state.pending ? (
        <Pending text="The agent is checking the application, the product and the client's history…" />
      ) : (
        <>
          <div className="ai-head">
            <span className={`badge badge-lg badge-${recTone(r.recommendation)}`}>
              Recommends: {REC_TEXT[r.recommendation ?? ''] ?? '—'}
            </span>
            {r.confidence != null && (
              <span className="muted">Confidence {Math.round(r.confidence * 100)}%</span>
            )}
            <ModeBadge status={r.status} model={r.model} />
            {r.adminDecision && (
              <span className="muted">
                Decision: {label(r.adminDecision)}
                {r.followedAi != null && (r.followedAi ? ' (followed the AI)' : ' (differs from the AI)')}
              </span>
            )}
          </div>
          {r.summary && <p>{r.summary}</p>}
          {r.aiError && r.status === 'unavailable' && <p className="muted small">{r.aiError}</p>}
          {r.corrections.length > 0 && (
            <Notice tone="warning">Safety checks adjusted the AI answer: {r.corrections.join(' ')}</Notice>
          )}
          <div className="grid-2 tight">
            <Bullets title="Reasons" items={r.reasons} />
            <Bullets title="Concerns" items={r.concerns} />
            <Bullets title="Missing information" items={r.missingInformation} />
          </div>
          <ChecksList checks={r.checks} />
          <p className="muted small">Advisory only: you make the decision below.</p>
        </>
      )}
    </Card>
  );
}

/** Fraud Check agent's risk assessment for one claim (admins). */
export function FraudCheckCard({ claimId }: { claimId: string }) {
  const state = useAgentResult<FraudCheck>(`/api/v1/fraud-checks/${claimId}`);
  const { busy, run } = useAction();
  const f = state.data;
  async function rerun() {
    if (
      await run(() => api(`/api/v1/fraud-checks/${claimId}/rerun`, { method: 'POST' }), 'Fraud check queued.')
    )
      state.reload();
  }
  return (
    <Card
      className="admin-box ai-assessment"
      title={
        <>
          <Icon name="search" size={18} /> Fraud Check agent
        </>
      }
      actions={
        f &&
        !state.pending && (
          <Button size="sm" busy={busy} onClick={() => void rerun()}>
            <Icon name="refresh" size={14} /> Re-run
          </Button>
        )
      }
    >
      {state.missing ? (
        <EmptyState compact text="No fraud check yet. Checks run shortly after a claim is submitted." />
      ) : !f ? (
        state.error ? (
          <ErrorNote error={state.error} />
        ) : (
          <p className="muted">Loading…</p>
        )
      ) : state.pending ? (
        <Pending text="The agent is comparing the claim with its documents and the client's history…" />
      ) : (
        <>
          <div className="ai-head">
            <span className={`badge badge-lg badge-${riskTone(f.riskLevel)}`}>
              Risk: {label(f.riskLevel ?? '—')}
            </span>
            {f.score != null && (
              <span className="risk-meter" aria-label={`Risk score ${f.score} of 100`}>
                <span className={`risk-fill risk-${f.riskLevel ?? 'low'}`} style={{ width: `${f.score}%` }} />
              </span>
            )}
            {f.score != null && <span className="muted">{f.score}/100</span>}
            <ModeBadge status={f.status} model={f.model} />
          </div>
          {f.summary && <p>{f.summary}</p>}
          {f.corrections.length > 0 && (
            <Notice tone="warning">Safety checks adjusted the AI answer: {f.corrections.join(' ')}</Notice>
          )}
          {f.signals.length ? (
            <ul className="checks">
              {f.signals.map((s) => (
                <li key={s.code} className={s.weight >= 30 ? 'check-fail' : 'check-warn'}>
                  <Icon name="alert" size={14} /> {s.detail}{' '}
                  <span className="muted small">(+{s.weight})</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No warning signs found.</p>
          )}
          <div className="grid-2 tight">
            <Bullets
              title="Concerns"
              items={f.concerns.filter((c) => !f.signals.some((s) => s.detail === c))}
            />
            <Bullets title="Suggested checks" items={f.recommendedActions} />
          </div>
          <p className="muted small">
            Advisory only: warning signs are not proof of fraud. Checked {f.runs} time
            {f.runs === 1 ? '' : 's'}; it re-runs when new evidence is read.
          </p>
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Admin hub
// ---------------------------------------------------------------------------------------------------------------

export function AgentsHub() {
  const { data: s, error } = useApi<AgentsStatus>('/api/v1/ai-agents/status');
  const [tab, setTab] = useState<'reviews' | 'fraud'>('reviews');
  return (
    <>
      <PageHeader
        title="AI agents"
        description="Three LangGraph agents. They recommend and explain; admins decide. Every AI answer passes safety checks first."
      />
      {error ? <ErrorNote error={error} /> : null}
      {s && (
        <>
          {s.aiConfigured ? (
            <Notice>
              Connected to <strong>{s.model}</strong>.
            </Notice>
          ) : (
            <Notice tone="warning">
              No AI model is configured. The agents still work: reviews and fraud checks are rules-only and
              the assistant runs in basic mode. Set the Azure AI Foundry or OpenAI settings in{' '}
              <code>.env</code> to enable AI.
            </Notice>
          )}
          {s.queues && (
            <div className="stats">
              <StatCard
                label="Policies awaiting decision"
                value={s.queues.policyReviewsAwaitingDecision}
                icon="review"
                to="/admin/review"
              />
              <StatCard
                label="High-risk open claims"
                value={s.queues.highRiskClaimsOpen}
                icon="alert"
                to="/claims"
              />
              <StatCard
                label="Reviews in progress"
                value={s.queues.policyReviewsQueued}
                icon="sparkle"
                to="/admin/ai-agents"
              />
              <StatCard
                label="Fraud checks in progress"
                value={s.queues.fraudChecksQueued}
                icon="search"
                to="/admin/ai-agents"
              />
            </div>
          )}
        </>
      )}
      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'reviews'}
          className={`tab${tab === 'reviews' ? ' tab-on' : ''}`}
          onClick={() => setTab('reviews')}
        >
          Policy Approval
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'fraud'}
          className={`tab${tab === 'fraud' ? ' tab-on' : ''}`}
          onClick={() => setTab('fraud')}
        >
          Fraud Check
        </button>
      </div>
      {tab === 'reviews' ? (
        <DataList<PolicyReview>
          path="/api/v1/policy-reviews"
          rowKey={(r) => r.policyId}
          sorts={['-requestedAt', 'requestedAt', '-confidence', 'confidence']}
          filters={[
            {
              name: 'recommendation',
              label: 'Recommendation',
              options: ['approve', 'reject', 'needs_more_info'],
            },
            { name: 'status', label: 'Result', options: ['completed', 'unavailable', 'pending'] },
            { name: 'decided', label: 'Decided', options: ['false', 'true'] },
          ]}
          emptyText="No policy reviews yet. They appear when a client submits a policy."
          columns={[
            {
              label: 'Policy',
              render: (r) => <Link to={`/policies/${r.policyId}`}>{r.policyNumber ?? '—'}</Link>,
            },
            { label: 'Client', render: (r) => r.clientName ?? '—' },
            {
              label: 'Premium',
              render: (r) => (r.premiumMinor == null ? '—' : money(r.premiumMinor, r.currency ?? 'USD')),
            },
            { label: 'Recommends', render: (r) => <StatusBadge status={r.recommendation ?? r.status} /> },
            {
              label: 'Confidence',
              render: (r) => (r.confidence == null ? '—' : `${Math.round(r.confidence * 100)}%`),
            },
            {
              label: 'Mode',
              render: (r) =>
                r.status === 'unavailable' ? 'Rules only' : r.status === 'completed' ? 'AI' : label(r.status),
            },
            {
              label: 'Admin decision',
              render: (r) =>
                r.adminDecision ? (
                  <>
                    <StatusBadge status={r.adminDecision} />
                    {r.followedAi === false && <span className="muted small"> differs</span>}
                  </>
                ) : (
                  <span className="muted">Waiting</span>
                ),
            },
          ]}
        />
      ) : (
        <DataList<FraudCheck>
          path="/api/v1/fraud-checks"
          rowKey={(f) => f.claimId}
          sorts={['-requestedAt', '-score', 'score', 'requestedAt']}
          filters={[
            { name: 'riskLevel', label: 'Risk', options: ['high', 'medium', 'low'] },
            { name: 'decided', label: 'Decided', options: ['false', 'true'] },
          ]}
          emptyText="No fraud checks yet. They appear shortly after a claim is submitted."
          columns={[
            {
              label: 'Claim',
              render: (f) => <Link to={`/claims/${f.claimId}`}>{f.claimNumber ?? '—'}</Link>,
            },
            { label: 'Client', render: (f) => f.clientName ?? '—' },
            {
              label: 'Claimed',
              render: (f) =>
                f.claimedAmountMinor == null ? '—' : money(f.claimedAmountMinor, f.currency ?? 'USD'),
            },
            { label: 'Incident', render: (f) => date(f.incidentDate) },
            {
              label: 'Risk',
              render: (f) => (
                <span className={`badge badge-${riskTone(f.riskLevel)}`}>
                  {label(f.riskLevel ?? f.status)}
                  {f.score != null ? ` · ${f.score}` : ''}
                </span>
              ),
            },
            {
              label: 'Signals',
              render: (f) =>
                f.signals.length ? (
                  f.signals.map((s) => label(s.code)).join(', ')
                ) : (
                  <span className="muted">None</span>
                ),
            },
            { label: 'Claim status', render: (f) => <StatusBadge status={f.claimStatus} /> },
          ]}
        />
      )}
    </>
  );
}
