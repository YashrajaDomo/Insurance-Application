// Builds the claims service: runtime (config, DB + migrations, bus, outbox relay), HTTP routes,
// event consumers and optional seed. Does not listen or start the relay (main.ts / tests do that).
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import {
  FoundryClient,
  bootRuntime,
  cipherFromConfig,
  createHttpService,
  type AiClient,
  type InMemoryBroker,
  type Runtime,
  type TokenVerifier,
} from '@insurance/service-kit';
import { configShape } from './config.js';
import { registerClaimRoutes } from './routes/claims.js';
import { registerClaimActionRoutes } from './routes/claim-actions.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerIntakeRoutes } from './routes/intakes.js';
import { registerAssessmentRoutes } from './routes/assessments.js';
import { ClaimAssessor } from './assessor.js';
import { subscribeConsumers } from './consumers.js';
import { seed } from './seed.js';

type Config = Awaited<ReturnType<typeof boot>>['config'];

function boot(opts: {
  env?: Record<string, string | undefined>;
  broker?: InMemoryBroker;
  verifier?: TokenVerifier;
}) {
  return bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    env: opts.env ?? process.env,
    ...(opts.broker ? { broker: opts.broker } : {}),
    ...(opts.verifier ? { verifier: opts.verifier } : {}),
  });
}

export async function buildService(
  opts: {
    env?: Record<string, string | undefined>;
    broker?: InMemoryBroker;
    verifier?: TokenVerifier;
    /** Test seam: a fake AI client instead of Azure AI Foundry. */
    ai?: AiClient;
  } = {},
): Promise<{ app: FastifyInstance; runtime: Runtime<Config>; assessor: ClaimAssessor }> {
  const runtime = await boot(opts);
  const { config, db, bus, logger, verifier } = runtime;

  const app = await createHttpService({
    name: 'claims',
    logger,
    db,
    bus,
    verifier,
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
  });
  registerClaimRoutes(app, db);
  registerClaimActionRoutes(app, db);
  registerAuditRoutes(app, db);

  // Chat only; embeddings are not used here, so their settings stay empty.
  const ai: AiClient =
    opts.ai ??
    new FoundryClient({
      endpoint: config.AZURE_AI_FOUNDRY_ENDPOINT,
      apiKey: config.AZURE_AI_FOUNDRY_API_KEY,
      chatDeployment: config.AZURE_AI_FOUNDRY_MODEL_ID,
      dimensions: 1,
      batchSize: 1,
      timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
      maxRetries: config.AI_MAX_RETRIES,
      maxTokens: config.LLM_MAX_TOKENS,
      ...(config.LLM_REASONING_EFFORT ? { reasoningEffort: config.LLM_REASONING_EFFORT } : {}),
      logger: logger.child({ component: 'ai' }),
    });
  const aiProblem = ai.chatProblem();
  if (aiProblem)
    logger.warn({ problem: aiProblem }, 'AI claim assessment not configured; rules-only results');
  // Decrypts the registered date of birth for KYC (AC-SAF-05); same key ring as customer-product.
  const cipher = cipherFromConfig(config);
  registerIntakeRoutes(app, db, { ai, logger: logger.child({ component: 'intake' }), cipher });
  registerAssessmentRoutes(app, db);

  const assessor = new ClaimAssessor(db, ai, logger.child({ component: 'assessor' }), {
    maxAttempts: config.ASSESSOR_MAX_ATTEMPTS,
    docWaitMs: config.ASSESSOR_DOC_WAIT_MS,
    cipher,
  });
  if (config.ASSESSOR_ENABLED) {
    assessor.start(config.ASSESSOR_INTERVAL_MS);
    app.addHook('onClose', () => assessor.stop());
  }

  await subscribeConsumers(db, bus, logger);

  if (config.SEED_ON_START === 'true') {
    if (config.NODE_ENV === 'production') throw new Error('SEED_ON_START is not allowed in production');
    await seed(config);
  }
  return { app, runtime, assessor };
}
