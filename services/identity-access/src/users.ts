// User table access, the API representation of a user, and publishing IdentityChanged for a changed user.
import {
  enqueueEvent,
  makeEvent,
  projectIdentityChanged,
  type EventContext,
  type EventEnvelope,
  type IdentityChangedPayload,
  type Queryable,
  type Tx,
} from '@insurance/service-kit';
import type { Role, UserStatus } from './domain/user-rules.js';

export const SERVICE = 'identity-access';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
  status: UserStatus;
  status_reason: string | null;
  display_name: string;
  failed_login_count: number;
  locked_until: Date | string | null;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
}

const iso = (v: Date | string) => new Date(v).toISOString();

/** The User resource returned by the API (never includes the password hash). */
export function toUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    statusReason: row.status_reason,
    displayName: row.display_name,
    lockedUntil: row.locked_until ? iso(row.locked_until) : null,
    version: row.version,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function findUserById(
  q: Queryable,
  id: string,
  forUpdate = false,
): Promise<UserRow | undefined> {
  if (!UUID_RE.test(id)) return undefined;
  const rows = await q.query<UserRow>(`SELECT * FROM users WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [
    id,
  ]);
  return rows[0];
}

export async function findUserByEmail(q: Queryable, email: string): Promise<UserRow | undefined> {
  const rows = await q.query<UserRow>('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
  return rows[0];
}

export async function countActiveAdmins(q: Queryable): Promise<number> {
  const rows = await q.query<{ n: string | number }>(
    `SELECT count(*) AS n FROM users WHERE role = 'admin' AND status = 'active'`,
  );
  return Number(rows[0]?.n ?? 0);
}

export async function assignedClientIds(q: Queryable, agentId: string): Promise<string[]> {
  const rows = await q.query<{ client_id: string }>(
    'SELECT client_id FROM client_assignments WHERE agent_id = $1 ORDER BY client_id',
    [agentId],
  );
  return rows.map((r) => r.client_id);
}

/** Bumps the user's version (and updated_at) and returns the new row. */
export async function bumpVersion(tx: Tx, id: string): Promise<UserRow> {
  const rows = await tx.query<UserRow>(
    'UPDATE users SET version = version + 1, updated_at = now() WHERE id = $1 RETURNING *',
    [id],
  );
  return rows[0]!;
}

/**
 * Enqueues IdentityChanged with the user's full current state (agents include the full assignment list)
 * and writes the kit's account_status / agent_assignments projection in the same transaction, so the
 * kit's suspended-account check and AccessPolicy work in this service too.
 */
export async function publishIdentityChanged(
  tx: Tx,
  user: UserRow,
  change: IdentityChangedPayload['change'],
  ctx: EventContext,
): Promise<EventEnvelope> {
  const payload: IdentityChangedPayload = {
    userId: user.id,
    role: user.role,
    status: user.status,
    email: user.email,
    displayName: user.display_name,
    change,
  };
  if (user.role === 'agent') payload.assignedClientIds = await assignedClientIds(tx, user.id);
  const event = makeEvent(
    {
      eventType: 'IdentityChanged',
      aggregateType: 'user',
      aggregateId: user.id,
      aggregateVersion: user.version,
      payload,
    },
    ctx,
  ) as unknown as EventEnvelope;
  await enqueueEvent(tx, event);
  await projectIdentityChanged(tx, event);
  // The kit projection only touches assignments for agents; a former agent must lose them here too.
  if (user.role !== 'agent') {
    await tx.query('UPDATE agent_assignments SET active = false, updated_at = now() WHERE agent_id = $1', [
      user.id,
    ]);
  }
  return event;
}
