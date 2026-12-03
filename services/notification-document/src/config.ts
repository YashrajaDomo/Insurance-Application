// Service-specific environment variables (on top of the kit's base config).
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
  SEED_ON_START: flag,
  /** Start the background notification dispatcher loop. Off by default (tests call flush()). */
  DISPATCHER_ENABLED: flag,
  DISPATCHER_INTERVAL_MS: z.coerce.number().int().positive().default(2000),
  /** `mock` keeps sent mails in memory; `smtp` sends through SMTP_URL (e.g. Mailpit). */
  EMAIL_PROVIDER: z.enum(['mock', 'smtp']).default('mock'),
  SMTP_URL: z.string().optional(),
  STORAGE_DIR: z.string().default('./.data/documents'),

  // ---- Document storage ---------------------------------------------------------------
  /**
   * `auto` = Azure Blob Storage when AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_URL is set,
   * otherwise the local directory. `azure` refuses to boot without Azure settings.
   */
  STORAGE_PROVIDER: z.enum(['auto', 'local', 'azure']).default('auto'),
  /** Account-key connection string (git-ignored .env / secret manager only). */
  AZURE_STORAGE_CONNECTION_STRING: optional(z.string()),
  /** https://<account>.blob.core.windows.net — used with DefaultAzureCredential (managed identity / az login). */
  AZURE_STORAGE_ACCOUNT_URL: optional(z.url()),
  AZURE_STORAGE_CONTAINER: z
    .string()
    .regex(/^[a-z0-9](?!.*--)[a-z0-9-]{1,61}[a-z0-9]$/)
    .default('insurance-documents'),

  // ---- Azure AI Foundry (LLM + embeddings) ---------------------------------------------
  /** Foundry / Azure OpenAI resource endpoint, e.g. https://<resource>.openai.azure.com */
  AZURE_AI_FOUNDRY_ENDPOINT: optional(z.url()),
  AZURE_AI_FOUNDRY_API_KEY: optional(z.string()),
  /** Chat deployment name (GPT-OSS 20B). */
  AZURE_AI_FOUNDRY_MODEL_ID: optional(z.string()),
  /** Embedding deployment name on the same resource. */
  AZURE_AI_FOUNDRY_EMBEDDING_DEPLOYMENT: optional(z.string()),
  /** Must equal the vector(N) column in migrations/002_knowledge_base.sql (text-embedding-3-small = 1536). */
  EMBEDDING_DIMENSIONS: int(1536),
  AI_REQUEST_TIMEOUT_MS: int(60_000),
  AI_MAX_RETRIES: z.coerce.number().int().min(0).max(6).default(3),
  EMBEDDING_BATCH_SIZE: int(32),
  LLM_MAX_TOKENS: int(2000),
  /** Reasoning effort hint for reasoning models such as GPT-OSS (low keeps answers fast). */
  LLM_REASONING_EFFORT: optional(z.enum(['low', 'medium', 'high'])),

  // ---- Knowledge base ingestion ----------------------------------------------------------
  /** Run the background indexing loop. Off by default (tests call indexer.runOnce()). */
  KB_INDEXER_ENABLED: flag,
  KB_INDEXER_INTERVAL_MS: int(3000),
  /** Automatic attempts for retryable failures; after that an admin re-index is needed. */
  KB_MAX_ATTEMPTS: int(3),
  KB_CHUNK_SIZE: int(1200),
  KB_CHUNK_OVERLAP: z.coerce.number().int().min(0).default(200),

  // ---- Claim evidence reading (AC-CLM-11) ------------------------------------------------
  /** Run the background claim-document analyser. Off by default (tests call docAnalyzer.runOnce()). */
  CLAIM_DOC_ANALYZER_ENABLED: flag,
  CLAIM_DOC_ANALYZER_INTERVAL_MS: int(3000),
  /** Attempts for retryable AI/storage failures before the document is reported as not analysable. */
  CLAIM_DOC_MAX_ATTEMPTS: int(3),

  // ---- Retrieval-augmented answering -------------------------------------------------------
  RAG_TOP_K: int(6),
  /** Minimum cosine similarity (0..1) for a chunk to count as relevant. */
  RAG_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.3),
  RAG_MAX_CONTEXT_CHARS: int(12_000),
  RAG_CACHE_TTL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .default(10 * 60_000),
  RAG_CACHE_MAX_ENTRIES: int(500),
};
