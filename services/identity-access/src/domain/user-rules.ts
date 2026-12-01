// Pure rules for user status changes, the last-admin invariant and login lockout.
export type Role = 'client' | 'agent' | 'admin';
export type UserStatus = 'active' | 'suspended' | 'deactivated';

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;

const ALLOWED_STATUS_CHANGES: Record<UserStatus, UserStatus[]> = {
  active: ['suspended', 'deactivated'],
  suspended: ['active', 'deactivated'],
  deactivated: [],
};

export function canChangeStatus(from: UserStatus, to: UserStatus): boolean {
  return ALLOWED_STATUS_CHANGES[from].includes(to);
}

/**
 * True when the change would leave no active admin: the target is currently an active admin, it is
 * the only one, and the change makes it inactive or not an admin.
 */
export function removesLastActiveAdmin(
  target: { role: Role; status: UserStatus },
  change: { role?: Role; status?: UserStatus },
  activeAdminCount: number,
): boolean {
  if (target.role !== 'admin' || target.status !== 'active') return false;
  const stillAdmin = (change.role ?? target.role) === 'admin';
  const stillActive = (change.status ?? target.status) === 'active';
  if (stillAdmin && stillActive) return false;
  return activeAdminCount <= 1;
}

/** Applies one failed login. Reaching the limit locks the account and resets the counter. */
export function afterFailedLogin(
  failedCount: number,
  now: Date,
): { failedCount: number; lockedUntil: Date | null } {
  const next = failedCount + 1;
  if (next >= MAX_FAILED_LOGINS) {
    return { failedCount: 0, lockedUntil: new Date(now.getTime() + LOCKOUT_MINUTES * 60_000) };
  }
  return { failedCount: next, lockedUntil: null };
}

export function isLocked(lockedUntil: Date | string | null, now: Date): boolean {
  return lockedUntil !== null && new Date(lockedUntil).getTime() > now.getTime();
}
