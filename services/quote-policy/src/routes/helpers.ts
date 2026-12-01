// Small helpers shared by the route files: role/ownership checks that audit denials,
// If-Match handling and path id parsing.
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AccessPolicy,
  AppError,
  parse,
  recordAudit,
  requirePrincipal,
  type Principal,
  type Queryable,
  type Role,
} from '@insurance/service-kit';

export const idParams = z.object({ id: z.uuid() }).strict();

export function parseId(req: FastifyRequest): string {
  return parse(idParams, req.params).id;
}

/** Records an authorization denial for a mutation (outside any failed transaction). */
export async function auditDenied(
  db: Queryable,
  req: FastifyRequest,
  action: string,
  resourceType: string,
  resourceId: string | null,
) {
  const p = requirePrincipal(req);
  await recordAudit(db, {
    actor: { userId: p.userId, role: p.role },
    action,
    resourceType,
    resourceId,
    outcome: 'denied',
    correlationId: req.correlationId,
  });
}

/** Role check for a mutation: 403 + denied audit record when the role is not allowed. */
export async function requireRoleForMutation(
  db: Queryable,
  req: FastifyRequest,
  roles: Role[],
  action: string,
  resourceType: string,
  resourceId: string | null,
): Promise<Principal> {
  const p = requirePrincipal(req);
  if (!roles.includes(p.role)) {
    await auditDenied(db, req, action, resourceType, resourceId);
    throw new AppError('FORBIDDEN', 'You do not have permission to perform this action');
  }
  return p;
}

/**
 * Ownership check. Cross-account access => 404 (no existence disclosure).
 * Pass `action` for mutations so the denial is audited.
 */
export async function ensureClientAccess(
  db: Queryable,
  req: FastifyRequest,
  clientId: string,
  resourceName: string,
  audit?: { action: string; resourceType: string; resourceId: string | null },
) {
  const p = requirePrincipal(req);
  const allowed = await new AccessPolicy(db).canAccessClient(p, clientId);
  if (allowed) return;
  if (audit) await auditDenied(db, req, audit.action, audit.resourceType, audit.resourceId);
  throw new AppError('NOT_FOUND', `${resourceName} not found`);
}

/** Optional `If-Match: "<version>"`: 409 CONFLICT when it does not match the current version. */
export function checkIfMatch(req: FastifyRequest, currentVersion: number) {
  const raw = req.headers['if-match'];
  if (raw === undefined) return;
  const value = String(raw).replace(/^W\//, '').replaceAll('"', '').trim();
  if (!/^\d+$/.test(value)) {
    throw new AppError('VALIDATION_FAILED', 'Invalid If-Match header', [
      { path: 'If-Match', message: 'must be "<version>"' },
    ]);
  }
  if (Number(value) !== currentVersion) {
    throw new AppError('CONFLICT', `Resource version is ${currentVersion}, not ${value}`);
  }
}

/** ISO string for timestamps coming back from Postgres (Date or string). */
export function iso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
}
