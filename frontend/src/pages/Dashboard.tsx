// Role dashboards: counts that link to the full lists, plus short "needs attention" lists.
// Every number comes from a paginated list call (page.totalItems), so no extra API is needed.
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { useApi, useUser } from '../hooks';
import { date, dateTime, label, money } from '../format';
import type {
  Claim,
  ClaimAssessmentSummary,
  ClaimIntake,
  Customer,
  Invoice,
  Page,
  Payment,
  Policy,
} from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader, StatCard } from '../ui/Card';
import { Field } from '../ui/Field';
import { Icon, type IconName } from '../ui/Icon';
import { EmptyState, PageState } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';

export function Dashboard() {
  const user = useUser();
  if (user.role === 'agent') return <AgentDashboard name={user.name} />;
  if (user.role === 'admin') return <AdminDashboard />;
  return <ClientDashboard name={user.name} />;
}

const firstName = (name: string) => name.split(' ')[0] || name;

/* ---------- Client ---------- */

function ClientDashboard({ name }: { name: string }) {
  const openInvoices = useApi<Page<Invoice>>('/api/v1/invoices?status=open&pageSize=5&sort=dueDate');
  const next = openInvoices.data?.data[0];
  return (
    <>
      <PageHeader
        title={`Welcome back, ${firstName(name)}`}
        description="An overview of your cover and anything that needs you."
      />
      <DraftClaimBanner />
      <div className="quick-actions">
        <QuickAction to="/quotes/new" icon="quote" text="Get a quote" />
        <QuickAction to="/billing" icon="card" text="Make a payment" />
        <QuickAction to="/claims/new" icon="claim" text="Submit a claim" />
        <QuickAction to="/documents" icon="folder" text="View documents" />
      </div>
      <div className="stats">
        <CountCard
          label="Active policies"
          icon="shield"
          to="/policies"
          path="/api/v1/policies?status=active&pageSize=1"
        />
        <CountCard
          label="Pending quotes"
          icon="quote"
          to="/quotes"
          path="/api/v1/quotes?status=quoted&pageSize=1"
          note="Ready to buy"
        />
        <OpenClaimsCard />
        <StatCard
          label="Outstanding invoices"
          icon="card"
          to="/billing"
          value={openInvoices.error ? '—' : (openInvoices.data?.page.totalItems ?? '…')}
          note={next ? `Next due ${date(next.dueDate)}` : openInvoices.data ? 'All paid up' : undefined}
        />
      </div>
      <div className="grid-2">
        <Panel<Invoice>
          title="Payment status"
          to="/billing"
          linkText="Billing"
          list={openInvoices}
          emptyText="No outstanding invoices. You're all paid up."
          row={(i) => (
            <>
              <span className="row-main">
                <strong>{money(i.amountMinor, i.currency)}</strong>
                <small>
                  {i.invoiceNumber} · due {date(i.dueDate)}
                </small>
              </span>
              <Link className="btn btn-primary btn-sm" to="/billing">
                Pay
              </Link>
            </>
          )}
        />
        <ListPanel<{ id: string; subject: string; createdAt: string; readAt: string | null }>
          title="Recent notifications"
          to="/notifications"
          linkText="All notifications"
          path="/api/v1/notifications?channel=in_app&pageSize=5&sort=-createdAt"
          emptyText="No notifications yet."
          row={(n) => (
            <span className="row-main">
              {n.readAt ? <span>{n.subject}</span> : <strong>{n.subject}</strong>}
              <small>{dateTime(n.createdAt)}</small>
            </span>
          )}
        />
        <ListPanel<Policy>
          title="Your policies"
          to="/policies"
          linkText="All policies"
          path="/api/v1/policies?pageSize=5&sort=-createdAt"
          emptyText="No policies yet. Get a quote to buy one."
          row={policyRow}
        />
        <ListPanel<Claim>
          title="Recent claims"
          to="/claims"
          linkText="All claims"
          path="/api/v1/claims?pageSize=5&sort=-createdAt"
          emptyText="No claims filed."
          row={claimRow}
        />
      </div>
    </>
  );
}

/* ---------- Agent ---------- */

function AgentDashboard({ name }: { name: string }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  function search(e: FormEvent) {
    e.preventDefault();
    navigate(`/clients${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
  }
  const drafts = useApi<Page<Policy>>('/api/v1/policies?status=draft&pageSize=1');
  return (
    <>
      <PageHeader
        title={`Welcome back, ${firstName(name)}`}
        description="Your assigned clients and the work that needs attention."
        actions={
          <Link className="btn btn-primary" to="/quotes/new">
            <Icon name="plus" size={16} /> New quote
          </Link>
        }
      />
      <form className="search-form" role="search" onSubmit={search}>
        <Field label="Find a client">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email" />
        </Field>
        <Button type="submit">
          <Icon name="search" size={16} /> Search
        </Button>
      </form>
      <div className="stats">
        <CountCard label="Assigned clients" icon="users" to="/clients" path="/api/v1/customers?pageSize=1" />
        <CountCard
          label="Pending applications"
          icon="shield"
          to="/policies"
          path="/api/v1/policies?status=under_review&pageSize=1"
          note={drafts.data ? `${drafts.data.page.totalItems} drafts not yet submitted` : 'Awaiting review'}
        />
        <OpenClaimsCard label="Claims needing attention" />
        <CountCard
          label="Open quotes"
          icon="quote"
          to="/quotes"
          path="/api/v1/quotes?status=quoted&pageSize=1"
        />
      </div>
      <div className="grid-2">
        <ListPanel<Claim>
          title="New claims"
          to="/claims"
          linkText="All claims"
          path="/api/v1/claims?status=submitted&pageSize=5&sort=createdAt"
          emptyText="No new claims from your clients."
          row={claimRow}
        />
        <ListPanel<Policy>
          title="Draft applications to submit"
          to="/policies"
          linkText="All policies"
          path="/api/v1/policies?status=draft&pageSize=5&sort=createdAt"
          emptyText="No drafts waiting to be submitted."
          row={policyRow}
        />
        <ListPanel<Customer>
          title="Recently added clients"
          to="/clients"
          linkText="All clients"
          path="/api/v1/customers?pageSize=5&sort=-createdAt"
          emptyText="No clients are assigned to you yet."
          rowKey={(c) => c.clientId}
          row={(c) => (
            <>
              <span className="row-main">
                <Link to={`/clients/${c.clientId}`}>{c.fullName || c.email}</Link>
                <small>{c.email}</small>
              </span>
              {!c.profileComplete && <span className="badge badge-warning">Profile incomplete</span>}
            </>
          )}
        />
      </div>
    </>
  );
}

/* ---------- Admin ---------- */

function AdminDashboard() {
  const failed = useApi<Page<Payment>>('/api/v1/payments?status=failed&pageSize=5&sort=-createdAt');
  return (
    <>
      <PageHeader
        title="Operations overview"
        description="Customers, policies, claims and payments across the business."
        actions={
          <Link className="btn btn-primary" to="/admin/review">
            <Icon name="review" size={16} /> Open review queue
          </Link>
        }
      />
      <div className="stats">
        <CountCard label="Customers" icon="users" to="/clients" path="/api/v1/customers?pageSize=1" />
        <CountCard
          label="Active policies"
          icon="shield"
          to="/policies"
          path="/api/v1/policies?status=active&pageSize=1"
        />
        <CountCard
          label="Pending approvals"
          icon="review"
          to="/admin/review"
          path="/api/v1/policies?status=under_review&pageSize=1"
          note="Policies awaiting a decision"
        />
        <OpenClaimsCard />
        <CountCard
          label="Open invoices"
          icon="card"
          to="/billing"
          path="/api/v1/invoices?status=open&pageSize=1"
          note={failed.data ? `${failed.data.page.totalItems} failed payments` : undefined}
        />
      </div>
      <div className="grid-2">
        <ListPanel<Policy>
          title="Review queue"
          to="/admin/review"
          linkText="Open queue"
          path="/api/v1/policies?status=under_review&pageSize=5&sort=createdAt"
          emptyText="Nothing waiting for review."
          row={(p) => (
            <>
              <span className="row-main">
                <Link to={`/policies/${p.id}`}>{p.policyNumber}</Link>
                <small>
                  {p.clientName ?? 'Client'} · {p.productName}
                </small>
              </span>
              {p.underwritingFlags?.length ? (
                <span className="badge badge-warning">{p.underwritingFlags.length} flags</span>
              ) : (
                <span>{money(p.premiumMinor, p.currency)}</span>
              )}
            </>
          )}
        />
        <ListPanel<ClaimAssessmentSummary>
          title="Claims awaiting a decision"
          to="/claims"
          linkText="All claims"
          path="/api/v1/claim-assessments?claimStatus=open&pageSize=5&sort=requestedAt"
          emptyText="No open claims with an AI assessment."
          rowKey={(a) => a.claimId}
          row={(a) => (
            <>
              <span className="row-main">
                <Link to={`/claims/${a.claimId}`}>{a.claimNumber}</Link>
                <small>
                  {money(a.claimedAmountMinor, a.currency)} · {label(a.claimStatus)}
                </small>
              </span>
              {a.status === 'queued' || a.status === 'running' ? (
                <span className="badge badge-info">AI reviewing</span>
              ) : (
                <span className="ai-pill" title="AI recommendation (advisory)">
                  <Icon name="sparkle" size={12} /> <StatusBadge status={a.recommendation} />
                </span>
              )}
            </>
          )}
        />
        <ListPanel<Claim>
          title="Claims awaiting an assessor"
          to="/claims"
          linkText="All claims"
          path="/api/v1/claims?status=submitted&pageSize=5&sort=createdAt"
          emptyText="No new claims."
          row={claimRow}
        />
        <ListPanel<ClaimIntake>
          title="Claims being filed right now"
          to="/claims"
          linkText="All claims"
          path="/api/v1/claim-intakes?status=open&pageSize=5&sort=-updatedAt"
          emptyText="Nobody is filing a claim at the moment."
          row={(i) => (
            <>
              <span className="row-main">
                <span>
                  {i.productName ?? 'Claim'} · {i.policyNumber ?? 'policy not chosen'}
                </span>
                <small>
                  Updated {dateTime(i.updatedAt)} · {i.steps.filter((s) => s.done).length}/{i.steps.length}{' '}
                  steps
                </small>
              </span>
              <span className="badge badge-neutral">{label(i.nextStep ?? 'review')}</span>
            </>
          )}
        />
        <Panel<Payment>
          title="Failed payments"
          to="/billing"
          linkText="Payments"
          list={failed}
          emptyText="No failed payments."
          row={(p) => (
            <>
              <span className="row-main">
                <strong>{money(p.amountMinor, p.currency)}</strong>
                <small>
                  {dateTime(p.createdAt)} · {label(p.failureCode)}
                </small>
              </span>
              <StatusBadge status={p.status} />
            </>
          )}
        />
      </div>
    </>
  );
}

/* ---------- Building blocks ---------- */

/** "Continue your claim" when the client left a guided claim unfinished. */
function DraftClaimBanner() {
  const { data } = useApi<Page<ClaimIntake>>('/api/v1/claim-intakes?status=open&pageSize=1&sort=-updatedAt');
  const draft = data?.data[0];
  if (!draft) return null;
  return (
    <div className="alert alert-info draft-banner" role="status">
      <Icon name="claim" />
      <div>
        You have an unfinished claim{draft.productName ? ` on ${draft.productName}` : ''}.{' '}
        <Link to={`/claims/new?intake=${draft.id}`}>Continue where you left off</Link>
      </div>
    </div>
  );
}

const policyRow = (p: Policy) => (
  <>
    <span className="row-main">
      <Link to={`/policies/${p.id}`}>{p.policyNumber}</Link>
      <small>
        {p.productName}
        {p.clientName ? ` · ${p.clientName}` : ''}
      </small>
    </span>
    <StatusBadge status={p.status} />
  </>
);

const claimRow = (c: Claim) => (
  <>
    <span className="row-main">
      <Link to={`/claims/${c.id}`}>{c.claimNumber}</Link>
      <small>
        {money(c.claimedAmountMinor, c.currency)} · incident {date(c.incidentDate)}
      </small>
    </span>
    <StatusBadge status={c.status} />
  </>
);

function QuickAction({ to, icon, text }: { to: string; icon: IconName; text: string }) {
  return (
    <Link className="quick-action" to={to}>
      <Icon name={icon} size={20} />
      {text}
    </Link>
  );
}

/** A StatCard showing the total number of items behind a list URL. */
function CountCard({
  path,
  ...card
}: {
  path: string;
  label: string;
  icon: IconName;
  to: string;
  note?: ReactNode;
}) {
  const { data, error } = useApi<Page<unknown>>(path);
  return (
    <StatCard
      {...card}
      value={error ? '—' : (data?.page.totalItems ?? '…')}
      note={error ? 'Could not load' : card.note}
    />
  );
}

/** Open claims = submitted + under review (two counts, one card). */
function OpenClaimsCard({ label = 'Open claims' }: { label?: string }) {
  const submitted = useApi<Page<unknown>>('/api/v1/claims?status=submitted&pageSize=1');
  const review = useApi<Page<unknown>>('/api/v1/claims?status=under_review&pageSize=1');
  const failed = submitted.error || review.error;
  const ready = submitted.data && review.data;
  return (
    <StatCard
      label={label}
      icon="claim"
      to="/claims"
      value={failed ? '—' : ready ? submitted.data!.page.totalItems + review.data!.page.totalItems : '…'}
      note={
        failed
          ? 'Could not load'
          : ready
            ? `${submitted.data!.page.totalItems} new · ${review.data!.page.totalItems} under review`
            : undefined
      }
    />
  );
}

interface ListState<T> {
  data?: Page<T>;
  error?: unknown;
  loading: boolean;
}

interface PanelProps<T> {
  title: string;
  to: string;
  linkText: string;
  list: ListState<T>;
  row: (item: T) => ReactNode;
  rowKey?: (item: T) => string;
  emptyText: string;
}

/** A card with a short list of rows and a "see all" link. */
function Panel<T>({
  title,
  to,
  linkText,
  list,
  row,
  rowKey = (item) => (item as { id: string }).id,
  emptyText,
}: PanelProps<T>) {
  return (
    <Card
      title={title}
      actions={
        <Link to={to}>
          {linkText} <span aria-hidden="true">→</span>
        </Link>
      }
    >
      <PageState loading={list.loading && !list.data} error={list.error}>
        {list.data?.data.length === 0 ? (
          <EmptyState compact text={emptyText} />
        ) : (
          <ul className="rows">
            {list.data?.data.map((item) => (
              <li key={rowKey(item)}>{row(item)}</li>
            ))}
          </ul>
        )}
      </PageState>
    </Card>
  );
}

/** A Panel that loads its own list. */
function ListPanel<T>({ path, ...props }: Omit<PanelProps<T>, 'list'> & { path: string }) {
  const list = useApi<Page<T>>(path);
  return <Panel<T> {...props} list={list} />;
}
