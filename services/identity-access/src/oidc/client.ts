// The single registered confidential OIDC client (the gateway BFF): config loading and client authentication.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { DEV_REDIRECT_URIS, type Config } from '../config.js';

export interface OidcClient {
  clientId: string;
  secret: string;
  redirectUris: string[];
}

export function loadClient(config: Config, logger: Logger): OidcClient {
  const production = config.NODE_ENV === 'production';
  let secret = config.OIDC_CLIENT_SECRET;
  if (!secret) {
    if (production) throw new Error('OIDC_CLIENT_SECRET is required in production');
    secret = randomBytes(32).toString('base64url');
    logger.warn(
      'OIDC_CLIENT_SECRET not set: generated a random secret; configure it for the gateway to sign in',
    );
  }
  if (production && secret.length < 32)
    throw new Error('OIDC_CLIENT_SECRET must be at least 32 characters in production');

  let redirectUris = (config.OIDC_REDIRECT_URIS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (redirectUris.length === 0) {
    if (production) throw new Error('OIDC_REDIRECT_URIS is required in production');
    redirectUris = DEV_REDIRECT_URIS;
  }
  for (const uri of redirectUris) {
    const url = new URL(uri); // throws on invalid URIs
    if (url.hash) throw new Error('OIDC_REDIRECT_URIS must not contain fragments');
    if (production && url.protocol !== 'https:')
      throw new Error('OIDC_REDIRECT_URIS must use https in production');
  }
  return { clientId: config.OIDC_CLIENT_ID, secret, redirectUris };
}

/** Constant-time string comparison (hashing first makes lengths equal). */
function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export type ClientAuthResult =
  | { ok: true }
  | { ok: false; error: 'invalid_request' | 'invalid_client'; description: string; usedBasic: boolean };

/** client_secret_basic (Authorization header) or client_secret_post (body fields), never both. */
export function authenticateClient(
  req: FastifyRequest,
  body: Record<string, unknown>,
  client: OidcClient,
): ClientAuthResult {
  const header = req.headers.authorization;
  const usedBasic = typeof header === 'string' && header.startsWith('Basic ');
  let id: unknown;
  let secret: unknown;
  if (usedBasic) {
    if (body['client_secret'] !== undefined) {
      return {
        ok: false,
        error: 'invalid_request',
        description: 'Use only one client authentication method',
        usedBasic,
      };
    }
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep < 0)
      return { ok: false, error: 'invalid_client', description: 'Client authentication failed', usedBasic };
    try {
      id = decodeURIComponent(decoded.slice(0, sep));
      secret = decodeURIComponent(decoded.slice(sep + 1));
    } catch {
      return { ok: false, error: 'invalid_client', description: 'Client authentication failed', usedBasic };
    }
    if (body['client_id'] !== undefined && body['client_id'] !== id) {
      return { ok: false, error: 'invalid_request', description: 'client_id mismatch', usedBasic };
    }
  } else {
    id = body['client_id'];
    secret = body['client_secret'];
  }
  if (typeof id !== 'string' || typeof secret !== 'string') {
    return { ok: false, error: 'invalid_client', description: 'Client authentication failed', usedBasic };
  }
  const idOk = safeEqual(id, client.clientId);
  const secretOk = safeEqual(secret, client.secret);
  if (!idOk || !secretOk)
    return { ok: false, error: 'invalid_client', description: 'Client authentication failed', usedBasic };
  return { ok: true };
}
