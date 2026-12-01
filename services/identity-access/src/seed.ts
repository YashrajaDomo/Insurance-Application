// Deterministic local/test seed: the 7 users from docs/domain-model.md#seed-data and their assignments.
// Idempotent: only rows actually inserted get an IdentityChanged event. Run with `npm run seed` or SEED_ON_START=true.
import { pathToFileURL } from 'node:url';
import type { Db } from '@insurance/service-kit';
import { hashPassword } from './domain/password.js';
import type { Role, UserStatus } from './domain/user-rules.js';
import { findUserById, publishIdentityChanged, SERVICE } from './users.js';

export const SEED_USERS: {
  id: string;
  email: string;
  role: Role;
  status: UserStatus;
  displayName: string;
}[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'admin@insure.local',
    role: 'admin',
    status: 'active',
    displayName: 'Platform Admin',
  },
  {
    id: '00000000-0000-4000-8000-000000000011',
    email: 'alice.agent@insure.local',
    role: 'agent',
    status: 'active',
    displayName: 'Alice Agent',
  },
  {
    id: '00000000-0000-4000-8000-000000000012',
    email: 'bob.agent@insure.local',
    role: 'agent',
    status: 'active',
    displayName: 'Bob Agent',
  },
  {
    id: '00000000-0000-4000-8000-000000000101',
    email: 'carol.client@insure.local',
    role: 'client',
    status: 'active',
    displayName: 'Carol Client',
  },
  {
    id: '00000000-0000-4000-8000-000000000102',
    email: 'dave.client@insure.local',
    role: 'client',
    status: 'active',
    displayName: 'Dave Client',
  },
  {
    id: '00000000-0000-4000-8000-000000000103',
    email: 'erin.client@insure.local',
    role: 'client',
    status: 'active',
    displayName: 'Erin Client',
  },
  {
    id: '00000000-0000-4000-8000-000000000104',
    email: 'sam.suspended@insure.local',
    role: 'client',
    status: 'suspended',
    displayName: 'Sam Suspended',
  },
];

/** [agentId, clientId]: alice -> carol, dave; bob -> erin. */
export const SEED_ASSIGNMENTS: [string, string][] = [
  ['00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000101'],
  ['00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000102'],
  ['00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000103'],
];

export async function seed(
  db: Db,
  env: { NODE_ENV: string; SEED_PASSWORD?: string | undefined },
): Promise<number> {
  if (env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
  if (!env.SEED_PASSWORD) throw new Error('SEED_PASSWORD must be set to seed users');
  const password = env.SEED_PASSWORD;

  // Hash outside the transaction (scrypt is deliberately slow).
  const hashes = await Promise.all(SEED_USERS.map(() => hashPassword(password)));
  return db.tx(async (tx) => {
    const inserted: string[] = [];
    for (const [i, u] of SEED_USERS.entries()) {
      const rows = await tx.query(
        `INSERT INTO users (id, email, password_hash, role, status, status_reason, display_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id`,
        [
          u.id,
          u.email,
          hashes[i],
          u.role,
          u.status,
          u.status === 'suspended' ? 'Seed: suspended demo account' : null,
          u.displayName,
        ],
      );
      if (rows.length) inserted.push(u.id);
    }
    for (const [agentId, clientId] of SEED_ASSIGNMENTS) {
      if (!inserted.includes(agentId)) continue;
      await tx.query(
        `INSERT INTO client_assignments (agent_id, client_id, created_by) VALUES ($1, $2, 'system') ON CONFLICT DO NOTHING`,
        [agentId, clientId],
      );
    }
    const ctx = {
      producer: SERVICE,
      actor: { userId: 'system' as const, role: 'system' as const },
      correlationId: 'seed-identity-access',
    };
    for (const id of inserted) {
      const user = await findUserById(tx, id);
      await publishIdentityChanged(tx, user!, 'created', ctx);
    }
    return inserted.length;
  });
}

// `npm run seed`: boot the service (runs migrations) with SEED_ON_START=true. Events stay in the outbox
// until the service runs its relay.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { buildService } = await import('./app.js');
  const { InMemoryBroker } = await import('@insurance/service-kit');
  const env = { ...process.env, SEED_ON_START: 'true' };
  const { app, runtime } = await buildService({ env, broker: new InMemoryBroker() });
  await app.close();
  await runtime.bus.close();
  await runtime.db.close();
}
