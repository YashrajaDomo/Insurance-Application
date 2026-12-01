// Local seed: payments-billing has no seed data (invoices/payments come from events). Refuses to run in production.
import { pathToFileURL } from 'node:url';

export async function seed(runtime: {
  config: { NODE_ENV: string };
  logger: { info: (msg: string) => void };
}): Promise<number> {
  if (runtime.config.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  runtime.logger.info('payments-billing: nothing to seed (invoices and payments are created from events)');
  return 0;
}

// `npm run seed` entrypoint.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seed({
    config: { NODE_ENV: process.env.NODE_ENV ?? 'development' },
    logger: { info: (m) => console.log(m) },
  }).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
