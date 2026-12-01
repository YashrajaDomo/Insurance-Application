// PKCE (RFC 7636) S256 verification and the sha256 helper used to store codes and refresh tokens.
import { createHash, timingSafeEqual } from 'node:crypto';

const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
export const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!VERIFIER_RE.test(verifier) || !CHALLENGE_RE.test(challenge)) return false;
  return timingSafeEqual(Buffer.from(s256(verifier)), Buffer.from(challenge));
}

/** Codes and refresh tokens are stored only as sha256 hex hashes. */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
