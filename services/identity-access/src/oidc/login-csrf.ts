// CSRF protection for the login form: a short-lived signed HttpOnly cookie plus a hidden form token bound to it.
import { createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { SigningKeys } from './keys.js';

export const CSRF_COOKIE = 'ia_login_csrf';
const TTL_SECONDS = 10 * 60;

/** HMAC key derived from the active signing key, so every replica shares it without another secret. */
export function csrfKey(keys: SigningKeys): Buffer {
  const der = keys.privateKey.export({ format: 'der', type: 'pkcs8' });
  return Buffer.from(hkdfSync('sha256', der, Buffer.alloc(0), 'identity-access login csrf', 32));
}

const mac = (key: Buffer, data: string) => createHmac('sha256', key).update(data).digest('base64url');

function equal(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Creates a new cookie value and the matching hidden form token. */
export function issueCsrf(key: Buffer): { cookieValue: string; formToken: string; maxAge: number } {
  const nonce = randomBytes(16).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + TTL_SECONDS;
  return {
    cookieValue: `${nonce}.${exp}.${mac(key, `cookie|${nonce}|${exp}`)}`,
    formToken: mac(key, `form|${nonce}`),
    maxAge: TTL_SECONDS,
  };
}

export function csrfCookieHeader(value: string, maxAge: number, secure: boolean): string {
  return `${CSRF_COOKIE}=${value}; Path=/oauth/authorize; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

function readCookie(req: FastifyRequest, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

/** True when the request carries a valid, unexpired cookie and the form token that belongs to it. */
export function checkCsrf(req: FastifyRequest, key: Buffer, formToken: unknown): boolean {
  const cookie = readCookie(req, CSRF_COOKIE);
  if (!cookie || typeof formToken !== 'string') return false;
  const [nonce, exp, sig] = cookie.split('.');
  if (!nonce || !exp || !sig) return false;
  if (!equal(sig, mac(key, `cookie|${nonce}|${exp}`))) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  return equal(formToken, mac(key, `form|${nonce}`));
}
