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
import {
  AzureBlobStorage,
  FallbackStorage,
  LocalFileStorage,
  connectAzureContainer,
  type DocumentStorage,
} from './storage.js';
import { ensureDefaultTemplates } from './notify.js';
import { subscribeConsumers } from './consumers.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerDocumentRoutes } from './routes/documents.js';
import { registerKnowledgeBaseRoutes } from './routes/knowledge-base.js';
import { registerAssistantRoutes } from './routes/assistant.js';
import { ClaimDocAnalyzer } from './claims-ai/doc-analyzer.js';
import { FoundryClient, type AiClient } from './knowledge/foundry.js';
import { KbIndexer } from './knowledge/indexer.js';
import { Assistant } from './knowledge/assistant.js';
import { seed } from './seed.js';

type Config = Awaited<ReturnType<typeof bootRuntime<typeof configShape>>>['config'];

export interface Service {
  app: FastifyInstance;
  runtime: Runtime<Config>;
  dispatcher: NotificationDispatcher;
  emailProvider: EmailProvider;
  storage: DocumentStorage;
  /** Storage for knowledge-base originals (Azure Blob when configured). */
  kbStorage: DocumentStorage;
  ai: AiClient;
  indexer: KbIndexer;
  assistant: Assistant;
  docAnalyzer: ClaimDocAnalyzer;
}

export async function buildService(
  opts: {
    env?: Record<string, string | undefined>;
    broker?: InMemoryBroker;
    verifier?: TokenVerifier;
    /** Test seam: replaces the Azure AI Foundry client. */
    ai?: AiClient;
    /** Test seam: replaces knowledge-base storage. */
    kbStorage?: DocumentStorage;
  } = {},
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
  // Original files: Azure Blob Storage (private container) when configured, else the local directory.
  const local = new LocalFileStorage(config.STORAGE_DIR);
  const azureConfigured = Boolean(config.AZURE_STORAGE_CONNECTION_STRING || config.AZURE_STORAGE_ACCOUNT_URL);
  if (config.STORAGE_PROVIDER === 'azure' && !azureConfigured) {
    throw new Error(
      'STORAGE_PROVIDER=azure needs AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_URL',
    );
  }
  let storage: DocumentStorage = local;
  let kbStorage: DocumentStorage = opts.kbStorage ?? local;
  if (config.STORAGE_PROVIDER !== 'local' && azureConfigured) {
    const container = await connectAzureContainer({
      ...(config.AZURE_STORAGE_CONNECTION_STRING
        ? { connectionString: config.AZURE_STORAGE_CONNECTION_STRING }
        : {}),
      ...(config.AZURE_STORAGE_ACCOUNT_URL ? { accountUrl: config.AZURE_STORAGE_ACCOUNT_URL } : {}),
      container: config.AZURE_STORAGE_CONTAINER,
    });
    // Files written before the switch to Azure stay readable from the local directory.
    storage = new FallbackStorage(new AzureBlobStorage(container, 'documents/'), local);
    kbStorage = opts.kbStorage ?? new AzureBlobStorage(container, 'knowledge-base/');
    logger.info({ container: config.AZURE_STORAGE_CONTAINER }, 'document storage: Azure Blob Storage');
  } else {
    logger.warn(
      { dir: local.location },
      'document storage: LOCAL directory (Azure Blob Storage not configured)',
    );
  }

  const ai: AiClient =
    opts.ai ??
    new FoundryClient({
      endpoint: config.AZURE_AI_FOUNDRY_ENDPOINT,
      apiKey: config.AZURE_AI_FOUNDRY_API_KEY,
      chatDeployment: config.AZURE_AI_FOUNDRY_MODEL_ID,
      embeddingDeployment: config.AZURE_AI_FOUNDRY_EMBEDDING_DEPLOYMENT,
      dimensions: config.EMBEDDING_DIMENSIONS,
      timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
      maxRetries: config.AI_MAX_RETRIES,
      batchSize: config.EMBEDDING_BATCH_SIZE,
      maxTokens: config.LLM_MAX_TOKENS,
      ...(config.LLM_REASONING_EFFORT ? { reasoningEffort: config.LLM_REASONING_EFFORT } : {}),
      logger: logger.child({ component: 'ai' }),
    });
  for (const problem of [ai.embeddingProblem(), ai.chatProblem()]) {
    if (problem) logger.warn({ problem }, 'AI assistant not fully configured');
  }
  // The vector column size is fixed by the migration; a different embedding size would fail every insert.
  const column = await db.one<{ dims: number }>(
    `SELECT atttypmod AS dims FROM pg_attribute WHERE attrelid = 'kb_chunks'::regclass AND attname = 'embedding'`,
  );
  if (column && column.dims !== ai.dimensions) {
    throw new Error(
      `EMBEDDING_DIMENSIONS=${ai.dimensions} but kb_chunks.embedding is vector(${column.dims})`,
    );
  }
  const indexer = new KbIndexer(db, kbStorage, ai, logger.child({ component: 'kb-indexer' }), {
    maxAttempts: config.KB_MAX_ATTEMPTS,
    chunkSize: config.KB_CHUNK_SIZE,
    chunkOverlap: config.KB_CHUNK_OVERLAP,
  });
  const assistant = new Assistant(db, ai, logger.child({ component: 'assistant' }), {
    topK: config.RAG_TOP_K,
    minScore: config.RAG_MIN_SIMILARITY,
    maxContextChars: config.RAG_MAX_CONTEXT_CHARS,
    cacheTtlMs: config.RAG_CACHE_TTL_MS,
    cacheMaxEntries: config.RAG_CACHE_MAX_ENTRIES,
  });
  const docAnalyzer = new ClaimDocAnalyzer(
    db,
    storage,
    ai,
    logger.child({ component: 'claim-doc-analyzer' }),
    {
      maxAttempts: config.CLAIM_DOC_MAX_ATTEMPTS,
    },
  );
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
  registerKnowledgeBaseRoutes(app, {
    db,
    storage: kbStorage,
    ai,
    onChange: () => {
      assistant.invalidate();
      if (config.KB_INDEXER_ENABLED) void indexer.runOnce().catch(() => undefined);
    },
  });
  registerAssistantRoutes(app, assistant);

  await subscribeConsumers(db, logger, bus, storage);

  if (config.SEED_ON_START) {
    if (config.NODE_ENV === 'production') throw new Error('SEED_ON_START is not allowed in production');
    await seed(db);
  }

  if (config.DISPATCHER_ENABLED) dispatcher.start(config.DISPATCHER_INTERVAL_MS);
  app.addHook('onClose', async () => dispatcher.stop());
  if (config.KB_INDEXER_ENABLED) indexer.start(config.KB_INDEXER_INTERVAL_MS);
  app.addHook('onClose', async () => indexer.stop());
  if (config.CLAIM_DOC_ANALYZER_ENABLED) docAnalyzer.start(config.CLAIM_DOC_ANALYZER_INTERVAL_MS);
  app.addHook('onClose', async () => docAnalyzer.stop());

  return { app, runtime, dispatcher, emailProvider, storage, kbStorage, ai, indexer, assistant, docAnalyzer };
}
