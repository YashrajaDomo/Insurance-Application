#!/usr/bin/env node
// Moves dead-lettered messages from `<service>.dlq` back to the queue they failed on (header `x-queue`,
// default `<service>.events`) with a fresh retry budget. Fix the root cause first (see docs/runbook.md).
// Usage: node scripts/dlq-replay.mjs <service> [--dry-run] [--limit N]
// Broker URL: EVENT_BUS_URL, else amqp://insurance:$RABBITMQ_PASSWORD@localhost:5672/insurance
import amqp from 'amqplib';

const args = process.argv.slice(2);
const service = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
const dryRun = args.includes('--dry-run');
const limitIdx = args.indexOf('--limit');
const limit = limitIdx >= 0 ? Number(args[limitIdx + 1]) : Infinity;
if (!service || !/^[a-z-]+$/.test(service)) {
  console.error('usage: node scripts/dlq-replay.mjs <service> [--dry-run] [--limit N]');
  process.exit(2);
}

const url =
  process.env.EVENT_BUS_URL ??
  `amqp://insurance:${encodeURIComponent(process.env.RABBITMQ_PASSWORD ?? '')}@localhost:5672/insurance`;
const dlq = `${service}.dlq`;
const conn = await amqp.connect(url);
const ch = await conn.createConfirmChannel();
await ch.checkQueue(dlq);

let seen = 0;
let moved = 0;
while (seen < limit) {
  const msg = await ch.get(dlq, { noAck: false });
  if (!msg) break;
  seen++;
  const headers = msg.properties.headers ?? {};
  const target = String(headers['x-queue'] ?? `${service}.events`);
  let eventId = msg.properties.messageId;
  let eventType = msg.properties.type;
  try {
    const body = JSON.parse(msg.content.toString('utf8'));
    eventId ??= body.eventId;
    eventType ??= body.eventType;
  } catch {
    /* unparseable: still replayable after a producer fix, shown as-is */
  }
  console.log(
    `${dryRun ? '[dry-run] ' : ''}${eventType ?? '?'} ${eventId ?? '?'} -> ${target}  attempts=${headers['x-attempt'] ?? '?'}  error=${headers['x-error'] ?? '-'}`,
  );
  if (!target.startsWith(`${service}.`)) {
    console.error(`  refusing: target queue ${target} does not belong to ${service}; left in DLQ`);
    continue; // stays unacked and returns to the DLQ when the channel closes
  }
  if (dryRun) continue; // unacked messages return to the DLQ when the channel closes
  ch.sendToQueue(target, msg.content, {
    ...msg.properties,
    persistent: true,
    headers: {
      ...headers,
      'x-attempt': 1,
      'x-last-error': headers['x-error'],
      'x-replayed-at': new Date().toISOString(),
      'x-replay-count': Number(headers['x-replay-count'] ?? 0) + 1,
    },
  });
  await ch.waitForConfirms();
  ch.ack(msg);
  moved++;
}

await ch.close();
await conn.close();
console.log(`${dryRun ? 'inspected' : 'replayed'} ${dryRun ? seen : moved} message(s) from ${dlq}`);
