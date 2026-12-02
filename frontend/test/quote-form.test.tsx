// The quote form is generated from the product's rating inputs and checks values before calling the API.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuoteForm } from '../src/pages/Quotes';
import type { Product } from '../src/types';
import { json, mockFetch } from './helpers';

const product: Product = {
  id: 'p1',
  code: 'AUTO-STD',
  name: 'Auto Standard',
  description: '',
  line: 'auto',
  status: 'active',
  currency: 'USD',
  basePremiumMinor: 50000,
  minPremiumMinor: 30000,
  termMonths: 12,
  pricingRules: [],
  pricingVersion: 1,
  version: 1,
  ratingInputs: [
    { name: 'driverAge', label: 'Driver age', type: 'integer', required: true, min: 18, max: 99 },
    { name: 'region', label: 'Region', type: 'enum', required: true, values: ['north', 'south'] },
  ],
  coverages: [
    {
      code: 'LIAB',
      name: 'Liability',
      limitMinor: 1000000,
      deductibleMinor: 0,
      premiumMinor: 10000,
      required: true,
    },
    {
      code: 'GLASS',
      name: 'Glass',
      limitMinor: 50000,
      deductibleMinor: 5000,
      premiumMinor: 2000,
      required: false,
    },
  ],
};

afterEach(() => vi.unstubAllGlobals());

describe('QuoteForm', () => {
  it('[AC-QTE-01] shows required and range errors and does not call the API', async () => {
    const fetch = mockFetch(() => json({}, 201));
    render(<QuoteForm product={product} onCreated={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Get price' }));
    expect(screen.getByText('Driver age is required.')).toBeTruthy();
    expect(screen.getByText('Region is required.')).toBeTruthy();

    await userEvent.type(screen.getByLabelText(/^Driver age/), '16');
    await userEvent.click(screen.getByRole('button', { name: 'Get price' }));
    expect(screen.getByText('Driver age must be at least 18.')).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('[AC-QTE-01] sends typed inputs and the chosen coverages', async () => {
    const created = vi.fn();
    const fetch = mockFetch(() => json({ id: 'q1' }, 201));
    render(<QuoteForm product={product} clientId="c1" onCreated={created} />);
    await userEvent.type(screen.getByLabelText(/^Driver age/), '30');
    await userEvent.selectOptions(screen.getByLabelText(/^Region/), 'south');
    await userEvent.click(screen.getByLabelText(/Glass/));
    await userEvent.click(screen.getByRole('button', { name: 'Get price' }));

    await vi.waitFor(() => expect(created).toHaveBeenCalledWith({ id: 'q1' }));
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/v1/quotes');
    expect(JSON.parse(String(init?.body))).toEqual({
      clientId: 'c1',
      productId: 'p1',
      inputs: { driverAge: 30, region: 'south' },
      coverageCodes: ['LIAB', 'GLASS'],
    });
  });

  it('[AC-QTE-01] shows a server validation error next to its input', async () => {
    mockFetch(() =>
      json(
        {
          code: 'VALIDATION_FAILED',
          detail: 'Invalid rating inputs',
          correlationId: 'c9',
          errors: [{ path: 'inputs.driverAge', message: 'Too young for this product' }],
        },
        400,
      ),
    );
    render(<QuoteForm product={product} onCreated={() => {}} />);
    await userEvent.type(screen.getByLabelText(/^Driver age/), '19');
    await userEvent.selectOptions(screen.getByLabelText(/^Region/), 'north');
    await userEvent.click(screen.getByRole('button', { name: 'Get price' }));
    expect(await screen.findByText('Too young for this product')).toBeTruthy();
    expect(screen.getByText('Invalid rating inputs')).toBeTruthy();
  });
});
