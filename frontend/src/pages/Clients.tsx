// Clients (agents see their assigned clients; admins see all): list and a detail page with profile, quotes, policies and claims.
import { Link, useParams, useSearchParams } from 'react-router';
import { useApi, useUser } from '../hooks';
import { date } from '../format';
import type { Customer } from '../types';
import { PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { Icon } from '../ui/Icon';
import { PageState } from '../ui/PageState';
import { ClaimList } from './Claims';
import { PolicyList } from './Policies';
import { ProfileForm } from './Profile';
import { QuoteList } from './Quotes';

export function Clients() {
  const user = useUser();
  // The dashboard search sends ?q=...; it becomes the starting value of the search filter.
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  return (
    <>
      <PageHeader
        title="Clients"
        description={user.role === 'agent' ? 'Clients assigned to you.' : 'Every client account.'}
      />
      <DataList<Customer>
        key={q}
        path="/api/v1/customers"
        rowKey={(c) => c.clientId}
        initial={q ? { q } : {}}
        filters={[
          { name: 'q', label: 'Search' },
          { name: 'profileComplete', label: 'Profile complete', options: ['true', 'false'] },
        ]}
        sorts={['fullName', '-fullName', 'email', '-createdAt']}
        emptyText={q ? `No clients match "${q}".` : 'No clients are assigned to you yet.'}
        columns={[
          {
            label: 'Name',
            render: (c) => <Link to={`/clients/${c.clientId}`}>{c.fullName || '(no name yet)'}</Link>,
          },
          { label: 'Email', render: (c) => c.email },
          {
            label: 'Profile',
            render: (c) =>
              c.profileComplete ? (
                <span className="badge badge-success">Complete</span>
              ) : (
                <span className="badge badge-warning">Incomplete</span>
              ),
          },
          { label: 'Since', render: (c) => date(c.createdAt) },
        ]}
      />
    </>
  );
}

export function ClientDetail() {
  const { id = '' } = useParams();
  const { data: c, error, loading, reload } = useApi<Customer>(`/api/v1/customers/${id}`);
  return (
    <PageState loading={loading && !c} error={error}>
      {c && (
        <>
          <PageHeader
            back={{ to: '/clients', label: 'Clients' }}
            title={c.fullName || c.email}
            description={`${c.email} · client since ${date(c.createdAt)}`}
            actions={
              <Link className="btn btn-primary" to={`/quotes/new?clientId=${c.clientId}`}>
                <Icon name="plus" size={16} /> New quote for this client
              </Link>
            }
          />
          <h2 className="section-title">Profile</h2>
          <ProfileForm customer={c} onSaved={reload} />
          <h2 className="section-title">Quotes</h2>
          <QuoteList fixed={{ clientId: c.clientId }} />
          <h2 className="section-title">Policies</h2>
          <p className="muted">Open a draft policy to submit it for review.</p>
          <PolicyList fixed={{ clientId: c.clientId }} />
          <h2 className="section-title">Claims</h2>
          <p className="muted">Open a claim to add a note for the client.</p>
          <ClaimList fixed={{ clientId: c.clientId }} />
        </>
      )}
    </PageState>
  );
}
