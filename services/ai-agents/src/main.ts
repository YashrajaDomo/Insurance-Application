/** Process entrypoint: starts the ai-agents service on PORT (default 4007). */
import { runStandalone } from '@insurance/service-kit';
import { buildService } from './app.js';

await runStandalone('ai-agents', () => buildService());
