// Task 4 helper: writes one --env-file per container for plain `docker run`, from the repo's .env.
//   node scripts/docker/make-env-files.mjs        -> .data/docker-run/<container>.env (git-ignored: holds secrets)
// The values mirror docker-compose.yml, so `docker run` and `docker compose` start identical containers.
// Why files and not -e flags: several values are JSON/multi-part, which PowerShell 5.1 mangles on the command line,
// and `docker run --env-file` takes each line literally (no quotes, no ${} expansion), so we resolve everything here.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const outDir = join(root, '.data', 'docker-run');

// ---- read .env (KEY=VALUE, optional surrounding single/double quotes, # comments) ----
const env = {};
for (const line of readFileSync(join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (!m) continue;
  let v = m[2].trim();
  if (v.length >= 2 && (v[0] === "'" || v[0] === '"') && v.at(-1) === v[0]) v = v.slice(1, -1);
  env[m[1]] = v;
}
const need = (k) => {
  if (!env[k]) throw new Error(`.env is missing ${k}: run node scripts/gen-dev-env.mjs`);
  return env[k];
};
const opt = (k, def = '') => env[k] || def;

// ---- shared settings every service gets (same as x-service-env in docker-compose.yml) ----
const serviceEnv = {
  NODE_ENV: opt('NODE_ENV', 'development'),
  HOST: '0.0.0.0',
  LOG_LEVEL: opt('LOG_LEVEL', 'info'),
  EVENT_BUS_URL: `amqp://insurance:${need('RABBITMQ_PASSWORD')}@rabbitmq:5672`,
  OIDC_ISSUER: opt('OIDC_ISSUER', 'http://localhost:3000'),
  OIDC_AUDIENCE: opt('OIDC_AUDIENCE', 'insurance-api'),
  OIDC_JWKS_URL: 'http://identity-access:4001/.well-known/jwks.json',
  DATA_ENCRYPTION_KEYS: need('DATA_ENCRYPTION_KEYS'),
  DATA_ENCRYPTION_ACTIVE_KEY: need('DATA_ENCRYPTION_ACTIVE_KEY'),
  RATE_LIMIT_PER_MINUTE: opt('RATE_LIMIT_PER_MINUTE', '600'),
  OUTBOX_POLL_MS: opt('OUTBOX_POLL_MS', '500'),
  SEED_ON_START: opt('SEED_ON_START', 'true'),
};
const ai = {
  AZURE_AI_FOUNDRY_ENDPOINT: opt('AZURE_AI_FOUNDRY_ENDPOINT'),
  AZURE_AI_FOUNDRY_API_KEY: opt('AZURE_AI_FOUNDRY_API_KEY'),
  AZURE_AI_FOUNDRY_MODEL_ID: opt('AZURE_AI_FOUNDRY_MODEL_ID'),
  LLM_REASONING_EFFORT: opt('LLM_REASONING_EFFORT'),
};

const files = {
  postgres: {
    POSTGRES_USER: 'postgres',
    POSTGRES_PASSWORD: need('POSTGRES_PASSWORD'),
    IDENTITY_DB_PASSWORD: need('IDENTITY_DB_PASSWORD'),
    CUSTOMER_DB_PASSWORD: need('CUSTOMER_DB_PASSWORD'),
    QUOTE_POLICY_DB_PASSWORD: need('QUOTE_POLICY_DB_PASSWORD'),
    CLAIMS_DB_PASSWORD: need('CLAIMS_DB_PASSWORD'),
    PAYMENTS_DB_PASSWORD: need('PAYMENTS_DB_PASSWORD'),
    NOTIFICATION_DB_PASSWORD: need('NOTIFICATION_DB_PASSWORD'),
    AGENTS_DB_PASSWORD: need('AGENTS_DB_PASSWORD'),
  },
  rabbitmq: { RABBITMQ_DEFAULT_USER: 'insurance', RABBITMQ_DEFAULT_PASS: need('RABBITMQ_PASSWORD') },
  'identity-access': {
    ...serviceEnv,
    SERVICE_NAME: 'identity-access',
    PORT: '4001',
    DATABASE_URL: `postgres://identity:${need('IDENTITY_DB_PASSWORD')}@postgres:5432/identity`,
    OIDC_JWKS_URL: 'http://127.0.0.1:4001/.well-known/jwks.json',
    OIDC_SIGNING_KEYS: need('OIDC_SIGNING_KEYS'),
    OIDC_CLIENT_ID: opt('OIDC_CLIENT_ID', 'insurance-bff'),
    OIDC_CLIENT_SECRET: need('OIDC_CLIENT_SECRET'),
    OIDC_REDIRECT_URIS: `${opt('PUBLIC_BASE_URL', 'http://localhost:3000')}/auth/callback`,
    SEED_PASSWORD: need('SEED_PASSWORD'),
  },
  'customer-product': {
    ...serviceEnv,
    SERVICE_NAME: 'customer-product',
    PORT: '4002',
    DATABASE_URL: `postgres://customer:${need('CUSTOMER_DB_PASSWORD')}@postgres:5432/customer`,
  },
  'quote-policy': {
    ...serviceEnv,
    SERVICE_NAME: 'quote-policy',
    PORT: '4003',
    DATABASE_URL: `postgres://quote_policy:${need('QUOTE_POLICY_DB_PASSWORD')}@postgres:5432/quote_policy`,
    JOBS_ENABLED: 'true',
  },
  claims: {
    ...serviceEnv,
    SERVICE_NAME: 'claims',
    PORT: '4004',
    DATABASE_URL: `postgres://claims:${need('CLAIMS_DB_PASSWORD')}@postgres:5432/claims`,
    ASSESSOR_ENABLED: 'true',
    ...ai,
  },
  'payments-billing': {
    ...serviceEnv,
    SERVICE_NAME: 'payments-billing',
    PORT: '4005',
    DATABASE_URL: `postgres://payments:${need('PAYMENTS_DB_PASSWORD')}@postgres:5432/payments`,
    PAYMENT_PROVIDER: 'mock',
  },
  'notification-document': {
    ...serviceEnv,
    SERVICE_NAME: 'notification-document',
    PORT: '4006',
    DATABASE_URL: `postgres://notification:${need('NOTIFICATION_DB_PASSWORD')}@postgres:5432/notification`,
    EMAIL_PROVIDER: 'mock',
    STORAGE_DIR: '/data/documents',
    DISPATCHER_ENABLED: 'true',
    KB_INDEXER_ENABLED: 'true',
    CLAIM_DOC_ANALYZER_ENABLED: 'true',
    AZURE_STORAGE_CONNECTION_STRING: opt('AZURE_STORAGE_CONNECTION_STRING'),
    AZURE_STORAGE_ACCOUNT_URL: opt('AZURE_STORAGE_ACCOUNT_URL'),
    AZURE_STORAGE_CONTAINER: opt('AZURE_STORAGE_CONTAINER', 'insurance-documents'),
    AZURE_AI_FOUNDRY_EMBEDDING_DEPLOYMENT: opt('AZURE_AI_FOUNDRY_EMBEDDING_DEPLOYMENT'),
    ...ai,
  },
  'ai-agents': {
    ...serviceEnv,
    SERVICE_NAME: 'ai-agents',
    PORT: '4007',
    DATABASE_URL: `postgres://agents:${need('AGENTS_DB_PASSWORD')}@postgres:5432/agents`,
    AGENTS_WORKER_ENABLED: 'true',
    OPENAI_API_KEY: opt('OPENAI_API_KEY'),
    OPENAI_MODEL: opt('OPENAI_MODEL', 'gpt-5-nano'),
    ...ai,
  },
  gateway: {
    SERVICE_NAME: 'gateway',
    NODE_ENV: opt('NODE_ENV', 'development'),
    HOST: '0.0.0.0',
    PORT: '8080',
    LOG_LEVEL: opt('LOG_LEVEL', 'info'),
    PUBLIC_BASE_URL: opt('PUBLIC_BASE_URL', 'http://localhost:3000'),
    OIDC_ISSUER: opt('OIDC_ISSUER', 'http://localhost:3000'),
    OIDC_INTERNAL_URL: 'http://identity-access:4001',
    OIDC_CLIENT_ID: opt('OIDC_CLIENT_ID', 'insurance-bff'),
    OIDC_CLIENT_SECRET: need('OIDC_CLIENT_SECRET'),
    OIDC_AUDIENCE: opt('OIDC_AUDIENCE', 'insurance-api'),
    IDENTITY_URL: 'http://identity-access:4001',
    CUSTOMER_URL: 'http://customer-product:4002',
    QUOTE_URL: 'http://quote-policy:4003',
    CLAIMS_URL: 'http://claims:4004',
    PAYMENTS_URL: 'http://payments-billing:4005',
    NOTIFICATION_URL: 'http://notification-document:4006',
    AGENTS_URL: 'http://ai-agents:4007',
    TRUST_PROXY: '1',
    COOKIE_SECURE: opt('COOKIE_SECURE', 'false'),
    CORS_ORIGINS: opt('CORS_ORIGINS', 'http://localhost:3000'),
    RATE_LIMIT_PER_MINUTE: opt('RATE_LIMIT_PER_MINUTE', '600'),
  },
};

mkdirSync(outDir, { recursive: true });
for (const [name, vars] of Object.entries(files)) {
  for (const [k, v] of Object.entries(vars)) {
    if (/[\r\n]/.test(v)) throw new Error(`${k} contains a newline; --env-file values must be one line`);
  }
  const body =
    Object.entries(vars)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n';
  writeFileSync(join(outDir, `${name}.env`), body, { mode: 0o600 });
  console.log(`wrote .data/docker-run/${name}.env (${Object.keys(vars).length} settings)`);
}
