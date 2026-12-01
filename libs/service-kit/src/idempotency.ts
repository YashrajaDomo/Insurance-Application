import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { AppError } from './errors.js';
import type { Db, Tx } from './db.js';

const KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function idempotencyKey(req: FastifyRequest, required = true): string | undefined {
  const raw = req.headers['idempotency-key'];
  const key = Array.isArray(raw) ? raw[0] : raw;
  if (!key) {
    if (required)
      throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required for this operation');
    return undefined;
  }
  if (!KEY_RE.test(key)) {
    throw new AppError('VALIDATION_FAILED', 'Invalid Idempotency-Key', [
      { path: 'Idempotency-Key', message: 'must be 16-128 chars of [A-Za-z0-9_-]' },
    ]);
  }
  return key;
}

export interface StoredResponse<T> {
  status: number;
  body: T;
  replayed: boolean;
}

/**
 * Executes `fn` at most once per (actor, key). The key row is inserted in the same
 * transaction as the business change, so concurrent duplicates block on the primary key
 * and then observe the committed response. Same key + different body => 422.
 */
export async function withIdempotency<T>(
  db: Db,
  actorId: string,
  key: string,
  requestBody: unknown,
  fn: (tx: Tx) => Promise<{ status: number; body: T }>,
): Promise<StoredResponse<T>> {
  const hash = createHash('sha256').update(stableStringify(requestBody)).digest('hex');
  const existing = await lookup<T>(db, actorId, key, hash);
  if (existing) return existing;
  try {
    return await db.tx(async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO idempotency_keys (actor_id, key, request_hash) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING RETURNING key`,
        [actorId, key, hash],
      );
      if (inserted.length === 0) throw new RaceLost();
      const result = await fn(tx);
      await tx.query(
        'UPDATE idempotency_keys SET response_status = $3, response_body = $4 WHERE actor_id = $1 AND key = $2',
        [actorId, key, result.status, JSON.stringify(result.body)],
      );
      return { ...result, replayed: false };
    });
  } catch (err) {
    if (!(err instanceof RaceLost)) throw err;
    const after = await lookup<T>(db, actorId, key, hash);
    if (after) return after;
    throw new AppError(
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      'A request with this Idempotency-Key is still in progress',
    );
  }
}

class RaceLost extends Error {}

async function lookup<T>(
  db: Db,
  actorId: string,
  key: string,
  hash: string,
): Promise<StoredResponse<T> | undefined> {
  const row = await db.one<{
    request_hash: string;
    response_status: number | null;
    response_body: T | string | null;
  }>(
    'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE actor_id = $1 AND key = $2',
    [actorId, key],
  );
  if (!row) return undefined;
  if (row.request_hash !== hash) {
    throw new AppError('IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was already used with a different request');
  }
  if (row.response_status == null) {
    throw new AppError(
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      'A request with this Idempotency-Key is still in progress',
    );
  }
  const body =
    typeof row.response_body === 'string' ? (JSON.parse(row.response_body) as T) : (row.response_body as T);
  return { status: row.response_status, body, replayed: true };
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`;
}
