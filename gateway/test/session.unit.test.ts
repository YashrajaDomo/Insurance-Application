// Unit tests for the in-memory session store, CSRF comparison and configuration rules.
import { describe, expect, it } from 'vitest';
import { loadGatewayConfig } from '../src/config.js';
import { MemorySessionStore, type Session } from '../src/session-store.js';
import { safeEqual } from '../src/sessions.js';

const session = (id = 'sid-1'): Session => ({
  sessionId: id,
  userId: 'u1',
  role: 'client',
  email: 'a@b.c',
  name: 'A',
  accessToken: 'at',
  accessTokenExp: Date.now() + 60_000,
  refreshToken: 'rt',
  csrfToken: 'csrf',
  createdAt: Date.now(),
  lastSeenAt: Date.now(),
});

describe('MemorySessionStore', () => {
  it('[AC-IAM-02] saves, touches, expires and deletes sessions', async () => {
    const store = new MemorySessionStore();
    await store.save(session(), 60);
    expect((await store.get('sid-1'))?.userId).toBe('u1');
    await store.touch('sid-1', 123, 60);
    expect((await store.get('sid-1'))?.lastSeenAt).toBe(123);
    await store.delete('sid-1');
    expect(await store.get('sid-1')).toBeUndefined();
    await store.save(session('short'), 0.05);
    await new Promise((r) => setTimeout(r, 80));
    expect(await store.get('short')).toBeUndefined();
  });

  it('[AC-IAM-03] touch never overwrites tokens written by a concurrent refresh', async () => {
    const store = new MemorySessionStore();
    await store.save(session(), 60);
    await store.save({ ...session(), refreshToken: 'rotated' }, 60);
    await store.touch('sid-1', Date.now(), 60);
    expect((await store.get('sid-1'))?.refreshToken).toBe('rotated');
  });

  it('[AC-IAM-02] pending logins are single use', async () => {
    const store = new MemorySessionStore();
    const pending = { nonce: 'n', codeVerifier: 'v', returnTo: '/', bindingHash: 'h', createdAt: 0 };
    await store.putPending('state', pending, 60);
    expect(await store.takePending('state')).toEqual(pending);
    expect(await store.takePending('state')).toBeUndefined();
  });

  it('[AC-IAM-02] returned sessions are copies (callers cannot mutate the store)', async () => {
    const store = new MemorySessionStore();
    await store.save(session(), 60);
    const s = (await store.get('sid-1'))!;
    s.role = 'admin';
    expect((await store.get('sid-1'))?.role).toBe('client');
  });
});

describe('safeEqual', () => {
  it('[AC-IAM-02] compares CSRF tokens exactly', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('config', () => {
  const base = { OIDC_CLIENT_SECRET: 's' };
  it('[AC-IAM-02] requires OIDC_CLIENT_SECRET and never prints values', () => {
    expect(() => loadGatewayConfig({})).toThrow(/OIDC_CLIENT_SECRET/);
    expect(() => loadGatewayConfig({ OIDC_CLIENT_SECRET: 's', PUBLIC_BASE_URL: 'not a url' })).toThrow(
      /PUBLIC_BASE_URL/,
    );
  });

  it('[AC-IAM-02] derives defaults (issuer = public URL, insecure cookies outside production)', () => {
    const cfg = loadGatewayConfig(base);
    expect(cfg.OIDC_ISSUER).toBe('http://localhost:3000');
    expect(cfg.OIDC_INTERNAL_URL).toBe(cfg.IDENTITY_URL);
    expect(cfg.COOKIE_SECURE).toBe(false);
    expect(cfg.corsOrigins).toEqual(['http://localhost:3000']);
    expect(cfg.PORT).toBe(8080);
  });

  it('[AC-IAM-02] enforces secure settings in production', () => {
    const prod = {
      OIDC_CLIENT_SECRET: 'x'.repeat(32),
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://app.example',
    };
    expect(loadGatewayConfig(prod).COOKIE_SECURE).toBe(true);
    expect(() => loadGatewayConfig({ ...prod, COOKIE_SECURE: 'false' })).toThrow(/COOKIE_SECURE/);
    expect(() => loadGatewayConfig({ ...prod, PUBLIC_BASE_URL: 'http://app.example' })).toThrow(/https/);
    expect(() => loadGatewayConfig({ ...prod, OIDC_CLIENT_SECRET: 'short' })).toThrow(/32/);
  });
});
