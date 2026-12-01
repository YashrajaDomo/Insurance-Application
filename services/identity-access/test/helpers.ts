// Test helpers: seeded IDs, service env, and a browser-like login through /oauth/authorize with PKCE.
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { testEnv } from '@insurance/service-kit/testing';
import { s256 } from '../src/domain/pkce.js';

export const IDS = {
  admin: '00000000-0000-4000-8000-000000000001',
  alice: '00000000-0000-4000-8000-000000000011',
  bob: '00000000-0000-4000-8000-000000000012',
  carol: '00000000-0000-4000-8000-000000000101',
  dave: '00000000-0000-4000-8000-000000000102',
  erin: '00000000-0000-4000-8000-000000000103',
  sam: '00000000-0000-4000-8000-000000000104',
} as const;

export const SEED_PASSWORD = 'Test-Seed-Passw0rd';
export const CLIENT_ID = 'insurance-bff';
export const CLIENT_SECRET = randomBytes(24).toString('base64url');
export const REDIRECT_URI = 'https://bff.test/auth/callback';

export function serviceEnv(extra: Record<string, string> = {}) {
  return testEnv('identity-access', {
    SEED_ON_START: 'true',
    SEED_PASSWORD,
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
    OIDC_REDIRECT_URIS: REDIRECT_URI,
    REGISTRATION_RATE_LIMIT_PER_MINUTE: '1000',
    LOGIN_RATE_LIMIT_PER_MINUTE: '1000',
    ...extra,
  });
}

export const basicAuth = (secret = CLIENT_SECRET) =>
  `Basic ${Buffer.from(`${CLIENT_ID}:${secret}`).toString('base64')}`;

export function newPkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: s256(verifier) };
}

export function authorizeQuery(overrides: Record<string, string> = {}, challenge = newPkce().challenge) {
  return {
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state: 'state-1234567890',
    nonce: 'nonce-1234567890',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...overrides,
  };
}

/** GET the login form and return the CSRF cookie + hidden token. */
export async function openLoginForm(app: FastifyInstance, query: Record<string, string>) {
  const res = await app.inject({ method: 'GET', url: '/oauth/authorize', query });
  const setCookie = String(res.headers['set-cookie'] ?? '');
  const cookie = setCookie.split(';')[0] ?? '';
  const csrf = /name="csrf" value="([^"]+)"/.exec(res.body)?.[1] ?? '';
  return { res, cookie, csrf };
}

/** Full browser login: GET form, POST credentials. Returns the POST response and the code (if any). */
export async function login(
  app: FastifyInstance,
  email: string,
  password: string,
  pkce = newPkce(),
  overrides: Record<string, string> = {},
) {
  const query = authorizeQuery(overrides, pkce.challenge);
  const form = await openLoginForm(app, query);
  const res = await app.inject({
    method: 'POST',
    url: '/oauth/authorize',
    headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: form.cookie },
    payload: new URLSearchParams({ ...query, csrf: form.csrf, email, password }).toString(),
  });
  const location = res.headers.location ? new URL(String(res.headers.location)) : undefined;
  return { res, location, code: location?.searchParams.get('code') ?? undefined, verifier: pkce.verifier };
}

export function tokenRequest(
  app: FastifyInstance,
  form: Record<string, string>,
  authorization: string | null = basicAuth(),
) {
  return app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(authorization ? { authorization } : {}),
    },
    payload: new URLSearchParams(form).toString(),
  });
}

/** Logs in and exchanges the code; returns the token response body. */
export async function signIn(app: FastifyInstance, email: string, password = SEED_PASSWORD) {
  const { code, verifier } = await login(app, email, password);
  if (!code) throw new Error(`login failed for ${email}`);
  const res = await tokenRequest(app, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });
  return res.json() as { access_token: string; refresh_token: string; id_token: string; expires_in: number };
}
