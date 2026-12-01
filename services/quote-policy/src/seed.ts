// Deterministic local/test seed: the default underwriting rules. Idempotent (inserts only missing rows).
// Products, users and customers arrive via events from their owning services, so they are not seeded here.
import { pathToFileURL } from 'node:url';
import type { Db } from '@insurance/service-kit';

export const SEED_RULES = [
  {
    id: '30000000-0000-4000-8000-000000000001',
    code: 'max_total_premium',
    description: 'Flag policies whose total annual premium exceeds 3,000.00',
    type: 'max_total_premium',
    params: { maxMinor: 300000 },
  },
  {
    id: '30000000-0000-4000-8000-000000000002',
    code: 'max_coverage_limit',
    description: 'Flag coverages with a limit above 500,000.00',
    type: 'max_coverage_limit',
    params: { maxLimitMinor: 50000000 },
  },
  {
    id: '30000000-0000-4000-8000-000000000003',
    code: 'young_driver',
    description: 'Flag drivers younger than 21',
    type: 'input_range',
    params: { input: 'driverAge', min: 21 },
  },
];

/** Returns the number of rules inserted. */
export async function seed(db: Db): Promise<number> {
  let inserted = 0;
  await db.tx(async (tx) => {
    for (const r of SEED_RULES) {
      const rows = await tx.query(
        `INSERT INTO underwriting_rules (id, code, description, type, params, updated_by) VALUES ($1,$2,$3,$4,$5,'seed')
         ON CONFLICT DO NOTHING RETURNING id`,
        [r.id, r.code, r.description, r.type, JSON.stringify(r.params)],
      );
      inserted += rows.length;
    }
  });
  return inserted;
}

// `npm run seed`: boot the service with SEED_ON_START=true (which runs seed()) and exit.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { buildService } = await import('./app.js');
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  const { app, runtime } = await buildService({ env: { ...process.env, SEED_ON_START: 'true' } });
  await app.close();
  await runtime.db.close();
  console.log('quote-policy seed complete');
}
