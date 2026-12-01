// Everything the OAuth/OIDC routes need, passed in from app.ts.
import type { Db, TokenVerifier } from '@insurance/service-kit';
import type { Config } from '../config.js';
import type { OidcClient } from './client.js';
import type { SigningKeys } from './keys.js';

export interface OidcDeps {
  config: Config;
  db: Db;
  keys: SigningKeys;
  client: OidcClient;
  csrfKey: Buffer;
  /** Verifies access tokens issued by this service (local JWKS). */
  ownVerifier: TokenVerifier;
}

export const SUPPORTED_SCOPES = ['openid', 'profile', 'email', 'offline_access'];
