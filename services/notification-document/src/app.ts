// Builds the notification-document service: runtime, HTTP routes, consumers, email provider, dispatcher, storage.
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import {
  bootRuntime,
  createHttpService,
  type InMemoryBroker,
  type Runtime,
  type TokenVerifier,
} from '@insurance/service-kit';
import { configShape } from './config.js';
import { MAX_UPLOAD_BYTES } from './domain/files.js';
import { MockEmailProvider, SmtpEmailProvider, type EmailProvider } from './email.js';
import { NotificationDispatcher } from './dispatcher.js';
import { LocalFileStorage, type DocumentStorage } from './storage.js';
import { ensureDefaultTemplates } from './notify.js';
import { subscribeConsumers } from './consumers.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerDocumentRoutes } from './routes/documents.js';
import { seed } from './seed.js';

type Config = Awaited<ReturnType<typeof bootRuntime<typeof configShape>>>['config'];

export interface Service {
  app: FastifyInstance;
  runtime: Runtime<Config>;
  dispatcher: NotificationDispatcher;
  emailProvider: EmailProvider;
  storage: DocumentStorage;
}

export async function buildService(
  opts: { env?: Record<string, string | undefined>; broker?: InMemoryBroker; verifier?: TokenVerifier } = {},
): Promise<Service> {
  const runtime = await bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.broker ? { broker: opts.broker } : {}),
    ...(opts.verifier ? { verifier: opts.verifier } : {}),
  });
  const { config, db, logger, bus, verifier } = runtime;

  // Default templates are inserted if missing on every boot, so the service works without seeding.
  await ensureDefaultTemplates(db);

  let emailProvider: EmailProvider;
  if (config.EMAIL_PROVIDER === 'smtp') {
    if (!config.SMTP_URL) throw new Error('SMTP_URL is required when EMAIL_PROVIDER=smtp');
    emailProvider = new SmtpEmailProvider(config.SMTP_URL);
  } else {
    emailProvider = new MockEmailProvider();
  }
  const storage = new LocalFileStorage(config.STORAGE_DIR);
  const dispatcher = new NotificationDispatcher(db, emailProvider, logger);

  const app = await createHttpService({
    name: config.SERVICE_NAME,
    logger,
    db,
    bus,
    verifier,
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
  });
  // Multipart is only used by POST /v1/documents: one file, max 10 MiB, a few small fields.
  // (The JSON body limit stays at the kit default of 1 MiB; multipart bodies are streamed with these limits.)
  await app.register(multipart, {
    limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 5, fieldSize: 1024, parts: 6, headerPairs: 100 },
  });

  registerNotificationRoutes(app, db);
  registerAdminRoutes(app, db);
  registerDocumentRoutes(app, db, storage);

  await subscribeConsumers(db, logger, bus, storage);

  if (config.SEED_ON_START) {
    if (config.NODE_ENV === 'production') throw new Error('SEED_ON_START is not allowed in production');
    await seed(db);
  }

  if (config.DISPATCHER_ENABLED) dispatcher.start(config.DISPATCHER_INTERVAL_MS);
  app.addHook('onClose', async () => dispatcher.stop());

  return { app, runtime, dispatcher, emailProvider, storage };
}
