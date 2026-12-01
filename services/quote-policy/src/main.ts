// Process entrypoint: starts the service with tracing, outbox relay and graceful shutdown.
import { runStandalone } from '@insurance/service-kit';
import { buildService } from './app.js';

await runStandalone('quote-policy', () => buildService());
