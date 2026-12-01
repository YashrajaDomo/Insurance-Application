// Authorization checks used by the claim routes: role checks (403) and ownership checks (404),
// with denied mutations written to the audit log (AC-AUTHZ-03).
import type { FastifyRequest } from 'fastify';
import {
  AccessPolicy,
  forbidden,
  notFound,
  recordAudit,
  requirePrincipal,
  type Db,
  type Principal,
  type Role,
} from '@insurance/service-kit';
import { findClaim, type ClaimRow } from '../claim-store.js';

async function auditDenied(
  db: Db,
  req: FastifyRequest,
  p: Principal,
  action: string,
  resourceType: string,
  resourceId: string,
  reason: string,
) {
  await recordAudit(db, {
    actor: p,
    action,
    resourceType,
    resourceId,
    outcome: 'denied',
    correlationId: req.correlationId,
    details: { reason },
  });
}

/** 403 unless the caller has one of `roles`; the denial is audited. */
export async function requireRoleAudited(
  db: Db,
  req: FastifyRequest,
  action: string,
  resourceId: string,
  ...roles: Role[]
): Promise<Principal> {
  const p = requirePrincipal(req);
  if (!roles.includes(p.role)) {
    await auditDenied(db, req, p, action, 'claim', resourceId, 'role');
    throw forbidden();
  }
  return p;
}

/**
 * Loads a claim the caller may access. Missing claims and claims of other accounts both
 * return 404; for mutations (`action` given) the cross-account attempt is audited.
 */
export async function loadAccessibleClaim(
  db: Db,
  req: FastifyRequest,
  id: string,
  action?: string,
): Promise<ClaimRow> {
  const p = requirePrincipal(req);
  const claim = await findClaim(db, id);
  if (!claim) throw notFound('Claim');
  if (!(await new AccessPolicy(db).canAccessClient(p, claim.client_id))) {
    if (action) await auditDenied(db, req, p, action, 'claim', id, 'ownership');
    throw notFound('Claim');
  }
  return claim;
}

/** Same as above for a policy referenced by a new claim. */
export async function assertPolicyAccess(
  db: Db,
  req: FastifyRequest,
  policyId: string,
  clientId: string | undefined,
): Promise<void> {
  const p = requirePrincipal(req);
  if (!clientId) throw notFound('Policy');
  if (!(await new AccessPolicy(db).canAccessClient(p, clientId))) {
    await auditDenied(db, req, p, 'claim.submit', 'policy', policyId, 'ownership');
    throw notFound('Policy');
  }
}
