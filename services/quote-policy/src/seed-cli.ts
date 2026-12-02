// `npm run seed`: boot the service with SEED_ON_START=true (which runs seed()) and exit.
// Kept out of seed.ts so the bundled service never runs this block on start-up.
const { buildService } = await import('./app.js');
if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
const { app, runtime } = await buildService({ env: { ...process.env, SEED_ON_START: 'true' } });
await app.close();
await runtime.db.close();
console.log('quote-policy seed complete');

export {};
