// Small checks shared by the /v1 routes: admin-only mutations (denials are audited) and If-Match.
import type { FastifyRequest } from 'fastify';
import {
  AppError,
  forbidden,
  recordAudit,
  requirePrincipal,
  type Db,
  type Principal,
} from '@insurance/service-kit';

/** Records a denied mutation in the audit log (outside any failed transaction). */
export async function auditDenied(
  db: Db,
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

/** Admin-only mutation: a non-admin caller gets 403 and the attempt is audited. */
export async function requireAdminFor(
  db: Db,
  req: FastifyRequest,
  action: string,
  resourceType: string,
  resourceId: string | null,
): Promise<Principal> {
  const p = requirePrincipal(req);
  if (p.role !== 'admin') {
    await auditDenied(db, req, action, resourceType, resourceId);
    throw forbidden();
  }
  return p;
}

/** Optional `If-Match: "<version>"`; a mismatch is a 409 CONFLICT. */
export function checkIfMatch(req: FastifyRequest, currentVersion: number) {
  const header = req.headers['if-match'];
  if (typeof header !== 'string') return;
  const expected = Number(header.replaceAll('"', '').replace(/^W\//, ''));
  if (expected !== currentVersion)
    throw new AppError('CONFLICT', `Version mismatch: current version is ${currentVersion}`);
}

/** Postgres unique violation (e.g. duplicate email inserted concurrently). */
export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === '23505';
}
