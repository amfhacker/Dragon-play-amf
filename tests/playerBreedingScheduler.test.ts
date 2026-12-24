import assert from 'node:assert/strict';
import test from 'node:test';
import { processMaturedPlayerBreeding } from '../workers/api/playerBreedingScheduler.ts';
import type { D1Database } from '../workers/api/db/types.ts';

const fakeDb = {} as D1Database;

test('scheduled breeding scan processes a bounded due set in order and counts idempotent outcomes', async () => {
  const seen: string[] = [];
  const result = await processMaturedPlayerBreeding(fakeDb, 1234, 2, {
    async listMatured(_db, now, limit) {
      assert.equal(now, 1234);
      assert.equal(limit, 2);
      return [
        { playerId: 'p1', dragonId: 'd1' },
        { playerId: 'p2', dragonId: 'd2' },
      ];
    },
    async complete(_db, input, now) {
      seen.push(`${input.playerId}/${input.dragonId}@${now}`);
      return input.playerId === 'p1'
        ? { kind: 'committed', receipt: { dragonId: input.dragonId, level: 2, powerRating: 90, breedingEndsAt: null } }
        : { kind: 'replayed', receipt: { dragonId: input.dragonId, level: 2, powerRating: 90, breedingEndsAt: null } };
    },
  });

  assert.deepEqual(seen, ['p1/d1@1234', 'p2/d2@1234']);
  assert.deepEqual(result, { scanned: 2, completed: 1, replayed: 1, unchanged: 0 });
});

test('scheduled breeding scan propagates transient failures so platform invocation can retry safely', async () => {
  await assert.rejects(
    processMaturedPlayerBreeding(fakeDb, 1234, 1, {
      async listMatured() { return [{ playerId: 'p1', dragonId: 'd1' }]; },
      async complete() { throw new Error('temporary D1 failure'); },
    }),
    /temporary D1 failure/,
  );
});
