/** Process entrypoint: starts the customer-product service on PORT (default 4002). */
import { runStandalone } from '@insurance/service-kit';
import { buildService } from './app.js';

await runStandalone('customer-product', () => buildService());
