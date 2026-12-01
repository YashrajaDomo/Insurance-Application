import { z, type ZodRawShape } from 'zod';

/**
 * Environment-based configuration shared by every service. Each service extends it
 * with its own keys. Secrets are only ever read from the environment (injected from a
 * secret manager in production) and are never logged.
 */
export const baseConfigShape = {
  SERVICE_NAME: z.string().min(1),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535), // 0 = random port (tests)
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** postgres://... in containers/production; `pglite:memory` or `pglite:<dir>` for local/test. */
  DATABASE_URL: z.string().min(1),
  /** amqp(s)://... for RabbitMQ; `memory` for the in-process harness. */
  EVENT_BUS_URL: z.string().default('memory'),
  OIDC_ISSUER: z.string().url(),
  OIDC_AUDIENCE: z.string().default('insurance-api'),
  /** Defaults to `${OIDC_ISSUER}/.well-known/jwks.json`. */
  OIDC_JWKS_URL: z.string().url().optional(),
  /** Comma separated `keyId:base64(32 bytes)` pairs for field-level encryption at rest. */
  DATA_ENCRYPTION_KEYS: z.string().optional(),
  DATA_ENCRYPTION_ACTIVE_KEY: z.string().optional(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  OUTBOX_POLL_MS: z.coerce.number().int().positive().default(500),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
};

const baseSchema = z.object(baseConfigShape);
export type BaseConfig = z.infer<typeof baseSchema>;

export function loadConfig<S extends ZodRawShape>(
  extra: S,
  env: Record<string, string | undefined> = process.env,
): BaseConfig & z.infer<z.ZodObject<S>> {
  const schema = baseSchema.extend(extra);
  const result = schema.safeParse(env);
  if (!result.success) {
    // Only key names are printed, never values, so secrets cannot leak into logs.
    const keys = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${keys}`);
  }
  const cfg = result.data as BaseConfig & z.infer<z.ZodObject<S>>;
  if (cfg.NODE_ENV === 'production') {
    if (cfg.DATABASE_URL.startsWith('pglite:')) throw new Error('PGlite is not allowed in production');
    if (cfg.EVENT_BUS_URL === 'memory') throw new Error('In-memory event bus is not allowed in production');
    if (!cfg.OIDC_ISSUER.startsWith('https://')) throw new Error('OIDC_ISSUER must use https in production');
  }
  return cfg;
}
