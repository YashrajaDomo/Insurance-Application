// Local seed. Claims has no seed data: policies and documents arrive via events, and claims
// are created through the API. Kept so every service has the same seed entrypoint and guard.
import { fileURLToPath } from 'node:url';

export async function seed(config: { NODE_ENV: string }): Promise<{ inserted: number }> {
  if (config.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  return { inserted: 0 };
}

// `npm run seed` runs this file directly.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await seed({ NODE_ENV: process.env.NODE_ENV ?? 'development' });
  console.log(`claims seed: ${result.inserted} rows inserted`);
}
