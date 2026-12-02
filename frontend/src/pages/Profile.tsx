// Client profile: view and edit (also reused by agents/admins on the client detail page).
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useAction, useApi } from '../hooks';
import type { Customer } from '../types';
import { Button } from '../ui/Button';
import { PageHeader } from '../ui/Card';
import { Field } from '../ui/Field';
import { ErrorNote, PageState } from '../ui/PageState';

export function Profile() {
  const { data, error, loading, reload } = useApi<Customer>('/api/v1/customers/me');
  return (
    <>
      <PageHeader
        title="My profile"
        description="Your contact details. We use them on your policies and claims."
      />
      <PageState loading={loading} error={error}>
        {data && <ProfileForm customer={data} onSaved={reload} />}
      </PageState>
    </>
  );
}

const FIELDS = [
  'fullName',
  'phone',
  'dateOfBirth',
  'nationalId',
  'address.line1',
  'address.line2',
  'address.city',
  'address.region',
  'address.postalCode',
  'address.country',
];

export function ProfileForm({ customer, onSaved }: { customer: Customer; onSaved: () => void }) {
  const a = customer.address;
  const [form, setForm] = useState({
    fullName: customer.fullName,
    phone: customer.phone ?? '',
    dateOfBirth: customer.dateOfBirth ?? '',
    nationalId: '',
    line1: a?.line1 ?? '',
    line2: a?.line2 ?? '',
    city: a?.city ?? '',
    region: a?.region ?? '',
    postalCode: a?.postalCode ?? '',
    country: a?.country ?? '',
  });
  const { busy, error, run, fields } = useAction();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const body: Record<string, unknown> = {
      fullName: form.fullName,
      phone: form.phone || null,
      dateOfBirth: form.dateOfBirth || null,
    };
    if (form.nationalId) body.nationalId = form.nationalId;
    if (form.line1) {
      body.address = {
        line1: form.line1,
        ...(form.line2 ? { line2: form.line2 } : {}),
        city: form.city,
        region: form.region,
        postalCode: form.postalCode,
        country: form.country.toUpperCase(),
      };
    }
    const result = await run(
      () => api(`/api/v1/customers/${customer.clientId}`, { method: 'PATCH', body }),
      'Profile saved.',
    );
    if (result) onSaved();
  }

  const input = (name: keyof typeof form, type = 'text', placeholder?: string) => (
    <input
      type={type}
      value={form[name]}
      placeholder={placeholder}
      onChange={(e) => setForm({ ...form, [name]: e.target.value })}
    />
  );
  return (
    <form className="card" onSubmit={submit}>
      <div className="card-head">
        <span className="muted">{customer.email}</span>
        <span className={`badge ${customer.profileComplete ? 'badge-success' : 'badge-warning'}`}>
          Profile {customer.profileComplete ? 'complete' : 'incomplete'}
        </span>
      </div>
      <div className="grid">
        <Field label="Full name" required error={fields.fullName}>
          {input('fullName')}
        </Field>
        <Field label="Phone" error={fields.phone}>
          {input('phone', 'tel', '+1 555 0100')}
        </Field>
        <Field label="Date of birth" error={fields.dateOfBirth}>
          {input('dateOfBirth', 'date')}
        </Field>
        <Field
          label="National ID"
          error={fields.nationalId}
          hint={
            customer.nationalIdMasked
              ? `On file: ${customer.nationalIdMasked}. Leave blank to keep.`
              : 'Not on file.'
          }
        >
          {input('nationalId')}
        </Field>
        <Field label="Address line 1" error={fields['address.line1']}>
          {input('line1')}
        </Field>
        <Field label="Address line 2" error={fields['address.line2']}>
          {input('line2')}
        </Field>
        <Field label="City" error={fields['address.city']}>
          {input('city')}
        </Field>
        <Field label="Region" error={fields['address.region']}>
          {input('region')}
        </Field>
        <Field label="Postal code" error={fields['address.postalCode']}>
          {input('postalCode')}
        </Field>
        <Field label="Country" hint="2-letter code, e.g. US" error={fields['address.country']}>
          {input('country', 'text', 'US')}
        </Field>
      </div>
      <ErrorNote error={error} shownFields={FIELDS} />
      <Button kind="primary" type="submit" busy={busy}>
        Save profile
      </Button>
    </form>
  );
}
