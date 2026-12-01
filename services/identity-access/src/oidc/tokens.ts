// Signs access tokens and ID tokens (JWT RS256) and generates opaque random tokens.
import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import type { Config } from '../config.js';
import type { SigningKeys } from './keys.js';

export const ACCESS_TOKEN_TTL_SECONDS = 300;
export const ID_TOKEN_TTL_SECONDS = 300;
export const REFRESH_FAMILY_TTL_SECONDS = 8 * 60 * 60;
export const AUTH_CODE_TTL_SECONDS = 60;

export interface TokenUser {
  id: string;
  email: string;
  role: string;
  displayName: string;
}

export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

export function signAccessToken(
  keys: SigningKeys,
  config: Config,
  user: TokenUser,
  clientId: string,
  scope: string,
) {
  return new SignJWT({ role: user.role, email: user.email, token_use: 'access', client_id: clientId, scope })
    .setProtectedHeader({ alg: 'RS256', kid: keys.kid, typ: 'at+jwt' })
    .setIssuer(config.OIDC_ISSUER)
    .setAudience(config.OIDC_AUDIENCE)
    .setSubject(user.id)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
    .sign(keys.privateKey);
}

export function signIdToken(
  keys: SigningKeys,
  config: Config,
  user: TokenUser,
  clientId: string,
  nonce: string,
  authTime: Date,
) {
  return new SignJWT({
    nonce,
    email: user.email,
    role: user.role,
    name: user.displayName,
    auth_time: Math.floor(authTime.getTime() / 1000),
  })
    .setProtectedHeader({ alg: 'RS256', kid: keys.kid, typ: 'JWT' })
    .setIssuer(config.OIDC_ISSUER)
    .setAudience(clientId)
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${ID_TOKEN_TTL_SECONDS}s`)
    .sign(keys.privateKey);
}
