// Local/test seed. Users arrive via IdentityChanged events from identity-access, so the only local data to seed
// are the default templates and settings. Both are idempotent (insert-if-missing); no events are emitted.
import { pathToFileURL } from 'node:url';
import type { Db } from '@insurance/service-kit';
import { ensureDefaultTemplates } from './notify.js';

export async function seed(db: Db): Promise<void> {
  if (process.env['NODE_ENV'] === 'production') throw new Error('Seeding is not allowed in production');
  await ensureDefaultTemplates(db);
  await db.query(
    `INSERT INTO notification_settings (id, email_enabled, in_app_enabled, sender_address)
     VALUES (1, true, true, 'no-reply@insure.local') ON CONFLICT (id) DO NOTHING`,
  );
}

// `npm run seed`: boot the service with SEED_ON_START so migrations run first, then exit.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { buildService } = await import('./app.js');
  const { app, runtime } = await buildService({ env: { ...process.env, SEED_ON_START: 'true' } });
  await app.close();
  await runtime.bus.close();
  await runtime.db.close();
}
