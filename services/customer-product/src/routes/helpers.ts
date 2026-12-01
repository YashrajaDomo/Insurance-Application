/** Small HTTP helpers shared by the route files: If-Match parsing and audit of denied mutations. */
import type { FastifyRequest } from 'fastify';
import { AppError, recordAudit, requirePrincipal, type Db } from '@insurance/service-kit';

/** Optional `If-Match: "<version>"` header. Returns undefined when absent; 400 when malformed. */
export function ifMatchVersion(req: FastifyRequest): number | undefined {
  const raw = req.headers['if-match'];
  if (raw === undefined) return undefined;
  const m = /^(?:W\/)?"?(\d{1,9})"?$/.exec(String(raw).trim());
  if (!m)
    throw new AppError('VALIDATION_FAILED', 'Invalid If-Match header', [
      { path: 'If-Match', message: 'must be "<version>"' },
    ]);
  return Number(m[1]);
}

export function assertVersion(expected: number | undefined, actual: number): void {
  if (expected !== undefined && expected !== actual) {
    throw new AppError('CONFLICT', `Version mismatch: resource is at version ${actual}`);
  }
}

/** Records an authorization denial on a mutation (outside any failed transaction), AC-AUTHZ-03 / AC-AUD-03. */
export async function auditDenied(
  db: Db,
  req: FastifyRequest,
  action: string,
  resourceType: string,
  resourceId: string | null,
  reason: string,
): Promise<void> {
  const p = requirePrincipal(req);
  await recordAudit(db, {
    actor: { userId: p.userId, role: p.role },
    action,
    resourceType,
    resourceId,
    outcome: 'denied',
    correlationId: req.correlationId,
    details: { reason },
  });
}
