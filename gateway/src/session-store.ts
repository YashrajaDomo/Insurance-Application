// Server-side session storage: a small interface and an in-memory implementation.
// Keys are SHA-256 hashes of the session id / OIDC state, so a memory dump holds no usable cookie values.
// One process only: running several gateway replicas needs sticky sessions or a shared store.
import { createHash } from 'node:crypto';
import type { Role } from '@insurance/service-kit';

export interface Session {
  sessionId: string;
  userId: string;
  role: Role;
  email: string;
  name: string;
  accessToken: string;
  /** Epoch milliseconds. */
  accessTokenExp: number;
  refreshToken?: string;
  csrfToken: string;
  createdAt: number;
  lastSeenAt: number;
}

/** A login started by /auth/login and awaiting /auth/callback. */
export interface PendingLogin {
  nonce: string;
  codeVerifier: string;
  returnTo: string;
  /** SHA-256 of the binding cookie value. */
  bindingHash: string;
  createdAt: number;
}

export interface SessionStore {
  get(sessionId: string): Promise<Session | undefined>;
  /** Writes the whole session. */
  save(session: Session, ttlSeconds: number): Promise<void>;
  /** Updates only lastSeenAt + TTL, so it never overwrites tokens rotated by a concurrent refresh. */
  touch(sessionId: string, lastSeenAt: number, ttlSeconds: number): Promise<void>;
  delete(sessionId: string): Promise<void>;
  putPending(state: string, pending: PendingLogin, ttlSeconds: number): Promise<void>;
  /** Returns and deletes the pending login (single use). */
  takePending(state: string): Promise<PendingLogin | undefined>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

const hash = (v: string) => createHash('sha256').update(v).digest('hex');

export class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, { value: Session; expiresAt: number }>();
  private readonly pending = new Map<string, { value: PendingLogin; expiresAt: number }>();

  async get(sessionId: string) {
    const entry = this.sessions.get(hash(sessionId));
    if (!entry || entry.expiresAt <= Date.now()) return undefined;
    return { ...entry.value };
  }
  async save(session: Session, ttlSeconds: number) {
    this.sweep();
    this.sessions.set(hash(session.sessionId), {
      value: { ...session },
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }
  async touch(sessionId: string, lastSeenAt: number, ttlSeconds: number) {
    const entry = this.sessions.get(hash(sessionId));
    if (!entry) return;
    entry.value.lastSeenAt = lastSeenAt;
    entry.expiresAt = Date.now() + ttlSeconds * 1000;
  }
  async delete(sessionId: string) {
    this.sessions.delete(hash(sessionId));
  }
  async putPending(state: string, pending: PendingLogin, ttlSeconds: number) {
    this.sweep();
    this.pending.set(hash(state), { value: pending, expiresAt: Date.now() + ttlSeconds * 1000 });
  }
  async takePending(state: string) {
    const key = hash(state);
    const entry = this.pending.get(key);
    this.pending.delete(key);
    if (!entry || entry.expiresAt <= Date.now()) return undefined;
    return entry.value;
  }
  async ping() {
    return true;
  }
  async close() {
    this.sessions.clear();
    this.pending.clear();
  }
  /** Drops expired entries so the maps cannot grow without bound. */
  private sweep() {
    const now = Date.now();
    for (const [k, e] of this.sessions) if (e.expiresAt <= now) this.sessions.delete(k);
    for (const [k, e] of this.pending) if (e.expiresAt <= now) this.pending.delete(k);
  }
}

