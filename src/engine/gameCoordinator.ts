import { GameState } from '../types/game.ts';
import { syncDailyEconomyState } from '../utils/economyEngine.ts';
import { reduceAllianceAction } from './allianceActions.ts';
import { reduceDragonAction } from './dragonActions.ts';
import { reduceEggsAction } from './eggsActions.ts';
import { reduceTasksArenaAction } from './tasksArenaActions.ts';
import {
  CentralActionContext,
  CentralActionOutcome,
  CentralGameAction,
} from './types.ts';

function clampBalancesNonNegative(state: GameState): GameState {
  const safeCorn = Math.max(0, Math.round(state.corn));
  const safeStars = Math.max(0, Math.round(state.stars));
  const safeAMF = Math.max(0, Math.round(state.AMF * 100) / 100);
  if (
    safeCorn === state.corn &&
    safeStars === state.stars &&
    safeAMF === state.AMF
  ) {
    return state;
  }
  return {
    ...state,
    corn: safeCorn,
    stars: safeStars,
    AMF: safeAMF,
  };
}

export function mayGrantAMFFromAction(action: CentralGameAction): boolean {
  return action.type === 'UPGRADE_STAR_CUSTOMIZATION';
}

/**
 * Central Single-Pipeline Client Game Coordinator:
 * Every gameplay mutation passes through here so daily resets, guards, soft caps,
 * balance clamping, and authoritative reward receipts come from one source of truth.
 */
export function evaluateCentralAction(
  prevState: GameState,
  action: CentralGameAction,
  ctx: CentralActionContext
): CentralActionOutcome {
  const syncedPrev = syncDailyEconomyState(prevState);

  const outcome =
    reduceDragonAction(syncedPrev, action, ctx) ??
    reduceEggsAction(syncedPrev, action, ctx) ??
    reduceAllianceAction(syncedPrev, action, ctx) ??
    reduceTasksArenaAction(syncedPrev, action, ctx);

  if (!outcome) {
    return {
      nextState: syncedPrev,
      receipt: { ok: false, stateChanged: false },
    };
  }

  const normalized = clampBalancesNonNegative(outcome.nextState);
  const mayGrantAMF = mayGrantAMFFromAction(action);
  const safeState =
    !mayGrantAMF && normalized.AMF > syncedPrev.AMF
      ? { ...normalized, AMF: syncedPrev.AMF }
      : normalized;
  const actualAMFDelta = Math.round((safeState.AMF - syncedPrev.AMF) * 100) / 100;
  const receipt = { ...outcome.receipt };
  if (receipt.actualAMFDelta !== undefined || actualAMFDelta !== 0) {
    receipt.actualAMFDelta = actualAMFDelta;
  }

  return { nextState: safeState, receipt };
}

export type { CentralActionReceipt, CentralActionOutcome, CentralGameAction } from './types.ts';
export { evaluateDeadlineTick } from './tickEngine.ts';
export { loadSavedState, writeCompactedSave } from './storage.ts';
export { withEarnedEnergy, withBurnedEnergy, withEarnedStars, withBurnedStars } from './economyHelpers.ts';
