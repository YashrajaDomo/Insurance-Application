#!/usr/bin/env node
// Docker-free local stack: the six services + gateway in ONE Node process, each with its own PGlite
// database under .data/<service> and a shared in-memory event bus. Good for quick UI work; use
// `npm run up` (docker compose) for the production-like stack.
// Usage: npm run dev   (then run the frontend dev server separately on :5173)
import { register } from 'tsx/esm/api';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

register();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(path.join(root, '.data'), { recursive: true });

// Secrets from .env (if present) are reused; otherwise throwaway dev values are generated for this run only.
const FROM_FILE = [
  'DATA_ENCRYPTION_KEYS',
  'DATA_ENCRYPTION_ACTIVE_KEY',
  'OIDC_SIGNING_KEYS',
  'OIDC_CLIENT_SECRET',
  'SEED_PASSWORD',
  'LOG_LEVEL',
];
const fileEnv = {};
if (existsSync(path.join(root, '.env'))) {
  for (const line of readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m && FROM_FILE.includes(m[1]) && m[2] !== 'CHANGE_ME') fileEnv[m[1]] = m[2].replace(/^'(.*)'$/, '$1');
  }
}
const privateKeyPem = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();
const shared = {
  NODE_ENV: 'development',
  LOG_LEVEL: 'info',
  EVENT_BUS_URL: 'memory',
  SEED_ON_START: 'true',
  OIDC_ISSUER: 'http://localhost:5173',
  OIDC_AUDIENCE: 'insurance-api',
  OIDC_JWKS_URL: 'http://localhost:4001/.well-known/jwks.json',
  OIDC_CLIENT_ID: 'insurance-bff',
  OIDC_CLIENT_SECRET: randomBytes(24).toString('base64url'),
  OIDC_SIGNING_KEYS: JSON.stringify([{ kid: 'dev-local', privateKeyPem }]),
  SEED_PASSWORD: 'Dev-Local-Passw0rd!',
  ...fileEnv,
};

const { InMemoryBroker } = await import(pathToFileURL(path.join(root, 'libs/service-kit/src/index.ts')).href);
const broker = new InMemoryBroker();
const services = [
  [
    'identity-access',
    4001,
    { OIDC_REDIRECT_URIS: 'http://localhost:8080/auth/callback,http://localhost:5173/auth/callback' },
  ],
  ['customer-product', 4002, {}],
  ['quote-policy', 4003, { JOBS_ENABLED: 'true' }],
  ['claims', 4004, {}],
  ['payments-billing', 4005, { PAYMENT_PROVIDER: 'mock' }],
  [
    'notification-document',
    4006,
    { EMAIL_PROVIDER: 'mock', STORAGE_DIR: path.join(root, '.data/documents') },
  ],
];

for (const [name, port, extra] of services) {
  const appFile = path.join(root, 'services', name, 'src/app.ts');
  if (!existsSync(appFile)) {
    console.warn(`skip ${name}: ${path.relative(root, appFile)} not found`);
    continue;
  }
  const { buildService } = await import(pathToFileURL(appFile).href);
  const env = {
    ...shared,
    ...extra,
    SERVICE_NAME: name,
    PORT: String(port),
    DATABASE_URL: `pglite:${path.join(root, '.data', name)}`,
  };
  const { app, runtime } = await buildService({ env, broker });
  runtime.relay.start();
  await app.listen({ host: '127.0.0.1', port });
  console.log(`${name} listening on http://localhost:${port}`);
}

const gatewayEntry = path.join(root, 'gateway/src/app.ts');
if (existsSync(gatewayEntry)) {
  const mod = await import(pathToFileURL(gatewayEntry).href);
  const build = mod.buildGateway ?? mod.buildApp ?? mod.default;
  const urls = Object.fromEntries(
    ['IDENTITY', 'CUSTOMER', 'QUOTE', 'CLAIMS', 'PAYMENTS', 'NOTIFICATION'].map((k, i) => [
      `${k}_URL`,
      `http://localhost:${4001 + i}`,
    ]),
  );
  const env = {
    ...shared,
    ...urls,
    SERVICE_NAME: 'gateway',
    PORT: '8080',
    PUBLIC_BASE_URL: 'http://localhost:5173',
    OIDC_INTERNAL_URL: 'http://localhost:4001',
    COOKIE_SECURE: 'false',
    CORS_ORIGINS: 'http://localhost:5173',
  };
  if (typeof build === 'function') {
    const built = await build({ env });
    const app = built.app ?? built;
    await app.listen({ host: '127.0.0.1', port: 8080 });
    console.log('gateway listening on http://localhost:8080');
  } else {
    console.warn(
      'gateway/src/app.ts has no buildGateway export; start it with `npm run dev --workspace gateway`',
    );
  }
}
console.log(
  '\nSeed users log in with SEED_PASSWORD (from .env, or "Dev-Local-Passw0rd!" when unset). Ctrl+C to stop.',
);
