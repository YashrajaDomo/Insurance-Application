// Gateway configuration: reads and validates environment variables with zod.
// Secrets (OIDC_CLIENT_SECRET) are never logged; errors list key names only.
import { z } from 'zod';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const url = z.url().transform((v) => v.replace(/\/+$/, ''));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Public origin of the app (also the OIDC issuer), e.g. http://localhost:3000. */
  PUBLIC_BASE_URL: url.default('http://localhost:3000'),
  OIDC_ISSUER: url.optional(),
  /** identity-access base URL on the internal network (token, revoke, JWKS, /oauth passthrough). */
  OIDC_INTERNAL_URL: url.optional(),
  OIDC_CLIENT_ID: z.string().min(1).default('insurance-bff'),
  OIDC_CLIENT_SECRET: z.string().min(1),
  OIDC_AUDIENCE: z.string().default('insurance-api'),
  OIDC_SCOPES: z.string().default('openid profile email offline_access'),
  /** Optional identity end-session endpoint returned to the SPA after logout. */
  OIDC_END_SESSION_URL: url.optional(),
  IDENTITY_URL: url.default('http://localhost:4001'),
  CUSTOMER_URL: url.default('http://localhost:4002'),
  QUOTE_URL: url.default('http://localhost:4003'),
  CLAIMS_URL: url.default('http://localhost:4004'),
  PAYMENTS_URL: url.default('http://localhost:4005'),
  NOTIFICATION_URL: url.default('http://localhost:4006'),
  AGENTS_URL: url.default('http://localhost:4007'),
  COOKIE_SECURE: bool.optional(),
  CORS_ORIGINS: z.string().optional(),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  RATE_LIMIT_AUTH_PER_MINUTE: z.coerce.number().int().positive().default(30),
  SESSION_IDLE_MINUTES: z.coerce.number().positive().default(30),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().positive().default(8),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  /** Upstream timeout for AI assistant calls (retrieval + LLM generation, including the service's own retries). */
  AI_UPSTREAM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  /** 'true', 'false' or a hop count; set to 1 behind a single ingress so req.ip is the client IP. */
  TRUST_PROXY: z.string().default('false'),
});

export type GatewayConfig = Omit<
  z.infer<typeof schema>,
  'OIDC_ISSUER' | 'OIDC_INTERNAL_URL' | 'COOKIE_SECURE'
> & {
  OIDC_ISSUER: string;
  OIDC_INTERNAL_URL: string;
  COOKIE_SECURE: boolean;
  corsOrigins: string[];
};

export function loadGatewayConfig(env: Record<string, string | undefined> = process.env): GatewayConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const keys = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${keys}`);
  }
  const c = result.data;
  const isProd = c.NODE_ENV === 'production';
  const cfg: GatewayConfig = {
    ...c,
    OIDC_ISSUER: c.OIDC_ISSUER ?? c.PUBLIC_BASE_URL,
    OIDC_INTERNAL_URL: c.OIDC_INTERNAL_URL ?? c.IDENTITY_URL,
    COOKIE_SECURE: c.COOKIE_SECURE ?? isProd,
    corsOrigins: (c.CORS_ORIGINS ?? c.PUBLIC_BASE_URL)
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  };
  if (isProd) {
    if (!cfg.COOKIE_SECURE) throw new Error('COOKIE_SECURE must be true in production');
    if (!cfg.PUBLIC_BASE_URL.startsWith('https://'))
      throw new Error('PUBLIC_BASE_URL must use https in production');
    if (!cfg.OIDC_ISSUER.startsWith('https://')) throw new Error('OIDC_ISSUER must use https in production');
    if (cfg.OIDC_CLIENT_SECRET.length < 32)
      throw new Error('OIDC_CLIENT_SECRET must be at least 32 characters in production');
  }
  return cfg;
}

export function trustProxyValue(v: string): boolean | number {
  if (v === 'true') return true;
  if (/^\d+$/.test(v)) return Number(v);
  return false;
}
