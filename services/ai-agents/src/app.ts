/** Builds the ai-agents service: runtime, read-model consumers, the three LangGraph agents, routes. Does not listen. */
import { fileURLToPath } from 'node:url';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { FastifyInstance } from 'fastify';
import {
  bootRuntime,
  createHttpService,
  type BaseConfig,
  type InMemoryBroker,
  type Runtime,
  type TokenVerifier,
} from '@insurance/service-kit';
import type { z } from 'zod';
import { buildFraudCheckGraph } from './agents/fraud-check.js';
import { buildPolicyApprovalGraph } from './agents/policy-approval.js';
import { configShape, SERVICE } from './config.js';
import { registerConsumers } from './consumers.js';
import { createModel } from './llm.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerAuditRoutes } from './routes/audit.js';
import { AgentWorker } from './worker.js';

export type Config = BaseConfig & z.infer<z.ZodObject<typeof configShape>>;

export async function buildService(
  opts: {
    env?: Record<string, string | undefined>;
    broker?: InMemoryBroker;
    verifier?: TokenVerifier;
    /** Tests inject a scripted model; `null` forces "no model" even when AI settings are present. */
    model?: BaseChatModel | null;
  } = {},
): Promise<{ app: FastifyInstance; runtime: Runtime<Config>; worker: AgentWorker }> {
  const runtime: Runtime<Config> = await bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    env: opts.env,
    broker: opts.broker,
    verifier: opts.verifier,
  });
  const { config, db, logger } = runtime;

  const configured = opts.model === undefined ? createModel(config) : undefined;
  const model = opts.model === null ? undefined : (opts.model ?? configured?.model);
  const modelLabel = opts.model ? 'test:scripted' : configured?.label;
  logger.info({ aiConfigured: !!model, model: modelLabel ?? null }, 'ai-agents model');

  const app = await createHttpService({
    name: SERVICE,
    logger,
    db,
    bus: runtime.bus,
    verifier: runtime.verifier,
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
  });

  const worker = new AgentWorker(
    db,
    logger,
    { policy: buildPolicyApprovalGraph({ db, model }), fraud: buildFraudCheckGraph({ db, model }) },
    { maxAttempts: config.AGENTS_MAX_ATTEMPTS, intervalMs: config.AGENTS_INTERVAL_MS, modelLabel },
  );

  registerAgentRoutes(app, {
    db,
    model,
    modelLabel,
    workerEnabled: config.AGENTS_WORKER_ENABLED,
    assistantMaxSteps: config.ASSISTANT_MAX_STEPS,
  });
  registerAuditRoutes(app, db);
  await registerConsumers(runtime, { fraudStartDelayMs: config.FRAUD_START_DELAY_MS });

  if (config.AGENTS_WORKER_ENABLED) worker.start();
  app.addHook('onClose', async () => worker.stop());
  return { app, runtime, worker };
}
