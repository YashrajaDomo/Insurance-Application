// Claims-specific environment settings (added on top of the kit's base config).
import { z } from 'zod';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

/** Compose passes unset variables as '' (`${X:-}`); treat that as "not set". */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional());

const int = (def: number) => z.coerce.number().int().positive().default(def);

export const configShape = {
  SERVICE_NAME: z.string().min(1).default('claims'),
  // The kit's base PORT is "positive"; tests use PORT=0 (ephemeral), so allow 0 here.
  PORT: z.coerce.number().int().min(0).max(65535).default(4004),
  SEED_ON_START: z.enum(['true', 'false']).default('false'),

  // ---- AI claim assessment (AC-CLM-12) — optional: without it the rules-only result is stored ------
  AZURE_AI_FOUNDRY_ENDPOINT: optional(z.url()),
  AZURE_AI_FOUNDRY_API_KEY: optional(z.string()),
  /** Chat deployment name. */
  AZURE_AI_FOUNDRY_MODEL_ID: optional(z.string()),
  AI_REQUEST_TIMEOUT_MS: int(60_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(6).default(2),
  LLM_MAX_TOKENS: int(2000),
  LLM_REASONING_EFFORT: optional(z.enum(['low', 'medium', 'high'])),
  /** Run the background assessor loop. Off by default (tests call assessor.runOnce()). */
  ASSESSOR_ENABLED: flag,
  ASSESSOR_INTERVAL_MS: int(3000),
  /** Attempts for transient AI failures before the rules-only result is stored. */
  ASSESSOR_MAX_ATTEMPTS: int(3),
  /** How long the assessor waits for evidence still being read by the AI before assessing without it. */
  ASSESSOR_DOC_WAIT_MS: int(600_000),
};
