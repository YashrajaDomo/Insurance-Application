// Refresh token families: create on sign-in, rotate on every use, revoke the whole family on reuse.
import { randomUUID } from 'node:crypto';
import type { Queryable, Tx } from '@insurance/service-kit';
import { sha256Hex } from '../domain/pkce.js';
import { findUserById, type UserRow } from '../users.js';
import { randomToken, REFRESH_FAMILY_TTL_SECONDS } from './tokens.js';

type RevokeReason = 'reuse_detected' | 'code_reuse' | 'revoked' | 'user_inactive' | 'password_changed';

interface FamilyRow {
  id: string;
  user_id: string;
  client_id: string;
  scope: string;
  auth_time: Date | string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
}

async function insertToken(tx: Tx, familyId: string): Promise<string> {
  const token = randomToken();
  await tx.query('INSERT INTO refresh_tokens (token_hash, family_id) VALUES ($1, $2)', [
    sha256Hex(token),
    familyId,
  ]);
  return token;
}

/** Starts a new family for a fresh sign-in and returns its first refresh token. */
export async function startFamily(
  tx: Tx,
  f: { userId: string; clientId: string; scope: string; authTime: Date },
): Promise<{ familyId: string; token: string; expiresAt: Date }> {
  const familyId = randomUUID();
  const expiresAt = new Date(Date.now() + REFRESH_FAMILY_TTL_SECONDS * 1000);
  await tx.query(
    `INSERT INTO refresh_token_families (id, user_id, client_id, scope, auth_time, expires_at) VALUES ($1, $2, $3, $4, $5, $6)`,
    [familyId, f.userId, f.clientId, f.scope, f.authTime.toISOString(), expiresAt.toISOString()],
  );
  return { familyId, token: await insertToken(tx, familyId), expiresAt };
}

export async function revokeFamily(q: Queryable, familyId: string, reason: RevokeReason): Promise<void> {
  await q.query(
    'UPDATE refresh_token_families SET revoked_at = now(), revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL',
    [familyId, reason],
  );
}

export async function revokeUserFamilies(q: Queryable, userId: string, reason: RevokeReason): Promise<void> {
  await q.query(
    'UPDATE refresh_token_families SET revoked_at = now(), revoked_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL',
    [userId, reason],
  );
}

export type RotateResult =
  | { kind: 'ok'; token: string; user: UserRow; scope: string; expiresAt: Date }
  | { kind: 'invalid' }
  | { kind: 'reuse'; familyId: string; userId: string }
  | { kind: 'inactive'; userId: string };

/** Exchanges a refresh token for a new one in the same family. */
export async function rotateRefreshToken(tx: Tx, token: string, clientId: string): Promise<RotateResult> {
  const hash = sha256Hex(token);
  const rows = await tx.query<FamilyRow & { used_at: Date | string | null }>(
    `SELECT f.*, t.used_at FROM refresh_tokens t JOIN refresh_token_families f ON f.id = t.family_id
     WHERE t.token_hash = $1 FOR UPDATE`,
    [hash],
  );
  const row = rows[0];
  if (!row || row.client_id !== clientId || row.revoked_at) return { kind: 'invalid' };

  // A token that was already rotated is being replayed: assume theft and kill the whole family.
  const marked = row.used_at
    ? []
    : await tx.query(
        'UPDATE refresh_tokens SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL RETURNING token_hash',
        [hash],
      );
  if (marked.length === 0) {
    await revokeFamily(tx, row.id, 'reuse_detected');
    return { kind: 'reuse', familyId: row.id, userId: row.user_id };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) return { kind: 'invalid' };

  const user = await findUserById(tx, row.user_id);
  if (!user || user.status !== 'active') {
    await revokeFamily(tx, row.id, 'user_inactive');
    return { kind: 'inactive', userId: row.user_id };
  }
  return {
    kind: 'ok',
    token: await insertToken(tx, row.id),
    user,
    scope: row.scope,
    expiresAt: new Date(row.expires_at),
  };
}

/** Finds the family of a refresh token (used, current or revoked) for /oauth/revoke. */
export async function findFamilyByToken(q: Queryable, token: string): Promise<FamilyRow | undefined> {
  const rows = await q.query<FamilyRow>(
    `SELECT f.* FROM refresh_tokens t JOIN refresh_token_families f ON f.id = t.family_id WHERE t.token_hash = $1`,
    [sha256Hex(token)],
  );
  return rows[0];
}
