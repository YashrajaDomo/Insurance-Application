// Test helpers: fake upstream services, a fake OIDC provider (identity-access stand-in)
// and a login() helper that drives /auth/login -> provider -> /auth/callback through the gateway.
import { createHash, randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createTestAuth, type TestAuth } from '@insurance/service-kit/testing';
import type { Role } from '@insurance/service-kit';
import { SERVICES, type Service } from '../src/routing.js';

export const PUBLIC_BASE_URL = 'http://localhost:3000';
export const CLIENT_ID = 'insurance-web';
export const CLIENT_SECRET = 'test-client-secret-0123456789abcdef';

export interface SeenRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  bodyBytes: number;
}

/** One echo server per service. Records every request; /slow paths answer after 1.5 s. */
export async function startUpstreams() {
  const seen: Record<string, SeenRequest[]> = {};
  const servers: FastifyInstance[] = [];
  const urls = {} as Record<Service, string>;
  for (const name of SERVICES) {
    seen[name] = [];
    const app = Fastify();
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 50 * 1024 * 1024 }, (_r, body, done) =>
      done(null, body),
    );
    app.get('/health/ready', async () => ({ status: 'ok' }));
    app.all('/*', async (req, reply) => {
      seen[name]!.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        bodyBytes: Buffer.isBuffer(req.body) ? req.body.length : 0,
      });
      if (req.url.includes('/slow')) await new Promise((r) => setTimeout(r, 1500));
      void reply
        .header('set-cookie', 'upstream=leak; Path=/')
        .header('x-internal-secret', 'leak')
        .header('etag', '"3"')
        .header('x-correlation-id', String(req.headers['x-correlation-id'] ?? ''));
      if (req.url.includes('/content')) {
        return reply
          .header('content-type', 'application/pdf')
          .header('content-disposition', 'attachment; filename="policy.pdf"')
          .header('x-content-type-options', 'nosniff')
          .send(Buffer.from('%PDF-1.7 fake'));
      }
      if (req.url.includes('/replayed')) void reply.header('idempotent-replayed', 'true');
      return { service: name, method: req.method, url: req.url };
    });
    urls[name] = await app.listen({ port: 0, host: '127.0.0.1' });
    servers.push(app);
  }
  return {
    urls,
    seen,
    last: (s: Service) => seen[s]!.at(-1),
    reset: () => SERVICES.forEach((s) => (seen[s] = [])),
    close: async () => {
      servers.forEach((s) => s.server.closeAllConnections());
      await Promise.all(servers.map((s) => s.close()));
    },
  };
}
export type Upstreams = Awaited<ReturnType<typeof startUpstreams>>;

interface CodeGrant {
  user: { userId: string; role: Role; email: string; name: string };
  nonce: string;
  codeChallenge: string;
  redirectUri: string;
}

/** Fake identity-access OIDC endpoints: authorize (auto-approve), token, revoke, JWKS, login page. */
export async function startOidcProvider() {
  const auth: TestAuth = await createTestAuth();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const idJwk = { ...(await exportJWK(publicKey)), kid: 'id-key', alg: 'RS256', use: 'sig' };
  const codes = new Map<string, CodeGrant>();
  /** refresh token -> { user, used } (reuse of a used token is rejected like real rotation). */
  const refreshTokens = new Map<string, { user: CodeGrant['user']; used: boolean }>();
  const state = {
    accessTtl: '5m',
    tokenCalls: [] as Record<string, string>[],
    revoked: [] as string[],
    failRefresh: false,
    nextUser: {
      userId: '11111111-1111-4111-8111-111111111111',
      role: 'client' as Role,
      email: 'c@example.com',
      name: 'Cara Client',
    },
    idTokenOverrides: {} as Record<string, unknown>,
  };

  const issue = async (user: CodeGrant['user'], nonce?: string) => {
    const refresh = randomBytes(24).toString('base64url');
    refreshTokens.set(refresh, { user, used: false });
    const id_token = nonce
      ? await new SignJWT({
          nonce,
          role: user.role,
          email: user.email,
          name: user.name,
          ...state.idTokenOverrides,
        })
          .setProtectedHeader({ alg: 'RS256', kid: 'id-key' })
          .setSubject(user.userId)
          .setIssuer(PUBLIC_BASE_URL)
          .setAudience(CLIENT_ID)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey)
      : undefined;
    return {
      access_token: await auth.token(user, { expiresIn: state.accessTtl }),
      refresh_token: refresh,
      token_type: 'Bearer',
      expires_in: 300,
      ...(id_token ? { id_token } : {}),
    };
  };

  const app = Fastify();
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );
  app.get('/health/ready', async () => ({ status: 'ok' }));
  app.get('/.well-known/jwks.json', async () => ({ keys: [idJwk, ...auth.jwks.keys] }));
  app.get('/.well-known/openid-configuration', async () => ({ issuer: PUBLIC_BASE_URL }));
  app.get('/oauth/login', async (_req, reply) =>
    reply
      .header('set-cookie', 'idp_csrf=abc; Path=/oauth; HttpOnly')
      .type('text/html')
      .send('<form method="post"></form>'),
  );
  app.post('/oauth/login', async (req, reply) => {
    void reply.header('x-seen-cookie', String(req.headers.cookie ?? ''));
    // An internal absolute URL, which the gateway must rewrite to the public origin.
    return reply.redirect(`http://${req.headers.host}/oauth/authorize?resume=1`, 302);
  });
  app.post('/oauth/token', async (req, reply) => {
    const form = req.body as Record<string, string>;
    state.tokenCalls.push(form);
    const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
    if (req.headers.authorization !== `Basic ${basic}`)
      return reply.status(401).send({ error: 'invalid_client' });
    if (form['grant_type'] === 'authorization_code') {
      const grant = codes.get(form['code'] ?? '');
      codes.delete(form['code'] ?? '');
      const challenge = createHash('sha256')
        .update(form['code_verifier'] ?? '')
        .digest('base64url');
      if (!grant || grant.codeChallenge !== challenge || grant.redirectUri !== form['redirect_uri']) {
        return reply.status(400).send({ error: 'invalid_grant' });
      }
      return issue(grant.user, grant.nonce);
    }
    if (form['grant_type'] === 'refresh_token') {
      const entry = refreshTokens.get(form['refresh_token'] ?? '');
      if (state.failRefresh || !entry || entry.used)
        return reply.status(400).send({ error: 'invalid_grant' });
      entry.used = true;
      return issue(entry.user);
    }
    return reply.status(400).send({ error: 'unsupported_grant_type' });
  });
  app.post('/oauth/revoke', async (req) => {
    state.revoked.push((req.body as Record<string, string>)['token'] ?? '');
    return {};
  });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });

  return {
    url,
    state,
    /** What the identity login page does after the user signs in: returns a code for the authorize request. */
    approve(authorizeUrl: string): { code: string; state: string } {
      const u = new URL(authorizeUrl);
      const p = u.searchParams;
      const code = randomBytes(16).toString('base64url');
      codes.set(code, {
        user: { ...state.nextUser },
        nonce: p.get('nonce')!,
        codeChallenge: p.get('code_challenge')!,
        redirectUri: p.get('redirect_uri')!,
      });
      return { code, state: p.get('state')! };
    },
    close: () => app.close(),
  };
}
export type OidcProvider = Awaited<ReturnType<typeof startOidcProvider>>;

export function gatewayEnv(
  up: Upstreams,
  idp: OidcProvider,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    PUBLIC_BASE_URL,
    OIDC_INTERNAL_URL: idp.url,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
    IDENTITY_URL: up.urls.identity,
    CUSTOMER_URL: up.urls.customer,
    QUOTE_URL: up.urls.quote,
    CLAIMS_URL: up.urls.claims,
    PAYMENTS_URL: up.urls.payments,
    NOTIFICATION_URL: up.urls.notification,
    AGENTS_URL: up.urls.agents,
    COOKIE_SECURE: 'false',
    RATE_LIMIT_AUTH_PER_MINUTE: '1000',
    UPSTREAM_TIMEOUT_MS: '500',
    ...extra,
  };
}

/** Reads one cookie value out of a set-cookie header list. */
export function cookieFrom(setCookie: string | string[] | undefined, name: string): string | undefined {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of list) {
    const [pair] = c.split(';');
    const i = pair!.indexOf('=');
    if (pair!.slice(0, i) === name) return pair!.slice(i + 1);
  }
  return undefined;
}

/** Full browser login through the gateway. Returns the session cookie header and CSRF token. */
export async function login(app: FastifyInstance, idp: OidcProvider, returnTo = '/dashboard') {
  const start = await app.inject({
    method: 'GET',
    url: `/auth/login?returnTo=${encodeURIComponent(returnTo)}`,
  });
  const loginCookie = cookieFrom(start.headers['set-cookie'], 'insure_login')!;
  const { code, state } = idp.approve(String(start.headers.location));
  const cb = await app.inject({
    method: 'GET',
    url: `/auth/callback?code=${code}&state=${state}`,
    headers: { cookie: `insure_login=${loginCookie}` },
  });
  const sid = cookieFrom(cb.headers['set-cookie'], 'insure_sid');
  if (!sid) throw new Error(`login failed: ${cb.statusCode} ${String(cb.headers.location)}`);
  const cookie = `insure_sid=${sid}`;
  const session = (await app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).json() as {
    csrfToken: string;
  };
  return { cookie, csrf: session.csrfToken, sid, callback: cb };
}
