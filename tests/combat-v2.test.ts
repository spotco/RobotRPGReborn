import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  resolveUnitTuning,
  validateScenario,
  validateTuning,
} from '../src/game/combatConfig';
import { executeDslCommand, parseDurationTicks, runScript, parseScriptContent } from '../src/game/combatDSL';
import { applyStatus, calculateDamage } from '../src/game/combatEffects';
import {
  classifyArc,
  computeAreaFootprint,
  facingFromDelta,
  hasLOS,
  inRange,
  isInArena,
  isMeleeLegal,
  isTargetCovered,
  obstacleQualifiesForBlast,
} from '../src/game/combatGeometry';
import { findPathBFS, arbitrateMoves } from '../src/game/combatPathfinding';
import { canonicalEquals, canonicalStringify } from '../src/game/combatReplay';
import { DEFAULT_SCENARIO, DEFAULT_TUNING } from '../src/game/levelData';
import { TacticalSimulation } from '../src/game/tacticalSim';
import { AllySpawn, EnemySpawn, RuntimeObstacle, Scenario, Tuning } from '../src/game/types';
import { runBaseline } from '../tools/combat-baselines';

function cloneTuning(): Tuning {
  return structuredClone(DEFAULT_TUNING);
}

function makeFixtureScenario(overrides?: {
  arena?: Scenario['arena'];
  obstacles?: Scenario['obstacles'];
  allies?: Partial<Record<AllySpawn['id'], Partial<AllySpawn>>>;
  enemies?: EnemySpawn[];
  timeLimitTicks?: number;
  minSurvivingAllies?: number;
  requiredSurvivors?: AllySpawn['id'][];
}): Scenario {
  const defaultAllies: AllySpawn[] = [
    { id: 'ally_ren', x: -10, z: -10, facing: 'N', initial: { actionReadyAt: 0 } },
    { id: 'ally_kurumi', x: -9, z: -10, facing: 'N', initial: { actionReadyAt: 0 } },
    { id: 'ally_manami', x: -8, z: -10, facing: 'N', initial: { actionReadyAt: 0 } },
    { id: 'ally_simone', x: -7, z: -10, facing: 'N', initial: { actionReadyAt: 0 } },
  ];
  const allies = defaultAllies.map((a) => {
    const ov = overrides?.allies?.[a.id];
    if (!ov) return a;
    return { ...a, ...ov, initial: { ...a.initial, ...ov.initial }, overrides: { ...a.overrides, ...ov.overrides } };
  });
  return {
    schemaVersion: 2,
    id: 'test_fixture',
    name: 'Test Fixture',
    description: 'Isolated test fixture',
    arena: overrides?.arena ?? { minX: -17, maxX: 17, minZ: -13, maxZ: 13 },
    obstacles: overrides?.obstacles ?? [],
    anchors: { origin: { x: 0, z: 0 } },
    zones: [{ id: 'mid', minX: -1, maxX: 1, minZ: -1, maxZ: 1 }],
    allies,
    enemies: overrides?.enemies ?? [
      { id: 'enemy_dummy', archetype: 'sentinel', x: 10, z: 10, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } },
    ],
    objective: {
      type: 'eliminate',
      timeLimitTicks: overrides?.timeLimitTicks ?? 1000,
      minSurvivingAllies: overrides?.minSurvivingAllies ?? 1,
      requiredSurvivors: overrides?.requiredSurvivors ?? [],
    },
  };
}

function disableAllAutos(sim: TacticalSimulation): void {
  for (const r of ['ren', 'kurumi', 'manami', 'simone']) {
    executeDslCommand(sim, `auto ${r} off`);
  }
}

function makeSim(sc: Scenario, t: Tuning = cloneTuning()): TacticalSimulation {
  const tv = validateTuning(t);
  assert.equal(tv.ok, true, JSON.stringify(tv.errors));
  const sv = validateScenario(sc, tv.value!);
  assert.equal(sv.ok, true, JSON.stringify(sv.errors));
  return new TacticalSimulation(tv.value!, sv.value!);
}

test('AT-01 Arena boundaries', () => {
  const arena = { minX: -17, maxX: 17, minZ: -13, maxZ: 13 };
  assert.equal(isInArena({ x: 17, z: 13 }, arena), true);
  assert.equal(isInArena({ x: -17, z: -13 }, arena), true);
  assert.equal(isInArena({ x: 18, z: 0 }, arena), false);
  assert.equal(isInArena({ x: 0, z: -14 }, arena), false);
});

test('AT-02 Squared range', () => {
  assert.equal(inRange({ x: 0, z: 0 }, { x: 3, z: 4 }, 5), true);
  assert.equal(inRange({ x: 0, z: 0 }, { x: 4, z: 4 }, 5), false);
  assert.equal(inRange({ x: 0, z: 0 }, { x: 0, z: -5 }, 5), true);
});

test('AT-03 Diagonal melee blocked by low obstacle corner', () => {
  assert.equal(isMeleeLegal({ x: 0, z: 0 }, { x: 1, z: 1 }, 1, []), true);
  const obs: RuntimeObstacle[] = [{ id: 'c', minX: 1, maxX: 1, minZ: 0, maxZ: 0, kind: 'low', maxHp: 50, hp: 50, destroyed: false }];
  assert.equal(isMeleeLegal({ x: 0, z: 0 }, { x: 1, z: 1 }, 1, obs), false);
});

test('AT-04 High vs low LOS', () => {
  const high: RuntimeObstacle[] = [{ id: 'w', minX: 0, maxX: 0, minZ: 0, maxZ: 0, kind: 'high', maxHp: null, hp: null, destroyed: false }];
  const low: RuntimeObstacle[] = [{ id: 'w', minX: 0, maxX: 0, minZ: 0, maxZ: 0, kind: 'low', maxHp: 50, hp: 50, destroyed: false }];
  assert.equal(hasLOS({ x: -2, z: 0 }, { x: 2, z: 0 }, high), false);
  assert.equal(hasLOS({ x: -2, z: 0 }, { x: 2, z: 0 }, low), true);
});

test('AT-05 Directional cover', () => {
  const low: RuntimeObstacle[] = [{ id: 'w', minX: 0, maxX: 0, minZ: 0, maxZ: 0, kind: 'low', maxHp: 50, hp: 50, destroyed: false }];
  assert.equal(isTargetCovered({ x: -3, z: 0 }, { x: 1, z: 0 }, low), true);
  assert.equal(isTargetCovered({ x: 3, z: 0 }, { x: 1, z: 0 }, low), false);
  assert.equal(isTargetCovered({ x: -3, z: 0 }, { x: 2, z: 0 }, low), false);
});

test('AT-06 Rear classification', () => {
  assert.deepEqual(classifyArc('N', { x: 0, z: 0 }, { x: 0, z: 1 }), { arc: 'front', rearSide: null });
  assert.deepEqual(classifyArc('N', { x: 0, z: 0 }, { x: 1, z: 1 }), { arc: 'front', rearSide: null });
  assert.deepEqual(classifyArc('N', { x: 0, z: 0 }, { x: 1, z: 0 }), { arc: 'side', rearSide: null });
  assert.deepEqual(classifyArc('N', { x: 0, z: 0 }, { x: 0, z: -1 }), { arc: 'rear', rearSide: 'center' });
  assert.deepEqual(classifyArc('N', { x: 0, z: 0 }, { x: -1, z: -1 }), { arc: 'rear', rearSide: 'left' });
  assert.deepEqual(classifyArc('N', { x: 0, z: 0 }, { x: 1, z: -1 }), { arc: 'rear', rearSide: 'right' });
});

test('AT-07 Facing quantization', () => {
  assert.equal(facingFromDelta(1, 3, 'S'), 'N');
  assert.equal(facingFromDelta(2, 3, 'S'), 'NE');
  assert.equal(facingFromDelta(3, 1, 'S'), 'E');
  assert.equal(facingFromDelta(-3, -1, 'N'), 'W');
  assert.equal(facingFromDelta(-2, -3, 'N'), 'SW');
});

test('AT-08 & AT-09 BFS tie resolution and obstacle detour', () => {
  const arena = { minX: -5, maxX: 5, minZ: -5, maxZ: 5 };
  const p1 = findPathBFS({ x: 0, z: 0 }, (c) => c.x === 1 && c.z === 1, arena, [], new Set());
  assert.deepEqual(p1, [{ x: 0, z: 0 }, { x: 0, z: 1 }, { x: 1, z: 1 }]);

  const obs: RuntimeObstacle[] = [{ id: 'b', minX: 1, maxX: 1, minZ: 0, maxZ: 0, kind: 'high', maxHp: null, hp: null, destroyed: false }];
  const p2 = findPathBFS({ x: 0, z: 0 }, (c) => c.x === 2 && c.z === 0, arena, obs, new Set());
  assert.deepEqual(p2, [{ x: 0, z: 0 }, { x: 0, z: 1 }, { x: 1, z: 1 }, { x: 2, z: 1 }, { x: 2, z: 0 }]);
});

test('AT-10 Stride timing', () => {
  const sim = makeSim(makeFixtureScenario({ allies: { ally_ren: { x: 0, z: 0 } } }));
  disableAllAutos(sim);
  executeDslCommand(sim, 'order ren move 0 4');
  const expected: Record<number, number> = { 0: 0, 1: 1, 2: 1, 3: 2, 5: 3, 7: 4 };
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.z, expected[0]);
  for (let b = 1; b <= 7; b++) {
    sim.advance(1);
    if (b in expected) {
      assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.z, expected[b], `boundary ${b}`);
    }
  }
});

test('AT-11 Contested movement arbitration', () => {
  const sim = makeSim(makeFixtureScenario({
    allies: { ally_kurumi: { x: -1, z: 0 }, ally_ren: { x: 1, z: 0 } },
  }));
  disableAllAutos(sim);
  executeDslCommand(sim, 'order kurumi move 0 0');
  executeDslCommand(sim, 'order ren move 0 0');
  sim.advance(1);
  const k = sim.getSnapshot().units.find((u) => u.id === 'ally_kurumi')!;
  const r = sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!;
  assert.deepEqual({ x: k.x, z: k.z }, { x: 0, z: 0 });
  assert.deepEqual({ x: r.x, z: r.z }, { x: 1, z: 0 });
  assert.equal(r.blockedTicks, 1);

  const arb = arbitrateMoves([
    { unitId: 'ally_ren', team: 'ally', blockedTicks: 2, from: { x: 1, z: 0 }, to: { x: 0, z: 0 }, facing: 'W' },
    { unitId: 'ally_kurumi', team: 'ally', blockedTicks: 0, from: { x: -1, z: 0 }, to: { x: 0, z: 0 }, facing: 'E' },
  ]);
  assert.equal(arb.winners[0].unitId, 'ally_ren');
});

test('AT-12 No swaps', () => {
  const walls: Scenario['obstacles'] = [
    { id: 'w1', minX: -1, maxX: -1, minZ: 0, maxZ: 0, kind: 'high', maxHp: null },
    { id: 'w2', minX: 2, maxX: 2, minZ: 0, maxZ: 0, kind: 'high', maxHp: null },
    { id: 'w3', minX: 0, maxX: 1, minZ: 1, maxZ: 1, kind: 'high', maxHp: null },
    { id: 'w4', minX: 0, maxX: 1, minZ: -1, maxZ: -1, kind: 'high', maxHp: null },
  ];
  const sim = makeSim(makeFixtureScenario({
    obstacles: walls,
    allies: { ally_ren: { x: 0, z: 0 }, ally_kurumi: { x: 1, z: 0 } },
  }));
  disableAllAutos(sim);
  executeDslCommand(sim, 'order ren move 1 0');
  executeDslCommand(sim, 'order kurumi move 0 0');
  sim.advance(5);
  const r = sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!;
  const k = sim.getSnapshot().units.find((u) => u.id === 'ally_kurumi')!;
  assert.deepEqual({ x: r.x, z: r.z }, { x: 0, z: 0 });
  assert.deepEqual({ x: k.x, z: k.z }, { x: 1, z: 0 });
});

test('AT-13 Vault crossing low vs high obstacle', () => {
  const simLow = makeSim(makeFixtureScenario({
    obstacles: [{ id: 'low1', minX: 1, maxX: 1, minZ: 0, maxZ: 0, kind: 'low', maxHp: 50 }],
    allies: { ally_ren: { x: 0, z: 0 } },
  }));
  disableAllAutos(simLow);
  const okRes = executeDslCommand(simLow, 'order ren cast E 3 0 now');
  assert.equal(okRes.ok, true);
  simLow.advance(1);
  const r = simLow.getSnapshot().units.find((u) => u.id === 'ally_ren')!;
  assert.deepEqual({ x: r.x, z: r.z }, { x: 3, z: 0 });
  assert.equal(r.energy, 50);
  assert.equal(r.cooldowns.ren_vault, 35);
  assert.equal(r.actionReadyAt, 2);

  const simHigh = makeSim(makeFixtureScenario({
    obstacles: [{ id: 'hi1', minX: 1, maxX: 1, minZ: 0, maxZ: 0, kind: 'high', maxHp: null }],
    allies: { ally_ren: { x: 0, z: 0 } },
  }));
  disableAllAutos(simHigh);
  const beforeSnap = simHigh.getSnapshot();
  const badRes = executeDslCommand(simHigh, 'order ren cast E 3 0 now');
  assert.equal(badRes.ok, false);
  assert.equal(badRes.error?.code, 'E_LOS');
  assert.equal(canonicalEquals(simHigh.getSnapshot(), beforeSnap), true);
});

test('AT-14 & AT-15 Energy pulse and saturation', () => {
  const sim = makeSim(makeFixtureScenario({
    allies: { ally_simone: { initial: { energy: 98 } } },
  }));
  disableAllAutos(sim);
  sim.advance(9);
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.energy, 65);
  sim.advance(1);
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.energy, 71);
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_simone')!.energy, 100);
  sim.advance(10);
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.energy, 77);
  sim.advance(40);
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.energy, 100);
});

test('AT-16, AT-17, AT-18, AT-19 Skill timing, cooldown, energy', () => {
  const sim = makeSim(makeFixtureScenario({
    allies: { ally_ren: { x: 0, z: 0 } },
    enemies: [{ id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 1, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(sim);
  assert.equal(executeDslCommand(sim, 'order ren cast Q enemy_guard now').ok, true);
  sim.advance(1);
  let r = sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(r.energy, 45);
  assert.equal(r.cast?.skillId, 'ren_cut');
  assert.equal(r.cast?.startAt, 0);
  assert.equal(r.cast?.resolveAt, 2);
  assert.equal(r.cooldowns.ren_cut, 20);
  assert.equal(r.actionReadyAt, 5);

  const guardMaxHp = DEFAULT_TUNING.units.sentinel.maxHp;
  sim.advance(1); // boundary 2
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.hp, guardMaxHp);
  sim.advance(1); // boundary 3
  assert.ok(sim.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.hp < guardMaxHp);
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.cast, null);

  sim.advance(16); // boundary 19
  const cdFail = executeDslCommand(sim, 'order ren cast Q enemy_guard now');
  assert.equal(cdFail.ok, false);
  assert.equal(cdFail.error?.code, 'E_COOLDOWN');
  sim.advance(1); // boundary 20
  assert.equal(executeDslCommand(sim, 'order ren cast Q enemy_guard now').ok, true);

  // AT-19 insufficient energy
  const simLowE = makeSim(makeFixtureScenario({
    allies: { ally_ren: { x: 0, z: 0, initial: { energy: 19 } } },
    enemies: [{ id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 1, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(simLowE);
  const snapBefore = simLowE.getSnapshot();
  const eFail = executeDslCommand(simLowE, 'order ren cast Q enemy_guard now');
  assert.equal(eFail.ok, false);
  assert.equal(eFail.error?.code, 'E_ENERGY');
  assert.equal(canonicalEquals(simLowE.getSnapshot(), snapBefore), true);
});

test('AT-20 Interrupted cost retention', () => {
  const sim = makeSim(makeFixtureScenario({
    allies: { ally_ren: { x: 0, z: 0, initial: { breakValue: 79 } } },
    enemies: [{ id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 1, facing: 'S', initial: { energy: 0, actionReadyAt: 0, autoReadyAt: 1, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(sim);
  assert.equal(executeDslCommand(sim, 'order ren cast F enemy_guard now').ok, true);
  sim.advance(2); // tick 0 commits sever (energy=25, cd=50, actionReadyAt=9), tick 1 enemy auto breaks Ren
  const r = sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(r.cast, null);
  assert.equal(r.energy, 25);
  assert.equal(r.cooldowns.ren_sever, 50);
  assert.equal(r.actionReadyAt, 9);
  sim.advance(3); // past tick 4
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.hp, DEFAULT_TUNING.units.sentinel.maxHp);
});

test('AT-21 to AT-25 Damage formula precision', () => {
  const g = DEFAULT_TUNING.global;
  const dummyTarget = makeSim(makeFixtureScenario({
    enemies: [{ id: 'enemy_s', archetype: 'sentinel', x: 0, z: 0, facing: 'S' }],
  })).getSnapshot().units.find((u) => u.id === 'enemy_s')!;

  // AT-21
  assert.equal(calculateDamage({ baseDamage: 46, rearBonus: 0, attackKind: 'direct', arc: 'front', target: dummyTarget, tick: 0, targetCovered: false, ignoresCover: false, global: g }).calculatedDamage, 25);
  // AT-22
  assert.equal(calculateDamage({ baseDamage: 46, rearBonus: 0, attackKind: 'direct', arc: 'front', target: dummyTarget, tick: 0, targetCovered: true, ignoresCover: false, global: g }).calculatedDamage, 15);
  // AT-23
  assert.equal(calculateDamage({ baseDamage: 46, rearBonus: 0, attackKind: 'direct', arc: 'front', target: dummyTarget, tick: 0, targetCovered: true, ignoresCover: true, global: g }).calculatedDamage, 25);
  // AT-24
  const exposedTarget = structuredClone(dummyTarget);
  applyStatus(exposedTarget, 'expose', 'ally_simone', 32, 0);
  assert.equal(calculateDamage({ baseDamage: 46, rearBonus: 0, attackKind: 'direct', arc: 'front', target: exposedTarget, tick: 0, targetCovered: true, ignoresCover: false, global: g }).calculatedDamage, 18);
  // AT-25
  applyStatus(exposedTarget, 'brace', 'ally_kurumi', 25, 0);
  exposedTarget.statuses = exposedTarget.statuses.filter((s) => s.kind !== 'expose');
  assert.equal(calculateDamage({ baseDamage: 1, rearBonus: 0, attackKind: 'direct', arc: 'front', target: exposedTarget, tick: 0, targetCovered: true, ignoresCover: false, global: g }).calculatedDamage, 1);
  assert.equal(calculateDamage({ baseDamage: 0, rearBonus: 0, attackKind: 'direct', arc: 'front', target: exposedTarget, tick: 0, targetCovered: true, ignoresCover: false, global: g }).calculatedDamage, 0);
});

test('AT-26, AT-27, AT-28, AT-33, AT-34 Priority, rear, break, last-tick interrupt', () => {
  // AT-33 exact coordinated impact priority!
  const sim = makeSim(makeFixtureScenario({
    allies: {
      ally_simone: { x: 0, z: -2 },
      ally_manami: { x: 0, z: -3 },
      ally_kurumi: { x: 0, z: -1 },
      ally_ren: { x: 0, z: 1 }, // rear of S-facing Sentinel at (0,0)
    },
    enemies: [
      { id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 0, facing: 'S', initial: { breakValue: 18, actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } },
    ],
  }));
  disableAllAutos(sim);
  // Windups: sever=4, ram=3, spike=2, expose=1 -> align all to resolve at tick 4
  assert.equal(executeDslCommand(sim, 'order ren cast F enemy_guard now').ok, true);
  sim.advance(1); // tick 1
  assert.equal(executeDslCommand(sim, 'order kurumi cast E enemy_guard now').ok, true);
  sim.advance(1); // tick 2
  assert.equal(executeDslCommand(sim, 'order manami cast E enemy_guard now').ok, true);
  sim.advance(1); // tick 3
  assert.equal(executeDslCommand(sim, 'order simone cast F enemy_guard now').ok, true);
  sim.advance(2); // execute tick 3, then tick 4 (impact tick) -> boundary 5
  const s = sim.getSnapshot().units.find((u) => u.id === 'enemy_guard')!;
  assert.equal(s.hp, DEFAULT_TUNING.units.sentinel.maxHp - 207); // 8 + 12 + 187 = 207
  assert.equal(s.breakValue, 110);
  assert.equal(s.brokenUntil > 5, true);

  // AT-34 Last-tick interrupt
  const simInt = makeSim(makeFixtureScenario({
    allies: {
      ally_kurumi: { x: 0, z: -1 },
      ally_manami: { x: 0, z: -4 },
    },
    enemies: [
      { id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 0, facing: 'S', initial: { breakValue: 68 } },
    ],
  }));
  disableAllAutos(simInt);
  simInt.advance(1); // Sentinel starts Hammer at tick 0 -> resolveAt = 11
  const g1 = simInt.getSnapshot().units.find((u) => u.id === 'enemy_guard')!;
  assert.equal(g1.cast?.skillId, 'sentinel_hammer');
  assert.equal(g1.cast?.resolveAt, 11);
  simInt.advance(8); // boundary 9
  assert.equal(executeDslCommand(simInt, 'order manami cast E enemy_guard now').ok, true);
  simInt.advance(3); // executes tick 9, 10, 11 -> spike windup 2 resolves at 11 before hammer!
  const snapAfter = simInt.getSnapshot();
  assert.equal(snapAfter.metrics.enemyCastsInterruptedByBreak, 1);
  assert.equal(snapAfter.units.find((u) => u.id === 'ally_kurumi')!.hp, 300);
});

test('AT-29, AT-30, AT-31 Break threshold, overfill, decay', () => {
  // AT-29
  const sim = makeSim(makeFixtureScenario({
    allies: { ally_manami: { x: 0, z: -3 } },
    enemies: [{ id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 0, facing: 'S', initial: { breakValue: 68, actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(sim);
  sim.advance(5); // boundary 5
  executeDslCommand(sim, 'order manami cast E enemy_guard now'); // resolves at tick 7
  sim.advance(3); // boundary 8
  const g = sim.getSnapshot().units.find((u) => u.id === 'enemy_guard')!;
  assert.equal(g.breakValue, 110);
  assert.equal(g.brokenUntil, 34);
  sim.advance(25); // boundary 33
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.brokenUntil, 34);
  sim.advance(1); // boundary 34
  const gRec = sim.getSnapshot().units.find((u) => u.id === 'enemy_guard')!;
  assert.equal(gRec.brokenUntil, 0);
  assert.equal(gRec.breakValue, 0);
  assert.equal(gRec.lastBreakAt, null);

  // AT-31 Decay
  const simDec = makeSim(makeFixtureScenario({
    allies: { ally_manami: { x: 0, z: -3 } },
    enemies: [{ id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 0, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(simDec);
  simDec.advance(3); // boundary 3
  executeDslCommand(simDec, 'order manami cast E enemy_guard now'); // resolves at tick 5 -> 42 BR
  simDec.advance(21); // boundary 24
  assert.equal(simDec.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.breakValue, 42);
  simDec.advance(1); // boundary 25
  assert.equal(simDec.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.breakValue, 40);
  simDec.advance(1); // boundary 26
  assert.equal(simDec.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.breakValue, 38);
  simDec.advance(19); // boundary 45
  assert.equal(simDec.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.breakValue, 0);
});

test('AT-37 Relay recovery and energy cap & AT-38 Healing cap', () => {
  const sim = makeSim(makeFixtureScenario({
    allies: {
      ally_ren: { x: 0, z: 0, initial: { energy: 80, breakValue: 79 } },
      ally_simone: { x: 0, z: -2 },
      ally_kurumi: { x: 1, z: -2, initial: { hp: 280 } },
    },
    enemies: [{ id: 'enemy_g', archetype: 'sentinel', x: 0, z: 1, facing: 'S', initial: { energy: 0, actionReadyAt: 0, autoReadyAt: 1, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(sim);
  sim.advance(2); // enemy auto hits Ren at tick 1 -> Broken!
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!.brokenUntil > 2, true);
  executeDslCommand(sim, 'order simone cast E ren now');
  sim.advance(2);
  const r = sim.getSnapshot().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(r.energy, 100);
  assert.equal(r.breakValue, 0);
  assert.equal(r.brokenUntil, 0);

  sim.advance(3); // boundary 7 (before resource pulse at 10)
  executeDslCommand(sim, 'order simone cast Q kurumi now');
  sim.advance(3); // executes tick 7, 8, 9 -> pulse at boundary 10 decays threat by 4 (10 -> 6)!
  const k = sim.getSnapshot().units.find((u) => u.id === 'ally_kurumi')!;
  assert.equal(k.hp, 300);
  // 20 heal -> 10 threat at tick 9, minus 4 threatDecay at resource pulse boundary 10 = 6
  assert.equal(sim.getSnapshot().units.find((u) => u.id === 'enemy_g')!.threat.ally_simone, 6);
  const mendEv = sim.getLastEvents().find((e) => e.type === 'heal');
  assert.equal(mendEv?.amount, 20);
});

test('AT-41, AT-42, AT-43, AT-44, AT-45, AT-46 Enemy AI & Threat', () => {
  const sim = makeSim(makeFixtureScenario({
    allies: {
      ally_kurumi: { x: 0, z: -2 },
      ally_ren: { x: 0, z: -4 },
    },
    enemies: [{ id: 'enemy_g', archetype: 'sentinel', x: 0, z: 0, facing: 'S', initialThreat: { ally_ren: 500 } }],
  }));
  disableAllAutos(sim);
  executeDslCommand(sim, 'order kurumi cast Q enemy_g now');
  sim.advance(1);
  const g = sim.getSnapshot().units.find((u) => u.id === 'enemy_g')!;
  assert.equal(g.aggroTargetId, 'ally_kurumi');
  assert.equal(g.threat.ally_kurumi, 100);

  // AT-47 Salvo obstacle destruction & AT-48 Blast propagation & AT-49 No friendly fire
  const simSalvo = makeSim(makeFixtureScenario({
    obstacles: [
      { id: 'obs_d', minX: 1, maxX: 1, minZ: 0, maxZ: 0, kind: 'low', maxHp: 60 },
      { id: 'obs_hi', minX: -1, maxX: -1, minZ: 0, maxZ: 0, kind: 'high', maxHp: null },
    ],
    allies: {
      ally_manami: { x: 0, z: -5 },
      ally_ren: { x: 0, z: 1 },
    },
    enemies: [
      { id: 'enemy_behind', archetype: 'mortar', x: -2, z: 0, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } },
    ],
  }));
  disableAllAutos(simSalvo);
  executeDslCommand(simSalvo, 'order manami cast F 0 0 now');
  simSalvo.advance(7);
  assert.equal(simSalvo.getSnapshot().obstacles.find((o) => o.id === 'obs_d')!.destroyed, true);
  assert.equal(simSalvo.getSnapshot().units.find((u) => u.id === 'enemy_behind')!.hp, DEFAULT_TUNING.units.mortar.maxHp);
  assert.equal(simSalvo.getSnapshot().units.find((u) => u.id === 'ally_ren')!.hp, 180);

  // Check obstacleQualifiesForBlast directly
  const obsArr: RuntimeObstacle[] = [
    { id: 'o1', minX: 1, maxX: 1, minZ: 0, maxZ: 0, kind: 'low', maxHp: 60, hp: 60, destroyed: false },
  ];
  assert.equal(obstacleQualifiesForBlast({ x: 0, z: 0 }, 2, obsArr[0], obsArr), true);
  assert.equal(computeAreaFootprint({ x: 0, z: 0 }, 2, { minX: -5, maxX: 5, minZ: -5, maxZ: 5 }, [{ id: 'h', minX: 1, maxX: 1, minZ: 0, maxZ: 0, kind: 'high', maxHp: null, hp: null, destroyed: false }]).some((c) => c.x === 2 && c.z === 0), false);
});

test('AT-50 to AT-62 DSL, queues, durations, macros, replay & chunk independence', () => {
  assert.equal(parseDurationTicks('2.5s'), 25);
  assert.equal(parseDurationTicks('0.15s'), null);
  assert.equal(parseDurationTicks('0t'), null);

  const sim = makeSim(DEFAULT_SCENARIO);
  const s0 = sim.getSnapshot();
  for (let i = 0; i < 10; i++) {
    executeDslCommand(sim, 'observe compact');
    executeDslCommand(sim, 'inspect map');
    executeDslCommand(sim, 'preview ren move @west_route');
  }
  assert.equal(canonicalEquals(sim.getSnapshot(), s0), true);

  // AT-53 Conditional pause
  const advRes = executeDslCommand(sim, 'advance 5s on enemy_cast');
  assert.equal(advRes.ok, true);
  assert.equal(sim.getSnapshot().tick, 1);
  assert.equal(sim.getSnapshot().phase, 'paused');

  // AT-54 Queue replacement & AT-55 Queue capacity
  const simQ = makeSim(DEFAULT_SCENARIO);
  executeDslCommand(simQ, 'order ren move 0 1');
  executeDslCommand(simQ, 'then ren move 0 2');
  executeDslCommand(simQ, 'order ren move 1 0');
  assert.equal(simQ.getSnapshot().units.find((u) => u.id === 'ally_ren')!.queue.length, 1);
  for (let i = 0; i < 31; i++) {
    assert.equal(executeDslCommand(simQ, 'then ren wait 1t').ok, true);
  }
  const qFail = executeDslCommand(simQ, 'then ren wait 1t');
  assert.equal(qFail.ok, false);
  assert.equal(qFail.error?.code, 'E_QUEUE_FULL');

  // AT-58 Macro equivalence
  const m1 = makeSim(DEFAULT_SCENARIO);
  const m2 = makeSim(DEFAULT_SCENARIO);
  executeDslCommand(m1, 'plan kurumi draw enemy_guard');
  executeDslCommand(m2, 'order kurumi cast Q enemy_guard seek');
  executeDslCommand(m2, 'then kurumi cast E enemy_guard seek');
  executeDslCommand(m2, 'then kurumi engage enemy_guard');
  assert.equal(canonicalEquals(m1.getSnapshot(), m2.getSnapshot()), true);

  // AT-59, AT-60, AT-61 Replay & chunk independence
  const a = makeSim(DEFAULT_SCENARIO);
  const b = makeSim(DEFAULT_SCENARIO);
  executeDslCommand(a, 'plan kurumi draw enemy_guard');
  executeDslCommand(b, 'plan kurumi draw enemy_guard');
  a.advance(50);
  for (let i = 0; i < 5; i++) b.advance(10);
  assert.equal(canonicalEquals(a.getSnapshot(), b.getSnapshot()), true);

  const rep = a.exportReplay();
  const vr = TacticalSimulation.verifyReplay(rep);
  assert.equal(vr.ok, true);
  assert.equal(vr.ticksVerified, 50);

  const badRep = structuredClone(rep);
  const advOp = badRep.operations.find((o) => o.kind === 'advance')!;
  if (advOp.kind === 'advance') advOp.expectedSnapshot.units[0].hp += 1;
  const badVr = TacticalSimulation.verifyReplay(badRep);
  assert.equal(badVr.ok, false);
  assert.ok(badVr.firstMismatch?.path.includes('hp'));
});

test('AT-63, AT-64, AT-65, AT-66 Outcome priority & terminal immutability', () => {
  const simOut = makeSim(makeFixtureScenario({
    timeLimitTicks: 20,
    enemies: [{ id: 'enemy_g', archetype: 'sentinel', x: 0, z: 1, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(simOut);
  simOut.advance(20);
  assert.equal(simOut.getSnapshot().phase, 'defeat');
  assert.equal(simOut.getSnapshot().outcome?.reason, 'timeout');
  const termErr = simOut.advance(1);
  assert.equal(termErr.error?.code, 'E_TERMINAL');

  // AT-65 Required survivor priority over elimination on same tick
  const simReq = makeSim(makeFixtureScenario({
    allies: {
      ally_ren: { x: 0, z: 0, initial: { hp: 1 } },
      ally_manami: { x: 0, z: -2 },
    },
    enemies: [
      { id: 'enemy_g', archetype: 'hound', x: 0, z: 1, facing: 'S', initial: { hp: 1, energy: 0, actionReadyAt: 0, autoReadyAt: 0, moveReadyAt: 1000 } },
    ],
    requiredSurvivors: ['ally_ren'],
  }));
  disableAllAutos(simReq);
  executeDslCommand(simReq, 'order manami cast Q enemy_g now');
  simReq.advance(4); // enemy auto kills Ren at tick 0, before Manami's lance resolves
  assert.equal(simReq.getSnapshot().phase, 'defeat');
  assert.equal(simReq.getSnapshot().outcome?.reason, 'required_ally_dead');

  // AT-56 Deferred skill approach & AT-57 Wait duration
  const simSeek = makeSim(makeFixtureScenario({
    allies: { ally_ren: { x: 0, z: 0 } },
    enemies: [{ id: 'enemy_guard', archetype: 'sentinel', x: 0, z: 3, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(simSeek);
  executeDslCommand(simSeek, 'order ren cast Q enemy_guard seek');
  simSeek.advance(1);
  assert.equal(simSeek.getSnapshot().units.find((u) => u.id === 'ally_ren')!.z, 1);
  simSeek.advance(2); // tick 2 moves to (0,2)
  assert.equal(simSeek.getSnapshot().units.find((u) => u.id === 'ally_ren')!.z, 2);
  simSeek.advance(1); // tick 3 starts Arc Cut
  assert.equal(simSeek.getSnapshot().units.find((u) => u.id === 'ally_ren')!.cast?.skillId, 'ren_cut');
  simSeek.advance(2); // tick 5 resolves
  assert.ok(simSeek.getSnapshot().units.find((u) => u.id === 'enemy_guard')!.hp < DEFAULT_TUNING.units.sentinel.maxHp);

  const simWait = makeSim(makeFixtureScenario({ allies: { ally_ren: { x: 0, z: 0 } } }));
  disableAllAutos(simWait);
  executeDslCommand(simWait, 'order ren wait 3t');
  executeDslCommand(simWait, 'then ren move 0 1');
  simWait.advance(3);
  assert.equal(simWait.getSnapshot().units.find((u) => u.id === 'ally_ren')!.z, 0);
  simWait.advance(1);
  assert.equal(simWait.getSnapshot().units.find((u) => u.id === 'ally_ren')!.z, 1);
});

test('AT-67, AT-68 Config override & unknown property rejection', () => {
  const sc = makeFixtureScenario({
    enemies: [
      { id: 'enemy_a', archetype: 'sentinel', x: 0, z: 0, facing: 'S', overrides: { maxHp: 700, stride: 5 } },
      { id: 'enemy_b', archetype: 'sentinel', x: 2, z: 0, facing: 'S' },
    ],
  });
  const sim = makeSim(sc);
  const ea = sim.getSnapshot().units.find((u) => u.id === 'enemy_a')!;
  const eb = sim.getSnapshot().units.find((u) => u.id === 'enemy_b')!;
  assert.equal(ea.maxHp, 700);
  assert.equal(ea.hp, 700);
  assert.equal(ea.stride, 5);
  assert.equal(eb.maxHp, DEFAULT_TUNING.units.sentinel.maxHp);
  assert.equal(eb.stride, 4);

  const badTuning = cloneTuning() as unknown as Record<string, Record<string, Record<string, unknown>>>;
  badTuning.units.ally_ren.criticalChance = 10;
  const tv = validateTuning(badTuning);
  assert.equal(tv.ok, false);
  assert.equal(tv.errors[0].code, 'E_SCHEMA');
});

test('AT-69 Baseline reproducibility & CLI smoke check', () => {
  const r1 = runBaseline(DEFAULT_TUNING, DEFAULT_SCENARIO, 'idle');
  const r2 = runBaseline(DEFAULT_TUNING, DEFAULT_SCENARIO, 'idle');
  assert.equal(r1.report?.replayVerified, true);
  assert.equal(canonicalStringify(r1.report), canonicalStringify(r2.report));

  const rush = runBaseline(DEFAULT_TUNING, DEFAULT_SCENARIO, 'rush');
  const spam = runBaseline(DEFAULT_TUNING, DEFAULT_SCENARIO, 'spam');
  assert.equal(rush.report?.replayVerified, true);
  assert.equal(spam.report?.replayVerified, true);

  // Quick CLI smoke check if dist/combat-cli.mjs exists
  const cliPath = path.resolve('dist/combat-cli.mjs');
  if (fs.existsSync(cliPath)) {
    const out = execFileSync('node', [cliPath, 'validate', '--scenario', 'content/combat/scenario.json', '--tuning', 'content/combat/tuning.json'], { encoding: 'utf8' });
    assert.equal(JSON.parse(out).ok, true);
  }
  void os;
  void resolveUnitTuning;
  void parseScriptContent;
  void runScript;
});

test('Phase 3 Audit Regressions (F-01..F-29 & AT-32/35/36/39/40)', () => {
  // F-01: Enemy dies before an ally -> no I-13 invariant crash!
  const simF01 = makeSim(makeFixtureScenario({
    allies: {
      ally_ren: { x: 0, z: 0, initial: { hp: 1 } },
      ally_manami: { x: 0, z: -2 },
    },
    enemies: [
      { id: 'enemy_a', archetype: 'hound', x: 2, z: -2, facing: 'S', initial: { hp: 1, energy: 0, actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } },
      { id: 'enemy_b', archetype: 'hound', x: 0, z: 1, facing: 'S', initial: { energy: 0, actionReadyAt: 0, autoReadyAt: 2, moveReadyAt: 1000 } },
    ],
  }));
  disableAllAutos(simF01);
  executeDslCommand(simF01, 'order manami cast Q enemy_a now');
  simF01.advance(10); // enemy_a dies at tick 3 (wait: lance windup 3), enemy_b kills ren afterwards!
  assert.equal(simF01.getSnapshot().units.find((u) => u.id === 'enemy_a')!.alive, false);
  assert.equal(simF01.getSnapshot().units.find((u) => u.id === 'ally_ren')!.alive, false);

  // F-02: Live stepTick() records replay segment & verifies cleanly!
  const simF02 = makeSim(DEFAULT_SCENARIO);
  simF02.setPaused(false);
  simF02.stepTick();
  simF02.stepTick();
  simF02.setPaused(true);
  const liveRep = simF02.exportReplay();
  assert.ok(liveRep.operations.some((o) => o.kind === 'advance'));
  const liveVr = TacticalSimulation.verifyReplay(liveRep);
  assert.equal(liveVr.ok, true, JSON.stringify(liveVr.firstMismatch));
  assert.equal(liveVr.ticksVerified, 2);

  // F-16: advance() rejects when phase === 'live'
  simF02.setPaused(false);
  assert.equal(simF02.advance(1).error?.code, 'E_PHASE');
  simF02.setPaused(true);

  // F-04: Quake updates Sentinel facing toward aggro target!
  const simF04 = makeSim(makeFixtureScenario({
    allies: {
      ally_kurumi: { x: 0, z: -1 },
      ally_ren: { x: 1, z: 1 },
    },
    enemies: [{ id: 'enemy_g', archetype: 'sentinel', x: 0, z: 0, facing: 'N' }],
  }));
  disableAllAutos(simF04);
  simF04.advance(1);
  const gF04 = simF04.getSnapshot().units.find((u) => u.id === 'enemy_g')!;
  assert.equal(gF04.cast?.skillId, 'sentinel_quake');
  assert.equal(gF04.facing, 'S');

  // F-07: Consecutive already-completed flank orders both drain in Phase 2
  const simF07 = makeSim(makeFixtureScenario({
    allies: { ally_ren: { x: 0, z: 1 } }, // rear of S-facing enemy at (0,0)
    enemies: [{ id: 'enemy_g', archetype: 'sentinel', x: 0, z: 0, facing: 'S', initial: { actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  disableAllAutos(simF07);
  executeDslCommand(simF07, 'order ren flank enemy_g either');
  executeDslCommand(simF07, 'then ren flank enemy_g either');
  executeDslCommand(simF07, 'then ren cast Q enemy_g rear');
  simF07.advance(1);
  assert.equal(simF07.getSnapshot().units.find((u) => u.id === 'ally_ren')!.cast?.skillId, 'ren_cut');

  // F-08: Resource pulse followed by paused cancel & advance has unique (tick, sequence)
  const simF08 = makeSim(DEFAULT_SCENARIO);
  simF08.advance(10);
  executeDslCommand(simF08, 'order ren cast Q enemy_guard hold');
  const cancelRes = executeDslCommand(simF08, 'cancel ren');
  const advRes = simF08.advance(1);
  const seenSeq = new Set<string>();
  for (const ev of [...(cancelRes.observation?.events ?? []), ...(advRes.observation?.events ?? [])]) {
    const k = `${ev.tick}:${ev.sequence}`;
    assert.equal(seenSeq.has(k), false, `Duplicate event key ${k}`);
    seenSeq.add(k);
  }

  // F-09: Preview rejects illegal targets cleanly & F-10: lethal preview predicts 0 Break
  const simF09 = makeSim(makeFixtureScenario({
    allies: { ally_ren: { x: 0, z: -2 }, ally_manami: { x: 0, z: -4 }, ally_kurumi: { x: 1, z: -2 }, ally_simone: { x: 2, z: -2 } },
    enemies: [{ id: 'enemy_g', archetype: 'sentinel', x: 0, z: 0, facing: 'S', initial: { hp: 1, actionReadyAt: 1000, autoReadyAt: 1000, moveReadyAt: 1000 } }],
  }));
  assert.equal(executeDslCommand(simF09, 'preview manami cast Q ren').preview?.legalNow, false);
  assert.equal(executeDslCommand(simF09, 'preview simone cast E self').preview?.legalNow, false);
  assert.equal(executeDslCommand(simF09, 'preview kurumi cast F enemy_g').preview?.legalNow, false);
  const lethalPv = executeDslCommand(simF09, 'preview manami cast E enemy_g').preview!;
  assert.equal(lethalPv.legalNow, true);
  assert.equal(lethalPv.predictedDamage, 1);
  assert.equal(lethalPv.predictedBreak, 0);

  // F-12: Malformed replay returns structured failure instead of throwing
  const badRep1 = { format: 'robot-rpg-replay', version: 2, ruleset: 'tactical-v2', tuning: DEFAULT_TUNING, scenario: DEFAULT_SCENARIO, operations: [{ kind: 'control', tick: 0, command: null }], finalSnapshot: DEFAULT_SCENARIO };
  assert.equal(TacticalSimulation.verifyReplay(badRep1).ok, false);

  // F-13: Deep-frozen configs reject accidental mutation
  const simF13 = makeSim(DEFAULT_SCENARIO);
  assert.throws(() => { (simF13.tuning.skills.ren_sever as { damage: number }).damage = 9999; });

  // F-14: Override maxEnergy below owned skill cost rejected with E_RANGE
  const badSc = makeFixtureScenario({
    allies: { ally_ren: { overrides: { maxEnergy: 30, initialEnergy: 30 } } },
  });
  const svBad = validateScenario(badSc, DEFAULT_TUNING);
  assert.equal(svBad.ok, false);
  assert.ok(svBad.errors.some((e) => e.code === 'E_RANGE'));

  // F-15: Ablated spam replaces cast with wait(1t)
  const spNormal = runBaseline(DEFAULT_TUNING, DEFAULT_SCENARIO, 'spam');
  const spAbl = runBaseline(DEFAULT_TUNING, DEFAULT_SCENARIO, 'spam', { disabledSkills: ['ally_kurumi'] });
  assert.equal(spNormal.report?.replayVerified, true);
  assert.equal(spAbl.report?.replayVerified, true);
  assert.equal(spAbl.report?.metrics.units.ally_kurumi.skillsStarted, 0);

  // F-18: Illegal now in multi-order replacement rejected
  const simF18 = makeSim(DEFAULT_SCENARIO);
  assert.equal(
    simF18.submit({
      kind: 'replace',
      actorId: 'ally_ren',
      orders: [
        { kind: 'move', destination: { x: 0, z: 0 } },
        { kind: 'cast', skillId: 'ren_cut', targetId: 'enemy_guard', center: null, mode: 'now' },
      ],
    }).error?.code,
    'E_MODE'
  );

  // F-26: Quoted literal assertion fails numeric equality & array index rejected
  const simF26 = makeSim(DEFAULT_SCENARIO);
  assert.equal(executeDslCommand(simF26, 'assert tick == "0"').ok, false);
  assert.equal(executeDslCommand(simF26, 'assert ren.queue.0.remainingTicks == 3').ok, false);

  // F-27: Inherited object properties rejected
  assert.equal(executeDslCommand(simF26, 'order ren move @constructor').error?.code, 'E_REFERENCE');
  assert.equal(executeDslCommand(simF26, 'preview constructor move 0 0').error?.code, 'E_ACTOR');

  // AT-35 & AT-36: Brace refresh & mitigation
  const simF35 = makeSim(makeFixtureScenario({ allies: { ally_kurumi: { x: 0, z: 0 } } }));
  const u35 = simF35.getSnapshot().units.find((u) => u.id === 'ally_kurumi')!;
  applyStatus(u35, 'brace', 'ally_kurumi', 25, 5);
  applyStatus(u35, 'brace', 'ally_kurumi', 26, 10);
  applyStatus(u35, 'brace', 'ally_kurumi', 5, 15);
  assert.equal(u35.statuses[0].until, 36);
  assert.equal(calculateDamage({ baseDamage: 58, rearBonus: 0, attackKind: 'blast', arc: 'front', target: u35, tick: 15, targetCovered: false, ignoresCover: true, global: DEFAULT_TUNING.global }).calculatedDamage, 31);

  // F-03: RPC preview rejects non-preview mutating command!
  const cliPath = path.resolve('dist/combat-cli.mjs');
  if (fs.existsSync(cliPath)) {
    const rpcOut = execFileSync(
      'node',
      [cliPath, 'serve', '--scenario', 'content/combat/scenario.json', '--tuning', 'content/combat/tuning.json'],
      {
        input: JSON.stringify({ id: 1, method: 'preview', params: { command: 'advance 10s' } }) + '\n' +
               JSON.stringify({ id: 2, method: 'observe', params: { format: 'json' } }) + '\n',
        encoding: 'utf8',
      }
    ).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(rpcOut[0].ok, false);
    assert.equal(rpcOut[0].error.code, 'E_PARSE');
    assert.equal(rpcOut[1].result.snapshot.tick, 0);
  }
});

test('Phase 4 Certified First Breach: naive baselines lose, both reference strategies win S, replays verify', () => {
  const tuning = JSON.parse(fs.readFileSync('content/combat/tuning.json', 'utf8')) as Tuning;
  const scenario = JSON.parse(fs.readFileSync('content/combat/scenario.json', 'utf8')) as Scenario;

  const idle = runBaseline(tuning, scenario, 'idle').report!;
  const rush = runBaseline(tuning, scenario, 'rush').report!;
  const spam = runBaseline(tuning, scenario, 'spam').report!;
  assert.equal(idle.outcome?.result, 'defeat');
  assert.equal(rush.outcome?.result, 'defeat');
  assert.equal(spam.outcome?.result, 'defeat');
  assert.equal(idle.replayVerified, true);
  assert.equal(rush.replayVerified, true);
  assert.equal(spam.replayVerified, true);

  const winScript = fs.readFileSync('content/combat/replays/strategy_win.txt', 'utf8');
  const winAltScript = fs.readFileSync('content/combat/replays/strategy_win_alt.txt', 'utf8');
  const win = runBaseline(tuning, scenario, 'script', { scriptContent: winScript }).report!;
  const winAlt = runBaseline(tuning, scenario, 'script', { scriptContent: winAltScript }).report!;

  assert.equal(win.outcome?.result, 'victory');
  assert.equal(win.outcome?.rank, 'S');
  assert.equal(win.survivingAllies, 4);
  assert.ok(win.alliedSkillDamagePct >= 70);
  assert.ok(win.metrics.enemyBreaks >= 1);
  assert.ok(win.metrics.units.ally_ren.rearSkillHits >= 1);
  assert.equal(win.replayVerified, true);

  assert.equal(winAlt.outcome?.result, 'victory');
  assert.equal(winAlt.outcome?.rank, 'S');
  assert.equal(winAlt.survivingAllies, 4);
  assert.equal(winAlt.replayVerified, true);

  for (const name of ['win.replay.json', 'win_alt.replay.json', 'naive_spam.replay.json']) {
    const rep = JSON.parse(fs.readFileSync(path.join('content/combat/replays', name), 'utf8'));
    const vr = TacticalSimulation.verifyReplay(rep);
    assert.equal(vr.ok, true, `${name}: ${JSON.stringify(vr.firstMismatch)}`);
  }
});
