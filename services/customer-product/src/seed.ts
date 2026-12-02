/**
 * Deterministic local/test seed: the three products from docs/domain-model.md#seed-data, all `active`.
 * Idempotent (insert-if-missing by id); publishes current snapshots so downstream projections recover.
 * Customers are not seeded here — profiles come from IdentityChanged events.
 * Standalone runner: src/seed-cli.ts (`npm run seed -w @insurance/customer-product`).
 */
import { randomUUID } from 'node:crypto';
import { enqueueEvent, makeEvent, type Db, type Logger } from '@insurance/service-kit';
import { SERVICE } from './config.js';
import type { CoverageOption, PricingRule, ProductLine, RatingInput } from './domain/types.js';
import { findProduct, insertProduct, toSnapshot } from './products-repo.js';

export interface SeedProduct {
  id: string;
  code: string;
  name: string;
  description: string;
  line: ProductLine;
  currency: 'USD';
  basePremiumMinor: number;
  minPremiumMinor: number;
  termMonths: number;
  ratingInputs: RatingInput[];
  pricingRules: PricingRule[];
  coverages: CoverageOption[];
}

/** Seed product definitions (amounts in USD cents). Reusable by other tests as reference data. */
export const SEED_PRODUCTS: readonly SeedProduct[] = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    code: 'AUTO-STD',
    name: 'Standard Auto',
    description:
      'Private car insurance with liability cover and optional collision and comprehensive protection.',
    line: 'auto',
    currency: 'USD',
    basePremiumMinor: 60000,
    minPremiumMinor: 40000,
    termMonths: 12,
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
        values: ['north', 'south', 'east', 'west'],
      },
    ],
    pricingRules: [
      {
        type: 'band',
        input: 'driverAge',
        bands: [
          { min: 18, max: 24, factorBp: 16000 },
          { min: 25, max: 64, factorBp: 10000 },
          { min: 65, max: 99, factorBp: 12000 },
        ],
      },
      { type: 'lookup', input: 'vehicleValueBand', values: { low: 9000, medium: 10000, high: 13000 } },
      { type: 'lookup', input: 'region', values: { north: 10000, south: 10500, east: 9500, west: 11000 } },
    ],
    coverages: [
      {
        code: 'LIABILITY',
        name: 'Third-party liability',
        description: 'Bodily injury and property damage to others.',
        limitMinor: 50_000_000,
        deductibleMinor: 0,
        premiumMinor: 25000,
        required: true,
      },
      {
        code: 'COLLISION',
        name: 'Collision',
        description: 'Damage to your vehicle from a collision.',
        limitMinor: 3_000_000,
        deductibleMinor: 50000,
        premiumMinor: 18000,
        required: false,
      },
      {
        code: 'COMPREHENSIVE',
        name: 'Comprehensive',
        description: 'Theft, fire, vandalism and weather damage.',
        limitMinor: 3_000_000,
        deductibleMinor: 25000,
        premiumMinor: 12000,
        required: false,
      },
      {
        code: 'ROADSIDE',
        name: 'Roadside assistance',
        description: 'Towing and on-the-spot repairs.',
        limitMinor: 50000,
        deductibleMinor: 0,
        premiumMinor: 3000,
        required: false,
      },
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    code: 'HOME-PLUS',
    name: 'Home Plus',
    description: 'Homeowners insurance for the building with optional contents, liability and flood cover.',
    line: 'home',
    currency: 'USD',
    basePremiumMinor: 80000,
    minPremiumMinor: 50000,
    termMonths: 12,
    ratingInputs: [
      {
        name: 'buildingAge',
        label: 'Building age (years)',
        type: 'integer',
        required: true,
        min: 0,
        max: 200,
      },
      {
        name: 'region',
        label: 'Region',
        type: 'enum',
        required: true,
        values: ['north', 'south', 'east', 'west'],
      },
    ],
    pricingRules: [
      {
        type: 'band',
        input: 'buildingAge',
        bands: [
          { min: 0, max: 10, factorBp: 9000 },
          { min: 11, max: 30, factorBp: 10000 },
          { min: 31, max: 60, factorBp: 11500 },
          { min: 61, max: 200, factorBp: 13500 },
        ],
      },
      { type: 'lookup', input: 'region', values: { north: 10000, south: 11500, east: 10500, west: 12000 } },
    ],
    coverages: [
      {
        code: 'DWELLING',
        name: 'Dwelling',
        description: 'Rebuild or repair of the main building.',
        limitMinor: 40_000_000,
        deductibleMinor: 100000,
        premiumMinor: 30000,
        required: true,
      },
      {
        code: 'CONTENTS',
        name: 'Contents',
        description: 'Personal belongings inside the home.',
        limitMinor: 10_000_000,
        deductibleMinor: 50000,
        premiumMinor: 12000,
        required: false,
      },
      {
        code: 'LIABILITY',
        name: 'Personal liability',
        description: 'Injury or damage to others on your property.',
        limitMinor: 30_000_000,
        deductibleMinor: 0,
        premiumMinor: 8000,
        required: false,
      },
      {
        code: 'FLOOD',
        name: 'Flood',
        description: 'Damage caused by flooding.',
        limitMinor: 25_000_000,
        deductibleMinor: 250000,
        premiumMinor: 20000,
        required: false,
      },
    ],
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    code: 'TRAVEL-BASIC',
    name: 'Travel Basic',
    description:
      'Single-trip travel insurance with emergency medical cover and optional cancellation and baggage cover.',
    line: 'travel',
    currency: 'USD',
    basePremiumMinor: 5000,
    minPremiumMinor: 2500,
    termMonths: 12,
    ratingInputs: [
      { name: 'travellerAge', label: 'Traveller age', type: 'integer', required: true, min: 0, max: 99 },
      { name: 'tripDays', label: 'Trip length (days)', type: 'integer', required: true, min: 1, max: 180 },
    ],
    pricingRules: [
      {
        type: 'band',
        input: 'travellerAge',
        bands: [
          { min: 0, max: 17, factorBp: 8000 },
          { min: 18, max: 59, factorBp: 10000 },
          { min: 60, max: 74, factorBp: 15000 },
          { min: 75, max: 99, factorBp: 22000 },
        ],
      },
      {
        type: 'band',
        input: 'tripDays',
        bands: [
          { min: 1, max: 7, factorBp: 7000 },
          { min: 8, max: 30, factorBp: 10000 },
          { min: 31, max: 90, factorBp: 16000 },
          { min: 91, max: 180, factorBp: 25000 },
        ],
      },
    ],
    coverages: [
      {
        code: 'MEDICAL',
        name: 'Emergency medical',
        description: 'Emergency treatment and repatriation abroad.',
        limitMinor: 10_000_000,
        deductibleMinor: 10000,
        premiumMinor: 3000,
        required: true,
      },
      {
        code: 'CANCELLATION',
        name: 'Trip cancellation',
        description: 'Non-refundable costs if the trip is cancelled.',
        limitMinor: 500_000,
        deductibleMinor: 0,
        premiumMinor: 1500,
        required: false,
      },
      {
        code: 'BAGGAGE',
        name: 'Baggage',
        description: 'Lost, stolen or damaged luggage.',
        limitMinor: 200_000,
        deductibleMinor: 5000,
        premiumMinor: 800,
        required: false,
      },
    ],
  },
];

export async function seed(rt: { db: Db; logger: Logger; config: { NODE_ENV: string } }): Promise<number> {
  if (rt.config.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  const ctx = {
    producer: SERVICE,
    actor: { userId: 'system' as const, role: 'system' as const },
    correlationId: `seed-${randomUUID()}`,
  };
  let inserted = 0;
  await rt.db.tx(async (tx) => {
    for (const def of SEED_PRODUCTS) {
      const insertedProduct = await insertProduct(
        tx,
        {
          ...def,
          ratingInputs: [...def.ratingInputs],
          pricingRules: [...def.pricingRules],
          coverages: [...def.coverages],
          status: 'active',
          publishedAt: new Date().toISOString(),
        },
        true,
      );
      const product = insertedProduct ?? (await findProduct(tx, def.id));
      if (!product) throw new Error(`Seed product ${def.id} could not be loaded after insert`);
      if (insertedProduct) inserted++;
      await enqueueEvent(
        tx,
        makeEvent(
          {
            eventType: 'ProductUpdated',
            aggregateType: 'product',
            aggregateId: product.id,
            aggregateVersion: product.version,
            payload: toSnapshot(product),
          },
          ctx,
        ),
      );
    }
  });
  rt.logger.info({ inserted }, 'seed complete');
  return inserted;
}
