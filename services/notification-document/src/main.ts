// Process entrypoint: listens on PORT (4006) with graceful shutdown.
import { runStandalone } from '@insurance/service-kit';
import { buildService } from './app.js';

await runStandalone('notification-document', () => buildService());
