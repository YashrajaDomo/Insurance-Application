// Boots all seven services and the gateway in one process (PGlite + one in-memory broker) for e2e tests.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { InMemoryBroker, type Db, type OutboxRelay } from '@insurance/service-kit';
/* eslint-disable no-restricted-imports -- the e2e harness is the one place that boots every service together */
import { buildService as buildIdentity } from '../../services/identity-access/src/app.js';
import { buildService as buildCustomer } from '../../services/customer-product/src/app.js';
import { buildService as buildQuote } from '../../services/quote-policy/src/app.js';
import { buildService as buildClaims } from '../../services/claims/src/app.js';
import { buildService as buildPayments } from '../../services/payments-billing/src/app.js';
import { buildService as buildNotification } from '../../services/notification-document/src/app.js';
import { buildService as buildAgents } from '../../services/ai-agents/src/app.js';
import { buildGateway } from '../../gateway/src/app.js';
/* eslint-enable no-restricted-imports */

export type ServiceName =
  'identity' | 'customer' | 'quote' | 'claims' | 'payments' | 'notification' | 'agents';

interface Part {
  app: FastifyInstance;
  runtime: { db: Db; relay: OutboxRelay };
}

export interface Stack {
  /** The gateway: the only URL the tests' browser client talks to. */
  gatewayUrl: string;
  /** Direct service URLs (for debugging; tests go through the gateway). */
  urls: Record<ServiceName, string>;
  broker: InMemoryBroker;
  runtimes: Record<ServiceName, { db: Db; relay: OutboxRelay }>;
  seedPassword: string;
  /** Publish every outbox, deliver every event and send every notification until nothing moves. */
  settle(): Promise<void>;
  /** Background AI workers, run on demand (no AI configured: documents are not_analyzed, assessments rules-only). */
  workers: {
    analyzeDocuments(): Promise<number>;
    assessClaims(): Promise<number>;
    runAgents(): Promise<number>;
  };
  /** Internal: everything that must be closed by stopStack(). */
  close(): Promise<void>;
}

/** Asks the OS for a free port (the gateway URL must be known before identity is built). */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function listen(app: FastifyInstance, port = 0): Promise<string> {
  await app.listen({ host: '127.0.0.1', port });
  return `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

export async function startStack(): Promise<Stack> {
  const broker = new InMemoryBroker();
  const gatewayPort = await freePort();
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;
  const seedPassword = `Seed-${randomBytes(12).toString('base64url')}-7a`;
  const clientSecret = randomBytes(32).toString('base64url');
  const storageDir = mkdtempSync(path.join(tmpdir(), 'insurance-e2e-'));

  const common = {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    HOST: '127.0.0.1',
    PORT: '0',
    DATABASE_URL: 'pglite:memory',
    EVENT_BUS_URL: 'memory',
    OIDC_ISSUER: gatewayUrl,
    OIDC_AUDIENCE: 'insurance-api',
    SEED_ON_START: 'true',
    SEED_PASSWORD: seedPassword,
    RATE_LIMIT_PER_MINUTE: '100000',
  };

  // 1. identity-access first: every other service fetches its JWKS over HTTP.
  const identity: Part = await buildIdentity({
    broker,
    env: {
      ...common,
      SERVICE_NAME: 'identity-access',
      OIDC_CLIENT_SECRET: clientSecret,
      OIDC_REDIRECT_URIS: `${gatewayUrl}/auth/callback`,
      LOGIN_RATE_LIMIT_PER_MINUTE: '100000',
      REGISTRATION_RATE_LIMIT_PER_MINUTE: '100000',
    },
  });
  const identityUrl = await listen(identity.app);

  // 2. The six other services verify tokens against identity's JWKS.
  const envFor = (name: string, extra: Record<string, string> = {}) => ({
    ...common,
    SERVICE_NAME: name,
    OIDC_JWKS_URL: `${identityUrl}/.well-known/jwks.json`,
    ...extra,
  });
  const customer: Part = await buildCustomer({ broker, env: envFor('customer-product') });
  const quote: Part = await buildQuote({ broker, env: envFor('quote-policy') });
  const claims = await buildClaims({ broker, env: envFor('claims') });
  const payments: Part = await buildPayments({
    broker,
    env: envFor('payments-billing', { PAYMENT_PROVIDER: 'mock' }),
  });
  const notification = await buildNotification({
    broker,
    env: envFor('notification-document', { EMAIL_PROVIDER: 'mock', STORAGE_DIR: storageDir }),
  });
  // No AI model in e2e: the LangGraph agents run in rules-only / basic mode.
  const agents = await buildAgents({
    broker,
    env: envFor('ai-agents', { FRAUD_START_DELAY_MS: '0' }),
    model: null,
  });

  const parts: Record<ServiceName, Part> = {
    identity,
    customer,
    quote,
    claims,
    payments,
    notification,
    agents,
  };
  const urls = { identity: identityUrl } as Record<ServiceName, string>;
  for (const name of ['customer', 'quote', 'claims', 'payments', 'notification', 'agents'] as const) {
    urls[name] = await listen(parts[name].app);
  }

  // 3. The gateway: public URL = issuer, so /oauth/* goes through it.
  const gateway = await buildGateway({
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      HOST: '127.0.0.1',
      PORT: String(gatewayPort),
      PUBLIC_BASE_URL: gatewayUrl,
      OIDC_ISSUER: gatewayUrl,
      OIDC_INTERNAL_URL: identityUrl,
      OIDC_CLIENT_SECRET: clientSecret,
      IDENTITY_URL: urls.identity,
      CUSTOMER_URL: urls.customer,
      QUOTE_URL: urls.quote,
      CLAIMS_URL: urls.claims,
      PAYMENTS_URL: urls.payments,
      NOTIFICATION_URL: urls.notification,
      AGENTS_URL: urls.agents,
      COOKIE_SECURE: 'false',
      RATE_LIMIT_PER_MINUTE: '100000',
      RATE_LIMIT_AUTH_PER_MINUTE: '100000',
    },
  });
  await listen(gateway, gatewayPort);

  const runtimes = Object.fromEntries(
    Object.entries(parts).map(([name, part]) => [name, part.runtime]),
  ) as Stack['runtimes'];

  async function settle() {
    for (let round = 0; round < 100; round++) {
      let moved = 0;
      for (const runtime of Object.values(runtimes)) moved += await runtime.relay.flush();
      await broker.drain();
      moved += await notification.dispatcher.flush();
      if (moved === 0) return;
    }
    throw new Error('settle(): events were still flowing after 100 rounds');
  }

  async function close() {
    await gateway.close();
    for (const part of Object.values(parts)) {
      await part.app.close();
      await part.runtime.db.close();
    }
    rmSync(storageDir, { recursive: true, force: true });
  }

  // Seed events (users, products) are only in the outboxes so far: deliver them now.
  await settle();
  const workers = {
    analyzeDocuments: () => notification.docAnalyzer.runOnce(),
    assessClaims: () => claims.assessor.runOnce(),
    runAgents: () => agents.worker.runOnce(),
  };
  return { gatewayUrl, urls, broker, runtimes, seedPassword, settle, workers, close };
}

export async function stopStack(stack: Stack | undefined): Promise<void> {
  await stack?.close();
}
