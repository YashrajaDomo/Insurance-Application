import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { FastifyRequest } from 'fastify';
import { AppError, forbidden } from './errors.js';
import type { Queryable, Tx } from './db.js';
import type { EventEnvelope } from './events.js';
import { recordAudit } from './audit.js';

export const ROLES = ['client', 'agent', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Principal {
  userId: string;
  role: Role;
  email?: string;
  /** Raw bearer token, forwarded only to the gateway's downstream calls. */
  token: string;
}

/** Audit details for a sensitive read checked by AccessPolicy.assertClientAccess (AC-SAF-07). */
export interface AccessAudit {
  action: string;
  resourceType: string;
  resourceId: string;
  correlationId: string;
}

export interface TokenVerifier {
  verify(token: string): Promise<Principal>;
}

/** Verifies RS256/ES256 access tokens issued by identity-access against its JWKS. */
export function createTokenVerifier(opts: {
  issuer: string;
  audience: string;
  jwksUrl?: string;
  keySet?: JWTVerifyGetKey;
}): TokenVerifier {
  const keys =
    opts.keySet ??
    createRemoteJWKSet(new URL(opts.jwksUrl ?? `${opts.issuer}/.well-known/jwks.json`), {
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  return {
    async verify(token: string): Promise<Principal> {
      try {
        const { payload } = await jwtVerify(token, keys, {
          issuer: opts.issuer,
          audience: opts.audience,
          algorithms: ['RS256', 'ES256'],
          clockTolerance: 5,
        });
        const role = payload['role'];
        if (typeof payload.sub !== 'string' || !ROLES.includes(role as Role)) {
          throw new Error('missing claims');
        }
        if (payload['token_use'] !== 'access') throw new Error('not an access token');
        return {
          userId: payload.sub,
          role: role as Role,
          ...(typeof payload['email'] === 'string' ? { email: payload['email'] } : {}),
          token,
        };
      } catch {
        throw new AppError('UNAUTHENTICATED', 'Invalid or expired access token');
      }
    },
  };
}

export function bearerToken(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer ')) return undefined;
  return h.slice(7).trim() || undefined;
}

export function requirePrincipal(req: FastifyRequest): Principal {
  if (!req.principal) throw new AppError('UNAUTHENTICATED', 'Authentication required');
  return req.principal;
}

export function requireRole(req: FastifyRequest, ...roles: Role[]): Principal {
  const p = requirePrincipal(req);
  if (!roles.includes(p.role)) throw forbidden();
  return p;
}

/**
 * Ownership policy shared by every service. Client IDs equal the client's user ID.
 *   client -> only resources where clientId === own userId
 *   agent  -> only clients with an active assignment (projection of identity-access data)
 *   admin  -> all clients
 */
export class AccessPolicy {
  constructor(private readonly db: Queryable) {}

  async canAccessClient(p: Principal, clientId: string): Promise<boolean> {
    if (p.role === 'admin') return true;
    if (p.role === 'client') return p.userId === clientId;
    const rows = await this.db.query(
      'SELECT 1 FROM agent_assignments WHERE agent_id = $1 AND client_id = $2 AND active = true',
      [p.userId, clientId],
    );
    return rows.length > 0;
  }

  /**
   * Throws NOT_FOUND (not FORBIDDEN) for clients/agents so resource existence is not
   * disclosed across accounts. Admins never hit this branch.
   */
  async assertClientAccess(
    p: Principal,
    clientId: string,
    resource = 'Resource',
    audit?: AccessAudit,
  ): Promise<void> {
    const allowed = await this.canAccessClient(p, clientId);
    // Sensitive reads are audited (AC-SAF-07): every denial, and successful reads of someone else's record.
    if (audit && (!allowed || p.userId !== clientId)) {
      await recordAudit(this.db, {
        actor: p,
        action: audit.action,
        resourceType: audit.resourceType,
        resourceId: audit.resourceId,
        outcome: allowed ? 'success' : 'denied',
        correlationId: audit.correlationId,
        details: { clientId },
      });
    }
    if (!allowed) throw new AppError('NOT_FOUND', `${resource} not found`);
  }

  /**
   * SQL predicate that restricts a list query to accessible clients.
   * `column` is the client-id column; `params` is mutated with any new parameters.
   */
  scope(p: Principal, column: string, params: unknown[]): string {
    if (p.role === 'admin') return 'TRUE';
    params.push(p.userId);
    const i = params.length;
    if (p.role === 'client') return `${column} = $${i}`;
    return `${column} IN (SELECT client_id FROM agent_assignments WHERE agent_id = $${i} AND active = true)`;
  }

  async isAccountActive(userId: string): Promise<boolean> {
    const row = await this.db.query<{ status: string }>(
      'SELECT status FROM account_status WHERE user_id = $1',
      [userId],
    );
    return !row[0] || row[0].status === 'active';
  }
}

/** Payload of IdentityChanged (contracts/events/IdentityChanged.v1.schema.json). */
export interface IdentityChangedPayload {
  userId: string;
  role: Role;
  status: 'active' | 'suspended' | 'deactivated';
  email: string;
  displayName: string;
  change: 'created' | 'updated' | 'status_changed' | 'role_changed' | 'assignment_changed';
  /** Full current set of client IDs assigned to the agent (only for role=agent). */
  assignedClientIds?: string[];
}

/**
 * Projects IdentityChanged into the local access tables. Ordering-safe: events older
 * than the stored aggregateVersion are ignored, so duplicates/out-of-order are harmless.
 */
export async function projectIdentityChanged(tx: Tx, event: EventEnvelope): Promise<void> {
  const p = event.payload as unknown as IdentityChangedPayload;
  const v = event.aggregateVersion;
  // account_status.source_version is the per-user high-water mark; if this upsert does
  // not apply, the event is stale or a duplicate and nothing else is touched.
  const applied = await tx.query(
    `INSERT INTO account_status (user_id, status, source_version) VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE SET status = EXCLUDED.status, source_version = EXCLUDED.source_version, updated_at = now()
     WHERE account_status.source_version < EXCLUDED.source_version
     RETURNING user_id`,
    [p.userId, p.status, v],
  );
  if (applied.length === 0) return;
  if (p.role !== 'agent') {
    // No longer an agent (or never was): make sure no client access survives a role change.
    await tx.query(
      'UPDATE agent_assignments SET active = false, source_version = $2, updated_at = now() WHERE agent_id = $1',
      [p.userId, v],
    );
    return;
  }
  if (!p.assignedClientIds) return;
  await tx.query(
    'UPDATE agent_assignments SET active = false, source_version = $2, updated_at = now() WHERE agent_id = $1',
    [p.userId, v],
  );
  for (const clientId of p.assignedClientIds) {
    await tx.query(
      `INSERT INTO agent_assignments (agent_id, client_id, active, source_version) VALUES ($1, $2, true, $3)
       ON CONFLICT (agent_id, client_id) DO UPDATE SET active = true, source_version = EXCLUDED.source_version, updated_at = now()`,
      [p.userId, clientId, v],
    );
  }
}
