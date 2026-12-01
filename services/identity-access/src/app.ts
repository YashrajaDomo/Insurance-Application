// Builds the identity-access service: runtime, HTTP app, OIDC provider and /v1 routes (no listen, no relay start).
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import formbody from '@fastify/formbody';
import {
  bootRuntime,
  createHttpService,
  type InMemoryBroker,
  type Principal,
  type Runtime,
  type TokenVerifier,
} from '@insurance/service-kit';
import { configShape, type Config } from './config.js';
import { loadClient } from './oidc/client.js';
import { loadSigningKeys, localVerifier } from './oidc/keys.js';
import { csrfKey } from './oidc/login-csrf.js';
import { registerAdminReadRoutes } from './routes/admin-reads.js';
import { registerAssignmentRoutes } from './routes/assignments.js';
import { registerMeRoutes } from './routes/me.js';
import { registerAuthorizeRoutes } from './routes/oauth-authorize.js';
import { registerTokenRoutes } from './routes/oauth-token.js';
import { registerDiscoveryRoutes } from './routes/oidc-discovery.js';
import { registerUserRoutes } from './routes/users.js';
import { seed } from './seed.js';

export async function buildService(
  opts: { env?: Record<string, string | undefined>; broker?: InMemoryBroker; verifier?: TokenVerifier } = {},
): Promise<{ app: FastifyInstance; runtime: Runtime<Config> }> {
  // Until the signing keys are loaded (they need the parsed config) /v1 tokens are checked by this placeholder,
  // which delegates to the local JWKS verifier: identity-access never fetches its own JWKS over HTTP.
  // The parsed runtime config is needed before identity's JWKS verifier can be initialized.
  // eslint-disable-next-line prefer-const
  let ownVerifier: TokenVerifier | undefined;
  const delegatingVerifier: TokenVerifier = {
    verify: (token: string): Promise<Principal> => ownVerifier!.verify(token),
  };

  const runtime = (await bootRuntime({
    configShape,
    migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.broker ? { broker: opts.broker } : {}),
    verifier: opts.verifier ?? delegatingVerifier,
  })) as Runtime<Config>;
  const { config, logger, db } = runtime;

  const keys = loadSigningKeys(config, logger);
  ownVerifier = localVerifier(keys, config);
  const client = loadClient(config, logger);

  const app = await createHttpService({
    name: config.SERVICE_NAME,
    logger,
    db,
    bus: runtime.bus,
    verifier: runtime.verifier,
    rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
    publicPaths: ['/oauth', '/.well-known', '/v1/registrations'],
  });
  await app.register(formbody, { bodyLimit: 16 * 1024 });

  const oidc = { config, db, keys, client, csrfKey: csrfKey(keys), ownVerifier };
  registerDiscoveryRoutes(app, oidc);
  registerAuthorizeRoutes(app, oidc);
  registerTokenRoutes(app, oidc);
  registerMeRoutes(app, db, config);
  registerUserRoutes(app, db);
  registerAssignmentRoutes(app, db);
  registerAdminReadRoutes(app, db);

  // identity-access consumes no events: it is the system of record for identities.

  if (config.SEED_ON_START === 'true') {
    const inserted = await seed(db, config);
    logger.info({ inserted }, 'seed complete');
  }
  return { app, runtime };
}
