// Gateway entrypoint: listen on PORT (8080), graceful shutdown on SIGTERM/SIGINT.
import { buildGateway } from './app.js';
import { loadGatewayConfig } from './config.js';

const cfg = loadGatewayConfig();
const app = await buildGateway();

try {
  await app.listen({ host: cfg.HOST, port: cfg.PORT });
} catch (err) {
  app.log.error({ err }, 'gateway failed to start');
  process.exit(1);
}

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'shutting down');
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'shutdown failed');
    process.exit(1);
  }
}
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
