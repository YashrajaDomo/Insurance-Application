// Process entrypoint: boots the claims service and listens on PORT (default 4004).
import { runStandalone } from '@insurance/service-kit';
import { buildService } from './app.js';

await runStandalone('claims', () => buildService());
