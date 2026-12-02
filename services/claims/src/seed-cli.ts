// `npm run seed` entrypoint. Kept out of seed.ts so the bundled service never runs it on start-up.
import { seed } from './seed.js';

const result = await seed({ NODE_ENV: process.env.NODE_ENV ?? 'development' });
console.log(`claims seed: ${result.inserted} rows inserted`);
