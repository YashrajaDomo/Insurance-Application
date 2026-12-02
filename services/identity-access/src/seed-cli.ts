// `npm run seed`: boot the service (runs migrations) with SEED_ON_START=true. Events stay in the outbox
// until the service runs its relay.
// Kept out of seed.ts so the bundled service never runs this block on start-up.
const { buildService } = await import('./app.js');
const { InMemoryBroker } = await import('@insurance/service-kit');
const env = { ...process.env, SEED_ON_START: 'true' };
const { app, runtime } = await buildService({ env, broker: new InMemoryBroker() });
await app.close();
await runtime.bus.close();
await runtime.db.close();

export {};
