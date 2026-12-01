// BFF login/session/refresh/logout flow against a fake OIDC provider and fake upstreams.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { decodeJwt } from 'jose';
import { buildGateway } from '../src/app.js';
import { MemorySessionStore } from '../src/session-store.js';
import {
  CLIENT_ID,
  CLIENT_SECRET,
  cookieFrom,
  gatewayEnv,
  login,
  PUBLIC_BASE_URL,
  startOidcProvider,
  startUpstreams,
  type OidcProvider,
  type Upstreams,
} from './fakes.js';

let up: Upstreams;
let idp: OidcProvider;
let app: FastifyInstance;

beforeAll(async () => {
  up = await startUpstreams();
  idp = await startOidcProvider();
  app = await buildGateway({ env: gatewayEnv(up, idp) });
});
afterAll(async () => {
  await app.close();
  await idp.close();
  await up.close();
});
beforeEach(() => {
  up.reset();
  idp.state.accessTtl = '5m';
  idp.state.failRefresh = false;
  idp.state.idTokenOverrides = {};
  idp.state.tokenCalls.length = 0;
});

describe('login', () => {
  it('[AC-IAM-02] /auth/login redirects to the authorize endpoint with code + PKCE S256, state and nonce', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/login?returnTo=/claims' });
    expect(res.statusCode).toBe(302);
    const loc = new URL(String(res.headers.location));
    expect(`${loc.origin}${loc.pathname}`).toBe(`${PUBLIC_BASE_URL}/oauth/authorize`);
    const p = loc.searchParams;
    expect(p.get('response_type')).toBe('code');
    expect(p.get('client_id')).toBe(CLIENT_ID);
    expect(p.get('redirect_uri')).toBe(`${PUBLIC_BASE_URL}/auth/callback`);
    expect(p.get('code_challenge_method')).toBe('S256');
    expect(p.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(p.get('state')!.length).toBeGreaterThanOrEqual(43);
    expect(p.get('nonce')!.length).toBeGreaterThanOrEqual(43);
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/insure_login=/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
  });

  it('[AC-IAM-02] full login creates an HttpOnly session cookie and never exposes tokens to the browser', async () => {
    const { cookie, callback } = await login(app, idp, '/policies?tab=active');
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`${PUBLIC_BASE_URL}/policies?tab=active`);
    const sidCookie = (callback.headers['set-cookie'] as string[]).find((c) => c.startsWith('insure_sid='))!;
    expect(sidCookie).toMatch(/HttpOnly/);
    expect(sidCookie).toMatch(/SameSite=Lax/);
    expect(sidCookie).toMatch(/Path=\//);
    expect(cookieFrom(callback.headers['set-cookie'], 'insure_sid')).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256-bit id

    // Code exchange used client_secret_basic and the PKCE verifier.
    const exchange = idp.state.tokenCalls.find((c) => c['grant_type'] === 'authorization_code')!;
    expect(exchange['code_verifier']).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(exchange)).not.toContain(CLIENT_SECRET); // secret only in the Basic header

    const session = await app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } });
    expect(session.json()).toEqual({
      authenticated: true,
      user: { id: idp.state.nextUser.userId, role: 'client', email: 'c@example.com', name: 'Cara Client' },
      csrfToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(session.body).not.toMatch(/eyJ/); // no JWTs in anything the browser sees
    expect(String(callback.headers['set-cookie'])).not.toMatch(/eyJ/);
  });

  it('[AC-IAM-02] uses the __Host- prefixed Secure cookie when COOKIE_SECURE=true', async () => {
    const secure = await buildGateway({ env: gatewayEnv(up, idp, { COOKIE_SECURE: 'true' }) });
    const start = await secure.inject({ method: 'GET', url: '/auth/login' });
    const binding = cookieFrom(start.headers['set-cookie'], '__Host-insure_login')!;
    const { code, state } = idp.approve(String(start.headers.location));
    const cb = await secure.inject({
      method: 'GET',
      url: `/auth/callback?code=${code}&state=${state}`,
      headers: { cookie: `__Host-insure_login=${binding}` },
    });
    const sid = (cb.headers['set-cookie'] as string[]).find((c) => c.startsWith('__Host-insure_sid='))!;
    expect(sid).toMatch(/; Secure/);
    expect(sid).toMatch(/HttpOnly/);
    expect(cb.headers.location).toBe(`${PUBLIC_BASE_URL}/`);
    await secure.close();
  });

  it.each([
    '//evil.example',
    'https://evil.example/x',
    '/\\evil.example',
    'evil',
    '/\r\nSet-Cookie:x',
    'javascript:alert(1)',
    '/a b',
  ])('[AC-IAM-02] rejects open-redirect returnTo %s', async (returnTo) => {
    const res = await app.inject({
      method: 'GET',
      url: `/auth/login?returnTo=${encodeURIComponent(returnTo)}`,
    });
    expect(res.statusCode).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.json().code).toBe('VALIDATION_FAILED');
  });

  it('[AC-IAM-02] rejects a replayed state (single use)', async () => {
    const start = await app.inject({ method: 'GET', url: '/auth/login' });
    const binding = cookieFrom(start.headers['set-cookie'], 'insure_login')!;
    const { code, state } = idp.approve(String(start.headers.location));
    const url = `/auth/callback?code=${code}&state=${state}`;
    const first = await app.inject({ method: 'GET', url, headers: { cookie: `insure_login=${binding}` } });
    expect(cookieFrom(first.headers['set-cookie'], 'insure_sid')).toBeTruthy();
    const replay = await app.inject({ method: 'GET', url, headers: { cookie: `insure_login=${binding}` } });
    expect(replay.statusCode).toBe(302);
    expect(replay.headers.location).toBe(`${PUBLIC_BASE_URL}/?auth_error=invalid_state`);
    expect(cookieFrom(replay.headers['set-cookie'], 'insure_sid')).toBeFalsy();
  });

  it('[AC-IAM-02] rejects a callback without the browser binding cookie (login CSRF)', async () => {
    const start = await app.inject({ method: 'GET', url: '/auth/login' });
    const { code, state } = idp.approve(String(start.headers.location));
    const noCookie = await app.inject({ method: 'GET', url: `/auth/callback?code=${code}&state=${state}` });
    expect(noCookie.headers.location).toBe(`${PUBLIC_BASE_URL}/?auth_error=invalid_state`);
    expect(cookieFrom(noCookie.headers['set-cookie'], 'insure_sid')).toBeFalsy();
  });

  it('[AC-IAM-02] rejects an id_token whose nonce does not match', async () => {
    idp.state.idTokenOverrides = { nonce: 'attacker-nonce' };
    await expect(login(app, idp)).rejects.toThrow(/auth_error=login_failed/);
  });

  it('[AC-IAM-02] reports a provider error (user cancelled) without creating a session', async () => {
    const start = await app.inject({ method: 'GET', url: '/auth/login' });
    const binding = cookieFrom(start.headers['set-cookie'], 'insure_login')!;
    const state = new URL(String(start.headers.location)).searchParams.get('state');
    const res = await app.inject({
      method: 'GET',
      url: `/auth/callback?error=access_denied&state=${state}`,
      headers: { cookie: `insure_login=${binding}` },
    });
    expect(res.headers.location).toBe(`${PUBLIC_BASE_URL}/?auth_error=access_denied`);
  });

  it('[AC-IAM-02] rotates the session id on login and discards the previous session', async () => {
    const first = await login(app, idp);
    const start = await app.inject({ method: 'GET', url: '/auth/login', headers: { cookie: first.cookie } });
    const binding = cookieFrom(start.headers['set-cookie'], 'insure_login')!;
    const { code, state } = idp.approve(String(start.headers.location));
    const cb = await app.inject({
      method: 'GET',
      url: `/auth/callback?code=${code}&state=${state}`,
      headers: { cookie: `${first.cookie}; insure_login=${binding}` },
    });
    const newSid = cookieFrom(cb.headers['set-cookie'], 'insure_sid');
    expect(newSid).toBeTruthy();
    expect(newSid).not.toBe(first.sid);
    const old = await app.inject({ method: 'GET', url: '/auth/session', headers: { cookie: first.cookie } });
    expect(old.json()).toEqual({ authenticated: false });
  });

  it('[AC-IAM-02] /auth/session reports unauthenticated without a cookie', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/session' });
    expect(res.json()).toEqual({ authenticated: false });
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('token refresh', () => {
  it('[AC-IAM-03] refreshes an access token that expires within 30 s and stores the rotated refresh token', async () => {
    idp.state.accessTtl = '10s';
    const { cookie } = await login(app, idp);
    expect((await app.inject({ method: 'GET', url: '/api/v1/claims', headers: { cookie } })).statusCode).toBe(
      200,
    );
    expect(idp.state.tokenCalls.filter((c) => c['grant_type'] === 'refresh_token')).toHaveLength(1);

    // The refreshed token is also short-lived, so the next call refreshes again with the rotated token.
    const again = await app.inject({ method: 'GET', url: '/api/v1/claims', headers: { cookie } });
    expect(again.statusCode).toBe(200);
    const refreshes = idp.state.tokenCalls.filter((c) => c['grant_type'] === 'refresh_token');
    expect(refreshes).toHaveLength(2);
    expect(refreshes[1]!['refresh_token']).not.toBe(refreshes[0]!['refresh_token']);
    expect(decodeJwt(String(up.last('claims')!.headers.authorization).slice(7)).sub).toBe(
      idp.state.nextUser.userId,
    );
  });

  it('[AC-IAM-03] parallel requests share one refresh (a rotated refresh token is never reused)', async () => {
    idp.state.accessTtl = '10s';
    const short = await login(app, idp);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.inject({ method: 'GET', url: '/api/v1/policies', headers: { cookie: short.cookie } }),
      ),
    );
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(idp.state.tokenCalls.filter((c) => c['grant_type'] === 'refresh_token')).toHaveLength(1);
  });

  it('[AC-IAM-03] a rejected refresh destroys the session and returns 401', async () => {
    idp.state.accessTtl = '10s';
    const { cookie } = await login(app, idp);
    idp.state.failRefresh = true;
    const res = await app.inject({ method: 'GET', url: '/api/v1/claims', headers: { cookie } });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('UNAUTHENTICATED');
    expect(String(res.headers['set-cookie'])).toMatch(/insure_sid=;/);
    const session = await app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } });
    expect(session.json()).toEqual({ authenticated: false });
  });
});

describe('session expiry', () => {
  it('[AC-IAM-02] enforces the idle timeout', async () => {
    const short = await buildGateway({ env: gatewayEnv(up, idp, { SESSION_IDLE_MINUTES: '0.004' }) }); // 240 ms
    const { cookie } = await login(short, idp);
    expect(
      (await short.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).json().authenticated,
    ).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(
      (await short.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).json().authenticated,
    ).toBe(false);
    await short.close();
  });

  it('[AC-IAM-02] enforces the absolute lifetime even when the session stays active', async () => {
    const store = new MemorySessionStore();
    const short = await buildGateway({
      env: gatewayEnv(up, idp, { SESSION_ABSOLUTE_HOURS: '0.0001' }),
      sessionStore: store,
    }); // 360 ms
    const { cookie } = await login(short, idp);
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 100));
      await short.inject({ method: 'GET', url: '/auth/session', headers: { cookie } });
    }
    await new Promise((r) => setTimeout(r, 200));
    expect(
      (await short.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).json().authenticated,
    ).toBe(false);
    await short.close();
  });
});

describe('logout', () => {
  it('[AC-IAM-06] logout requires the CSRF token', async () => {
    const { cookie } = await login(app, idp);
    const missing = await app.inject({ method: 'POST', url: '/auth/logout', headers: { cookie } });
    expect(missing.statusCode).toBe(403);
    expect(missing.json().code).toBe('FORBIDDEN');
    const wrong = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie, 'x-csrf-token': 'nope' },
    });
    expect(wrong.statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).json().authenticated,
    ).toBe(true);
  });

  it('[AC-IAM-06] logout revokes the refresh token, destroys the session and clears the cookie', async () => {
    const { cookie, csrf } = await login(app, idp);
    const revokedBefore = idp.state.revoked.length;
    const res = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({});
    expect(idp.state.revoked.length).toBe(revokedBefore + 1);
    expect(String(res.headers['set-cookie'])).toMatch(/insure_sid=;/);
    expect(
      (await app.inject({ method: 'GET', url: '/auth/session', headers: { cookie } })).json().authenticated,
    ).toBe(false);
    const api = await app.inject({ method: 'GET', url: '/api/v1/claims', headers: { cookie } });
    expect(api.statusCode).toBe(401);
  });

  it('[AC-IAM-06] logout returns the identity end-session URL when configured', async () => {
    const gw = await buildGateway({
      env: gatewayEnv(up, idp, { OIDC_END_SESSION_URL: `${PUBLIC_BASE_URL}/oauth/logout` }),
    });
    const { cookie, csrf } = await login(gw, idp);
    const res = await gw.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { cookie, 'x-csrf-token': csrf },
    });
    const url = new URL(res.json().logoutUrl);
    expect(url.pathname).toBe('/oauth/logout');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${PUBLIC_BASE_URL}/`);
    await gw.close();
  });
});
