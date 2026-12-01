import amqp, { type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import type { Logger } from 'pino';
import {
  DEFAULT_RETRY,
  backoffDelay,
  type EventBus,
  type EventEnvelope,
  type RetryPolicy,
  type Subscription,
} from './events.js';

export const EXCHANGE = 'insurance.events';

/**
 * RabbitMQ topology per consuming service `<svc>`:
 *   insurance.events (topic) --eventType--> <svc>.events
 *   on failure attempt n    --> <svc>.retry.<n> (TTL = backoff(n), DLX -> <svc>.events)
 *   after maxAttempts       --> <svc>.dlq  (monitored; replay via scripts/dlq-replay.mjs)
 */
export class RabbitMqEventBus implements EventBus {
  private ok = true;
  private constructor(
    private readonly conn: ChannelModel,
    private readonly pub: ConfirmChannel,
    private readonly sub: Channel,
    private readonly service: string,
    private readonly logger: Logger,
    private readonly retry: RetryPolicy,
  ) {
    conn.on('error', (err) => {
      this.ok = false;
      logger.error({ err }, 'rabbitmq connection error');
    });
    conn.on('close', () => {
      this.ok = false;
      logger.error('rabbitmq connection closed; readiness will fail so the orchestrator restarts the pod');
    });
  }

  static async connect(
    url: string,
    service: string,
    logger: Logger,
    retry = DEFAULT_RETRY,
  ): Promise<RabbitMqEventBus> {
    const conn = await amqp.connect(url);
    const pub = await conn.createConfirmChannel();
    const sub = await conn.createChannel();
    await pub.assertExchange(EXCHANGE, 'topic', { durable: true });
    await sub.prefetch(16);
    return new RabbitMqEventBus(conn, pub, sub, service, logger, retry);
  }

  async publish(envelope: EventEnvelope): Promise<void> {
    const body = Buffer.from(JSON.stringify(envelope));
    await new Promise<void>((resolve, reject) => {
      this.pub.publish(
        EXCHANGE,
        envelope.eventType,
        body,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: envelope.eventId,
          correlationId: envelope.correlationId,
          type: envelope.eventType,
          timestamp: Math.floor(Date.parse(envelope.occurredAt) / 1000),
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
  }

  async subscribe({ queue, eventTypes, handler }: Subscription): Promise<void> {
    const ch = this.sub;
    await ch.assertQueue(queue, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
    await ch.assertQueue(`${this.service}.dlq`, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
    for (let n = 1; n < this.retry.maxAttempts; n++) {
      await ch.assertQueue(`${queue}.retry.${n}`, {
        durable: true,
        arguments: {
          'x-message-ttl': backoffDelay(this.retry, n),
          'x-dead-letter-exchange': '',
          'x-dead-letter-routing-key': queue,
        },
      });
    }
    for (const t of eventTypes) await ch.bindQueue(queue, EXCHANGE, t === '*' ? '#' : t);

    await ch.consume(queue, async (msg: ConsumeMessage | null) => {
      if (!msg) return;
      const attempt = Number(msg.properties.headers?.['x-attempt'] ?? 1);
      let env: EventEnvelope;
      try {
        env = JSON.parse(msg.content.toString('utf8')) as EventEnvelope;
      } catch {
        // Poison message: cannot be parsed, retrying will never help.
        ch.sendToQueue(`${this.service}.dlq`, msg.content, {
          headers: { 'x-error': 'unparseable', 'x-queue': queue },
        });
        ch.ack(msg);
        return;
      }
      try {
        await handler(env);
        ch.ack(msg);
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        const target =
          attempt >= this.retry.maxAttempts ? `${this.service}.dlq` : `${queue}.retry.${attempt}`;
        this.logger.warn(
          { eventId: env.eventId, eventType: env.eventType, attempt, target, error },
          'event handling failed',
        );
        ch.sendToQueue(target, msg.content, {
          ...msg.properties,
          headers: {
            ...msg.properties.headers,
            'x-attempt': attempt + 1,
            'x-error': error.slice(0, 500),
            'x-queue': queue,
          },
        });
        ch.ack(msg);
      }
    });
  }

  healthy() {
    return this.ok;
  }

  async close() {
    await this.conn.close().catch(() => undefined);
  }
}
