// Public OIDC metadata (discovery document, JWKS) and GET /oauth/userinfo.
import type { FastifyInstance } from 'fastify';
import { bearerToken } from '@insurance/service-kit';
import { SUPPORTED_SCOPES, type OidcDeps } from '../oidc/oidc-deps.js';
import { findUserById } from '../users.js';

export function registerDiscoveryRoutes(app: FastifyInstance, deps: OidcDeps) {
  const issuer = deps.config.OIDC_ISSUER.replace(/\/$/, '');

  app.get('/.well-known/openid-configuration', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return {
      issuer: deps.config.OIDC_ISSUER,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      userinfo_endpoint: `${issuer}/oauth/userinfo`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      scopes_supported: SUPPORTED_SCOPES,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      revocation_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      claims_supported: ['sub', 'email', 'name', 'role', 'nonce', 'auth_time'],
    };
  });

  app.get('/.well-known/jwks.json', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    return deps.keys.jwks;
  });

  // /oauth is a public path for the kit's auth hook, so the bearer token is verified here.
  app.get('/oauth/userinfo', async (req, reply) => {
    const invalid = () =>
      reply
        .status(401)
        .header('www-authenticate', 'Bearer error="invalid_token"')
        .type('application/json')
        .send({ error: 'invalid_token', error_description: 'Invalid or expired access token' });
    const token = bearerToken(req);
    if (!token) return invalid();
    let userId: string;
    try {
      userId = (await deps.ownVerifier.verify(token)).userId;
    } catch {
      return invalid();
    }
    const user = await findUserById(deps.db, userId);
    if (!user || user.status !== 'active') return invalid();
    return { sub: user.id, email: user.email, name: user.display_name, role: user.role };
  });
}
