// BFF authentication endpoints: /auth/login, /auth/callback, /auth/session, /auth/logout.
// The browser only ever gets an HttpOnly session cookie; tokens stay in the session store (ADR-003).
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, ROLES, type Role } from '@insurance/service-kit';
import type { GatewayConfig } from './config.js';
import type { Metrics } from './metrics.js';
import { accessTokenClaim, accessTokenExpiry, randomToken, type OidcClient } from './oidc.js';
import { isSafeReturnTo } from './routing.js';
import { cookieOptions, loginCookieName, safeEqual, sessionCookieName, type Sessions } from './sessions.js';

const LOGIN_TTL_SECONDS = 600;
const sha256 = (v: string) => createHash('sha256').update(v).digest('base64url');

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { cfg: GatewayConfig; oidc: OidcClient; sessions: Sessions; metrics: Metrics },
) {
  const { cfg, oidc, sessions, metrics } = deps;
  const strictLimit = {
    rateLimit: {
      max: cfg.RATE_LIMIT_AUTH_PER_MINUTE,
      timeWindow: '1 minute',
      keyGenerator: (r: FastifyRequest) => r.ip,
    },
  };

  // Auth endpoints never need a request body; accept and ignore small ones (e.g. an empty JSON POST).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: 4096 }, (_req, _body, done) =>
    done(null, undefined),
  );

  app.get<{ Querystring: { returnTo?: string } }>(
    '/auth/login',
    { config: strictLimit },
    async (req, reply) => {
      const returnTo = req.query.returnTo ?? '/';
      if (typeof returnTo !== 'string' || !isSafeReturnTo(returnTo, cfg.PUBLIC_BASE_URL)) {
        throw new AppError(
          'VALIDATION_FAILED',
          'returnTo must be a relative path starting with a single "/"',
          [{ path: 'returnTo', message: 'invalid redirect target' }],
        );
      }
      const state = randomToken();
      const nonce = randomToken();
      const codeVerifier = randomToken();
      const binding = randomToken();
      await sessions.store.putPending(
        state,
        { nonce, codeVerifier, returnTo, bindingHash: sha256(binding), createdAt: Date.now() },
        LOGIN_TTL_SECONDS,
      );
      void reply.setCookie(loginCookieName(cfg), binding, cookieOptions(cfg, LOGIN_TTL_SECONDS));
      return reply.redirect(oidc.authorizeUrl(state, nonce, codeVerifier), 302);
    },
  );

  app.get<{ Querystring: Record<string, string | undefined> }>(
    '/auth/callback',
    { config: strictLimit },
    async (req, reply) => {
      const fail = (code: string, reason: string) => {
        metrics.authFailures.inc({ reason: `login_${code}` });
        req.log.warn({ reason }, 'login callback rejected');
        return reply.redirect(`${cfg.PUBLIC_BASE_URL}/?auth_error=${code}`, 302);
      };
      const { code, state, error } = req.query;
      const binding = req.cookies[loginCookieName(cfg)];
      void reply.clearCookie(loginCookieName(cfg), cookieOptions(cfg));

      // The pending login is deleted on first use, so a replayed state never works twice.
      const pending =
        typeof state === 'string' && state.length <= 128
          ? await sessions.store.takePending(state)
          : undefined;
      if (!pending || !binding || !safeEqual(sha256(binding), pending.bindingHash))
        return fail('invalid_state', 'state/binding');
      if (error) return fail(error === 'access_denied' ? 'access_denied' : 'login_failed', 'provider error');
      if (typeof code !== 'string' || !code) return fail('login_failed', 'missing code');

      let session;
      try {
        const tokens = await oidc.exchangeCode(code, pending.codeVerifier);
        if (!tokens.id_token) return fail('login_failed', 'no id_token');
        const claims = await oidc.verifyIdToken(tokens.id_token, pending.nonce);
        const role = (
          typeof claims['role'] === 'string' ? claims['role'] : accessTokenClaim(tokens.access_token, 'role')
        ) as Role;
        if (!ROLES.includes(role)) return fail('login_failed', 'unknown role');

        // Session id rotation: any session the browser already had is discarded.
        const oldId = req.cookies[sessionCookieName(cfg)];
        if (oldId) await sessions.store.delete(oldId);

        session = await sessions.create({
          userId: claims.sub!,
          role,
          email: typeof claims['email'] === 'string' ? claims['email'] : '',
          name: typeof claims['name'] === 'string' ? claims['name'] : '',
          accessToken: tokens.access_token,
          accessTokenExp: accessTokenExpiry(tokens),
          ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
        });
      } catch (err) {
        return fail('login_failed', err instanceof Error ? err.message : 'token exchange failed');
      }
      sessions.setCookie(reply, session);
      return reply.redirect(`${cfg.PUBLIC_BASE_URL}${pending.returnTo}`, 302);
    },
  );

  app.get('/auth/session', async (req) => {
    const s = req.gwSession;
    if (!s) return { authenticated: false };
    return {
      authenticated: true,
      user: { id: s.userId, role: s.role, email: s.email, name: s.name },
      csrfToken: s.csrfToken,
    };
  });

  app.post('/auth/logout', { config: strictLimit }, async (req, reply: FastifyReply) => {
    const s = req.gwSession;
    if (s) {
      sessions.checkCsrf(s, req.headers['x-csrf-token']);
      if (s.refreshToken) {
        await oidc.revoke(s.refreshToken).catch((err: unknown) => {
          req.log.warn(
            { err: err instanceof Error ? err.message : 'unknown' },
            'refresh token revocation failed',
          );
        });
      }
      await sessions.store.delete(s.sessionId);
    }
    sessions.clearCookie(reply);
    if (!cfg.OIDC_END_SESSION_URL) return {};
    const params = new URLSearchParams({
      client_id: cfg.OIDC_CLIENT_ID,
      post_logout_redirect_uri: `${cfg.PUBLIC_BASE_URL}/`,
    });
    return { logoutUrl: `${cfg.OIDC_END_SESSION_URL}?${params.toString()}` };
  });
}
