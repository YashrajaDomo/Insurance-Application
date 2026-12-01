/** Command-line seed: migrates and seeds the configured database, then exits. Events go out via the outbox when the service runs. */
import { fileURLToPath } from 'node:url';
import { bootRuntime, InMemoryBroker } from '@insurance/service-kit';
import { configShape } from './config.js';
import { seed } from './seed.js';

const runtime = await bootRuntime({
  configShape,
  migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
  broker: new InMemoryBroker(),
});
await seed(runtime);
await runtime.bus.close();
await runtime.db.close();
