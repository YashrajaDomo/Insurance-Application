// Process entrypoint: starts the service on its port (4005 by default).
import { runStandalone } from '@insurance/service-kit';
import { buildService } from './app.js';

await runStandalone('payments-billing', () => buildService());
