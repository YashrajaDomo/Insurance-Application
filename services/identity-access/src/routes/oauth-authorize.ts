// GET/POST /oauth/authorize: validates the authorization request, renders the login form, checks credentials
// (with lockout) and redirects back to the client with a single-use authorization code.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { recordAudit } from '@insurance/service-kit';
import { CHALLENGE_RE, sha256Hex } from '../domain/pkce.js';
import { hashPassword, verifyPassword } from '../domain/password.js';
import { afterFailedLogin, isLocked } from '../domain/user-rules.js';
import { checkCsrf, csrfCookieHeader, issueCsrf } from '../oidc/login-csrf.js';
import { loginPageCsp, renderErrorPage, renderLoginPage } from '../oidc/login-page.js';
import { SUPPORTED_SCOPES, type OidcDeps } from '../oidc/oidc-deps.js';
import { AUTH_CODE_TTL_SECONDS, randomToken } from '../oidc/tokens.js';
import { findUserByEmail, type UserRow } from '../users.js';

const GENERIC_LOGIN_ERROR = 'Invalid email or password.';

type CheckResult =
  | { kind: 'ok'; params: Record<string, string> }
  | { kind: 'fatal'; message: string }
  | { kind: 'redirect'; location: string };

/** Validates the OAuth authorization request parameters (from the query on GET, from the form on POST). */
function checkAuthorizeParams(input: Record<string, unknown>, deps: OidcDeps): CheckResult {
  const str = (name: string) => (typeof input[name] === 'string' ? (input[name] as string) : undefined);
  const clientId = str('client_id');
  const redirectUri = str('redirect_uri');
  // Unknown client or redirect URI: never redirect (open redirect protection), show an error page.
  if (clientId !== deps.client.clientId) return { kind: 'fatal', message: 'Unknown client.' };
  if (!redirectUri || !deps.client.redirectUris.includes(redirectUri)) {
    return { kind: 'fatal', message: 'The redirect URI is not registered for this client.' };
  }

  const state = str('state');
  const validState = state && state.length >= 8 && state.length <= 512 ? state : undefined;
  const fail = (error: string, description: string): CheckResult => {
    const url = new URL(redirectUri);
    url.searchParams.set('error', error);
    url.searchParams.set('error_description', description);
    if (validState) url.searchParams.set('state', validState);
    return { kind: 'redirect', location: url.toString() };
  };

  if (!validState) return fail('invalid_request', 'state is required (8-512 characters)');
  if (str('response_type') !== 'code')
    return fail('unsupported_response_type', 'Only response_type=code is supported');
  if (str('code_challenge_method') !== 'S256')
    return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  const challenge = str('code_challenge');
  if (!challenge || !CHALLENGE_RE.test(challenge))
    return fail('invalid_request', 'code_challenge is invalid');
  const nonce = str('nonce');
  if (!nonce || nonce.length < 8 || nonce.length > 512)
    return fail('invalid_request', 'nonce is required (8-512 characters)');
  const scope = str('scope') ?? 'openid';
  const scopes = scope.split(' ').filter(Boolean);
  if (input['scope'] !== undefined && typeof input['scope'] !== 'string')
    return fail('invalid_scope', 'scope is invalid');
  if (!scopes.includes('openid') || scopes.some((s) => !SUPPORTED_SCOPES.includes(s))) {
    return fail('invalid_scope', `scope must include openid and only use: ${SUPPORTED_SCOPES.join(' ')}`);
  }

  return {
    kind: 'ok',
    params: {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: scopes.join(' '),
      state: validState,
      nonce,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    },
  };
}

export function registerAuthorizeRoutes(app: FastifyInstance, deps: OidcDeps) {
  const secureCookie = deps.config.NODE_ENV === 'production';
  const csp = loginPageCsp(deps.client.redirectUris.map((u) => new URL(u).origin));
  let dummyHash: Promise<string> | undefined;

  function sendHtml(reply: FastifyReply, status: number, html: string) {
    return reply
      .status(status)
      .header('content-security-policy', csp)
      .type('text/html; charset=utf-8')
      .send(html);
  }

  function sendLoginForm(
    reply: FastifyReply,
    status: number,
    params: Record<string, string>,
    error?: string,
    email?: string,
  ) {
    const csrf = issueCsrf(deps.csrfKey);
    reply.header('set-cookie', csrfCookieHeader(csrf.cookieValue, csrf.maxAge, secureCookie));
    return sendHtml(reply, status, renderLoginPage(params, csrf.formToken, error, email));
  }

  app.get('/oauth/authorize', async (req, reply) => {
    const check = checkAuthorizeParams(req.query as Record<string, unknown>, deps);
    if (check.kind === 'fatal') return sendHtml(reply, 400, renderErrorPage(check.message));
    if (check.kind === 'redirect') return reply.redirect(check.location, 302);
    return sendLoginForm(reply, 200, check.params);
  });

  /**
   * Checks the credentials. Returns the user on success, otherwise null. Failures are audited and
   * counted; the 5th consecutive failure locks the account for 15 minutes.
   */
  async function attemptLogin(req: FastifyRequest, email: string, password: string): Promise<UserRow | null> {
    const correlationId = req.correlationId;
    const anonymous = { userId: 'anonymous', role: 'anonymous' as const };
    const audit = (action: string, resourceId: string | null, outcome: 'success' | 'failure', details = {}) =>
      recordAudit(deps.db, {
        actor: anonymous,
        action,
        resourceType: 'user',
        resourceId,
        outcome,
        correlationId,
        details,
      });

    const now = new Date();
    const user = email.length <= 254 ? await findUserByEmail(deps.db, email) : undefined;
    if (!user || isLocked(user.locked_until, now)) {
      // Spend the same time as a real check so unknown and locked accounts are not distinguishable.
      dummyHash ??= hashPassword(randomToken());
      await verifyPassword(password, await dummyHash);
      await audit('LOGIN_FAILED', user?.id ?? null, 'failure', { reason: user ? 'locked' : 'unknown_user' });
      return null;
    }

    if (!(await verifyPassword(password, user.password_hash))) {
      await deps.db.tx(async (tx) => {
        const current = await tx.one<{ failed_login_count: number }>(
          'SELECT failed_login_count FROM users WHERE id = $1 FOR UPDATE',
          [user.id],
        );
        const next = afterFailedLogin(current?.failed_login_count ?? 0, now);
        await tx.query('UPDATE users SET failed_login_count = $2, locked_until = $3 WHERE id = $1', [
          user.id,
          next.failedCount,
          next.lockedUntil?.toISOString() ?? null,
        ]);
        await recordAudit(tx, {
          actor: anonymous,
          action: 'LOGIN_FAILED',
          resourceType: 'user',
          resourceId: user.id,
          outcome: 'failure',
          correlationId,
          details: { reason: 'bad_password' },
        });
        if (next.lockedUntil) {
          await recordAudit(tx, {
            actor: { userId: 'system', role: 'system' },
            action: 'SECURITY_LOCKOUT',
            resourceType: 'user',
            resourceId: user.id,
            outcome: 'success',
            correlationId,
            details: { lockedUntil: next.lockedUntil.toISOString() },
          });
        }
      });
      return null;
    }

    if (user.status !== 'active') {
      await audit('LOGIN_FAILED', user.id, 'failure', { reason: `account_${user.status}` });
      return null;
    }
    return user;
  }

  app.post(
    '/oauth/authorize',
    { config: { rateLimit: { max: deps.config.LOGIN_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const check = checkAuthorizeParams(body, deps);
      if (check.kind === 'fatal') return sendHtml(reply, 400, renderErrorPage(check.message));
      if (check.kind === 'redirect') return reply.redirect(check.location, 302);
      const params = check.params;

      if (!checkCsrf(req, deps.csrfKey, body['csrf'])) {
        return sendLoginForm(reply, 400, params, 'Your sign-in form expired. Please try again.');
      }
      const email = typeof body['email'] === 'string' ? body['email'].trim().toLowerCase() : '';
      const password = typeof body['password'] === 'string' ? body['password'] : '';
      if (!email || !password || password.length > 256)
        return sendLoginForm(reply, 401, params, GENERIC_LOGIN_ERROR, email);

      const user = await attemptLogin(req, email, password);
      // The email box keeps what was typed, so only the password needs re-entering.
      if (!user) return sendLoginForm(reply, 401, params, GENERIC_LOGIN_ERROR, email);

      const code = randomToken();
      const authTime = new Date();
      await deps.db.tx(async (tx) => {
        await tx.query('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1', [
          user.id,
        ]);
        await tx.query(
          `INSERT INTO authorization_codes (code_hash, client_id, redirect_uri, user_id, code_challenge, nonce, scope, auth_time, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            sha256Hex(code),
            params.client_id,
            params.redirect_uri,
            user.id,
            params.code_challenge,
            params.nonce,
            params.scope,
            authTime.toISOString(),
            new Date(authTime.getTime() + AUTH_CODE_TTL_SECONDS * 1000).toISOString(),
          ],
        );
        await recordAudit(tx, {
          actor: { userId: user.id, role: user.role },
          action: 'LOGIN_SUCCEEDED',
          resourceType: 'user',
          resourceId: user.id,
          outcome: 'success',
          correlationId: req.correlationId,
          details: { clientId: params.client_id },
        });
      });

      const location = new URL(params.redirect_uri!);
      location.searchParams.set('code', code);
      location.searchParams.set('state', params.state!);
      // Clear the CSRF cookie: the login form is single use.
      reply.header('set-cookie', csrfCookieHeader('', 0, secureCookie));
      return reply.redirect(location.toString(), 302);
    },
  );
}
