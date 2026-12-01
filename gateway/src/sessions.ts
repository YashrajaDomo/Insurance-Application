// Session lifecycle: cookies, idle/absolute expiry, creation, CSRF check and access-token refresh.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply } from 'fastify';
import { AppError, ROLES, type Role } from '@insurance/service-kit';
import type { GatewayConfig } from './config.js';
import type { Metrics } from './metrics.js';
import { accessTokenClaim, accessTokenExpiry, OidcError, randomToken, type OidcClient } from './oidc.js';
import type { Session, SessionStore } from './session-store.js';

/** Refresh the access token when it expires within this window. */
const REFRESH_WINDOW_MS = 30_000;

export function sessionCookieName(cfg: GatewayConfig) {
  return cfg.COOKIE_SECURE ? '__Host-insure_sid' : 'insure_sid';
}
export function loginCookieName(cfg: GatewayConfig) {
  return cfg.COOKIE_SECURE ? '__Host-insure_login' : 'insure_login';
}

export function cookieOptions(cfg: GatewayConfig, maxAgeSeconds?: number) {
  return {
    httpOnly: true,
    secure: cfg.COOKIE_SECURE,
    sameSite: 'lax' as const,
    path: '/',
    ...(maxAgeSeconds ? { maxAge: maxAgeSeconds } : {}),
  };
}

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}

export class Sessions {
  /** In-flight refreshes per session, so parallel requests never reuse a rotated refresh token. */
  private readonly refreshing = new Map<string, Promise<Session>>();

  constructor(
    private readonly cfg: GatewayConfig,
    readonly store: SessionStore,
    private readonly oidc: OidcClient,
    private readonly metrics: Metrics,
  ) {}

  private idleMs() {
    return this.cfg.SESSION_IDLE_MINUTES * 60_000;
  }
  private absoluteMs() {
    return this.cfg.SESSION_ABSOLUTE_HOURS * 3_600_000;
  }

  /** Store TTL: the idle timeout, capped by the remaining absolute lifetime. */
  ttlSeconds(session: Session, now = Date.now()) {
    const remaining = session.createdAt + this.absoluteMs() - now;
    return Math.max(1, Math.ceil(Math.min(this.idleMs(), remaining) / 1000));
  }

  /** Loads a session, enforcing idle and absolute expiry, and records activity. */
  async load(sessionId: string): Promise<Session | undefined> {
    if (!sessionId || sessionId.length > 128) return undefined;
    const session = await this.store.get(sessionId);
    if (!session) return undefined;
    const now = Date.now();
    if (now - session.lastSeenAt > this.idleMs() || now - session.createdAt > this.absoluteMs()) {
      await this.store.delete(sessionId);
      return undefined;
    }
    session.lastSeenAt = now;
    await this.store.touch(sessionId, now, this.ttlSeconds(session, now));
    return session;
  }

  async create(
    data: Omit<Session, 'sessionId' | 'csrfToken' | 'createdAt' | 'lastSeenAt'>,
  ): Promise<Session> {
    const now = Date.now();
    const session: Session = {
      ...data,
      sessionId: randomToken(),
      csrfToken: randomToken(),
      createdAt: now,
      lastSeenAt: now,
    };
    await this.store.save(session, this.ttlSeconds(session, now));
    return session;
  }

  setCookie(reply: FastifyReply, session: Session) {
    void reply.setCookie(
      sessionCookieName(this.cfg),
      session.sessionId,
      cookieOptions(this.cfg, Math.max(1, Math.floor(this.absoluteMs() / 1000))),
    );
  }
  clearCookie(reply: FastifyReply) {
    void reply.clearCookie(sessionCookieName(this.cfg), cookieOptions(this.cfg));
  }

  /** Throws 403 unless the X-CSRF-Token header matches the session's token. */
  checkCsrf(session: Session, header: string | string[] | undefined) {
    if (typeof header !== 'string' || !safeEqual(header, session.csrfToken)) {
      this.metrics.authFailures.inc({ reason: 'csrf' });
      throw new AppError('FORBIDDEN', 'Missing or invalid CSRF token');
    }
  }

  /** Returns the session with an access token valid for at least 30 s, refreshing if needed. */
  async ensureFreshToken(session: Session): Promise<Session> {
    if (session.accessTokenExp - Date.now() > REFRESH_WINDOW_MS) return session;
    let pending = this.refreshing.get(session.sessionId);
    if (!pending) {
      pending = this.refresh(session).finally(() => this.refreshing.delete(session.sessionId));
      this.refreshing.set(session.sessionId, pending);
    }
    return pending;
  }

  private async refresh(session: Session): Promise<Session> {
    // Another request may have refreshed already: re-read before using the refresh token.
    const current = await this.store.get(session.sessionId);
    if (!current) throw new AppError('UNAUTHENTICATED', 'Session expired');
    if (current.accessTokenExp - Date.now() > REFRESH_WINDOW_MS) return current;
    if (!current.refreshToken) return this.endAfterFailedRefresh(current, 'no_refresh_token');
    try {
      const tokens = await this.oidc.refresh(current.refreshToken);
      const role = accessTokenClaim(tokens.access_token, 'role');
      const updated: Session = {
        ...current,
        accessToken: tokens.access_token,
        accessTokenExp: accessTokenExpiry(tokens),
        refreshToken: tokens.refresh_token ?? current.refreshToken,
        role: ROLES.includes(role as Role) ? (role as Role) : current.role,
        lastSeenAt: Date.now(),
      };
      await this.store.save(updated, this.ttlSeconds(updated));
      this.metrics.sessionRefreshes.inc({ outcome: 'success' });
      return updated;
    } catch (err) {
      if (err instanceof OidcError && err.kind === 'unavailable') {
        // Identity is down: keep the session so the user is not logged out by an outage.
        this.metrics.sessionRefreshes.inc({ outcome: 'unavailable' });
        throw new AppError('DEPENDENCY_UNAVAILABLE', 'Identity provider unavailable');
      }
      return this.endAfterFailedRefresh(current, 'rejected');
    }
  }

  private async endAfterFailedRefresh(session: Session, reason: string): Promise<never> {
    this.metrics.sessionRefreshes.inc({ outcome: 'failed' });
    this.metrics.authFailures.inc({ reason: `refresh_${reason}` });
    await this.store.delete(session.sessionId);
    throw new AppError('UNAUTHENTICATED', 'Session expired, please sign in again');
  }
}
