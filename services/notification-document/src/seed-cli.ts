// `npm run seed`: boot the service with SEED_ON_START so migrations run first, then exit.
// Kept out of seed.ts so the bundled service never runs this block on start-up.
const { buildService } = await import('./app.js');
const { app, runtime } = await buildService({ env: { ...process.env, SEED_ON_START: 'true' } });
await app.close();
await runtime.bus.close();
await runtime.db.close();

export {};
