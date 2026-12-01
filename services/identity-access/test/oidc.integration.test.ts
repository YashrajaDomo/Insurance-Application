// OIDC provider end to end through app.inject: authorize + PKCE, tokens, refresh rotation, reuse detection,
// revoke, lockout, suspended users and request validation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, decodeJwt, jwtVerify, type JWK } from 'jose';
import { InMemoryBroker, type Runtime } from '@insurance/service-kit';
import { TEST_AUDIENCE, TEST_ISSUER } from '@insurance/service-kit/testing';
import type { FastifyInstance } from 'fastify';
import { buildService } from '../src/app.js';
import type { Config } from '../src/config.js';
import {
  authorizeQuery,
  basicAuth,
  CLIENT_ID,
  CLIENT_SECRET,
  IDS,
  login,
  newPkce,
  openLoginForm,
  REDIRECT_URI,
  SEED_PASSWORD,
  serviceEnv,
  signIn,
  tokenRequest,
} from './helpers.js';

let app: FastifyInstance;
let runtime: Runtime<Config>;

beforeAll(async () => {
  ({ app, runtime } = await buildService({ env: serviceEnv(), broker: new InMemoryBroker() }));
});
afterAll(async () => {
  await app.close();
  await runtime.db.close();
});

const auditCount = async (action: string, resourceId: string) =>
  Number(
    (
      await runtime.db.one<{ n: string }>(
        'SELECT count(*) AS n FROM audit_log WHERE action = $1 AND resource_id = $2',
        [action, resourceId],
      )
    )?.n,
  );

describe('OIDC discovery', () => {
  it('[AC-IAM-02] publishes discovery metadata and the JWKS without authentication', async () => {
    const disc = await app.inject({ method: 'GET', url: '/.well-known/openid-configuration' });
    expect(disc.statusCode).toBe(200);
    expect(disc.json()).toMatchObject({
      issuer: TEST_ISSUER,
      token_endpoint: `${TEST_ISSUER}/oauth/token`,
      code_challenge_methods_supported: ['S256'],
      response_types_supported: ['code'],
    });
    const jwks = await app.inject({ method: 'GET', url: '/.well-known/jwks.json' });
    expect(jwks.statusCode).toBe(200);
    const key = jwks.json().keys[0];
    expect(key).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig' });
    expect(key.d).toBeUndefined();
  });
});

describe('authorization code + PKCE flow', () => {
  it('[AC-IAM-02][AC-IAM-03][AC-IAM-06] authorize -> login -> code -> tokens -> /v1/me -> refresh rotation -> reuse detection -> revoke', async () => {
    // 1. Login form.
    const pkce = newPkce();
    const form = await openLoginForm(app, authorizeQuery({}, pkce.challenge));
    expect(form.res.statusCode).toBe(200);
    expect(form.res.headers['content-type']).toContain('text/html');
    const csp = String(form.res.headers['content-security-policy']);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("style-src 'sha256-");
    expect(csp).not.toContain('unsafe-inline');
    expect(String(form.res.headers['set-cookie'])).toMatch(/HttpOnly; SameSite=Strict/);
    expect(form.res.body).toContain('action="authorize"');
    expect(form.csrf).not.toBe('');

    // 2. Credentials -> redirect with code + state.
    const { res, location, code } = await login(app, 'Carol.Client@insure.local', SEED_PASSWORD, pkce);
    expect(res.statusCode).toBe(302);
    expect(location!.origin + location!.pathname).toBe(REDIRECT_URI);
    expect(location!.searchParams.get('state')).toBe('state-1234567890');
    expect(code).toBeTruthy();
    const stored = await runtime.db.query('SELECT 1 FROM authorization_codes WHERE code_hash = $1', [code]);
    expect(stored).toHaveLength(0); // stored hashed only
    expect(await auditCount('LOGIN_SUCCEEDED', IDS.carol)).toBeGreaterThan(0);

    // 3. Code -> tokens.
    const tokenRes = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code: code!,
      redirect_uri: REDIRECT_URI,
      code_verifier: pkce.verifier,
    });
    expect(tokenRes.statusCode).toBe(200);
    expect(tokenRes.headers['cache-control']).toBe('no-store');
    const tokens = tokenRes.json();
    expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 300 });

    const jwks = createLocalJWKSet(
      (await app.inject({ method: 'GET', url: '/.well-known/jwks.json' })).json() as { keys: JWK[] },
    );
    const { payload: access } = await jwtVerify(tokens.access_token, jwks, {
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
    });
    expect(access).toMatchObject({
      sub: IDS.carol,
      role: 'client',
      email: 'carol.client@insure.local',
      token_use: 'access',
    });
    expect(access.exp! - access.iat!).toBe(300);
    expect(access.jti).toBeTruthy();
    const { payload: id } = await jwtVerify(tokens.id_token, jwks, {
      issuer: TEST_ISSUER,
      audience: CLIENT_ID,
    });
    expect(id).toMatchObject({
      sub: IDS.carol,
      nonce: 'nonce-1234567890',
      email: 'carol.client@insure.local',
      role: 'client',
      name: 'Carol Client',
    });

    // 4. Access token works on /v1/me and /oauth/userinfo.
    const me = await app.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ id: IDS.carol, role: 'client' });
    const info = await app.inject({
      method: 'GET',
      url: '/oauth/userinfo',
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(info.json()).toEqual({
      sub: IDS.carol,
      email: 'carol.client@insure.local',
      name: 'Carol Client',
      role: 'client',
    });

    // 5. Refresh rotates.
    const r1 = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
    expect(r1.statusCode).toBe(200);
    const rotated = r1.json();
    expect(rotated.refresh_token).not.toBe(tokens.refresh_token);
    expect(decodeJwt(rotated.access_token).sub).toBe(IDS.carol);

    // 6. Reusing the old refresh token revokes the whole family (including the rotated token).
    const reuse = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
    });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json()).toEqual({ error: 'invalid_grant', error_description: 'Invalid refresh token' });
    const afterReuse = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: rotated.refresh_token,
    });
    expect(afterReuse.json().error).toBe('invalid_grant');
    expect(await auditCount('REFRESH_TOKEN_REUSE', IDS.carol)).toBe(1);

    // 7. Revoke (logout) kills a fresh family.
    const second = await signIn(app, 'carol.client@insure.local');
    const revoke = await app.inject({
      method: 'POST',
      url: '/oauth/revoke',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basicAuth() },
      payload: new URLSearchParams({
        token: second.refresh_token,
        token_type_hint: 'refresh_token',
      }).toString(),
    });
    expect(revoke.statusCode).toBe(200);
    const afterRevoke = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: second.refresh_token,
    });
    expect(afterRevoke.json().error).toBe('invalid_grant');
  });

  it('[AC-IAM-03] authorization codes are single use; a replayed code revokes the tokens it produced', async () => {
    const { code, verifier } = await login(app, 'dave.client@insure.local', SEED_PASSWORD);
    const form = {
      grant_type: 'authorization_code',
      code: code!,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    };
    const first = await tokenRequest(app, form);
    expect(first.statusCode).toBe(200);
    const replay = await tokenRequest(app, form);
    expect(replay.json().error).toBe('invalid_grant');
    const refresh = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: first.json().refresh_token,
    });
    expect(refresh.json().error).toBe('invalid_grant');
  });

  it('[AC-IAM-02] rejects a wrong PKCE verifier, a different redirect_uri and an expired code', async () => {
    const a = await login(app, 'dave.client@insure.local', SEED_PASSWORD);
    const wrongVerifier = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code: a.code!,
      redirect_uri: REDIRECT_URI,
      code_verifier: newPkce().verifier,
    });
    expect(wrongVerifier.json()).toMatchObject({
      error: 'invalid_grant',
      error_description: 'PKCE verification failed',
    });

    const b = await login(app, 'dave.client@insure.local', SEED_PASSWORD);
    const wrongRedirect = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code: b.code!,
      redirect_uri: 'https://evil.test/cb',
      code_verifier: b.verifier,
    });
    expect(wrongRedirect.json().error).toBe('invalid_grant');

    const c = await login(app, 'dave.client@insure.local', SEED_PASSWORD);
    await runtime.db.query(
      `UPDATE authorization_codes SET expires_at = now() - interval '1 second' WHERE consumed_at IS NULL`,
    );
    const expired = await tokenRequest(app, {
      grant_type: 'authorization_code',
      code: c.code!,
      redirect_uri: REDIRECT_URI,
      code_verifier: c.verifier,
    });
    expect(expired.json()).toMatchObject({
      error: 'invalid_grant',
      error_description: 'Authorization code expired',
    });
  });

  it('[AC-IAM-02] authenticates the client (basic and post) and uses the OAuth error format', async () => {
    const wrongSecret = await tokenRequest(
      app,
      { grant_type: 'refresh_token', refresh_token: 'x' },
      basicAuth('wrong-secret-value'),
    );
    expect(wrongSecret.statusCode).toBe(401);
    expect(wrongSecret.json().error).toBe('invalid_client');
    expect(wrongSecret.headers['www-authenticate']).toContain('Basic');

    const noAuth = await tokenRequest(app, { grant_type: 'refresh_token', refresh_token: 'x' }, null);
    expect(noAuth.statusCode).toBe(401);

    const viaPost = await tokenRequest(
      app,
      {
        grant_type: 'refresh_token',
        refresh_token: 'unknown',
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      },
      null,
    );
    expect(viaPost.statusCode).toBe(400);
    expect(viaPost.json().error).toBe('invalid_grant');

    const badGrant = await tokenRequest(app, { grant_type: 'password' });
    expect(badGrant.json().error).toBe('unsupported_grant_type');

    const json = await app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: { authorization: basicAuth(), 'content-type': 'application/xml' },
      payload: '<x/>',
    });
    expect(json.statusCode).toBe(400);
    expect(json.json().error).toBe('invalid_request');
  });

  it('[AC-IAM-02] userinfo rejects missing or invalid tokens', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/oauth/userinfo',
      headers: { authorization: 'Bearer nope' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('invalid_token');
    expect(res.headers['www-authenticate']).toContain('invalid_token');
  });
});

describe('authorize request validation', () => {
  it('[AC-IAM-02] unknown client or unregistered redirect_uri shows an error page and never redirects', async () => {
    for (const q of [
      authorizeQuery({ client_id: 'evil' }),
      authorizeQuery({ redirect_uri: 'https://evil.test/cb' }),
      authorizeQuery({ redirect_uri: `${REDIRECT_URI}/x` }),
    ]) {
      const res = await app.inject({ method: 'GET', url: '/oauth/authorize', query: q });
      expect(res.statusCode).toBe(400);
      expect(res.headers.location).toBeUndefined();
    }
  });

  it('[AC-IAM-02] non-S256 PKCE, a missing challenge or another response_type redirect back with an error and state', async () => {
    const cases: [Record<string, string>, string][] = [
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge: 'short' }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ nonce: '' }, 'invalid_request'],
      [{ scope: 'admin' }, 'invalid_scope'],
    ];
    for (const [override, error] of cases) {
      const res = await app.inject({
        method: 'GET',
        url: '/oauth/authorize',
        query: authorizeQuery(override),
      });
      expect(res.statusCode).toBe(302);
      const loc = new URL(String(res.headers.location));
      expect(loc.searchParams.get('error')).toBe(error);
      expect(loc.searchParams.get('state')).toBe('state-1234567890');
    }
  });

  it('[AC-IAM-02] escapes reflected parameters in the login page', async () => {
    const form = await openLoginForm(app, authorizeQuery({ state: '"><script>alert(1)</script>' }));
    expect(form.res.statusCode).toBe(200);
    expect(form.res.body).not.toContain('<script>');
    expect(form.res.body).toContain('&quot;&gt;&lt;script&gt;');
  });

  it('[AC-IAM-02] a login POST without the CSRF cookie is rejected and issues no code', async () => {
    const query = authorizeQuery();
    const form = await openLoginForm(app, query);
    const res = await app.inject({
      method: 'POST',
      url: '/oauth/authorize',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({
        ...query,
        csrf: form.csrf,
        email: 'carol.client@insure.local',
        password: SEED_PASSWORD,
      }).toString(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.headers.location).toBeUndefined();
  });

  it('[AC-IAM-04] wrong password and unknown email get the same generic error', async () => {
    const wrong = await login(app, 'erin.client@insure.local', 'Wrong-Passw0rd!');
    const unknown = await login(app, 'nobody@insure.local', 'Wrong-Passw0rd!');
    expect(wrong.res.statusCode).toBe(401);
    expect(unknown.res.statusCode).toBe(401);
    expect(wrong.res.body).toContain('Invalid email or password.');
    expect(unknown.res.body).toContain('Invalid email or password.');
    expect(await auditCount('LOGIN_FAILED', IDS.erin)).toBeGreaterThan(0);
    await runtime.db.query('UPDATE users SET failed_login_count = 0 WHERE id = $1', [IDS.erin]);
  });
});

describe('lockout and account status', () => {
  it('[AC-IAM-04] 5 consecutive failures lock the account for 15 minutes with a SECURITY_LOCKOUT audit', async () => {
    for (let i = 0; i < 5; i++)
      expect((await login(app, 'bob.agent@insure.local', 'Wrong-Passw0rd!')).res.statusCode).toBe(401);
    expect(await auditCount('SECURITY_LOCKOUT', IDS.bob)).toBe(1);
    const row = await runtime.db.one<{ locked_until: Date }>('SELECT locked_until FROM users WHERE id = $1', [
      IDS.bob,
    ]);
    const minutes = (new Date(row!.locked_until).getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);

    // Even the right password fails while locked.
    const locked = await login(app, 'bob.agent@insure.local', SEED_PASSWORD);
    expect(locked.res.statusCode).toBe(401);
    expect(locked.code).toBeUndefined();

    // After the lock expires the right password works again.
    await runtime.db.query(`UPDATE users SET locked_until = now() - interval '1 second' WHERE id = $1`, [
      IDS.bob,
    ]);
    expect((await login(app, 'bob.agent@insure.local', SEED_PASSWORD)).code).toBeTruthy();
  });

  it('[AC-IAM-05] a suspended user cannot sign in even with the right password', async () => {
    const res = await login(app, 'sam.suspended@insure.local', SEED_PASSWORD);
    expect(res.res.statusCode).toBe(401);
    expect(res.code).toBeUndefined();
  });

  it('[AC-IAM-05][AC-AUTHZ-01] suspending a user blocks refresh and rejects the still-valid access token', async () => {
    const admin = await signIn(app, 'admin@insure.local');
    const alice = await signIn(app, 'alice.agent@insure.local');
    const suspend = await app.inject({
      method: 'POST',
      url: `/v1/users/${IDS.alice}/status`,
      headers: { authorization: `Bearer ${admin.access_token}` },
      payload: { status: 'suspended', reason: 'investigation' },
    });
    expect(suspend.statusCode).toBe(200);
    const me = await app.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${alice.access_token}` },
    });
    expect(me.statusCode).toBe(403);
    const refresh = await tokenRequest(app, {
      grant_type: 'refresh_token',
      refresh_token: alice.refresh_token,
    });
    expect(refresh.json().error).toBe('invalid_grant');
    const info = await app.inject({
      method: 'GET',
      url: '/oauth/userinfo',
      headers: { authorization: `Bearer ${alice.access_token}` },
    });
    expect(info.statusCode).toBe(401);
    await app.inject({
      method: 'POST',
      url: `/v1/users/${IDS.alice}/status`,
      headers: { authorization: `Bearer ${admin.access_token}` },
      payload: { status: 'active', reason: 'cleared' },
    });
  });
});

describe('rate limits', () => {
  it('[AC-IAM-01][AC-IAM-04] registration and login submissions are rate limited per IP', async () => {
    const limited = await buildService({
      env: serviceEnv({
        REGISTRATION_RATE_LIMIT_PER_MINUTE: '2',
        LOGIN_RATE_LIMIT_PER_MINUTE: '2',
        SEED_ON_START: 'false',
      }),
      broker: new InMemoryBroker(),
    });
    try {
      const register = (i: number) =>
        limited.app.inject({
          method: 'POST',
          url: '/v1/registrations',
          payload: { email: `x${i}@ex.test`, password: 'short', displayName: 'X' },
        });
      expect((await register(1)).statusCode).toBe(400);
      expect((await register(2)).statusCode).toBe(400);
      expect((await register(3)).statusCode).toBe(429);
      const statuses = [];
      for (let i = 0; i < 3; i++)
        statuses.push((await login(limited.app, 'a@b.test', 'Wrong-Passw0rd!')).res.statusCode);
      expect(statuses).toEqual([401, 401, 429]);
    } finally {
      await limited.app.close();
      await limited.runtime.db.close();
    }
  });
});
