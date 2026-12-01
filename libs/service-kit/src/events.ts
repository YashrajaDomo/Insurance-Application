import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { Db, Tx } from './db.js';
import type { Principal } from './auth.js';

/**
 * Canonical event envelope (contracts/events/envelope.schema.json, docs/event-catalog.md).
 * `schemaVersion` versions the payload shape; `aggregateVersion` is a monotonically
 * increasing per-aggregate counter consumers use to discard stale/out-of-order events.
 */
export interface EventEnvelope<P = Record<string, unknown>> {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: string;
  producer: string;
  actor: { id: string; role: string };
  correlationId: string;
  causationId?: string;
  payload: P;
}

export interface NewEvent<P> {
  eventType: string;
  schemaVersion?: number;
  aggregateType: string;
  aggregateId: string;
  aggregateVersion: number;
  payload: P;
}

export interface EventContext {
  producer: string;
  actor: Pick<Principal, 'userId' | 'role'> | { userId: 'system'; role: 'system' };
  correlationId: string;
  causationId?: string;
}

export function makeEvent<P>(e: NewEvent<P>, ctx: EventContext): EventEnvelope<P> {
  return {
    eventId: randomUUID(),
    eventType: e.eventType,
    schemaVersion: e.schemaVersion ?? 1,
    aggregateType: e.aggregateType,
    aggregateId: e.aggregateId,
    aggregateVersion: e.aggregateVersion,
    occurredAt: new Date().toISOString(),
    producer: ctx.producer,
    actor: { id: ctx.actor.userId, role: ctx.actor.role },
    correlationId: ctx.correlationId,
    ...(ctx.causationId ? { causationId: ctx.causationId } : {}),
    payload: e.payload,
  };
}

/**
 * Transactional outbox: call inside the same transaction as the state change so the
 * event is published if and only if the change commits. No distributed transactions.
 */
export async function enqueueEvent<P>(tx: Tx, envelope: EventEnvelope<P>): Promise<void> {
  await tx.query('INSERT INTO outbox (id, event_type, envelope) VALUES ($1, $2, $3)', [
    envelope.eventId,
    envelope.eventType,
    JSON.stringify(envelope),
  ]);
}

export type EventHandler = (event: EventEnvelope) => Promise<void>;

export interface Subscription {
  /** Durable queue name, conventionally `<service>.events`. */
  queue: string;
  eventTypes: string[];
  handler: EventHandler;
}

export interface EventBus {
  publish(envelope: EventEnvelope): Promise<void>;
  subscribe(sub: Subscription): Promise<void>;
  healthy(): boolean;
  close(): Promise<void>;
}

export interface RetryPolicy {
  maxAttempts: number;
  /** Delay before attempt n (1-based retries): base * factor^(n-1), capped. */
  baseDelayMs: number;
  factor: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY: RetryPolicy = {
  maxAttempts: 6,
  baseDelayMs: 1000,
  factor: 4,
  maxDelayMs: 5 * 60_000,
};

export function backoffDelay(policy: RetryPolicy, retry: number): number {
  return Math.min(policy.maxDelayMs, policy.baseDelayMs * policy.factor ** (retry - 1));
}

export interface DeadLetter {
  queue: string;
  event: EventEnvelope;
  error: string;
  attempts: number;
  failedAt: string;
}

/**
 * In-process broker with the same semantics as the RabbitMQ topology: per-queue fan-out,
 * at-least-once delivery, exponential-backoff retries and a dead-letter list. Shared by
 * all services in the Docker-free harness and in tests. It can inject duplicate deliveries
 * to prove consumer idempotency.
 */
export class InMemoryBroker {
  readonly deadLetters: DeadLetter[] = [];
  readonly published: EventEnvelope[] = [];
  private readonly subs: Subscription[] = [];
  private inflight = new Set<Promise<void>>();
  duplicateDelivery = false;

  constructor(
    private readonly retry: RetryPolicy = { maxAttempts: 4, baseDelayMs: 5, factor: 2, maxDelayMs: 50 },
    private readonly logger?: Logger,
  ) {}

  bus(): EventBus {
    return {
      publish: async (env) => this.publish(env),
      subscribe: async (sub) => {
        this.subs.push(sub);
      },
      healthy: () => true,
      close: async () => undefined,
    };
  }

  private publish(env: EventEnvelope) {
    // Deliver a deep copy so producers and consumers never share object references.
    const copy = JSON.parse(JSON.stringify(env)) as EventEnvelope;
    this.published.push(copy);
    for (const sub of this.subs) {
      if (!sub.eventTypes.includes(env.eventType) && !sub.eventTypes.includes('*')) continue;
      const times = this.duplicateDelivery ? 2 : 1;
      for (let i = 0; i < times; i++) this.track(this.deliver(sub, copy, 1));
    }
  }

  private track(p: Promise<void>) {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private async deliver(sub: Subscription, env: EventEnvelope, attempt: number): Promise<void> {
    await new Promise((r) => setImmediate(r));
    try {
      await sub.handler(structuredClone(env));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt >= this.retry.maxAttempts) {
        this.logger?.error({ queue: sub.queue, eventId: env.eventId, err: message }, 'event dead-lettered');
        this.deadLetters.push({
          queue: sub.queue,
          event: env,
          error: message,
          attempts: attempt,
          failedAt: new Date().toISOString(),
        });
        return;
      }
      await new Promise((r) => setTimeout(r, backoffDelay(this.retry, attempt)));
      await this.deliver(sub, env, attempt + 1);
    }
  }

  /** Wait until every in-flight delivery (including retries) has settled. */
  async drain(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }
}

/**
 * Polls the outbox and publishes pending events in creation order. Safe to run on many
 * replicas thanks to `FOR UPDATE SKIP LOCKED`.
 */
export class OutboxRelay {
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
    private readonly logger: Logger,
    private readonly pollMs = 500,
  ) {}

  start() {
    const tick = async () => {
      try {
        await this.flush();
      } catch (err) {
        this.logger.error({ err }, 'outbox relay tick failed');
      }
      this.timer = setTimeout(tick, this.pollMs);
    };
    this.timer = setTimeout(tick, this.pollMs);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }

  /** Publish everything pending now. Returns number published. */
  async flush(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let count = 0;
    try {
      for (;;) {
        const published = await this.db.tx(async (tx) => {
          const rows = await tx.query<{ id: string; envelope: EventEnvelope | string }>(
            `SELECT id, envelope FROM outbox WHERE published_at IS NULL
             ORDER BY created_at, id LIMIT 50 FOR UPDATE SKIP LOCKED`,
          );
          for (const row of rows) {
            const env =
              typeof row.envelope === 'string' ? (JSON.parse(row.envelope) as EventEnvelope) : row.envelope;
            try {
              await this.bus.publish(env);
              await tx.query(
                'UPDATE outbox SET published_at = now(), attempts = attempts + 1 WHERE id = $1',
                [row.id],
              );
            } catch (err) {
              await tx.query('UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [
                row.id,
                String(err),
              ]);
              throw err;
            }
          }
          return rows.length;
        });
        count += published;
        if (published < 50) break;
      }
    } finally {
      this.running = false;
    }
    return count;
  }
}

/**
 * Idempotent consumer: records (consumer, eventId) in the same transaction as the
 * side effects. A redelivered event is a no-op. Returns false if it was a duplicate.
 */
export async function consumeOnce(
  db: Db,
  consumer: string,
  event: EventEnvelope,
  fn: (tx: Tx) => Promise<void>,
): Promise<boolean> {
  return db.tx(async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO processed_events (consumer, event_id, event_type) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING event_id`,
      [consumer, event.eventId, event.eventType],
    );
    if (inserted.length === 0) return false;
    await fn(tx);
    return true;
  });
}

export async function connectEventBus(
  url: string,
  service: string,
  logger: Logger,
  broker?: InMemoryBroker,
): Promise<EventBus> {
  if (url === 'memory') {
    // No shared broker = a single service running alone: events stay inside this process.
    if (!broker)
      logger.warn('EVENT_BUS_URL=memory without a shared broker: events will not leave this process');
    return (broker ?? new InMemoryBroker(undefined, logger)).bus();
  }
  const { RabbitMqEventBus } = await import('./rabbitmq.js');
  return RabbitMqEventBus.connect(url, service, logger);
}
