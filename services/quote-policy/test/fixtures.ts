// Test fixtures: a local copy of the seed AUTO-STD product snapshot (ProductUpdated v1 payload)
// plus helpers to build events. Used by unit, contract and integration tests.
import { randomUUID } from 'node:crypto';
import type { EventEnvelope } from '@insurance/service-kit';
import type { ProductSnapshot } from '../src/domain/premium.js';

export const IDS = {
  admin: '00000000-0000-4000-8000-000000000001',
  alice: '00000000-0000-4000-8000-000000000011',
  bob: '00000000-0000-4000-8000-000000000012',
  carol: '00000000-0000-4000-8000-000000000101',
  dave: '00000000-0000-4000-8000-000000000102',
  erin: '00000000-0000-4000-8000-000000000103',
  sam: '00000000-0000-4000-8000-000000000104',
  autoStd: '10000000-0000-4000-8000-000000000001',
  homePlus: '10000000-0000-4000-8000-000000000002',
} as const;

export function autoStd(overrides: Partial<ProductSnapshot> = {}): ProductSnapshot {
  return {
    productId: IDS.autoStd,
    code: 'AUTO-STD',
    name: 'Standard Auto',
    description: 'Standard motor insurance',
    line: 'auto',
    status: 'active',
    currency: 'USD',
    basePremiumMinor: 50_000,
    minPremiumMinor: 30_000,
    termMonths: 12,
    pricingVersion: 1,
    ratingInputs: [
      { name: 'driverAge', label: 'Driver age', type: 'integer', required: true, min: 18, max: 99 },
      {
        name: 'vehicleValueBand',
        label: 'Vehicle value',
        type: 'enum',
        required: true,
        values: ['low', 'medium', 'high'],
      },
      {
        name: 'region',
        label: 'Region',
        type: 'enum',
        required: true,
        values: ['urban', 'suburban', 'rural'],
      },
    ],
    pricingRules: [
      {
        type: 'band',
        input: 'driverAge',
        bands: [
          { min: 18, max: 24, factorBp: 16_000 },
          { min: 25, max: 64, factorBp: 10_000 },
          { min: 65, max: 99, factorBp: 12_500 },
        ],
      },
      { type: 'lookup', input: 'vehicleValueBand', values: { low: 9_000, medium: 10_000, high: 13_500 } },
      { type: 'lookup', input: 'region', values: { urban: 11_500, suburban: 10_000, rural: 9_000 } },
    ],
    coverages: [
      {
        code: 'LIAB',
        name: 'Third-party liability',
        description: 'Liability',
        limitMinor: 50_000_000,
        deductibleMinor: 0,
        premiumMinor: 20_000,
        required: true,
      },
      {
        code: 'COLL',
        name: 'Collision',
        description: 'Collision',
        limitMinor: 3_000_000,
        deductibleMinor: 50_000,
        premiumMinor: 15_000,
        required: false,
      },
      {
        code: 'COMP',
        name: 'Comprehensive',
        description: 'Theft, fire',
        limitMinor: 3_000_000,
        deductibleMinor: 25_000,
        premiumMinor: 9_000,
        required: false,
      },
      {
        code: 'ROAD',
        name: 'Roadside assistance',
        description: 'Towing',
        limitMinor: 50_000,
        deductibleMinor: 0,
        premiumMinor: 2_500,
        required: false,
      },
    ],
    ...overrides,
  };
}

export function event(
  eventType: string,
  aggregateId: string,
  aggregateVersion: number,
  payload: object,
  producer = 'test',
): EventEnvelope {
  return {
    eventId: randomUUID(),
    eventType,
    schemaVersion: 1,
    aggregateType:
      eventType === 'IdentityChanged'
        ? 'user'
        : eventType === 'ProductUpdated'
          ? 'product'
          : eventType === 'CustomerUpdated'
            ? 'customer'
            : 'payment',
    aggregateId,
    aggregateVersion,
    occurredAt: new Date().toISOString(),
    producer,
    actor: { id: 'system', role: 'system' },
    correlationId: `test-${randomUUID()}`,
    payload: payload as Record<string, unknown>,
  };
}

export function identityEvent(
  userId: string,
  role: 'client' | 'agent' | 'admin',
  version: number,
  opts: { status?: 'active' | 'suspended' | 'deactivated'; assignedClientIds?: string[] } = {},
): EventEnvelope {
  return event('IdentityChanged', userId, version, {
    userId,
    role,
    status: opts.status ?? 'active',
    email: `${userId.slice(-3)}@insure.local`,
    displayName: `User ${userId.slice(-3)}`,
    change: 'updated',
    ...(opts.assignedClientIds ? { assignedClientIds: opts.assignedClientIds } : {}),
  });
}

export function productEvent(snapshot: ProductSnapshot, version = 1): EventEnvelope {
  return event('ProductUpdated', snapshot.productId, version, snapshot);
}

export function paymentEvent(p: {
  policyId?: string;
  clientId: string;
  amountMinor: number;
  kind?: 'premium' | 'claim_payout';
}): EventEnvelope {
  const paymentId = randomUUID();
  return event('PaymentSucceeded', paymentId, 1, {
    paymentId,
    kind: p.kind ?? 'premium',
    clientId: p.clientId,
    amountMinor: p.amountMinor,
    currency: 'USD',
    invoiceId: randomUUID(),
    ...(p.policyId ? { policyId: p.policyId } : {}),
    providerRef: 'mock_ref_1',
  });
}
