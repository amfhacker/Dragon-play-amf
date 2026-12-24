import {
  completePlayerDragonBreeding,
  listMaturedPlayerBreeding,
  type ProgressionResult,
} from './db/playerProgressionIntents.ts';
import type { D1Database } from './db/types.ts';

export interface MaturedBreeding {
  playerId: string;
  dragonId: string;
}

export interface BreedingSchedulerDependencies {
  listMatured(db: D1Database, now: number, limit: number): Promise<MaturedBreeding[]>;
  complete(db: D1Database, input: MaturedBreeding, now: number): Promise<ProgressionResult>;
}

const defaultDependencies: BreedingSchedulerDependencies = {
  listMatured: listMaturedPlayerBreeding,
  complete: completePlayerDragonBreeding,
};

/**
 * Process one bounded scan of due gates. Completion uses a deterministic operation
 * identity derived from the gate deadline, so retried scheduled invocations cannot
 * grant a second level or lucky egg.
 */
export async function processMaturedPlayerBreeding(
  db: D1Database,
  now = Date.now(),
  limit = 100,
  dependencies: BreedingSchedulerDependencies = defaultDependencies,
): Promise<{ scanned: number; completed: number; replayed: number; unchanged: number }> {
  const matured = await dependencies.listMatured(db, now, limit);
  let completed = 0;
  let replayed = 0;
  let unchanged = 0;

  for (const gate of matured) {
    const result = await dependencies.complete(db, gate, now);
    if (result.kind === 'committed') completed += 1;
    else if (result.kind === 'replayed') replayed += 1;
    else unchanged += 1;
  }

  return { scanned: matured.length, completed, replayed, unchanged };
}
