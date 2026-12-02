// Quotes: list (pick 2–4 to compare), new quote form built from the product's rating inputs, detail, compare, convert.
import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { date, money } from '../format';
import type { Customer, Page, Policy, Product, Quote } from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { ErrorNote, PageState } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';
import { Table } from '../ui/Table';

export function Quotes() {
  const user = useUser();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string[]>([]);
  const toggle = (id: string) =>
    setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  return (
    <>
      <PageHeader
        title={user.role === 'client' ? 'My quotes' : 'Quotes'}
        description="Tick 2 to 4 quotes to compare them side by side."
        actions={
          <>
            <Button
              disabled={picked.length < 2 || picked.length > 4}
              onClick={() => navigate(`/quotes/compare?ids=${picked.join(',')}`)}
            >
              Compare selected ({picked.length})
            </Button>
            <Link className="btn btn-primary" to="/quotes/new">
              <Icon name="plus" size={16} /> New quote
            </Link>
          </>
        }
      />
      <QuoteList
        columns={[
          {
            label: 'Compare',
            render: (q) => (
              <input
                type="checkbox"
                aria-label={`Compare ${q.productName}`}
                checked={picked.includes(q.id)}
                onChange={() => toggle(q.id)}
              />
            ),
          },
        ]}
      />
    </>
  );
}

/** The quotes table, also used on the client detail page. */
export function QuoteList({
  fixed,
  columns = [],
}: {
  fixed?: Record<string, string>;
  columns?: { label: string; render: (q: Quote) => ReactNode }[];
}) {
  const user = useUser();
  return (
    <DataList<Quote>
      path="/api/v1/quotes"
      fixed={fixed}
      filters={[{ name: 'status', label: 'Status', options: ['quoted', 'converted', 'expired'] }]}
      sorts={['-createdAt', 'createdAt', 'totalPremiumMinor', '-totalPremiumMinor', 'validUntil']}
      emptyText="No quotes yet."
      emptyAction={<Link to="/quotes/new">Get your first quote</Link>}
      columns={[
        ...columns,
        { label: 'Product', render: (q) => <Link to={`/quotes/${q.id}`}>{q.productName}</Link> },
        ...(user.role !== 'client'
          ? [{ label: 'Client', render: (q: Quote) => q.clientName ?? q.clientId }]
          : []),
        { label: 'Premium', render: (q) => money(q.totalPremiumMinor, q.currency) },
        { label: 'Valid until', render: (q) => date(q.validUntil) },
        { label: 'Status', render: (q) => <StatusBadge status={q.status} /> },
      ]}
    />
  );
}

export function QuoteNew() {
  const user = useUser();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const productId = params.get('productId') ?? '';
  const clientId = params.get('clientId') ?? '';
  const products = useApi<Page<Product>>('/api/v1/products?status=active&pageSize=100&sort=name');
  const clients = useApi<Page<Customer>>(
    user.role === 'client' ? null : '/api/v1/customers?pageSize=100&sort=fullName',
  );
  const product = useApi<Product>(productId ? `/api/v1/products/${productId}` : null);
  const pick = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next);
  };

  return (
    <>
      <PageHeader
        back={{ to: '/quotes', label: 'Quotes' }}
        title="New quote"
        description="Choose a product and answer a few questions to see your price."
      />
      <div className="card narrow">
        {user.role !== 'client' && (
          <PageState
            loading={clients.loading}
            error={clients.error}
            empty={clients.data?.data.length === 0}
            emptyText="You have no clients to quote for."
          >
            <Field label="Client" required>
              <select value={clientId} onChange={(e) => pick('clientId', e.target.value)}>
                <option value="">Choose a client…</option>
                {clients.data?.data.map((c) => (
                  <option key={c.clientId} value={c.clientId}>
                    {c.fullName || c.email}
                  </option>
                ))}
              </select>
            </Field>
          </PageState>
        )}
        <PageState
          loading={products.loading}
          error={products.error}
          empty={products.data?.data.length === 0}
          emptyText="No products are on sale."
        >
          <Field label="Product" required>
            <select value={productId} onChange={(e) => pick('productId', e.target.value)}>
              <option value="">Choose a product…</option>
              {products.data?.data.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        </PageState>
      </div>
      {productId && (
        <PageState loading={product.loading} error={product.error}>
          {product.data && (user.role === 'client' || clientId) && (
            <QuoteForm
              key={product.data.id}
              product={product.data}
              clientId={clientId || undefined}
              onCreated={(q) => navigate(`/quotes/${q.id}`)}
            />
          )}
        </PageState>
      )}
    </>
  );
}

/** Rating input values are checked here first, so obvious mistakes never reach the API. */
export function validateInputs(product: Product, values: Record<string, string>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const input of product.ratingInputs) {
    const raw = (values[input.name] ?? '').trim();
    if (!raw) {
      if (input.required) errors[input.name] = `${input.label} is required.`;
      continue;
    }
    if (input.type === 'integer') {
      const n = Number(raw);
      if (!Number.isInteger(n)) errors[input.name] = `${input.label} must be a whole number.`;
      else if (input.min !== undefined && n < input.min)
        errors[input.name] = `${input.label} must be at least ${input.min}.`;
      else if (input.max !== undefined && n > input.max)
        errors[input.name] = `${input.label} must be at most ${input.max}.`;
    } else if (input.values && !input.values.includes(raw)) {
      errors[input.name] = `Choose one of: ${input.values.join(', ')}.`;
    }
  }
  return errors;
}

export function QuoteForm({
  product,
  clientId,
  onCreated,
}: {
  product: Product;
  clientId?: string;
  onCreated: (q: Quote) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [coverageCodes, setCoverageCodes] = useState(() =>
    product.coverages.filter((c) => c.required).map((c) => c.code),
  );
  const [local, setLocal] = useState<Record<string, string>>({});
  const { busy, error, run, fields } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problems = validateInputs(product, values);
    if (product.coverages.length > 0 && coverageCodes.length === 0)
      problems.coverageCodes = 'Choose at least one coverage.';
    setLocal(problems);
    if (Object.keys(problems).length) return;
    const inputs: Record<string, string | number> = {};
    for (const input of product.ratingInputs) {
      const raw = (values[input.name] ?? '').trim();
      if (raw) inputs[input.name] = input.type === 'integer' ? Number(raw) : raw;
    }
    const body = { ...(clientId ? { clientId } : {}), productId: product.id, inputs, coverageCodes };
    const quote = await run(() => api<Quote>('/api/v1/quotes', { method: 'POST', body }), 'Quote ready.');
    if (quote) onCreated(quote);
  }

  const errorFor = (name: string) => local[name] ?? fields[`inputs.${name}`] ?? fields[name];
  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>{product.name}</h2>
      <div className="grid">
        {product.ratingInputs.map((input) => (
          <Field key={input.name} label={input.label} required={input.required} error={errorFor(input.name)}>
            {input.type === 'enum' ? (
              <select
                value={values[input.name] ?? ''}
                onChange={(e) => setValues({ ...values, [input.name]: e.target.value })}
              >
                <option value="">Choose…</option>
                {input.values?.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            ) : (
              <input
                type="number"
                min={input.min}
                max={input.max}
                value={values[input.name] ?? ''}
                onChange={(e) => setValues({ ...values, [input.name]: e.target.value })}
              />
            )}
          </Field>
        ))}
      </div>
      <fieldset>
        <legend>Coverages</legend>
        {product.coverages.map((c) => (
          <label key={c.code} className="check">
            <input
              type="checkbox"
              checked={coverageCodes.includes(c.code)}
              disabled={c.required}
              onChange={(e) =>
                setCoverageCodes(
                  e.target.checked ? [...coverageCodes, c.code] : coverageCodes.filter((x) => x !== c.code),
                )
              }
            />
            <span>
              {c.name} — limit {money(c.limitMinor, product.currency)}, +
              {money(c.premiumMinor, product.currency)}
              {c.required && <small className="muted"> (included)</small>}
            </span>
          </label>
        ))}
        {errorFor('coverageCodes') && (
          <small className="field-error" role="alert">
            {errorFor('coverageCodes')}
          </small>
        )}
      </fieldset>
      <ErrorNote
        error={error}
        shownFields={[...product.ratingInputs.map((i) => `inputs.${i.name}`), 'coverageCodes']}
      />
      <Button kind="primary" type="submit" busy={busy}>
        Get price
      </Button>
    </form>
  );
}

export function QuoteDetail() {
  const { id = '' } = useParams();
  const { data: q, error, loading } = useApi<Quote>(`/api/v1/quotes/${id}`);
  return (
    <PageState loading={loading} error={error}>
      {q && (
        <>
          <PageHeader
            back={{ to: '/quotes', label: 'Quotes' }}
            title={
              <>
                Quote for {q.productName} <StatusBadge status={q.status} />
              </>
            }
            description={`${q.clientName ? `${q.clientName} · ` : ''}Valid until ${date(q.validUntil)}`}
            actions={<ConvertButton quote={q} />}
          />
          <div className="grid-2">
            <Card title="Total premium">
              <p className="big">{money(q.totalPremiumMinor, q.currency)}</p>
            </Card>
            <Card title="Your answers">
              <dl className="facts">
                {Object.entries(q.inputs).map(([k, v]) => (
                  <Fragment key={k}>
                    <dt>{k}</dt>
                    <dd>{String(v)}</dd>
                  </Fragment>
                ))}
              </dl>
            </Card>
          </div>
          <h2 className="section-title">Coverages</h2>
          <Table
            rows={q.coverages}
            rowKey={(c) => c.code}
            columns={[
              { label: 'Coverage', render: (c) => c.name },
              { label: 'Limit', render: (c) => money(c.limitMinor, q.currency) },
              { label: 'Deductible', render: (c) => money(c.deductibleMinor, q.currency) },
            ]}
          />
          <h2 className="section-title">How the price was worked out</h2>
          <Table
            rows={q.breakdown.map((b, i) => ({ ...b, id: String(i) }))}
            rowKey={(b) => b.id}
            columns={[
              { label: 'Step', render: (b) => b.label },
              { label: 'Amount', render: (b) => money(b.amountMinor, q.currency) },
            ]}
          />
        </>
      )}
    </PageState>
  );
}

/** Turns a quoted quote into a draft policy (or links to the policy if already converted). */
function ConvertButton({ quote }: { quote: Quote }) {
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  if (quote.policyId) {
    return (
      <Link className="btn btn-secondary" to={`/policies/${quote.policyId}`}>
        View policy
      </Link>
    );
  }
  if (quote.status !== 'quoted') return null;
  async function convert() {
    const policy = await run(
      () => api<Policy>(`/api/v1/quotes/${quote.id}/convert`, { method: 'POST' }),
      'Draft policy created. Submit it for review when ready.',
    );
    if (policy) navigate(`/policies/${policy.id}`);
  }
  return (
    <div>
      <Button kind="primary" busy={busy} onClick={convert}>
        Buy this – create policy
      </Button>
      <ErrorNote error={error} />
    </div>
  );
}

export function QuoteCompare() {
  const [params] = useSearchParams();
  const ids = params.get('ids') ?? '';
  const { data, error, loading } = useApi<{ data: Quote[] }>(
    `/api/v1/quotes/compare?ids=${encodeURIComponent(ids)}`,
  );
  const quotes = data?.data ?? [];
  const codes = [...new Set(quotes.flatMap((q) => q.coverages.map((c) => c.code)))];
  return (
    <>
      <PageHeader back={{ to: '/quotes', label: 'Quotes' }} title="Compare quotes" />
      <PageState
        loading={loading}
        error={error}
        empty={quotes.length === 0}
        emptyText="Pick 2 to 4 quotes on the quotes page."
        emptyAction={<Link to="/quotes">Back to quotes</Link>}
      >
        <div className="table-wrap">
          <table className="compare">
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Detail</span>
                </th>
                {quotes.map((q) => (
                  <th key={q.id} scope="col">
                    <Link to={`/quotes/${q.id}`}>{q.productName}</Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Premium</th>
                {quotes.map((q) => (
                  <td key={q.id}>{money(q.totalPremiumMinor, q.currency)}</td>
                ))}
              </tr>
              <tr>
                <th scope="row">Status</th>
                {quotes.map((q) => (
                  <td key={q.id}>
                    <StatusBadge status={q.status} />
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">Valid until</th>
                {quotes.map((q) => (
                  <td key={q.id}>{date(q.validUntil)}</td>
                ))}
              </tr>
              {codes.map((code) => (
                <tr key={code}>
                  <th scope="row">{code}</th>
                  {quotes.map((q) => {
                    const c = q.coverages.find((x) => x.code === code);
                    return <td key={q.id}>{c ? `limit ${money(c.limitMinor, q.currency)}` : '—'}</td>;
                  })}
                </tr>
              ))}
              <tr>
                <th scope="row">
                  <span className="sr-only">Action</span>
                </th>
                {quotes.map((q) => (
                  <td key={q.id}>
                    <ConvertButton quote={q} />
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </PageState>
    </>
  );
}
