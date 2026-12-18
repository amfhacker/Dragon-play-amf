import type { D1Database, D1PreparedStatement } from './types.ts';

export const EGG_BOARD_CELL_COUNT = 30;
export const EGG_BOARD_QUEUE_LIMIT = 1000;

export const EGG_ITEM_TYPES = [
  'egg_1', 'egg_2', 'egg_3', 'egg_4', 'egg_5', 'egg_6', 'egg_7', 'egg_8', 'egg_9', 'egg_10',
  'egg_love', 'grapes', 'chalice', 'cornucopia', 'feast', 'chest',
] as const;

export const BREEDING_PARENT_RARITIES = ['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY'] as const;

export type EggItemType = (typeof EGG_ITEM_TYPES)[number];
export type BreedingParentRarity = (typeof BREEDING_PARENT_RARITIES)[number];

export interface EggBoardCell {
  index: number;
  item: EggItemType | null;
  locked: boolean;
}

export interface LuckyBreedingEgg {
  id: string;
  parentRarity: BreedingParentRarity;
  parentName: string;
  earnedAt: number;
}

export interface EggBoardSnapshot {
  schemaVersion: number;
  boardVersion: number;
  updatedAt: number;
  grid: EggBoardCell[];
  eggQueue: EggItemType[];
  breedingEggs: number;
  luckyBreedingEggs: LuckyBreedingEgg[];
}

export interface EggBoardReadResult {
  status: 'ready' | 'partial';
  snapshot: EggBoardSnapshot | null;
  reasons: string[];
}

export interface EggBoardInitializeResult extends EggBoardReadResult {
  initialization: 'initialized' | 'already-initialized' | 'refused-partial';
}

interface BoardRow {
  schema_version: unknown;
  board_version: unknown;
  updated_at: unknown;
}

interface CellRow {
  cell_index: unknown;
  item_type: unknown;
  locked: unknown;
}

interface QueueRow {
  queue_position: unknown;
  item_type: unknown;
}

interface BreedingRow {
  legacy_breeding_eggs: unknown;
}

interface LuckyEggRow {
  egg_id: unknown;
  parent_rarity: unknown;
  parent_name: unknown;
  earned_at: unknown;
}

interface CountRow {
  count: unknown;
}

function isIntegerAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function isEggItemType(value: unknown): value is EggItemType {
  return typeof value === 'string' && (EGG_ITEM_TYPES as readonly string[]).includes(value);
}

function isParentRarity(value: unknown): value is BreedingParentRarity {
  return typeof value === 'string' && (BREEDING_PARENT_RARITIES as readonly string[]).includes(value);
}

/** Reads a player-owned egg-board snapshot without creating or repairing any rows. */
export async function readPlayerEggBoard(db: D1Database, playerId: string): Promise<EggBoardReadResult> {
  const reasons: string[] = [];
  const boardQuery = () => db.prepare(
    `SELECT schema_version, board_version, updated_at
       FROM player_egg_boards WHERE player_id = ? LIMIT 1`,
  ).bind(playerId).first<BoardRow>();

  const boardBefore = await boardQuery();
  const [cellResult, queueResult, breedingRow, luckyResult] = await Promise.all([
    db.prepare(
      `SELECT cell_index, item_type, locked
         FROM player_egg_cells WHERE player_id = ? ORDER BY cell_index ASC`,
    ).bind(playerId).all<CellRow>(),
    db.prepare(
      `SELECT queue_position, item_type
         FROM player_egg_queue WHERE player_id = ? ORDER BY queue_position ASC`,
    ).bind(playerId).all<QueueRow>(),
    db.prepare(
      `SELECT legacy_breeding_eggs
         FROM player_breeding_state WHERE player_id = ? LIMIT 1`,
    ).bind(playerId).first<BreedingRow>(),
    db.prepare(
      `SELECT egg_id, parent_rarity, parent_name, earned_at
         FROM player_lucky_breeding_eggs WHERE player_id = ? ORDER BY earned_at ASC, egg_id ASC`,
    ).bind(playerId).all<LuckyEggRow>(),
  ]);
  const boardAfter = await boardQuery();

  if (!boardBefore) reasons.push('missing-board');
  if (!breedingRow) reasons.push('missing-breeding-state');
  if (!cellResult.success || !queueResult.success || !luckyResult.success) reasons.push('database-read-failed');

  const boardIsValid = boardBefore
    && isIntegerAtLeast(boardBefore.schema_version, 1)
    && isIntegerAtLeast(boardBefore.board_version, 1)
    && isIntegerAtLeast(boardBefore.updated_at, 0);
  if (boardBefore && !boardIsValid) reasons.push('invalid-board-metadata');
  if (boardIsValid && boardBefore.schema_version !== 1) reasons.push('unsupported-schema-version');
  if (boardBefore && boardAfter && (
    boardBefore.schema_version !== boardAfter.schema_version
    || boardBefore.board_version !== boardAfter.board_version
    || boardBefore.updated_at !== boardAfter.updated_at
  )) reasons.push('board-changed-during-read');
  if (boardBefore && !boardAfter) reasons.push('board-disappeared-during-read');

  const rawCells = cellResult.results ?? [];
  const validCells = rawCells.length === EGG_BOARD_CELL_COUNT
    && rawCells.every((row, index) => row.cell_index === index
      && (row.item_type === null || isEggItemType(row.item_type))
      && (row.locked === 0 || row.locked === 1)
      && !(row.locked === 1 && row.item_type !== null));
  if (!validCells) reasons.push('invalid-cell-grid');

  const rawQueue = queueResult.results ?? [];
  const validQueue = rawQueue.length <= EGG_BOARD_QUEUE_LIMIT
    && rawQueue.every((row) => isIntegerAtLeast(row.queue_position, 0)
      && row.queue_position <= EGG_BOARD_QUEUE_LIMIT - 1
      && isEggItemType(row.item_type));
  if (!validQueue) reasons.push('invalid-egg-queue');

  const breedingEggs = breedingRow?.legacy_breeding_eggs;
  if (breedingRow && !isIntegerAtLeast(breedingEggs, 0)) reasons.push('invalid-breeding-counter');

  const rawLuckyEggs = luckyResult.results ?? [];
  const validLuckyEggs = rawLuckyEggs.length <= EGG_BOARD_QUEUE_LIMIT
    && rawLuckyEggs.every((row) => typeof row.egg_id === 'string' && row.egg_id.length >= 1 && row.egg_id.length <= 120
      && isParentRarity(row.parent_rarity)
      && typeof row.parent_name === 'string' && row.parent_name.length >= 1 && row.parent_name.length <= 100
      && isIntegerAtLeast(row.earned_at, 0));
  if (!validLuckyEggs) reasons.push('invalid-lucky-breeding-eggs');

  const grid: EggBoardCell[] = validCells ? rawCells.map((row) => ({
    index: row.cell_index as number,
    item: row.item_type as EggItemType | null,
    locked: row.locked === 1,
  })) : [];
  const eggQueue: EggItemType[] = validQueue ? rawQueue.map((row) => row.item_type as EggItemType) : [];
  const luckyBreedingEggs: LuckyBreedingEgg[] = validLuckyEggs ? rawLuckyEggs.map((row) => ({
    id: row.egg_id as string,
    parentRarity: row.parent_rarity as BreedingParentRarity,
    parentName: row.parent_name as string,
    earnedAt: row.earned_at as number,
  })) : [];

  const snapshot = boardIsValid && isIntegerAtLeast(breedingEggs, 0) ? {
    schemaVersion: boardBefore.schema_version as number,
    boardVersion: boardBefore.board_version as number,
    updatedAt: boardBefore.updated_at as number,
    grid,
    eggQueue,
    breedingEggs,
    luckyBreedingEggs,
  } : null;

  return {
    status: reasons.length === 0 ? 'ready' : 'partial',
    snapshot,
    reasons,
  };
}

/**
 * Initializes only a completely empty egg domain. Existing complete data is idempotent;
 * any partial or malformed footprint is refused unchanged for explicit reconciliation.
 */
export async function initializePlayerEggBoard(
  db: D1Database,
  playerId: string,
  now = Date.now(),
): Promise<EggBoardInitializeResult> {
  const current = await readPlayerEggBoard(db, playerId);
  if (current.status === 'ready') return { ...current, initialization: 'already-initialized' };

  const domainTables = [
    'player_egg_boards', 'player_egg_cells', 'player_egg_queue',
    'player_breeding_state', 'player_lucky_breeding_eggs',
  ] as const;
  const counts = await Promise.all(domainTables.map((table) => db.prepare(
    `SELECT COUNT(*) AS count FROM ${table} WHERE player_id = ? LIMIT 1`,
  ).bind(playerId).first<CountRow>()));
  const hasExistingRows = counts.some((row) => !row || !isIntegerAtLeast(row.count, 0) || row.count !== 0);
  const emptyDomainReasons = new Set([
    'missing-board', 'missing-breeding-state', 'invalid-cell-grid', 'invalid-egg-queue',
  ]);
  if (hasExistingRows || current.reasons.some((reason) => !emptyDomainReasons.has(reason))) {
    return { ...current, initialization: 'refused-partial' };
  }
  if (!isIntegerAtLeast(now, 0)) throw new Error('INVALID_INITIALIZATION_TIMESTAMP');

  // Keep these server-owned defaults aligned with createInitialGrid() plus loadSavedState(),
  // which places the first FIFO item into the single initially empty unlocked cell.
  const openIndices = new Set([6, 7, 8, 11, 12, 13, 16, 17, 18]);
  const initialItems: Partial<Record<number, EggItemType>> = {
    6: 'egg_1', 7: 'egg_1', 8: 'egg_2', 11: 'egg_2', 12: 'egg_3',
    13: 'grapes', 16: 'chalice', 17: 'egg_1', 18: 'chest',
  };
  const initialQueue: EggItemType[] = ['egg_2', 'egg_1', 'egg_3', 'egg_1', 'grapes'];

  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT INTO player_egg_boards (player_id, schema_version, board_version, updated_at)
       VALUES (?, 1, 1, ?)`,
    ).bind(playerId, now),
    ...Array.from({ length: EGG_BOARD_CELL_COUNT }, (_, index) => db.prepare(
      `INSERT INTO player_egg_cells (player_id, cell_index, item_type, locked)
       VALUES (?, ?, ?, ?)`,
    ).bind(playerId, index, initialItems[index] ?? null, openIndices.has(index) ? 0 : 1)),
    ...initialQueue.map((item, index) => db.prepare(
      `INSERT INTO player_egg_queue (player_id, queue_position, item_type)
       VALUES (?, ?, ?)`,
    ).bind(playerId, index, item)),
    db.prepare(
      `INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs, updated_at)
       VALUES (?, 0, ?)`,
    ).bind(playerId, now),
  ];
  try {
    await db.batch(statements);
  } catch (error) {
    // Concurrent identical initializers can race after the empty check. Treat a
    // completed winner as idempotent; never fill/repair a partial concurrent write.
    const afterRace = await readPlayerEggBoard(db, playerId);
    if (afterRace.status === 'ready') {
      return { ...afterRace, initialization: 'already-initialized' };
    }
    throw error;
  }

  const initialized = await readPlayerEggBoard(db, playerId);
  if (initialized.status !== 'ready') {
    return { ...initialized, initialization: 'refused-partial' };
  }
  return { ...initialized, initialization: 'initialized' };
}
