import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { KIT_MIGRATIONS } from './kit-migrations.js';

/**
 * Minimal database port. Every service owns exactly one database; nothing in this
 * kit can connect to another service's database (the URL comes from that service's env).
 */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  tx<R>(fn: (tx: Tx) => Promise<R>): Promise<R>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export interface Tx extends Queryable {
  one<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
}

function withOne<Q extends Queryable>(q: Q): Q & Tx {
  return Object.assign(q, {
    async one<T>(sql: string, params?: unknown[]) {
      const rows = await q.query<T>(sql, params);
      return rows[0];
    },
  });
}

class PgDb implements Db {
  private readonly pool: pg.Pool;
  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000 });
  }
  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(sql, params)).rows as T[];
  }
  async one<T>(sql: string, params?: unknown[]): Promise<T | undefined> {
    return (await this.query<T>(sql, params))[0];
  }
  async tx<R>(fn: (tx: Tx) => Promise<R>): Promise<R> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const tx = withOne({
        query: async <T>(sql: string, params: unknown[] = []) =>
          (await client.query(sql, params)).rows as T[],
      });
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
  async ping() {
    await this.pool.query('SELECT 1');
  }
  async close() {
    await this.pool.end();
  }
}

/**
 * PGlite is real Postgres compiled to WASM. Used for unit/integration tests and the
 * Docker-free local harness so SQL, constraints and triggers behave exactly as in prod.
 * It is single-connection, so transactions are serialised through a queue.
 */
class PgliteDb implements Db {
  private chain: Promise<unknown> = Promise.resolve();
  private constructor(private readonly pglite: import('@electric-sql/pglite').PGlite) {}

  static async create(dataDir?: string): Promise<PgliteDb> {
    const { PGlite } = await import('@electric-sql/pglite');
    // pgvector is loaded so services that need vector search (notification-document's knowledge base)
    // run the same SQL as on the pgvector/pgvector Postgres image. It only activates on CREATE EXTENSION.
    const { vector } = await import('@electric-sql/pglite-pgvector');
    const instance = new PGlite({ ...(dataDir ? { dataDir } : {}), extensions: { vector } });
    await instance.waitReady;
    return new PgliteDb(instance);
  }

  private serial<R>(fn: () => Promise<R>): Promise<R> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.serial(async () => (await this.pglite.query<T>(sql, params)).rows);
  }
  async one<T>(sql: string, params?: unknown[]): Promise<T | undefined> {
    return (await this.query<T>(sql, params))[0];
  }
  tx<R>(fn: (tx: Tx) => Promise<R>): Promise<R> {
    return this.serial(() =>
      this.pglite.transaction(async (t) =>
        fn(
          withOne({
            query: async <T>(sql: string, params: unknown[] = []) => (await t.query<T>(sql, params)).rows,
          }),
        ),
      ),
    );
  }
  async ping() {
    await this.query('SELECT 1');
  }
  async close() {
    await this.serial(() => this.pglite.close());
  }
}

export async function connectDb(url: string): Promise<Db> {
  if (url === 'pglite:memory') return PgliteDb.create();
  if (url.startsWith('pglite:')) return PgliteDb.create(url.slice('pglite:'.length));
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) return new PgDb(url);
  throw new Error('Unsupported DATABASE_URL scheme');
}

/**
 * Forward-only, ordered SQL migrations. Files are named `NNN_description.sql`.
 * Kit tables (outbox, inbox, audit, idempotency, access projection) are applied first.
 * Each migration runs in its own transaction and is recorded with a checksum so an
 * edited, already-applied migration fails fast instead of silently diverging.
 */
export async function runMigrations(db: Db, dir: string): Promise<string[]> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const files = (await readdir(dir)).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  const migrations = [
    ...KIT_MIGRATIONS,
    ...(await Promise.all(
      files.map(async (f) => ({ name: f, sql: await readFile(path.join(dir, f), 'utf8') })),
    )),
  ];
  const applied = new Map(
    (await db.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations')).map(
      (r) => [r.name, r.checksum],
    ),
  );
  const ran: string[] = [];
  const { createHash } = await import('node:crypto');
  for (const m of migrations) {
    const checksum = createHash('sha256').update(m.sql).digest('hex');
    const prev = applied.get(m.name);
    if (prev) {
      if (prev !== checksum) throw new Error(`Migration ${m.name} was modified after being applied`);
      continue;
    }
    await db.tx(async (tx) => {
      for (const stmt of splitSql(m.sql)) await tx.query(stmt);
      await tx.query('INSERT INTO schema_migrations(name, checksum) VALUES ($1, $2)', [m.name, checksum]);
    });
    ran.push(m.name);
  }
  return ran;
}

/** Splits on `;` at statement ends while respecting `$$` function bodies and quotes. */
export function splitSql(sql: string): string[] {
  const out: string[] = [];
  let buf = '';
  let inDollar = false;
  let inQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    if (!inQuote && sql.startsWith('$$', i)) {
      inDollar = !inDollar;
      buf += '$$';
      i++;
      continue;
    }
    if (!inDollar && ch === "'") inQuote = !inQuote;
    if (!inDollar && !inQuote && ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      buf += '\n';
      continue;
    }
    if (ch === ';' && !inDollar && !inQuote) {
      if (buf.trim()) out.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}
