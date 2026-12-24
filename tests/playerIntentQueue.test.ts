import assert from 'node:assert/strict';
import test from 'node:test';
import {
  consumePlayerIntentQueue,
  isPlayerIntentMessage,
} from '../workers/api/playerIntentQueue.ts';
import type { PlayerIntentMessage, QueueMessage } from '../workers/api/playerIntentQueue.ts';

const validMessage: PlayerIntentMessage = {
  schemaVersion: 1,
  kind: 'dragon.breeding.start.v1',
  playerId: 'player-1',
  dragonId: 'dragon-1',
  operationId: 'breeding-start-operation-001',
  expectedStateVersion: 2,
  acceptedAt: 1_700_000_000_000,
};

function message(body: unknown, actions: string[]): QueueMessage<unknown> {
  return {
    body,
    ack() { actions.push('ack'); },
    retry(options) { actions.push(`retry:${options?.delaySeconds ?? 0}`); },
  };
}

test('queue message validator accepts only bounded versioned intent contracts', () => {
  assert.equal(isPlayerIntentMessage(validMessage), true);
  assert.equal(isPlayerIntentMessage({ ...validMessage, playerId: 'x'.repeat(81) }), false);
  assert.equal(isPlayerIntentMessage({ ...validMessage, expectedStateVersion: -1 }), false);
  assert.equal(isPlayerIntentMessage({ ...validMessage, kind: 'arbitrary.sql' }), false);
  assert.equal(isPlayerIntentMessage({ ...validMessage, playerId: 'player-1', untrustedReward: 999 }), false);
});

test('consumer acknowledges only after successful dispatch and preserves batch order', async () => {
  const actions: string[] = [];
  const first = message(validMessage, actions);
  const second = message({ ...validMessage, operationId: 'breeding-upgrade-operation-002' }, actions);
  const seen: string[] = [];
  await consumePlayerIntentQueue({ messages: [first, second] }, async (body) => {
    seen.push(body.operationId);
    actions.push(`done:${body.operationId}`);
    return 'committed';
  });
  assert.deepEqual(seen, [validMessage.operationId, 'breeding-upgrade-operation-002']);
  assert.deepEqual(actions, [
    `done:${validMessage.operationId}`, 'ack',
    'done:breeding-upgrade-operation-002', 'ack',
  ]);
});

test('consumer retries transient failure without acknowledging the message', async () => {
  const actions: string[] = [];
  const queued = message(validMessage, actions);
  await consumePlayerIntentQueue({ messages: [queued] }, async () => {
    throw new Error('temporary D1 failure');
  });
  assert.deepEqual(actions, ['retry:5']);
});

test('consumer acknowledges malformed poison messages without dispatching them', async () => {
  const actions: string[] = [];
  let dispatched = false;
  await consumePlayerIntentQueue({ messages: [message({ ...validMessage, extra: true }, actions)] }, async () => {
    dispatched = true;
    return 'committed';
  });
  assert.equal(dispatched, false);
  assert.deepEqual(actions, ['ack']);
});
