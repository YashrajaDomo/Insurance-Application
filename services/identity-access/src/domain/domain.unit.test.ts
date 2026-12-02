// Unit tests for the pure identity rules: password policy/hashing, status machine, last admin, lockout, PKCE.
import { describe, expect, it } from 'vitest';
import { hashPassword, passwordPolicyErrors, verifyPassword } from './password.js';
import { s256, verifyPkce } from './pkce.js';
import { afterFailedLogin, canChangeStatus, isLocked, removesLastActiveAdmin } from './user-rules.js';
import { escapeHtml } from '../oidc/login-page.js';

describe('password', () => {
  it('[AC-IAM-01] enforces length, 3 of 4 character classes and not-equal-to-email', () => {
    expect(passwordPolicyErrors('Str0ng-Password', 'a@b.test')).toEqual([]);
    expect(passwordPolicyErrors('Short1!', 'a@b.test')).toContain('must be at least 12 characters');
    expect(passwordPolicyErrors('lowercaseonly1', 'a@b.test')).toHaveLength(1);
    expect(passwordPolicyErrors('LowerUpperOnly', 'a@b.test')).toHaveLength(1);
    expect(passwordPolicyErrors('lower.upper@Test1', 'lower.upper@test1')).toContain(
      'must not equal the email address',
    );
  });

  it('[AC-IAM-01] hashes with scrypt (stored params, per-user salt) and verifies', async () => {
    const a = await hashPassword('Str0ng-Password');
    const b = await hashPassword('Str0ng-Password');
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(a).not.toBe(b);
    expect(await verifyPassword('Str0ng-Password', a)).toBe(true);
    expect(await verifyPassword('Str0ng-Passwore', a)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('user status machine', () => {
  it('[AC-IAM-09] allows active <-> suspended -> deactivated and active -> deactivated only', () => {
    expect(canChangeStatus('active', 'suspended')).toBe(true);
    expect(canChangeStatus('suspended', 'active')).toBe(true);
    expect(canChangeStatus('active', 'deactivated')).toBe(true);
    expect(canChangeStatus('suspended', 'deactivated')).toBe(true);
    expect(canChangeStatus('deactivated', 'active')).toBe(false);
    expect(canChangeStatus('deactivated', 'suspended')).toBe(false);
    expect(canChangeStatus('active', 'active')).toBe(false);
  });

  it('[AC-IAM-09] protects the last active admin', () => {
    const admin = { role: 'admin' as const, status: 'active' as const };
    expect(removesLastActiveAdmin(admin, { status: 'suspended' }, 1)).toBe(true);
    expect(removesLastActiveAdmin(admin, { role: 'agent' }, 1)).toBe(true);
    expect(removesLastActiveAdmin(admin, { status: 'suspended' }, 2)).toBe(false);
    expect(removesLastActiveAdmin(admin, { role: 'admin' }, 1)).toBe(false);
    expect(removesLastActiveAdmin({ role: 'admin', status: 'suspended' }, { status: 'deactivated' }, 1)).toBe(
      false,
    );
    expect(removesLastActiveAdmin({ role: 'agent', status: 'active' }, { status: 'suspended' }, 1)).toBe(
      false,
    );
  });
});

describe('lockout', () => {
  it('[AC-IAM-04] the 5th consecutive failure locks for 15 minutes', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    expect(afterFailedLogin(3, now)).toEqual({ failedCount: 4, lockedUntil: null });
    const locked = afterFailedLogin(4, now);
    expect(locked.failedCount).toBe(0);
    expect(locked.lockedUntil!.toISOString()).toBe('2026-01-01T00:15:00.000Z');
    expect(isLocked(locked.lockedUntil, now)).toBe(true);
    expect(isLocked(locked.lockedUntil, new Date('2026-01-01T00:15:01Z'))).toBe(false);
    expect(isLocked(null, now)).toBe(false);
  });
});

describe('PKCE and HTML escaping', () => {
  it('[AC-IAM-02] verifies S256 per RFC 7636 appendix B', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(s256(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(verifyPkce(verifier, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(true);
    expect(verifyPkce('too-short', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(false);
    expect(verifyPkce(verifier + 'x', 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')).toBe(false);
  });

  it('[AC-IAM-02] escapes HTML special characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
