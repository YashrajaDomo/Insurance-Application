// Billing: invoices (clients pay with a test token), payment history, and refunds for admins.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, newIdempotencyKey } from '../api';
import { useAction, useUser } from '../hooks';
import { date, dateTime, label, money, toMinor } from '../format';
import type { Invoice, Payment } from '../types';
import { Button } from '../ui/Button';
import { PageHeader } from '../ui/Card';
import { DataList } from '../ui/DataList';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { ErrorNote, Notice } from '../ui/PageState';
import { StatusBadge } from '../ui/StatusBadge';
import { useToast } from '../ui/Toast';

/** Test tokens understood by the mock payment provider. We never collect card numbers. */
export const TEST_TOKENS = [
  ['tok_visa_success', 'Test card – succeeds'],
  ['tok_card_declined', 'Test card – declined'],
  ['tok_insufficient_funds', 'Test card – insufficient funds'],
] as const;

export function Billing() {
  const user = useUser();
  const [paying, setPaying] = useState<Invoice | null>(null);
  const [refunding, setRefunding] = useState<Payment | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const refresh = () => setReloadKey((k) => k + 1);

  return (
    <>
      <PageHeader
        title={user.role === 'admin' ? 'Payments' : 'Billing'}
        description={
          user.role === 'client'
            ? 'Pay open invoices and see your payment history.'
            : 'Invoices, payments and refunds.'
        }
      />
      {paying && (
        <Dialog
          title={`Pay invoice ${paying.invoiceNumber}`}
          onClose={() => {
            setPaying(null);
            refresh();
          }}
        >
          <PayForm
            invoice={paying}
            onClose={() => {
              setPaying(null);
              refresh();
            }}
          />
        </Dialog>
      )}
      <h2 className="section-title">Invoices</h2>
      <DataList<Invoice>
        path="/api/v1/invoices"
        reloadKey={reloadKey}
        filters={[{ name: 'status', label: 'Status', options: ['open', 'paid', 'void'] }]}
        sorts={['-createdAt', 'dueDate', '-amountMinor']}
        emptyText="No invoices."
        columns={[
          { label: 'Invoice', render: (i) => i.invoiceNumber },
          {
            label: 'Policy',
            render: (i) => <Link to={`/policies/${i.policyId}`}>{i.policyNumber ?? 'policy'}</Link>,
          },
          { label: 'Amount', render: (i) => money(i.amountMinor, i.currency) },
          { label: 'Due', render: (i) => date(i.dueDate) },
          { label: 'Status', render: (i) => <StatusBadge status={i.status} /> },
          {
            label: 'Action',
            render: (i) =>
              user.role === 'client' && i.status === 'open' ? (
                <Button kind="primary" size="sm" onClick={() => setPaying(i)}>
                  Pay
                </Button>
              ) : null,
          },
        ]}
      />
      {refunding && (
        <Dialog title="Refund payment" onClose={() => setRefunding(null)}>
          <RefundForm
            payment={refunding}
            onClose={() => {
              setRefunding(null);
              refresh();
            }}
          />
        </Dialog>
      )}
      <h2 className="section-title">Payment history</h2>
      <DataList<Payment>
        path="/api/v1/payments"
        reloadKey={reloadKey}
        filters={[
          {
            name: 'status',
            label: 'Status',
            options: ['pending', 'succeeded', 'failed', 'refunded', 'partially_refunded'],
          },
          { name: 'kind', label: 'Kind', options: ['premium', 'claim_payout'] },
          { name: 'from', label: 'From', type: 'date' },
          { name: 'to', label: 'To', type: 'date' },
        ]}
        sorts={['-createdAt', 'createdAt', '-amountMinor']}
        emptyText="No payments yet."
        columns={[
          { label: 'Date', render: (p) => dateTime(p.createdAt) },
          { label: 'Kind', render: (p) => label(p.kind) },
          { label: 'Amount', render: (p) => money(p.amountMinor, p.currency) },
          {
            label: 'Refunded',
            render: (p) => (p.refundedAmountMinor ? money(p.refundedAmountMinor, p.currency) : ''),
          },
          {
            label: 'Status',
            render: (p) => (
              <>
                <StatusBadge status={p.status} /> {p.failureCode && <small>{label(p.failureCode)}</small>}
              </>
            ),
          },
          {
            label: 'Action',
            render: (p) =>
              user.role === 'admin' &&
              p.kind === 'premium' &&
              ['succeeded', 'partially_refunded'].includes(p.status) ? (
                <Button size="sm" onClick={() => setRefunding(p)}>
                  Refund
                </Button>
              ) : null,
          },
        ]}
      />
    </>
  );
}

/**
 * Pays one invoice. One Idempotency-Key per payment attempt: a retry after an error reuses it, so the
 * client is never charged twice (AC-PAY-02). Choosing a different card, or a declined result, starts a new attempt.
 */
export function PayForm({ invoice, onClose }: { invoice: Invoice; onClose: () => void }) {
  const [token, setToken] = useState<string>(TEST_TOKENS[0][0]);
  const [key, setKey] = useState(newIdempotencyKey);
  const [result, setResult] = useState<Payment | null>(null);
  const { busy, error, run } = useAction();
  const toast = useToast();

  async function pay(e: FormEvent) {
    e.preventDefault();
    const payment = await run(() =>
      api<Payment>('/api/v1/payments', {
        method: 'POST',
        body: { invoiceId: invoice.id, paymentMethodToken: token },
        idempotencyKey: key,
      }),
    );
    if (payment) {
      setResult(payment);
      if (payment.status === 'failed') setKey(newIdempotencyKey());
      if (payment.status === 'succeeded')
        toast(`Payment of ${money(invoice.amountMinor, invoice.currency)} received.`);
    }
  }

  return (
    <form onSubmit={pay}>
      <dl className="facts dialog-body">
        <dt>Amount</dt>
        <dd>
          <strong>{money(invoice.amountMinor, invoice.currency)}</strong>
        </dd>
        <dt>Invoice</dt>
        <dd>{invoice.invoiceNumber}</dd>
        {invoice.policyNumber && (
          <>
            <dt>Policy</dt>
            <dd>{invoice.policyNumber}</dd>
          </>
        )}
        <dt>Due</dt>
        <dd>{date(invoice.dueDate)}</dd>
      </dl>
      {result?.status === 'succeeded' ? (
        <>
          <Notice>Payment received. Your policy will be activated shortly.</Notice>
          <div className="dialog-actions">
            <Button kind="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </>
      ) : (
        <>
          <Field
            label="Payment method"
            required
            hint="This demo uses test tokens. Card numbers are never collected."
          >
            <select
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setKey(newIdempotencyKey());
              }}
            >
              {TEST_TOKENS.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </Field>
          {result?.status === 'failed' && (
            <div className="alert alert-danger" role="alert">
              Payment failed: {label(result.failureCode)}. Try another payment method.
            </div>
          )}
          {result?.status === 'pending' && <Notice tone="info">Payment is processing…</Notice>}
          <ErrorNote error={error} />
          <div className="dialog-actions">
            <Button onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button kind="primary" type="submit" busy={busy}>
              {error ? 'Try again' : 'Pay now'}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

function RefundForm({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const left = payment.amountMinor - payment.refundedAmountMinor;
  const [amount, setAmount] = useState((left / 100).toFixed(2));
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(newIdempotencyKey);
  const { busy, error, run, fields } = useAction();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const body = { paymentId: payment.id, amountMinor: toMinor(amount), reason };
    const refund = await run(
      () => api('/api/v1/refunds', { method: 'POST', body, idempotencyKey: key }),
      'Refund issued.',
    );
    if (refund) onClose();
  }
  return (
    <form onSubmit={submit} noValidate>
      <p className="dialog-body">
        Up to {money(left, payment.currency)} can be refunded. Refunds go back to the original payment method
        and cannot be undone.
      </p>
      <Field
        label="Amount"
        required
        error={
          fields.amountMinor ?? (Number.isNaN(toMinor(amount)) ? 'Enter an amount like 25.00' : undefined)
        }
      >
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setKey(newIdempotencyKey());
          }}
        />
      </Field>
      <Field label="Reason" required error={fields.reason}>
        <input
          placeholder="e.g. Duplicate charge"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setKey(newIdempotencyKey());
          }}
        />
      </Field>
      <ErrorNote error={error} shownFields={['amountMinor', 'reason']} />
      <div className="dialog-actions">
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          kind="danger"
          type="submit"
          busy={busy}
          disabled={!reason.trim() || Number.isNaN(toMinor(amount))}
        >
          Issue refund
        </Button>
      </div>
    </form>
  );
}
