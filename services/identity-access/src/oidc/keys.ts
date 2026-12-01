// RS256 signing keys: loads OIDC_SIGNING_KEYS (or an ephemeral dev key), exposes the JWKS and a local verifier.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import { createLocalJWKSet, type JWK } from 'jose';
import { createTokenVerifier, type TokenVerifier } from '@insurance/service-kit';
import type { Logger } from 'pino';
import type { Config } from '../config.js';

export interface SigningKeys {
  kid: string;
  privateKey: KeyObject;
  jwks: { keys: JWK[] };
}

function publicJwk(privateKey: KeyObject, kid: string): JWK {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' }) as JWK;
  return { kty: 'RSA', kid, alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e };
}

export function loadSigningKeys(config: Config, logger: Logger): SigningKeys {
  if (!config.OIDC_SIGNING_KEYS) {
    if (config.NODE_ENV === 'production') throw new Error('OIDC_SIGNING_KEYS is required in production');
    logger.warn('OIDC_SIGNING_KEYS not set: using an ephemeral RS256 key (tokens become invalid on restart)');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const kid = `ephemeral-${randomUUID()}`;
    return { kid, privateKey, jwks: { keys: [publicJwk(privateKey, kid)] } };
  }

  let entries: { kid?: unknown; privateKeyPem?: unknown }[];
  try {
    entries = JSON.parse(config.OIDC_SIGNING_KEYS) as typeof entries;
  } catch {
    throw new Error('OIDC_SIGNING_KEYS must be a JSON array of {kid, privateKeyPem}');
  }
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('OIDC_SIGNING_KEYS must not be empty');

  const keys = entries.map((entry) => {
    if (typeof entry.kid !== 'string' || !entry.kid || typeof entry.privateKeyPem !== 'string') {
      throw new Error('OIDC_SIGNING_KEYS entries need a kid and a privateKeyPem');
    }
    const privateKey = createPrivateKey(entry.privateKeyPem);
    if (
      privateKey.asymmetricKeyType !== 'rsa' ||
      (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
    ) {
      throw new Error(`OIDC signing key ${entry.kid} must be an RSA key of at least 2048 bits`);
    }
    return { kid: entry.kid, privateKey };
  });
  const active = keys[0]!;
  return {
    kid: active.kid,
    privateKey: active.privateKey,
    jwks: { keys: keys.map((k) => publicJwk(k.privateKey, k.kid)) },
  };
}

/** Verifies access tokens against this service's own JWKS without any HTTP call. */
export function localVerifier(keys: SigningKeys, config: Config): TokenVerifier {
  return createTokenVerifier({
    issuer: config.OIDC_ISSUER,
    audience: config.OIDC_AUDIENCE,
    keySet: createLocalJWKSet(keys.jwks),
  });
}
