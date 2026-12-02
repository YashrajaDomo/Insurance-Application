// Paying an invoice sends an Idempotency-Key and reuses it when the same payment is retried.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PayForm } from '../src/pages/Billing';
import type { Invoice } from '../src/types';
import { header, json, mockFetch } from './helpers';

const invoice: Invoice = {
  id: 'inv-1',
  invoiceNumber: 'INV-2026-000001',
  policyId: 'pol-1',
  policyNumber: 'POL-2026-000001',
  amountMinor: 12000,
  currency: 'USD',
  dueDate: '2026-12-31',
  status: 'open',
};
const KEY = /^[A-Za-z0-9_-]{16,128}$/;

afterEach(() => vi.unstubAllGlobals());

describe('PayForm', () => {
  it('[AC-PAY-02] sends an Idempotency-Key and reuses it when retrying after an error', async () => {
    let calls = 0;
    const fetch = mockFetch(() =>
      ++calls === 1
        ? json(
            { code: 'DEPENDENCY_UNAVAILABLE', detail: 'Payment provider unavailable', correlationId: 'c1' },
            503,
          )
        : json({ id: 'pay-1', status: 'succeeded', amountMinor: 12000, currency: 'USD' }, 201),
    );
    render(<PayForm invoice={invoice} onClose={() => {}} />);

    await userEvent.click(screen.getByRole('button', { name: 'Pay now' }));
    expect(await screen.findByText('Payment provider unavailable')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Payment received/)).toBeTruthy();

    const first = header(fetch.mock.calls[0]![1], 'idempotency-key');
    const second = header(fetch.mock.calls[1]![1], 'idempotency-key');
    expect(first).toMatch(KEY);
    expect(second).toBe(first);
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
      invoiceId: 'inv-1',
      paymentMethodToken: 'tok_visa_success',
    });
  });

  it('[AC-PAY-02] uses a new key when a different payment method is chosen', async () => {
    const fetch = mockFetch(() => json({ code: 'INTERNAL', detail: 'Oops', correlationId: 'c2' }, 500));
    render(<PayForm invoice={invoice} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Pay now' }));
    await screen.findByText('Oops');
    await userEvent.selectOptions(screen.getByLabelText(/Payment method/), 'tok_card_declined');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

    const first = header(fetch.mock.calls[0]![1], 'idempotency-key');
    const second = header(fetch.mock.calls[1]![1], 'idempotency-key');
    expect(second).toMatch(KEY);
    expect(second).not.toBe(first);
  });

  it('[AC-PAY-04] only offers payment tokens, never a card number field', () => {
    mockFetch(() => json({}));
    render(<PayForm invoice={invoice} onClose={() => {}} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    const options = Array.from(screen.getByLabelText(/Payment method/).querySelectorAll('option')).map(
      (o) => o.value,
    );
    expect(options.every((v) => v.startsWith('tok_'))).toBe(true);
  });
});
