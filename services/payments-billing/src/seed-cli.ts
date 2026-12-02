// `npm run seed` entrypoint. Kept out of seed.ts so the bundled service never runs it on start-up.
import { seed } from './seed.js';

seed({
  config: { NODE_ENV: process.env.NODE_ENV ?? 'development' },
  logger: { info: (m) => console.log(m) },
}).catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
