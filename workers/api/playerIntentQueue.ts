import {
  startPlayerDragonBreeding,
  upgradePlayerDragonWithBreedingEggs,
} from './db/playerProgressionIntents.ts';
import type { D1Database } from './db/types.ts';

export type PlayerIntentMessage =
  | {
      schemaVersion: 1;
      kind: 'dragon.breeding.start.v1';
      playerId: string;
      dragonId: string;
      operationId: string;
      expectedStateVersion: number;
      acceptedAt: number;
    }
  | {
      schemaVersion: 1;
      kind: 'dragon.upgrade.breeding-eggs.v1';
      playerId: string;
      dragonId: string;
      operationId: string;
      expectedStateVersion: number;
      acceptedAt: number;
    };

export interface QueueProducer {
  send(message: PlayerIntentMessage, options?: { contentType?: 'json' }): Promise<void>;
}

export interface QueueMessage<T> {
  body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface QueueBatch<T> {
  messages: QueueMessage<T>[];
}

const OPERATION_ID_PATTERN = /^[A-Za-z0-9._:-]{16,128}$/;

export function isPlayerIntentMessage(value: unknown): value is PlayerIntentMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return item.schemaVersion === 1 &&
    (item.kind === 'dragon.breeding.start.v1' || item.kind === 'dragon.upgrade.breeding-eggs.v1') &&
    typeof item.playerId === 'string' && item.playerId.length > 0 && item.playerId.length <= 80 &&
    typeof item.dragonId === 'string' && item.dragonId.length > 0 && item.dragonId.length <= 100 &&
    typeof item.operationId === 'string' && OPERATION_ID_PATTERN.test(item.operationId) &&
    Number.isSafeInteger(item.expectedStateVersion) && Number(item.expectedStateVersion) >= 0 &&
    Number.isSafeInteger(item.acceptedAt) && Number(item.acceptedAt) >= 0 &&
    Object.keys(item).every((key) => [
      'schemaVersion', 'kind', 'playerId', 'dragonId', 'operationId', 'expectedStateVersion', 'acceptedAt',
    ].includes(key));
}

export type QueueIntentOutcome = 'committed' | 'replayed' | 'terminal';

/** A stale version or domain rejection is terminal; only infrastructure exceptions are retried. */
export async function processPlayerIntent(
  db: D1Database,
  message: PlayerIntentMessage,
  now = Date.now(),
): Promise<QueueIntentOutcome> {
  if (!isPlayerIntentMessage(message)) return 'terminal';
  const input = {
    playerId: message.playerId,
    dragonId: message.dragonId,
    operationId: message.operationId,
    expectedStateVersion: message.expectedStateVersion,
  };
  const result = message.kind === 'dragon.breeding.start.v1'
    ? await startPlayerDragonBreeding(db, input, now)
    : await upgradePlayerDragonWithBreedingEggs(db, input, now);
  if (result.kind === 'committed') return 'committed';
  if (result.kind === 'replayed') return 'replayed';
  // Business outcomes (including version conflicts) must not consume Queue retries.
  return 'terminal';
}

/** Process in received order, one message at a time. The Queue is configured with batch size/concurrency 1. */
export async function consumePlayerIntentQueue(
  batch: QueueBatch<unknown>,
  process: (message: PlayerIntentMessage) => Promise<QueueIntentOutcome>,
): Promise<void> {
  for (const message of batch.messages) {
    if (!isPlayerIntentMessage(message.body)) {
      message.ack();
      continue;
    }
    try {
      await process(message.body);
      message.ack();
    } catch {
      // Cloudflare Queue retry/DLQ policy handles transient failures; never ack before processing settles.
      message.retry({ delaySeconds: 5 });
    }
  }
}
