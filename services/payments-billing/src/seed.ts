// Local seed: payments-billing has no seed data (invoices/payments come from events). Refuses to run in production.

export async function seed(runtime: {
  config: { NODE_ENV: string };
  logger: { info: (msg: string) => void };
}): Promise<number> {
  if (runtime.config.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  runtime.logger.info('payments-billing: nothing to seed (invoices and payments are created from events)');
  return 0;
}
