import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialGameState } from '../src/data/gameData.ts';
import { reduceTasksArenaAction } from '../src/engine/tasksArenaActions.ts';
import { evaluateCentralAction, mayGrantAMFFromAction } from '../src/engine/gameCoordinator.ts';
import { ACHIEVEMENTS_REGISTRY } from '../src/data/gameData.ts';
import { getBarterEnergyForMedalsCost, getDragonMarketPrice, getEggSellReward, getPlayerTier } from '../src/utils/economyEngine.ts';

test('يمنع استلام مكافأة الإعلان نفسها مرتين داخل حالة اللاعب', () => {
  const state = createInitialGameState();
  const ctx = { nowTs: Date.now(), blitzSecLeft: 0, effectiveCurrentUid: 'test-player' };
  const action = { type: 'WATCH_REWARDED_AD' as const, kind: 'energy' as const, adId: 'ad-unique-1' };

  const first = reduceTasksArenaAction(state, action, ctx);
  assert.equal(first?.receipt.ok, true);
  assert.equal(first?.nextState.treasury.claimedAdIds?.includes('ad-unique-1'), true);

  const second = reduceTasksArenaAction(first!.nextState, action, ctx);
  assert.equal(second?.receipt.ok, false);
  assert.match(second?.receipt.message ?? '', /مسبقاً/);
  assert.equal(second?.nextState.treasury.adsWatchedToday, first?.nextState.treasury.adsWatchedToday);
});

test('يرفض سعر بيع التنين المزور ولا يغير الحالة', () => {
  const state = createInitialGameState();
  const secondDragon = { ...state.ducks[0], id: 'dragon-2', name: 'تنين ثانٍ' };
  const stateWithTwo = { ...state, ducks: [...state.ducks, secondDragon], corn: 100000 };
  const ctx = { nowTs: Date.now(), blitzSecLeft: 0, effectiveCurrentUid: 'test-player' };

  const result = reduceTasksArenaAction(
    stateWithTwo,
    { type: 'SELL_OWN_DRAGON', duckId: secondDragon.id, cornPrice: 1 },
    ctx
  );

  assert.equal(result?.receipt.ok, false);
  assert.match(result?.receipt.message ?? '', /سعر البيع غير صالح/);
  assert.equal(result?.nextState.ducks.length, stateWithTwo.ducks.length);
  assert.equal(result?.nextState.corn, stateWithTwo.corn);

  const validPrice = getDragonMarketPrice(secondDragon, getPlayerTier(stateWithTwo));
  assert.ok(validPrice > 0);
});


test('تخصيص التنين هو المسار الوحيد المسموح له بزيادة AMF', () => {
  assert.equal(mayGrantAMFFromAction({ type: 'UPGRADE_STAR_CUSTOMIZATION', duckId: 'dragon_solar_1' }), true);
  assert.equal(mayGrantAMFFromAction({ type: 'CLAIM_ACHIEVEMENT', id: 'ach_star_10' }), false);
  assert.equal(mayGrantAMFFromAction({ type: 'CLAIM_EXTRA_CHEST' }), false);
  assert.equal(mayGrantAMFFromAction({ type: 'CLAIM_DAILY_LEAGUE' }), false);
});

test('تخصيص التنين يزيد AMF بينما صندوق الإمداد يمنح أوسمة فقط', () => {
  const ctx = { nowTs: Date.now(), blitzSecLeft: 0, effectiveCurrentUid: 'test-player' };
  const base = createInitialGameState();
  const dragon = { ...base.ducks[0], level: 5, customLevel: 0, slotIndex: 0 };
  const eligible = { ...base, ducks: [dragon, ...base.ducks.slice(1)], stars: 1_000_000 };
  const customization = evaluateCentralAction(
    eligible,
    { type: 'UPGRADE_STAR_CUSTOMIZATION', duckId: dragon.id, steps: 1 },
    ctx
  );
  assert.equal(customization.receipt.ok, true);
  assert.ok(customization.nextState.AMF > eligible.AMF);

  const chestState = {
    ...base,
    stats: { ...base.stats, extraChestReadyAt: 0 },
  };
  const chest = evaluateCentralAction(chestState, { type: 'CLAIM_EXTRA_CHEST' }, ctx);
  assert.equal(chest.receipt.ok, true);
  assert.equal(chest.nextState.AMF, chestState.AMF);
  assert.ok(chest.nextState.stats.medals > chestState.stats.medals);
});

test('إنجازات التخصيص تستخدم الأوسمة بدل منح AMF', () => {
  const levelFive = ACHIEVEMENTS_REGISTRY.find((item) => item.id === 'ach_star_10');
  const levelTen = ACHIEVEMENTS_REGISTRY.find((item) => item.id === 'ach_star_50');
  assert.equal(Object.hasOwn(levelFive?.reward ?? {}, 'AMF'), false);
  assert.equal(Object.hasOwn(levelTen?.reward ?? {}, 'AMF'), false);
  assert.ok((levelFive?.reward.medals ?? 0) > 0);
  assert.ok((levelTen?.reward.medals ?? 0) > 0);
});


test('مقايضة الطعام والبيض لا تنشئ AMF وتستخدم موارد بديلة', () => {
  const state = createInitialGameState();
  const ctx = { nowTs: Date.now(), blitzSecLeft: 0, effectiveCurrentUid: 'test-player' };
  const cost = getBarterEnergyForMedalsCost(getPlayerTier(state));
  const trade = reduceTasksArenaAction(
    { ...state, corn: cost + 1_000 },
    { type: 'BARTER_TRADE', tradeType: 'CORN_TO_MEDALS' },
    ctx
  );
  assert.equal(trade?.receipt.ok, true);
  assert.equal(trade?.nextState.AMF, state.AMF);
  assert.equal(trade?.nextState.stats.medals, state.stats.medals + 15);

  const eggSale = getEggSellReward('egg_10');
  assert.equal('AMF' in eggSale, false);
  assert.ok(eggSale.corn > 0);
});
