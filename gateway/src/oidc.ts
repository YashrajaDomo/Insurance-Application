// OIDC client for identity-access: authorize URL (code + PKCE S256), token exchange,
// refresh, revocation (client_secret_basic) and id_token validation against the JWKS.
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import type { GatewayConfig } from './config.js';

export interface TokenResponse {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  expires_in?: number;
}

/** 'rejected' = identity said no (e.g. invalid_grant); 'unavailable' = network error, timeout or 5xx. */
export class OidcError extends Error {
  constructor(
    readonly kind: 'rejected' | 'unavailable',
    message: string,
  ) {
    super(message);
  }
}

export const randomToken = () => randomBytes(32).toString('base64url');
export const pkceChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

export class OidcClient {
  private readonly keys: JWTVerifyGetKey;

  constructor(
    private readonly cfg: GatewayConfig,
    private readonly fetchImpl: typeof fetch,
    keySet?: JWTVerifyGetKey,
  ) {
    this.keys = keySet ?? createRemoteJWKSet(new URL(`${cfg.OIDC_INTERNAL_URL}/.well-known/jwks.json`));
  }

  get redirectUri() {
    return `${this.cfg.PUBLIC_BASE_URL}/auth/callback`;
  }

  authorizeUrl(state: string, nonce: string, codeVerifier: string): string {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.cfg.OIDC_CLIENT_ID,
      redirect_uri: this.redirectUri,
      scope: this.cfg.OIDC_SCOPES,
      state,
      nonce,
      code_challenge: pkceChallenge(codeVerifier),
      code_challenge_method: 'S256',
    });
    return `${this.cfg.OIDC_ISSUER}/oauth/authorize?${params.toString()}`;
  }

  exchangeCode(code: string, codeVerifier: string): Promise<TokenResponse> {
    return this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
      code_verifier: codeVerifier,
    });
  }

  refresh(refreshToken: string): Promise<TokenResponse> {
    return this.tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** RFC 7009 revocation. Errors are thrown so the caller can log them. */
  async revoke(refreshToken: string): Promise<void> {
    const res = await this.post('/oauth/revoke', { token: refreshToken, token_type_hint: 'refresh_token' });
    if (!res.ok)
      throw new OidcError(res.status >= 500 ? 'unavailable' : 'rejected', `revoke failed with ${res.status}`);
  }

  /** Verifies signature, iss, aud (= client id), exp and nonce. Returns the claims. */
  async verifyIdToken(idToken: string, nonce: string): Promise<JWTPayload> {
    const { payload } = await jwtVerify(idToken, this.keys, {
      issuer: this.cfg.OIDC_ISSUER,
      audience: this.cfg.OIDC_CLIENT_ID,
      algorithms: ['RS256', 'ES256'],
      clockTolerance: 5,
    });
    if (payload['nonce'] !== nonce) throw new Error('id_token nonce mismatch');
    if (typeof payload.sub !== 'string') throw new Error('id_token has no subject');
    return payload;
  }

  private async tokenRequest(form: Record<string, string>): Promise<TokenResponse> {
    let res: Response;
    try {
      res = await this.post('/oauth/token', form);
    } catch {
      throw new OidcError('unavailable', 'token endpoint unreachable');
    }
    if (res.status >= 500) throw new OidcError('unavailable', `token endpoint returned ${res.status}`);
    if (!res.ok) throw new OidcError('rejected', `token endpoint returned ${res.status}`);
    const body = (await res.json()) as Partial<TokenResponse>;
    if (typeof body.access_token !== 'string')
      throw new OidcError('rejected', 'token response has no access_token');
    return body as TokenResponse;
  }

  private post(path: string, form: Record<string, string>): Promise<Response> {
    const basic = Buffer.from(
      `${encodeURIComponent(this.cfg.OIDC_CLIENT_ID)}:${encodeURIComponent(this.cfg.OIDC_CLIENT_SECRET)}`,
    ).toString('base64');
    return this.fetchImpl(`${this.cfg.OIDC_INTERNAL_URL}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(form).toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(this.cfg.UPSTREAM_TIMEOUT_MS),
    });
  }
}

/** Access-token expiry in epoch ms: the JWT exp claim, else expires_in, else 5 minutes. */
export function accessTokenExpiry(tokens: TokenResponse, now = Date.now()): number {
  try {
    const exp = decodeJwt(tokens.access_token).exp;
    if (typeof exp === 'number') return exp * 1000;
  } catch {
    // opaque access token
  }
  return now + (tokens.expires_in ?? 300) * 1000;
}

/** Reads a string claim from the access token without verifying it (the services verify it). */
export function accessTokenClaim(accessToken: string, claim: string): string | undefined {
  try {
    const v = decodeJwt(accessToken)[claim];
    return typeof v === 'string' ? v : undefined;
  } catch {
    return undefined;
  }
}
