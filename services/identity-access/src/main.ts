// Process entrypoint: runs identity-access standalone (listen + outbox relay + graceful shutdown).
import { runStandalone } from '@insurance/service-kit';
import { buildService } from './app.js';

await runStandalone('identity-access', () => buildService());
