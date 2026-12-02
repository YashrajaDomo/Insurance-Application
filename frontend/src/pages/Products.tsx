// Products: list and detail for everyone; create, edit, coverages, pricing, publish and retire for admins.
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { useAction, useApi, useUser } from '../hooks';
import { label, money } from '../format';
import type { Product } from '../types';
import { Button } from '../ui/Button';
import { Card, PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { ConfirmDialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { Icon } from '../ui/Icon';
import { JsonEditor } from '../ui/JsonEditor';
import { ErrorNote, PageState } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';
import { Table } from '../ui/Table';

const LINES = ['auto', 'home', 'travel', 'life', 'health'];

export function Products() {
  const user = useUser();
  return (
    <>
      <PageHeader
        title="Products"
        description={
          user.role === 'admin'
            ? 'Create, price and publish the products on sale.'
            : 'Insurance products on sale. Open one to see its cover and get a quote.'
        }
        actions={
          user.role === 'admin' && (
            <Link className="btn btn-primary" to="/products/new">
              <Icon name="plus" size={16} /> New product
            </Link>
          )
        }
      />
      <DataList<Product>
        path="/api/v1/products"
        filters={[
          { name: 'line', label: 'Line', options: LINES },
          ...(user.role === 'admin'
            ? [{ name: 'status', label: 'Status', options: ['draft', 'active', 'retired'] }]
            : []),
        ]}
        sorts={['name', '-name', 'code', '-createdAt']}
        emptyText="No products available."
        columns={[
          { label: 'Name', render: (p) => <Link to={`/products/${p.id}`}>{p.name}</Link> },
          { label: 'Code', render: (p) => p.code },
          { label: 'Line', render: (p) => label(p.line) },
          { label: 'From', render: (p) => money(p.minPremiumMinor, p.currency) },
          { label: 'Status', render: (p) => <StatusBadge status={p.status} /> },
        ]}
      />
    </>
  );
}

export function ProductDetail() {
  const { id = '' } = useParams();
  const user = useUser();
  const { data: p, error, loading, reload } = useApi<Product>(`/api/v1/products/${id}`);
  return (
    <PageState loading={loading && !p} error={error}>
      {p && (
        <>
          <PageHeader
            back={{ to: '/products', label: 'Products' }}
            title={
              <>
                {p.name} <StatusBadge status={p.status} />
              </>
            }
            description={p.description}
            actions={
              user.role !== 'admin' &&
              p.status === 'active' && (
                <Link className="btn btn-primary" to={`/quotes/new?productId=${p.id}`}>
                  Get a quote
                </Link>
              )
            }
          />
          <Card>
            <dl className="facts">
              <dt>Code</dt>
              <dd>{p.code}</dd>
              <dt>Line</dt>
              <dd>{label(p.line)}</dd>
              <dt>Term</dt>
              <dd>{p.termMonths} months</dd>
              <dt>Base premium</dt>
              <dd>
                {money(p.basePremiumMinor, p.currency)} (pricing v{p.pricingVersion})
              </dd>
            </dl>
          </Card>
          <h2 className="section-title">Coverages</h2>
          <Table
            rows={p.coverages}
            rowKey={(c) => c.code}
            columns={[
              {
                label: 'Coverage',
                render: (c) => (
                  <>
                    {c.name}
                    {c.required && <small className="muted"> (included)</small>}
                  </>
                ),
              },
              { label: 'Limit', render: (c) => money(c.limitMinor, p.currency) },
              { label: 'Deductible', render: (c) => money(c.deductibleMinor, p.currency) },
              { label: 'Premium', render: (c) => money(c.premiumMinor, p.currency) },
            ]}
          />
          <h2 className="section-title">What we ask for a quote</h2>
          <Table
            rows={p.ratingInputs}
            rowKey={(r) => r.name}
            columns={[
              { label: 'Input', render: (r) => r.label },
              {
                label: 'Allowed values',
                render: (r) =>
                  r.type === 'enum' ? r.values?.join(', ') : `${r.min ?? '…'} – ${r.max ?? '…'}`,
              },
              { label: 'Required', render: (r) => (r.required ? 'yes' : 'no') },
            ]}
          />
          {user.role === 'admin' && <ProductAdmin product={p} onChange={reload} />}
        </>
      )}
    </PageState>
  );
}

/** Admin-only editing of one product. */
function ProductAdmin({ product: p, onChange }: { product: Product; onChange: () => void }) {
  const [name, setName] = useState(p.name);
  const [description, setDescription] = useState(p.description);
  const [confirmRetire, setConfirmRetire] = useState(false);
  const { busy, error, run, fields } = useAction();
  const base = `/api/v1/products/${p.id}`;
  const save = (path: string, method: string, success: string, body?: unknown) =>
    run(() => api(path, { method, body }), success).then((r) => {
      if (r) onChange();
      return r;
    });
  // JsonEditor shows its own errors, so it calls the API directly and lets errors propagate.
  const saveJson = async (path: string, body: unknown) => {
    const r = await api(path, { method: 'PUT', body });
    onChange();
    return r;
  };
  if (p.status === 'retired') return <p className="muted">Retired products cannot be changed.</p>;

  return (
    <Card title="Manage product" className="admin-box">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void save(base, 'PATCH', 'Product details saved.', { name, description });
        }}
      >
        <Field label="Name" required error={fields.name}>
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description" error={fields.description}>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <ErrorNote error={error} shownFields={['name', 'description']} />
        <div className="actions">
          <Button type="submit" kind="primary" busy={busy}>
            Save details
          </Button>
          {p.status === 'draft' && (
            <Button busy={busy} onClick={() => save(`${base}/publish`, 'POST', 'Product published.')}>
              Publish
            </Button>
          )}
          <Button kind="danger" disabled={busy} onClick={() => setConfirmRetire(true)}>
            Retire
          </Button>
        </div>
      </form>
      {confirmRetire && (
        <ConfirmDialog
          title="Retire this product?"
          confirmLabel="Retire product"
          tone="danger"
          busy={busy}
          onConfirm={async () => {
            await save(`${base}/retire`, 'POST', 'Product retired.');
            setConfirmRetire(false);
          }}
          onCancel={() => setConfirmRetire(false)}
        >
          <p>
            <strong>{p.name}</strong> will no longer be offered for new quotes. Existing policies are not
            affected. Retired products cannot be changed again.
          </p>
        </ConfirmDialog>
      )}
      <JsonEditor
        label="Coverages"
        value={p.coverages}
        hint="A list of { code, name, description, limitMinor, deductibleMinor, premiumMinor, required }."
        onSave={(coverages) => saveJson(`${base}/coverages`, { coverages })}
      />
      <JsonEditor
        label="Pricing"
        value={{
          basePremiumMinor: p.basePremiumMinor,
          minPremiumMinor: p.minPremiumMinor,
          termMonths: p.termMonths,
          ratingInputs: p.ratingInputs,
          pricingRules: p.pricingRules,
        }}
        hint='Rules are { type: "band", input, bands: [{min, max, factorBp}] } or { type: "lookup", input, values: {value: factorBp} }.'
        onSave={(pricing) => saveJson(`${base}/pricing`, pricing)}
      />
    </Card>
  );
}

export function ProductNew() {
  const navigate = useNavigate();
  const [form, setForm] = useState({ code: '', name: '', line: 'auto', description: '' });
  const { busy, error, run, fields } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const product = await run(
      () => api<Product>('/api/v1/products', { method: 'POST', body: form }),
      'Draft product created.',
    );
    if (product) navigate(`/products/${product.id}`);
  }
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [name]: e.target.value });
  return (
    <>
      <PageHeader
        back={{ to: '/products', label: 'Products' }}
        title="New product"
        description="Products start as drafts. Add coverages and pricing on the next page, then publish."
      />
      <form className="card narrow" onSubmit={submit}>
        <Field
          label="Code"
          required
          error={fields.code}
          hint="3–32 capital letters, digits or dashes, e.g. AUTO-STD"
        >
          <input value={form.code} onChange={set('code')} placeholder="AUTO-STD" />
        </Field>
        <Field label="Name" required error={fields.name}>
          <input value={form.name} onChange={set('name')} placeholder="Auto Standard" />
        </Field>
        <Field label="Line" required error={fields.line}>
          <select value={form.line} onChange={set('line')}>
            {LINES.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </Field>
        <Field label="Description" error={fields.description}>
          <textarea value={form.description} onChange={set('description')} />
        </Field>
        <ErrorNote error={error} shownFields={['code', 'name', 'line', 'description']} />
        <Button kind="primary" type="submit" busy={busy} disabled={!form.code.trim() || !form.name.trim()}>
          Create draft
        </Button>
      </form>
    </>
  );
}
