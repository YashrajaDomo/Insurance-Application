// ai-agents environment settings, on top of the kit's base config. Every AI setting is optional: without a
// model the background agents store rules-only results and the assistant answers in basic (no-AI) mode.
import { z } from 'zod';

export const SERVICE = 'ai-agents';
export const CONSUMER = 'ai-agents';
export const QUEUE = 'ai-agents.events';

const flag = (def: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(def)
    .transform((v) => v === 'true');

/** Compose passes unset variables as '' (`${X:-}`); treat that as "not set". */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional());

const int = (def: number) => z.coerce.number().int().positive().default(def);

export const configShape = {
  SERVICE_NAME: z.string().min(1).default(SERVICE),
  PORT: z.coerce.number().int().min(0).max(65535).default(4007),

  // ---- Model (LangChain ChatOpenAI). Azure AI Foundry wins when configured; else OpenAI; else none. ----
  AZURE_AI_FOUNDRY_ENDPOINT: optional(z.url()),
  AZURE_AI_FOUNDRY_API_KEY: optional(z.string()),
  /** Chat deployment name. */
  AZURE_AI_FOUNDRY_MODEL_ID: optional(z.string()),
  OPENAI_API_KEY: optional(z.string()),
  OPENAI_MODEL: z.string().default('gpt-5-nano'),
  LLM_REASONING_EFFORT: optional(z.enum(['low', 'medium', 'high'])),
  LLM_MAX_TOKENS: int(2000),
  AI_REQUEST_TIMEOUT_MS: int(60_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(6).default(2),

  // ---- Background agents (Policy Approval, Fraud Check) ----
  /** Run the background worker loop. Off by default (tests call worker.runOnce()). */
  AGENTS_WORKER_ENABLED: flag('false'),
  AGENTS_INTERVAL_MS: int(3000),
  /** Attempts for transient AI failures before the rules-only result is stored. */
  AGENTS_MAX_ATTEMPTS: int(3),
  /** Delay before the first fraud check, so the claim's documents can be read by the AI first. */
  FRAUD_START_DELAY_MS: z.coerce.number().int().min(0).default(30_000),

  // ---- Account Assistant ----
  /** Maximum model -> tool round trips per question. */
  ASSISTANT_MAX_STEPS: int(5),
};
