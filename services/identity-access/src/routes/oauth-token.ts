// POST /oauth/token (authorization_code + PKCE, refresh_token rotation) and POST /oauth/revoke.
// These endpoints answer with the OAuth error format {error, error_description}, not problem+json.
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { recordAudit } from '@insurance/service-kit';
import { sha256Hex, verifyPkce } from '../domain/pkce.js';
import { authenticateClient } from '../oidc/client.js';
import type { OidcDeps } from '../oidc/oidc-deps.js';
import { findFamilyByToken, revokeFamily, rotateRefreshToken, startFamily } from '../oidc/refresh-tokens.js';
import { ACCESS_TOKEN_TTL_SECONDS, signAccessToken, signIdToken } from '../oidc/tokens.js';
import { findUserById, type UserRow } from '../users.js';

function oauthError(reply: FastifyReply, status: number, error: string, description: string) {
  return reply
    .status(status)
    .header('pragma', 'no-cache')
    .type('application/json')
    .send({ error, error_description: description });
}

/** Route-level error handler: malformed bodies, unsupported media types and rate limits use the OAuth format too. */
function oauthErrorHandler(err: FastifyError, req: FastifyRequest, reply: FastifyReply) {
  const status = (err as { status?: number }).status ?? err.statusCode ?? 500;
  if (status === 429) return oauthError(reply, 429, 'temporarily_unavailable', 'Too many requests');
  if (status >= 500) {
    req.log.error({ err }, 'token endpoint error');
    return oauthError(reply, 500, 'server_error', 'An unexpected error occurred');
  }
  return oauthError(reply, 400, 'invalid_request', 'Malformed request');
}

interface CodeRow {
  client_id: string;
  redirect_uri: string;
  user_id: string;
  code_challenge: string;
  nonce: string;
  scope: string;
  auth_time: Date | string;
  expires_at: Date | string;
  consumed_at: Date | string | null;
  family_id: string | null;
}

export function registerTokenRoutes(app: FastifyInstance, deps: OidcDeps) {
  const routeOptions = { errorHandler: oauthErrorHandler };
  const system = { userId: 'system', role: 'system' as const };
  const tokenUser = (u: UserRow) => ({ id: u.id, email: u.email, role: u.role, displayName: u.display_name });

  /** Authenticates the client; on failure sends the OAuth error and returns false. */
  function clientAuthenticated(
    req: FastifyRequest,
    reply: FastifyReply,
    body: Record<string, unknown>,
  ): boolean {
    const auth = authenticateClient(req, body, deps.client);
    if (auth.ok) return true;
    if (auth.error === 'invalid_client') {
      if (auth.usedBasic) reply.header('www-authenticate', 'Basic realm="identity-access"');
      void oauthError(reply, 401, 'invalid_client', auth.description);
    } else {
      void oauthError(reply, 400, auth.error, auth.description);
    }
    return false;
  }

  async function tokenResponse(
    reply: FastifyReply,
    user: UserRow,
    refreshToken: string,
    scope: string,
    refreshExpiresAt: Date,
    idToken?: string,
  ) {
    const accessToken = await signAccessToken(
      deps.keys,
      deps.config,
      tokenUser(user),
      deps.client.clientId,
      scope,
    );
    return reply.header('pragma', 'no-cache').send({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      refresh_expires_in: Math.max(0, Math.floor((refreshExpiresAt.getTime() - Date.now()) / 1000)),
      ...(idToken ? { id_token: idToken } : {}),
      scope,
    });
  }

  async function authorizationCodeGrant(
    req: FastifyRequest,
    reply: FastifyReply,
    body: Record<string, unknown>,
  ) {
    const { code, redirect_uri: redirectUri, code_verifier: verifier } = body;
    if (typeof code !== 'string' || typeof redirectUri !== 'string' || typeof verifier !== 'string') {
      return oauthError(reply, 400, 'invalid_request', 'code, redirect_uri and code_verifier are required');
    }
    const result = await deps.db.tx(async (tx) => {
      const row = await tx.one<CodeRow>('SELECT * FROM authorization_codes WHERE code_hash = $1 FOR UPDATE', [
        sha256Hex(code),
      ]);
      if (!row) return { error: 'Invalid authorization code' } as const;
      if (row.consumed_at) {
        // Code replay: revoke whatever was issued with it.
        if (row.family_id) await revokeFamily(tx, row.family_id, 'code_reuse');
        await recordAudit(tx, {
          actor: system,
          action: 'AUTH_CODE_REUSE',
          resourceType: 'user',
          resourceId: row.user_id,
          outcome: 'denied',
          correlationId: req.correlationId,
        });
        return { error: 'Authorization code already used' } as const;
      }
      await tx.query('UPDATE authorization_codes SET consumed_at = now() WHERE code_hash = $1', [
        sha256Hex(code),
      ]);
      if (new Date(row.expires_at).getTime() <= Date.now())
        return { error: 'Authorization code expired' } as const;
      if (row.client_id !== deps.client.clientId || row.redirect_uri !== redirectUri) {
        return { error: 'Authorization code was not issued for this client/redirect_uri' } as const;
      }
      if (!verifyPkce(verifier, row.code_challenge)) return { error: 'PKCE verification failed' } as const;
      const user = await findUserById(tx, row.user_id);
      if (!user || user.status !== 'active') return { error: 'User is not active' } as const;

      const authTime = new Date(row.auth_time);
      const family = await startFamily(tx, {
        userId: user.id,
        clientId: row.client_id,
        scope: row.scope,
        authTime,
      });
      await tx.query('UPDATE authorization_codes SET family_id = $2 WHERE code_hash = $1', [
        sha256Hex(code),
        family.familyId,
      ]);
      return { user, family, nonce: row.nonce, scope: row.scope, authTime } as const;
    });
    if ('error' in result) return oauthError(reply, 400, 'invalid_grant', result.error!);

    const idToken = await signIdToken(
      deps.keys,
      deps.config,
      tokenUser(result.user),
      deps.client.clientId,
      result.nonce,
      result.authTime,
    );
    return tokenResponse(
      reply,
      result.user,
      result.family.token,
      result.scope,
      result.family.expiresAt,
      idToken,
    );
  }

  async function refreshTokenGrant(req: FastifyRequest, reply: FastifyReply, body: Record<string, unknown>) {
    const token = body['refresh_token'];
    if (typeof token !== 'string' || !token)
      return oauthError(reply, 400, 'invalid_request', 'refresh_token is required');
    const result = await deps.db.tx(async (tx) => {
      const r = await rotateRefreshToken(tx, token, deps.client.clientId);
      if (r.kind === 'reuse') {
        await recordAudit(tx, {
          actor: system,
          action: 'REFRESH_TOKEN_REUSE',
          resourceType: 'user',
          resourceId: r.userId,
          outcome: 'denied',
          correlationId: req.correlationId,
          details: { familyId: r.familyId },
        });
      }
      return r;
    });
    if (result.kind !== 'ok') return oauthError(reply, 400, 'invalid_grant', 'Invalid refresh token');
    return tokenResponse(reply, result.user, result.token, result.scope, result.expiresAt);
  }

  app.post('/oauth/token', routeOptions, async (req, reply) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (!clientAuthenticated(req, reply, body)) return reply;
    if (body['grant_type'] === 'authorization_code') return authorizationCodeGrant(req, reply, body);
    if (body['grant_type'] === 'refresh_token') return refreshTokenGrant(req, reply, body);
    return oauthError(reply, 400, 'unsupported_grant_type', 'Supported: authorization_code, refresh_token');
  });

  // RFC 7009: revoking a refresh token revokes its whole family; unknown tokens still get 200.
  app.post('/oauth/revoke', routeOptions, async (req, reply) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (!clientAuthenticated(req, reply, body)) return reply;
    const token = body['token'];
    if (typeof token !== 'string' || !token)
      return oauthError(reply, 400, 'invalid_request', 'token is required');
    await deps.db.tx(async (tx) => {
      const family = await findFamilyByToken(tx, token);
      if (!family || family.client_id !== deps.client.clientId) return;
      await revokeFamily(tx, family.id, 'revoked');
      await recordAudit(tx, {
        actor: { userId: deps.client.clientId, role: 'system' },
        action: 'TOKEN_REVOKED',
        resourceType: 'user',
        resourceId: family.user_id,
        outcome: 'success',
        correlationId: req.correlationId,
        details: { familyId: family.id },
      });
    });
    return reply.status(200).send();
  });
}
