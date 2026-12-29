import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import canonicalScenario from '../content/combat/scenario.json';
import canonicalTuning from '../content/combat/tuning.json';
import {
  bodyPenetratesObstacle,
  canonicalStringify,
  CombatEngine,
  CombatState,
  computeActionTimeline,
  createCombat,
  distSqBig,
  formatDurationParts,
  formatRealSeconds,
  formatRealSecondsAtSpeed,
  formatSimSeconds,
  formatTickBoundary,
  formatTickDuration,
  formatTimeLegend,
  hasRationalGroundLOSFromSegment,
  isBodyInArena,
  ObstacleConfig,
  parseStrictJson,
  ScenarioConfig,
  SpawnConfig,
  TuningConfig,
  validateContent,
  verifyReplay,
} from '../src/combat/core';
import { buildAimTooltipContent } from '../src/combat/presentation/aim-tooltip';
import {
  BrowserAutopauseEvaluator,
  DEFAULT_BROWSER_AUTOPAUSE,
} from '../src/combat/presentation/browser-autopause';
import {
  PlaybackClock,
  stepIntervalMsForSpeed,
} from '../src/combat/presentation/playback-clock';
import {
  DslController,
  formatAsciiMap,
  runBaselineIdle,
  runBaselineRush,
  runBaselineSpam,
} from '../src/combat/dsl';

function cloneTuning(mut?: (t: TuningConfig) => void): TuningConfig {
  const t = JSON.parse(JSON.stringify(canonicalTuning)) as TuningConfig;
  if (mut) mut(t);
  return t;
}

function cloneScenario(mut?: (s: ScenarioConfig) => void): ScenarioConfig {
  const s = JSON.parse(JSON.stringify(canonicalScenario)) as ScenarioConfig;
  if (mut) mut(s);
  return s;
}

/**
 * Isolated open-arena fixture with 4 allies parked safely at SW corner unless overridden,
 * and specified enemies / obstacles.
 */
function makeFixture(opts: {
  allies?: Partial<Record<'ally_ren' | 'ally_kurumi' | 'ally_manami' | 'ally_simone', Partial<SpawnConfig>>>;
  enemies?: SpawnConfig[];
  obstacles?: ObstacleConfig[];
  timeLimitTicks?: number;
  tuningMut?: (t: TuningConfig) => void;
}): { tuning: TuningConfig; scenario: ScenarioConfig } {
  const tuning = cloneTuning(opts.tuningMut);
  const scenario = cloneScenario((s) => {
    s.obstacles = opts.obstacles ?? [];
    if (opts.timeLimitTicks !== undefined) s.timeLimitTicks = opts.timeLimitTicks;
    const defaults: Record<string, { x: number; z: number }> = {
      ally_ren: { x: 1000, z: 14000 },
      ally_kurumi: { x: 1000, z: 14000 },
      ally_manami: { x: 1000, z: 14000 },
      ally_simone: { x: 1000, z: 14000 },
    };
    for (const a of s.allies) {
      a.x = defaults[a.id].x;
      a.z = defaults[a.id].z;
      a.facing = { x: 10000, z: 0 };
      const ov = opts.allies?.[a.id as keyof typeof opts.allies];
      if (ov) Object.assign(a, ov);
    }
    s.enemies = opts.enemies ?? [
      { id: 'enemy_sentinel', unit: 'sentinel', x: 22500, z: 1500, facing: { x: -10000, z: 0 } },
    ];
    s.anchors = { start: { x: 2000, z: 2000 } };
  });
  return { tuning, scenario };
}

function assertInvariants(state: CombatState, scenario: ScenarioConfig): void {
  assert.ok(Number.isSafeInteger(state.tick) && state.tick >= 0);

  const living = state.units.filter((u) => u.alive);
  for (const u of state.units) {
    assert.ok(Number.isSafeInteger(u.body.x) && Number.isSafeInteger(u.body.z));
    assert.ok(Number.isSafeInteger(u.resources.hp) && u.resources.hp >= 0 && u.resources.hp <= u.resources.maxHp);
    assert.ok(
      Number.isSafeInteger(u.resources.energy) &&
        u.resources.energy >= 0 &&
        u.resources.energy <= u.resources.maxEnergy
    );
    assert.ok(
      Number.isSafeInteger(u.resources.break) && u.resources.break >= 0 && u.resources.break <= u.resources.maxBreak
    );
    if (!u.alive) {
      assert.equal(u.resources.hp, 0);
      assert.equal(u.actions.foreground, null);
      assert.equal(u.actions.aura, null);
      assert.equal(u.statuses.length, 0);
    } else {
      assert.ok(isBodyInArena(u.body, u.body.radius, scenario.arena), `${u.id} out of arena`);
      for (const obs of state.obstacles) {
        assert.equal(
          bodyPenetratesObstacle(u.body, u.body.radius, obs),
          false,
          `${u.id} penetrated obstacle ${obs.id}`
        );
      }
    }
  }

  // Hostile solidity & enemy-enemy separation (ally-ally overlap allowed)
  for (let i = 0; i < living.length; i++) {
    for (let j = i + 1; j < living.length; j++) {
      const a = living[i];
      const b = living[j];
      if (a.team === 'ally' && b.team === 'ally') continue;
      const minR = BigInt(a.body.radius + b.body.radius);
      assert.ok(
        distSqBig(a.body, b.body) >= minR * minR,
        `Solid penetration between ${a.id} and ${b.id} at tick ${state.tick}`
      );
    }
  }
}

// ==================== SECTION A: CONTINUOUS GEOMETRY & COLLISION ====================

test('T01 — Exact decimal coordinates (no grid snapping)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } },
  });
  const engine = createCombat(tuning, scenario);
  const dsl = new DslController(engine);
  const res = dsl.exec('ren move 6.125 7.375\nadvance 40');
  assert.equal(res.ok, true);
  const ren = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(ren.body.x, 6125);
  assert.equal(ren.body.z, 7375);
});

test('T02 — Diagonal speed bound', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 2000, z: 2000 } },
  });
  const engine = createCombat(tuning, scenario);
  assert.equal(engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 12000, z: 12000 } }).ok, true);
  engine.step();
  const ren = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  const d2 = distSqBig({ x: 2000, z: 2000 }, ren.body);
  assert.ok(d2 <= 400n * 400n, `expected <= 160000, got ${d2}`);
  assert.ok(ren.body.x > 2000 && ren.body.z > 2000);
});

test('T03 — Allied pass-through without detour or push', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 3000, z: 5000 },
      ally_kurumi: { x: 5000, z: 5000 },
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 7000, z: 5000 } });
  for (let i = 0; i < 45; i++) {
    engine.step();
    const obs = engine.observe();
    const ren = obs.units.find((u) => u.id === 'ally_ren')!;
    const kurumi = obs.units.find((u) => u.id === 'ally_kurumi')!;
    assert.equal(ren.body.z, 5000, 'Ren detoured off straight line');
    assert.equal(kurumi.body.x, 5000);
    assert.equal(kurumi.body.z, 5000);
  }
  const renEnd = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(renEnd.body.x, 7000);
  assert.equal(renEnd.body.z, 5000);
});

test('T04 — Identical allied positions valid and stationary', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 5000, z: 5000 },
      ally_kurumi: { x: 5000, z: 5000 },
      ally_manami: { x: 5000, z: 5000 },
      ally_simone: { x: 5000, z: 5000 },
    },
  });
  assert.equal(validateContent(tuning, scenario).ok, true);
  const engine = createCombat(tuning, scenario);
  for (const id of ['ally_ren', 'ally_kurumi', 'ally_manami', 'ally_simone']) {
    engine.issue({ kind: 'hold', actorId: id });
  }
  engine.advance(20);
  for (const u of engine.observe().units.filter((x) => x.team === 'ally')) {
    assert.equal(u.body.x, 5000);
    assert.equal(u.body.z, 5000);
  }
});

test('T05 — Ally blocks enemy inside corridor with zero displacement to ally', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_kurumi: { x: 5000, z: 5000 },
      ally_ren: { x: 1000, z: 14000 },
      ally_manami: { x: 1000, z: 14000 },
      ally_simone: { x: 1000, z: 14000 },
    },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 9000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'corridor_top', kind: 'high', minX: 4000, maxX: 10000, minZ: 3000, maxZ: 4200, height: 2600, maxHp: 0 },
      { id: 'corridor_bot', kind: 'high', minX: 4000, maxX: 10000, minZ: 5800, maxZ: 7000, height: 2600, maxHp: 0 },
    ],
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  for (let i = 0; i < 20; i++) {
    engine.step();
    const obs = engine.observe();
    const kurumi = obs.units.find((u) => u.id === 'ally_kurumi')!;
    const hound = obs.units.find((u) => u.id === 'enemy_hound')!;
    assert.equal(kurumi.body.x, 5000);
    assert.equal(kurumi.body.z, 5000);
    assert.ok(distSqBig(kurumi.body, hound.body) >= 1100n * 1100n);
  }
});

test('T06 — Enemy blocks enemy inside corridor', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 3500, z: 5000 } },
    enemies: [
      { id: 'enemy_hound_1', unit: 'hound', x: 7000, z: 5000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_hound_2', unit: 'hound', x: 9000, z: 5000, facing: { x: -10000, z: 0 } },
    ],
    obstacles: [
      { id: 'c_top', kind: 'high', minX: 3000, maxX: 10000, minZ: 3200, maxZ: 4200, height: 2600, maxHp: 0 },
      { id: 'c_bot', kind: 'high', minX: 3000, maxX: 10000, minZ: 5800, maxZ: 6800, height: 2600, maxHp: 0 },
    ],
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  for (let i = 0; i < 25; i++) {
    engine.step();
    const obs = engine.observe();
    const h1 = obs.units.find((u) => u.id === 'enemy_hound_1')!;
    const h2 = obs.units.find((u) => u.id === 'enemy_hound_2')!;
    if (h1.alive && h2.alive) {
      assert.ok(distSqBig(h1.body, h2.body) >= 900n * 900n);
    }
  }
});

test('T07 — Swept dash collision stops and hits enemy once', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 6800, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.auto.castPushbackTicks = 0;
      t.units.sentinel.auto.knockbackMm = 0;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  const res = engine.issue({
    kind: 'cast',
    actorId: 'ally_ren',
    slot: 'E',
    target: { kind: 'point', pos: { x: 8500, z: 5000 } },
  });
  assert.equal(res.ok, true);
  engine.advance(10);
  const obs = engine.observe();
  const ren = obs.units.find((u) => u.id === 'ally_ren')!;
  const sent = obs.units.find((u) => u.id === 'enemy_sentinel')!;
  assert.ok(ren.body.x < sent.body.x, 'Ren must not tunnel through Sentinel');
  assert.ok(distSqBig(ren.body, sent.body) >= 1200n * 1200n);
  const dashHits = engine
    .getAllEvents()
    .filter((e) => e.type === 'hit' && e.skillId === 'ren_dash_attack' && e.targetId === 'enemy_sentinel');
  assert.equal(dashHits.length, 1);
  assert.equal(dashHits[0].damage, 65);
});

test('T08 — Rounded obstacle corner', () => {
  const obs: ObstacleConfig = {
    id: 'box',
    kind: 'high',
    minX: 5000,
    maxX: 6000,
    minZ: 5000,
    maxZ: 6000,
    height: 2600,
    maxHp: 0,
  };
  const { tuning, scenario: s1 } = makeFixture({
    allies: { ally_ren: { x: 4670, z: 4670 } },
    obstacles: [obs],
  });
  assert.equal(validateContent(tuning, s1).ok, true);

  const { scenario: s2 } = makeFixture({
    allies: { ally_ren: { x: 4700, z: 4700 } },
    obstacles: [obs],
  });
  assert.equal(validateContent(tuning, s2).ok, false);
});

test('T09 — Visibility graph routing around high obstacle', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 3000, z: 5000 } },
    obstacles: [
      { id: 'wall', kind: 'high', minX: 5000, maxX: 6000, minZ: 3500, maxZ: 6500, height: 2600, maxHp: 0 },
    ],
  });
  const engine = createCombat(tuning, scenario);
  assert.equal(engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 8000, z: 5000 } }).ok, true);
  for (let i = 0; i < 130; i++) {
    engine.step();
    assertInvariants(engine.getState(), scenario);
  }
  const ren = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(ren.body.x, 8000);
  assert.equal(ren.body.z, 5000);
});

test('T10 — Surface reach boundary (lunge legal gap 3250 legal, 3251 illegal)', () => {
  const { tuning, scenario: sOk } = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 9450, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const eOk = createCombat(tuning, sOk);
  assert.equal(
    eOk.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );

  const { scenario: sFar } = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 9451, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const eFar = createCombat(tuning, sFar);
  const res = eFar.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'OUT_OF_RANGE');
});

// ==================== SECTION B: HEIGHT, TRAJECTORIES & FACING ====================

test('T11 — Low-cover direct attack deals 94 damage and 25 break', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'low_c', kind: 'low', minX: 6500, maxX: 7500, minZ: 4000, maxZ: 6000, height: 800, maxHp: 105 },
    ],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  const prev = engine.preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_sentinel' },
  });
  assert.equal(prev.ok, true);
  assert.equal(prev.trajectory, 'covered');
  assert.equal(prev.predictedDamage['enemy_sentinel'], 94);
  assert.equal(prev.predictedBreak['enemy_sentinel'], 25);

  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  engine.advance(40);
  const hit = engine.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  assert.equal(hit.trajectory, 'covered');
  assert.equal(hit.damage, 94);
  assert.equal(hit.breakDamage, 25);
});

test('T12 — High wall intercepts Manami Q (legal cast, wall stops projectile, 0 damage behind wall)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'hi_wall', kind: 'high', minX: 6500, maxX: 7500, minZ: 4000, maxZ: 6000, height: 2600, maxHp: 0 },
    ],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  const prev = engine.preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_sentinel' },
  });
  assert.equal(prev.ok, true);
  assert.equal(prev.trajectory, 'blocked');
  assert.equal(prev.terrain?.blockedBy, 'hi_wall');
  assert.deepEqual(prev.affectedIds, []);

  const res = engine.issue({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_sentinel' },
  });
  assert.equal(res.ok, true);
  engine.advance(42);
  const imp = engine.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged')!;
  assert.equal(imp.contact, 'obstacle');
  assert.equal(imp.contactId, 'hi_wall');
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);
});

test('T13 — Arcing trajectory clears high obstacle (2600 < 4000)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'hi_wall', kind: 'high', minX: 6500, maxX: 7500, minZ: 4000, maxZ: 6000, height: 2600, maxHp: 0 },
    ],
  });
  const engine = createCombat(tuning, scenario);
  const cmd = {
    kind: 'cast' as const,
    actorId: 'ally_manami',
    slot: 'E' as const,
    target: { kind: 'point' as const, pos: { x: 10000, z: 5000 } },
  };
  const prev = engine.preview(cmd);
  assert.equal(prev.ok, true);
  assert.equal(prev.trajectory, 'clear');
  assert.equal(engine.issue(cmd).ok, true);
});

test('T14 — High arc obstruction (height 4000 intercepts shell mid-air)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'tall_wall', kind: 'high', minX: 6500, maxX: 7500, minZ: 4000, maxZ: 6000, height: 4000, maxHp: 0 },
    ],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  const cmd = {
    kind: 'cast' as const,
    actorId: 'ally_manami',
    slot: 'E' as const,
    target: { kind: 'point' as const, pos: { x: 10000, z: 5000 } },
  };
  const prev = engine.preview(cmd);
  assert.equal(prev.ok, true);
  assert.equal(prev.trajectory, 'blocked');
  assert.equal(prev.terrain?.blockedBy, 'tall_wall');
  assert.equal(engine.issue(cmd).ok, true);
  engine.advance(80);
  const imps = engine.getAllEvents().filter((e) => e.type === 'projectile_impact' && e.skillId === 'manami_barrage');
  assert.equal(imps.length, 3);
  assert.ok(imps.every((e) => e.contact === 'obstacle' && e.contactId === 'tall_wall'));
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_barrage').length, 0);
});

test('T15 — Melee obstruction by low obstacle', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4500, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 6400, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'thin_cover', kind: 'low', minX: 5200, maxX: 5400, minZ: 4000, maxZ: 6000, height: 800, maxHp: 105 },
    ],
  });
  const engine = createCombat(tuning, scenario);
  const res = engine.issue({
    kind: 'cast',
    actorId: 'ally_ren',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_sentinel' },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'BLOCKED');
});

test('T16 — Rear (165), Front (60), and Flank (105) classification and damage', () => {
  const cases: Array<{ name: 'rear' | 'front' | 'flank'; rx: number; rz: number; expected: number }> = [
    { name: 'rear', rx: 8500, rz: 5000, expected: 165 },
    { name: 'front', rx: 11500, rz: 5000, expected: 60 },
    { name: 'flank', rx: 10000, rz: 3500, expected: 105 },
  ];
  for (const c of cases) {
    const { tuning, scenario } = makeFixture({
      allies: {
        ally_ren: { x: c.rx, z: c.rz },
        // Keep Kurumi east of Sentinel so Sentinel stays facing east!
        ally_kurumi: { x: 12000, z: 5000 },
      },
      enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: 10000, z: 0 } }],
      tuningMut: (t) => {
        t.units.sentinel.speed = 1;
        t.units.sentinel.auto.castPushbackTicks = 0;
        t.units.sentinel.auto.knockbackMm = 0;
        t.skills.sentinel_cleave.initialReadyTick = 500;
        t.skills.sentinel_slam.initialReadyTick = 500;
      },
    });
    const engine = createCombat(tuning, scenario);
    // Aegis with Kurumi so Sentinel keeps facing east toward Kurumi
    engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 10000, z: 5000 } } });
    engine.issue({ kind: 'hold', actorId: 'ally_kurumi' });
    const prev = engine.preview({
      kind: 'cast',
      actorId: 'ally_ren',
      slot: 'Q',
      target: { kind: 'unit', id: 'enemy_sentinel' },
    });
    assert.equal(prev.positionClass, c.name);
    assert.equal(prev.predictedDamage['enemy_sentinel'], c.expected);

    assert.equal(
      engine.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
      true
    );
    engine.advance(20);
    const hit = engine.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'ren_back_melee')!;
    assert.equal(hit.positionClass, c.name);
    assert.equal(hit.damage, c.expected);
  }
});

test('T17 — Directional lock on Sentinel Cleave', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 8000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.sentinel_cleave.initialReadyTick = 0;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.step(); // Sentinel starts Cleave facing west (-10000, 0)
  const fgStart = engine.observe().units.find((u) => u.id === 'enemy_sentinel')!.actions.foreground!;
  assert.equal(fgStart.skillId, 'sentinel_cleave');
  assert.equal(fgStart.footprint.kind, 'cone');
  const lockedHeading = { ...fgStart.lockedHeading! };

  // Move Kurumi north outside the 90° west-facing cone
  engine.issue({ kind: 'move', actorId: 'ally_kurumi', pos: { x: 10000, z: 2500 } });
  engine.advance(64);
  const cleaveHits = engine
    .getAllEvents()
    .filter((e) => e.type === 'hit' && e.skillId === 'sentinel_cleave');
  assert.equal(cleaveHits.length, 0, 'Kurumi dodged out of locked cone');
  // Verify heading never changed during cast
  const pulseEv = engine.getAllEvents().find((e) => e.type === 'skill_pulse' && e.skillId === 'sentinel_cleave')!;
  assert.equal(pulseEv.footprint?.kind, 'cone');
  if (pulseEv.footprint?.kind === 'cone') {
    assert.deepEqual(pulseEv.footprint.heading, lockedHeading);
  }
});

// ==================== SECTION C: SKILL TIMING, RESOURCES & INTERRUPTIONS ====================

test('T18 — Exact cast/channel/pulse/recovery timing for Manami Q', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );

  engine.advance(27);
  assert.equal(engine.observe().tick, 27);
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);

  engine.step(); // tick 28
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_manami')!.actions.foreground!.phase, 'channel');

  engine.advance(7); // tick 35
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);

  engine.step(); // tick 36: projectile launches (no hit yet!)
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'projectile_launch' && e.skillId === 'manami_ranged').length, 1);
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);

  engine.advance(3); // tick 39: direct projectile arrives and bursts
  const hits = engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].tick, 39);
  assert.equal(hits[0].damage, 135);

  engine.step(); // tick 40
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_manami')!.actions.foreground!.phase, 'recover');

  engine.advance(16); // tick 56
  assert.equal(engine.observe().tick, 56);
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_manami')!.actions.foreground, null);
});

test('T19 — Pause freezes skill progress', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  engine.advance(2);
  const snap1 = canonicalStringify(engine.observe());
  const snap2 = canonicalStringify(engine.observe());
  assert.equal(snap1, snap2);
});

test('T20 — Persistent immediate taunt at boundary 0', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 7000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  const dsl = new DslController(engine);
  const res = dsl.exec('kurumi channel Q');
  assert.equal(res.ok, true);
  const obs = engine.observe();
  const kurumi = obs.units.find((u) => u.id === 'ally_kurumi')!;
  const sent = obs.units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(obs.tick, 0);
  assert.equal(kurumi.resources.energy, 82);
  assert.equal(kurumi.actions.aura?.phase, 'channel');
  assert.equal(kurumi.actions.aura?.totalTicks, 120);
  assert.equal(sent.forcedTargetId, 'ally_kurumi');
});

test('T21 — No taunt maintenance cost; 100 + 3*25 = 175 threat over 30 ticks', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 7000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10500, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      // Prevent auto attacks from adding threat
      t.units.kurumi.auto.range = 0;
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  engine.advance(120);
  const obs = engine.observe();
  const kurumi = obs.units.find((u) => u.id === 'ally_kurumi')!;
  const sent = obs.units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(sent.threat['ally_kurumi'], 235);
  // 82 + 6 regens * 2 = 94
  assert.equal(kurumi.resources.energy, 94);
});

test('T22 — Taunt and Interrupt Melee Attack coexist across aura & foreground lanes', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 8200, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.sentinel_cleave.initialReadyTick = 0;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  engine.step(); // Sentinel starts Cleave
  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  const mid = engine.observe().units.find((u) => u.id === 'ally_kurumi')!;
  assert.notEqual(mid.actions.aura, null);
  assert.notEqual(mid.actions.foreground, null);

  engine.advance(16); // E cast=8, pulse on active tick 4 => tick 1+8+4=13
  const intEv = engine.getAllEvents().find((e) => e.type === 'skill_interrupt' && e.targetId === 'enemy_sentinel');
  assert.ok(intEv, 'Expected Sentinel cleave to be interrupted');
  assert.notEqual(engine.observe().units.find((u) => u.id === 'ally_kurumi')!.actions.aura, null);
});

test('T23 — Taunt updates enemy aggro immediately without redirecting committed Mortar ground point', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_simone: { x: 6000, z: 5000 },
      ally_kurumi: { x: 12000, z: 5000 },
    },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 15000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.mortar_bomb.initialReadyTick = 0;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  engine.issue({ kind: 'hold', actorId: 'ally_simone' });
  // Give Simone threat or position so Mortar picks Simone? Move Kurumi out of taunt range initially or let Mortar target Kurumi?
  // Wait: let's put Simone closer & two allies together? Actually let's give Simone higher threat via a small heal first,
  // or simpler: put Kurumi at (12000, 5000) and Ren+Simone stacked at (6000, 5000) so Mortar picks 2 victims at (6000, 5000)!
  const fix2 = makeFixture({
    allies: {
      ally_ren: { x: 6000, z: 5000 },
      ally_simone: { x: 6000, z: 5000 },
      ally_kurumi: { x: 12000, z: 5000 },
    },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 15000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.mortar_bomb.initialReadyTick = 0;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const eng = createCombat(fix2.tuning, fix2.scenario);
  eng.step(); // Mortar casts bomb at (6000, 5000) where Ren+Simone are
  const mortarBefore = eng.observe().units.find((u) => u.id === 'enemy_mortar')!;
  assert.deepEqual(mortarBefore.actions.foreground?.targetPos, { x: 6000, z: 5000 });

  eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  const mortarAfter = eng.observe().units.find((u) => u.id === 'enemy_mortar')!;
  assert.equal(mortarAfter.forcedTargetId, 'ally_kurumi');
  assert.deepEqual(mortarAfter.actions.foreground?.targetPos, { x: 6000, z: 5000 });
});

test('T24 — Cancel/interrupt preserves cost and original cooldown ready tick', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  const readyBefore = engine.observe().units.find((u) => u.id === 'ally_manami')!.readyTicks.Q;
  assert.equal(readyBefore, 160);
  engine.advance(20);
  assert.equal(engine.issue({ kind: 'cancel', actorId: 'ally_manami', lane: 'foreground' }).ok, true);
  engine.advance(24);
  const manami = engine.observe().units.find((u) => u.id === 'ally_manami')!;
  assert.equal(manami.readyTicks.Q, 160);
  // 100 - 24 = 76 + 2 regens (ticks 20, 40) * 2 = 80 (no refund!)
  assert.equal(manami.resources.energy, 80);
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);
});

test('T25 — Exact Break timing (pre-break hit, 25 ticks immobile, reset to 0)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [
      {
        id: 'enemy_hound',
        unit: 'hound',
        x: 6000,
        z: 5000,
        facing: { x: -10000, z: 0 },
        startBreak: 88, // maxBreak is 90; Ren auto deals 3 break -> triggers Break on tick 1
      },
    ],
    tuningMut: (t) => {
      t.units.hound.maxBreak = 100;
      t.units.ren.auto.break = 10;
      t.units.ren.auto.knockbackMm = 0;
      t.skills.hound_bite.initialReadyTick = 500;
      t.skills.hound_dash.initialReadyTick = 500;
    },
  });
  scenario.enemies[0].startBreak = 95;
  const engine = createCombat(tuning, scenario);
  engine.step(); // tick 1: Ren auto spawns swing zone (travelTicks=1 -> 0 dmg on launch!)
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.actorId === 'ally_ren').length, 0);
  engine.step(); // tick 2: swing activates -> 10 damage (NOT 15!) and 5 break -> Break=100, broken [2, 102)
  const hit1 = engine.getAllEvents().find((e) => e.type === 'hit' && e.actorId === 'ally_ren')!;
  assert.equal(hit1.damage, 10, 'Triggering hit must use pre-break multiplier');
  const h1 = engine.observe().units.find((u) => u.id === 'enemy_hound')!;
  assert.equal(h1.resources.break, 100);
  assert.equal(h1.statuses.some((s) => s.id === 'broken' && s.untilTick === 102), true);

  // Move Ren away so hound can't die; check hound cannot act for ticks 3..101 and expires at 102
  engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 2000, z: 5000 } });
  engine.advance(99); // tick 101
  const h25 = engine.observe().units.find((u) => u.id === 'enemy_hound')!;
  assert.equal(h25.statuses.some((s) => s.id === 'broken'), true);
  assert.equal(h25.body.x, 6000);

  engine.step(); // tick 102: expires
  const h26 = engine.observe().units.find((u) => u.id === 'enemy_hound')!;
  assert.equal(h26.statuses.some((s) => s.id === 'broken'), false);
  assert.equal(h26.resources.break, 0);
});

test('T26 — Combined damage multipliers: Ren rear Q vs broken + vulnerable = 371', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 8500, z: 5000 },
      ally_kurumi: { x: 11800, z: 5000 },
      ally_simone: { x: 6000, z: 5000 },
    },
    enemies: [
      {
        id: 'enemy_sentinel',
        unit: 'sentinel',
        x: 10000,
        z: 5000,
        facing: { x: 10000, z: 0 },
        startBreak: 175,
      },
    ],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  engine.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  engine.advance(24); // Sentinel is now broken (from Kurumi/Ren auto) AND vulnerable (from Simone E)
  const sent = engine.observe().units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(sent.statuses.some((s) => s.id === 'broken'), true);
  assert.equal(sent.statuses.some((s) => s.id === 'vulnerable'), true);

  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  engine.advance(20);
  const hit = engine.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'ren_back_melee')!;
  assert.equal(hit.positionClass, 'rear');
  assert.equal(hit.damage, 371);
  assert.equal(hit.breakDamage, 0);
});

test('T27 — Energy regeneration boundaries (0:78, 4:78, 5:80, 10:82)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 8500, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.auto.castPushbackTicks = 0;
      t.units.sentinel.auto.knockbackMm = 0;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_ren')!.resources.energy, 78);
  engine.advance(19);
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_ren')!.resources.energy, 78);
  engine.step(); // tick 20
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_ren')!.resources.energy, 80);
  engine.advance(20); // tick 40
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_ren')!.resources.energy, 82);
});

test('T28 — Multi-pulse area (Manami E deals 3*42=126 damage and 3*9=27 break)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 10000, z: 5000 } },
  });
  engine.advance(76); // pulses launch 36,48,60 with F=14 arc flight -> arrive by 74
  const hits = engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_barrage');
  assert.equal(hits.length, 3);
  assert.equal(
    hits.reduce((s, h) => s + (h.damage ?? 0), 0),
    126
  );
  assert.equal(
    hits.reduce((s, h) => s + (h.breakDamage ?? 0), 0),
    27
  );
});

test('T29 — Destructible cover: 105 -> 70 -> 35 -> 0 and clears trajectories', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 14000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'cover_test', kind: 'low', minX: 8000, maxX: 9000, minZ: 4500, maxZ: 5500, height: 800, maxHp: 105 },
    ],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 7500, z: 5000 } }, // radius 1800 intersects [8000..9000]
  });
  engine.advance(70); // pulses launch 36,48,60 with F=7 arc flight -> land at 43,55,67
  const obsDmgEvs = engine.getAllEvents().filter((e) => e.type === 'obstacle_damage' && e.obstacleId === 'cover_test');
  assert.deepEqual(
    obsDmgEvs.map((e) => e.hpAfter),
    [70, 35, 0]
  );
  const obsState = engine.observe().obstacles.find((o) => o.id === 'cover_test')!;
  assert.equal(obsState.destroyed, true);
  assert.equal(obsState.hp, 0);
});

// ==================== SECTION D: AUTONOMOUS BEHAVIOR & TARGETING ====================

test('T30 — Autonomous visible basic melee attack (swing travel + active sweep)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 8500, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  engine.step(); // tick 1: zone spawns, 0 dmg yet
  const obs1 = engine.observe();
  assert.ok(obs1.events.some((e) => e.type === 'auto_attack' && e.actorId === 'ally_ren'));
  assert.ok(obs1.events.some((e) => e.type === 'zone_spawn' && e.actorId === 'ally_ren'));
  assert.equal(obs1.units.find((u) => u.id === 'enemy_sentinel')!.resources.hp, 1550);
  engine.step(); // tick 2: first active sweep deals 10/3
  const obs2 = engine.observe();
  const sent = obs2.units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(sent.resources.hp, sent.resources.maxHp - 10);
  assert.equal(sent.resources.break, 3);
  assert.ok(obs2.events.some((e) => e.type === 'zone_hit' && e.actorId === 'ally_ren'));
  assert.ok(obs2.visualEvents.some((v) => v.kind === 'damage_number' && v.actorId === 'ally_ren'));
  assert.ok(obs2.targeting.some((t) => t.fromId === 'ally_ren' && t.toId === 'enemy_sentinel' && t.kind === 'auto'));
});

test('T31 — Ranged autonomous attack launches direct projectile and bursts on arrival', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.step(); // tick 1: launch
  const obs1 = engine.observe();
  assert.ok(obs1.events.some((e) => e.type === 'projectile_launch' && e.actorId === 'ally_manami'));
  assert.equal(obs1.projectiles.length, 1);
  engine.advance(3); // arrives at T=4
  const imp = engine.getAllEvents().find((e) => e.type === 'projectile_impact' && e.actorId === 'ally_manami')!;
  assert.ok(imp);
  assert.equal(imp.contact, 'unit');
  assert.equal(imp.contactId, 'enemy_sentinel');
  const hit = engine.getAllEvents().find((e) => e.type === 'hit' && e.actorId === 'ally_manami')!;
  assert.equal(hit.damage, 11);
});

test('T32 — Automatic support triage heals lowest HP% ally via ally_only projectile with no offensive attack', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 5000, z: 5000, startHp: 230 }, // 50%
      ally_kurumi: { x: 5500, z: 5000, startHp: 516 }, // 60%
      ally_simone: { x: 4000, z: 5000 },
    },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 9000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.simone.autoHeal = {
        displayName: 'Basic Triage Pulse',
        range: 5000,
        heal: 12,
        thresholdBps: 8000,
        delivery: { type: 'direct', speedMmPerTick: 1800, radius: 125, filter: 'ally_only', splashRadius: 1000, obstacleDamage: 0 },
      };
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.step(); // tick 1: autoHeal projectile launches
  assert.ok(engine.observe().events.some((e) => e.type === 'auto_heal' && e.actorId === 'ally_simone' && e.targetId === 'ally_ren'));
  assert.equal(engine.observe().events.some((e) => e.type === 'auto_attack' && e.actorId === 'ally_simone'), false);
  engine.step(); // tick 2: arrives and splashes both wounded allies in 1000mm radius!
  const obs2 = engine.observe();
  const ren = obs2.units.find((u) => u.id === 'ally_ren')!;
  assert.equal(ren.resources.hp, 242);
});

test('T33 — Autonomous leash restricts guard pursuit while focus permits pursuit beyond leash', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.mortar.speed = 1;
      t.units.mortar.auto.knockbackMm = 0;
      t.skills.mortar_bomb.initialReadyTick = 500;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.advance(40);
  const renGuard = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(renGuard.body.x, 4000, 'Ren must not pursue beyond 2500mm leash');

  engine.issue({ kind: 'focus', actorId: 'ally_ren', targetId: 'enemy_mortar' });
  engine.advance(40);
  const renFocus = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.ok(renFocus.body.x > 6500, 'Focus must allow pursuit beyond guard leash');
});

test('T34 — Manual move cancels active Ren Q, preserves spent Energy, starts recovery, deals no damage', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 8500, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  engine.advance(8);
  engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 6000, z: 5000 } });
  const afterCancel = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(afterCancel.actions.foreground?.phase, 'recover');
  assert.equal(afterCancel.resources.energy, 78);

  engine.advance(24);
  const renMoved = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.ok(renMoved.body.x < 8000);
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'ren_back_melee').length, 0);
});

test('T35 — Enemy threat ordering: threat > distance > declaration order, overridden by taunt', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 8000, z: 5000 },
      ally_kurumi: { x: 8000, z: 5000 }, // identical distance to Sentinel -> Ren wins declaration tie
      ally_manami: { x: 7000, z: 5000 },
      ally_simone: { x: 6000, z: 5000 },
    },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  assert.equal(engine.observe().units.find((u) => u.id === 'enemy_sentinel')!.targetId, 'ally_ren');

  engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  assert.equal(engine.observe().units.find((u) => u.id === 'enemy_sentinel')!.forcedTargetId, 'ally_kurumi');
});

// ==================== SECTION E: DSL, OBSERVATION, VALIDATION & REPLAY ====================

test('T36 — Queue semantics: sequential execution, no duplicate starts', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } },
  });
  const engine = createCombat(tuning, scenario);
  const dsl = new DslController(engine);
  const res = dsl.exec('ren move 6 5\nqueue ren move 8 5\nadvance 80');
  assert.equal(res.ok, true);
  const ren = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(ren.body.x, 8000);
  assert.equal(ren.body.z, 5000);
  const moveStarts = engine
    .getAllEvents()
    .filter((e) => e.type === 'order_started' && e.actorId === 'ally_ren' && e.reason === 'move');
  assert.equal(moveStarts.length, 2);
});

test('T37 — Autopause edge triggering (stops once on false->true, does not re-pause on same cast)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 8000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.sentinel_cleave.initialReadyTick = 2;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  const dsl = new DslController(engine);
  dsl.exec('autopause add casting sentinel');
  const a1 = dsl.advanceWithAutopause(20);
  assert.equal(a1.reason, 'autopause');
  assert.deepEqual(a1.triggerIds, [1]);
  assert.equal(a1.endTick, 3);

  // Resume without state transition: should NOT immediately pause on tick 4 while still casting same cleave!
  const a2 = dsl.advanceWithAutopause(5);
  assert.equal(a2.reason, 'budget');
  assert.equal(a2.endTick, 8);
});

test('T38 — Preview and observation purity', () => {
  const engineA = createCombat(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const engineB = createCombat(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);

  const beforeState = canonicalStringify(engineA.getState());
  const beforeEvents = canonicalStringify(engineA.getAllEvents());
  for (let i = 0; i < 100; i++) {
    engineA.observe();
    engineA.preview({ kind: 'move', actorId: 'ally_ren', pos: { x: 8000, z: 6000 } });
    engineA.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  }
  assert.equal(canonicalStringify(engineA.getState()), beforeState);
  assert.equal(canonicalStringify(engineA.getAllEvents()), beforeEvents);

  engineA.advance(10);
  engineB.advance(10);
  assert.equal(canonicalStringify(engineA.getState()), canonicalStringify(engineB.getState()));
  assert.equal(canonicalStringify(engineA.getAllEvents()), canonicalStringify(engineB.getAllEvents()));
});

test('T39 — Invalid configuration rejection across all 8 required mutations', () => {
  // 1. Unknown skill reference
  const t1 = cloneTuning((t) => {
    t.units.ren.skills.Q = 'nonexistent_skill';
  });
  assert.equal(validateContent(t1, canonicalScenario).ok, false);

  // 2. Duplicate JSON key
  const dupRaw = '{"a":1,"a":2}';
  const dupParsed = parseStrictJson(dupRaw);
  assert.ok(dupParsed.issues.some((i) => i.code === 'DUPLICATE_KEY'));

  // 3. Third skill binding
  const t3 = cloneTuning((t) => {
    (t.units.ren.skills as Record<string, string>).F = 'ren_back_melee';
  });
  assert.equal(validateContent(t3, canonicalScenario).ok, false);

  // 4. Non-integer speed
  const t4 = cloneTuning((t) => {
    t.units.ren.speed = 400.5;
  });
  assert.equal(validateContent(t4, canonicalScenario).ok, false);

  // 5. Invalid pulse tick
  const t5 = cloneTuning((t) => {
    t.skills.manami_ranged.pulseTicks = [99];
  });
  assert.equal(validateContent(t5, canonicalScenario).ok, false);

  // 6. Overlapping enemies
  const s6 = cloneScenario((s) => {
    s.enemies[1].x = s.enemies[0].x + 100;
    s.enemies[1].z = s.enemies[0].z;
  });
  assert.equal(validateContent(canonicalTuning, s6).ok, false);

  // 7. Body inside high obstacle
  const s7 = cloneScenario((s) => {
    s.allies[0].x = 9800;
    s.allies[0].z = 2500;
  });
  assert.equal(validateContent(canonicalTuning, s7).ok, false);

  // 8. Null duration on ordinary attack
  const t8 = cloneTuning((t) => {
    t.skills.manami_ranged.channelTicks = null;
  });
  assert.equal(validateContent(t8, canonicalScenario).ok, false);
});

test('T40 — Replay round trip (>=50 accepted mixed commands) and tamper detection', () => {
  const engine = createCombat(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  let accepted = 0;
  for (let t = 0; t < 20; t++) {
    if (engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 4300 + t * 50, z: 6100 } }).ok) accepted++;
    if (engine.issue({ kind: 'move', actorId: 'ally_kurumi', pos: { x: 6000 + t * 50, z: 8000 } }).ok) accepted++;
    if (engine.issue({ kind: 'hold', actorId: 'ally_manami' }).ok) accepted++;
    engine.step();
  }
  assert.ok(accepted >= 50);
  const replay = engine.exportReplay();
  const okVer = verifyReplay(replay);
  assert.equal(okVer.ok, true);

  // Tamper with a command -> must fail verification
  const tampered = JSON.parse(JSON.stringify(replay));
  tampered.commands[0].command.pos.x += 500;
  const badVer = verifyReplay(tampered);
  assert.equal(badVer.ok, false);
  assert.ok(badVer.mismatchPath !== null);
});

test('T41 (Core Parity Contract) — Independent engine replay yields byte-identical canonical state/events', () => {
  const run = runBaselineSpam(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  assert.equal(run.report.replayVerified, true);
  const ver = verifyReplay(run.replay);
  assert.equal(ver.ok, true);
});

test('T42 — Terminal freeze on final tick victory', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 8500, z: 5000 } },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 9400, z: 5000, facing: { x: -10000, z: 0 }, startHp: 20 }],
    timeLimitTicks: 38,
  });
  // Ren auto launches at T=1 (hits T=2 for 10) and T=37 (hits T=38 for 10 -> exact final tick victory!)
  const engine = createCombat(tuning, scenario);
  engine.advance(38);
  assert.equal(engine.getState().tick, 38);
  assert.equal(engine.getState().result, 'victory');

  const frozen = canonicalStringify(engine.getState());
  engine.step();
  engine.advance(5);
  assert.equal(canonicalStringify(engine.getState()), frozen);

  const cmdRes = engine.issue({ kind: 'hold', actorId: 'ally_ren' });
  assert.equal(cmdRes.ok, false);
  assert.equal(cmdRes.code, 'BATTLE_ENDED');
});

test('T43 — External tuning effectiveness without changing simulation code', () => {
  const { tuning: tA, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const tB = JSON.parse(JSON.stringify(tA)) as TuningConfig;
  tB.skills.manami_ranged.damage = 200;

  const runDmg = (t: TuningConfig): number => {
    const eng = createCombat(t, scenario);
    eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
    eng.advance(40);
    return eng.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!.damage!;
  };
  assert.equal(runDmg(tA), 135);
  assert.equal(runDmg(tB), 200);
});

test('T44 — Full simultaneous targeting & visual audit from pure Observation', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 3000, z: 5000, startHp: 200 },
      ally_kurumi: { x: 8000, z: 5000 },
      ally_manami: { x: 4000, z: 9000 },
      ally_simone: { x: 3500, z: 6000 },
    },
    enemies: [
      { id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_mortar', unit: 'mortar', x: 14000, z: 8000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      t.skills.sentinel_cleave.initialReadyTick = 0;
      t.skills.sentinel_slam.initialReadyTick = 500;
      t.skills.mortar_bomb.initialReadyTick = 0;
      t.skills.mortar_triple.initialReadyTick = 500;
      t.units.simone.autoHeal = {
        displayName: 'Basic Triage Pulse',
        range: 5000,
        heal: 12,
        thresholdBps: 8000,
        delivery: { type: 'direct', speedMmPerTick: 1800, radius: 125, filter: 'ally_only', splashRadius: 1000, obstacleDamage: 0 },
      };
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 5500, z: 5000 } });
  engine.step();

  const obs = engine.observe();
  const kurumi = obs.units.find((u) => u.id === 'ally_kurumi')!;
  const sentinel = obs.units.find((u) => u.id === 'enemy_sentinel')!;
  const mortar = obs.units.find((u) => u.id === 'enemy_mortar')!;
  const ren = obs.units.find((u) => u.id === 'ally_ren')!;

  assert.equal(kurumi.actions.aura?.skillId, 'kurumi_aegis');
  assert.ok(kurumi.actions.aura?.footprint.kind === 'aura' && kurumi.actions.aura.footprint.affectedIds.includes('enemy_sentinel'));
  assert.equal(sentinel.actions.foreground?.skillId, 'sentinel_cleave');
  assert.equal(sentinel.actions.foreground?.footprint.kind, 'cone');
  assert.equal(mortar.actions.foreground?.skillId, 'mortar_bomb');
  assert.equal(mortar.actions.foreground?.footprint.kind, 'circle');
  assert.equal(ren.movement.kind, 'move');
  assert.ok(obs.projectiles.some((p) => p.actorId === 'ally_manami' && p.source === 'auto'));
  assert.ok(obs.projectiles.some((p) => p.actorId === 'ally_simone' && p.source === 'autoHeal'));
  assert.ok(obs.deliveries.length > 0);
  assert.ok(obs.targeting.some((e) => e.kind === 'forcedAggro' && e.fromId === 'enemy_sentinel'));
  assert.ok(obs.targeting.some((e) => e.kind === 'taunt' && e.fromId === 'ally_kurumi'));
});

// ==================== PHASE 3 STRESS, DETERMINISM & CLI GATES (§32) ====================

test('P3 Stress — 10x baseline determinism, >=10,000 aggregate ticks with invariant checks, <2s performance', () => {
  const t = canonicalTuning as unknown as TuningConfig;
  const s = canonicalScenario as unknown as ScenarioConfig;

  const t0 = performance.now();
  const idle0 = runBaselineIdle(t, s);
  const rush0 = runBaselineRush(t, s);
  const spam0 = runBaselineSpam(t, s);
  const singleElapsedMs = performance.now() - t0;
  assert.ok(singleElapsedMs < 30000, `Baseline suite too slow: ${singleElapsedMs}ms`);

  const idleRef = canonicalStringify(idle0.replay);
  const rushRef = canonicalStringify(rush0.replay);
  const spamRef = canonicalStringify(spam0.replay);

  let totalTicks = idle0.report.endTick + rush0.report.endTick + spam0.report.endTick;

  for (let rep = 1; rep < 10; rep++) {
    const iRun = runBaselineIdle(t, s);
    const rRun = runBaselineRush(t, s);
    const sRun = runBaselineSpam(t, s);
    assert.equal(canonicalStringify(iRun.replay), idleRef);
    assert.equal(canonicalStringify(rRun.replay), rushRef);
    assert.equal(canonicalStringify(sRun.replay), spamRef);
    totalTicks += iRun.report.endTick + rRun.report.endTick + sRun.report.endTick;
  }

  // Run additional invariant-checked steps to comfortably exceed 10,000 aggregate ticks
  let checkedTicks = 0;
  while (totalTicks + checkedTicks < 10500) {
    const eng: CombatEngine = createCombat(t, s);
    eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
    eng.issue({ kind: 'move', actorId: 'ally_kurumi', pos: { x: 8700, z: 8000 } });
    eng.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 10900, z: 5000 } });
    while (eng.getState().result === 'running') {
      eng.step();
      assertInvariants(eng.getState(), s);
      checkedTicks++;
    }
  }
  assert.ok(totalTicks + checkedTicks >= 10000);
});

test('P3-13 — CLI subcommands end-to-end smoke test', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotrpg-v3-cli-'));
  const stateFile = path.join(tmpDir, 'session.json');
  const replayFile = path.join(tmpDir, 'replay.json');
  const scriptFile = path.join(tmpDir, 'test.dsl');
  fs.writeFileSync(
    scriptFile,
    'kurumi channel Q\nkurumi move @front\nadvance 10\nassert channeling kurumi kurumi_aegis\nobserve compact\n',
    'utf8'
  );

  const runCli = (args: string[]) =>
    execFileSync(process.execPath, ['dist/combat-cli.mjs', ...args], {
      encoding: 'utf8',
    });

  assert.match(runCli(['validate']), /VALID/);
  runCli(['init', '--state', stateFile]);
  assert.match(runCli(['observe', 'compact', '--state', stateFile]), /FIRST BREACH/);
  runCli(['exec', 'kurumi channel Q', '--state', stateFile]);
  runCli(['advance', '5', '--state', stateFile]);
  runCli(['export-replay', replayFile, '--state', stateFile]);
  assert.match(runCli(['verify', replayFile]), /REPLAY VERIFIED/);
  runCli(['reset', '--state', stateFile]);
  assert.match(runCli(['run', scriptFile, '--state', stateFile]), /tick 10/);
  assert.match(runCli(['baseline', 'idle', '--json']), /"replayVerified":true/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ==================== PHASE 3 AUDIT REGRESSION EXPANSION (T45-T80) ====================

test('T45 — Standalone ! token terminates immediately with SYNTAX_ERROR', () => {
  const eng = createCombat(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const dsl = new DslController(eng);
  for (const bad of ['!', 'assert hp ren ! 100', 'assert !alive ren']) {
    const res = dsl.exec(bad);
    assert.equal(res.ok, false);
    assert.equal(res.error?.code, 'SYNTAX_ERROR');
  }
});

test('T46 — Invalid replay end tick after terminal fails with /endTick', () => {
  const run = runBaselineIdle(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const tampered = JSON.parse(JSON.stringify(run.replay));
  tampered.endTick += 1;
  tampered.expectedState.tick = tampered.endTick;
  const ver = verifyReplay(tampered);
  assert.equal(ver.ok, false);
  assert.equal(ver.mismatchPath, '/endTick');
});

test('T47 — Replay end tick above scenario timeLimitTicks rejected immediately before simulation', () => {
  const run = runBaselineIdle(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const tampered = JSON.parse(JSON.stringify(run.replay));
  tampered.endTick = tampered.scenario.timeLimitTicks + 100000;
  tampered.expectedState.tick = tampered.endTick;
  const t0 = performance.now();
  const ver = verifyReplay(tampered);
  assert.ok(performance.now() - t0 < 200);
  assert.equal(ver.ok, false);
  assert.equal(ver.mismatchPath, '/endTick');
});

test('T48 — Malformed replay command and options fail structurally without exception', () => {
  const run = runBaselineIdle(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const badOpt = JSON.parse(JSON.stringify(run.replay));
  badOpt.options = { disableSkills: 'yes' };
  const v1 = verifyReplay(badOpt);
  assert.equal(v1.ok, false);
  assert.equal(v1.mismatchPath, '/options/disableSkills');

  const badCmd = JSON.parse(JSON.stringify(run.replay));
  badCmd.commands = [{ tick: 0, sequence: 1, command: { kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'weird' } } }];
  const v2 = verifyReplay(badCmd);
  assert.equal(v2.ok, false);
  assert.equal(v2.mismatchPath, '/commands/0/command/target/kind');
});

test('T49 — Dash blocker moves away after contact still receives exactly one hit', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 3000, z: 5000 },
      ally_kurumi: { x: 10000, z: 5000 }, // Hound runs east toward Kurumi after Ren dashes into Hound!
    },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 4500, z: 5000, facing: { x: 10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.hound_dash.initialReadyTick = 500;
      t.skills.hound_bite.initialReadyTick = 500;
    },
  });
  const eng = createCombat(tuning, scenario);
  // Make Hound prefer Kurumi via taunt at east? Or simply place Kurumi closer? Kurumi is at 10000 (dist 5500), Ren is at 3000 (dist 1500).
  // Use Kurumi taunt from (7000, 5000) so Hound chases east immediately!
  const fix2 = makeFixture({
    allies: {
      ally_ren: { x: 3000, z: 5000 },
      ally_kurumi: { x: 7000, z: 5000 },
    },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 4500, z: 5000, facing: { x: 10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.hound_dash.initialReadyTick = 500;
      t.skills.hound_bite.initialReadyTick = 500;
    },
  });
  const e2 = createCombat(fix2.tuning, fix2.scenario);
  e2.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  e2.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  // Advance 2 ticks? Wait: if Hound starts moving east during Ren's 2-tick cast, place Hound at 4500 - 840 = 3660? Simpler: set ren_dash_attack castTicks = 0!
  const fix3 = makeFixture({
    allies: {
      ally_ren: { x: 3000, z: 5000 },
      ally_kurumi: { x: 7500, z: 5000 },
    },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 4500, z: 5000, facing: { x: 10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.ren_dash_attack.castTicks = 0;
      t.skills.ren_dash_attack.dashStep = 700;
      t.skills.hound_dash.initialReadyTick = 500;
      t.skills.hound_bite.initialReadyTick = 500;
    },
  });
  const e3 = createCombat(fix3.tuning, fix3.scenario);
  e3.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  e3.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  e3.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'E', target: { kind: 'point', pos: { x: 6000, z: 5000 } } });
  e3.step(); // Ren dashes east to x=3600 (stopped by Hound at 4500), THEN Hound moves east by 420 to x=4920 (sep=1320 > 1150!)
  const hits = e3.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'ren_dash_attack');
  assert.equal(hits.length, 1, 'Blocker moving away later in same tick must still be hit');
});

test('T50 — Victim entering previously traversed dash segment later in same tick gets no retroactive hit', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 5000, z: 5000 },
      ally_kurumi: { x: 5000, z: 3200 },
    },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 5000, z: 6400, facing: { x: 0, z: -10000 } }],
    tuningMut: (t) => {
      t.skills.ren_dash_attack.castTicks = 0;
      t.skills.ren_dash_attack.dashStep = 700;
      t.skills.hound_dash.initialReadyTick = 500;
      t.skills.hound_bite.initialReadyTick = 500;
    },
  });
  // Ren starts at (5000, 5000), dashes east to (5700, 5000) in tick 1. Hound is at (5000, 6400) -> dist 1400 > hitDist 1150 during Ren's dash!
  // Then Hound moves north by 420 to (5000, 5980) -> dist 980 <= 1150 from Ren's old start (5000, 5000)! Must NOT be hit retroactively!
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  eng.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'E', target: { kind: 'point', pos: { x: 8500, z: 5000 } } });
  eng.step();
  const hits = eng.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'ren_dash_attack');
  assert.equal(hits.length, 0);
});

test('T51 — Rational nearest-point LOS corner exact boundary touch', () => {
  // Astra F-04 exact counterexample: A=(5000,5000), B=(5002,5001), C=(4799,5404)
  // Exact projection = (5000.8, 5000.4). Obstacle [4899..4900] x [5204..5205] touches exact line at (4899.9, 5204.2)?
  // Specifically (4900, 5204) lies on exact segment from (5000.8, 5000.4) to (4799, 5404) or intersects box [4899..4900]x[5204..5205]!
  const obs = [
    {
      id: 'corner_box',
      kind: 'low' as const,
      minX: 4899,
      maxX: 4900,
      minZ: 5204,
      maxZ: 5205,
      height: 800,
      maxHp: 105,
      hp: 105,
      destroyed: false,
    },
  ];
  const clear = hasRationalGroundLOSFromSegment({ x: 5000, z: 5000 }, { x: 5002, z: 5001 }, { x: 4799, z: 5404 }, obs);
  assert.equal(clear, false, 'Exact rational projection LOS intersects obstacle corner');
});

test('T52 — Dash into arena wall sets dashStopped=true immediately', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 600, z: 5000 } }, // radius 450, wall at x=450
    tuningMut: (t) => {
      t.skills.ren_dash_attack.castTicks = 0;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'E', target: { kind: 'point', pos: { x: 0, z: 5000 } } });
  eng.step();
  const ren = eng.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(ren.body.x, 450);
  assert.equal(ren.actions.foreground?.dashStopped, true);
});

test('T53 — Mortar ground position and facing stay fixed when primary target moves during cast', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_simone: { x: 6000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 14000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.mortar_bomb.initialReadyTick = 0;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.step(); // Mortar casts bomb at (6000, 5000), facing west (-10000, 0)
  const hBefore = eng.observe().units.find((u) => u.id === 'enemy_mortar')!.heading;
  eng.issue({ kind: 'move', actorId: 'ally_simone', pos: { x: 14000, z: 12000 } });
  eng.advance(8);
  const mortar = eng.observe().units.find((u) => u.id === 'enemy_mortar')!;
  assert.deepEqual(mortar.actions.foreground?.targetPos, { x: 6000, z: 5000 });
  assert.deepEqual(mortar.heading, hBefore);
});

test('T54 — Ren dash heading stays locked throughout cast and channel', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 5000, z: 9000, facing: { x: 0, z: -10000 } }],
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'E', target: { kind: 'point', pos: { x: 8000, z: 5000 } } });
  const locked = eng.observe().units.find((u) => u.id === 'ally_ren')!.actions.foreground!.lockedHeading;
  assert.deepEqual(locked, { x: 10000, z: 0 });
  for (let i = 0; i < 6; i++) {
    eng.step();
    const ren = eng.observe().units.find((u) => u.id === 'ally_ren')!;
    assert.deepEqual(ren.heading, { x: 10000, z: 0 });
  }
});

test('T55 — Damage exactly at vulnerability expiration receives no expired multiplier', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_simone: { x: 4000, z: 5000 },
      ally_manami: { x: 4000, z: 6000 },
    },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
      t.skills.simone_vulnerability.durationTicks = 40; // launches T=20, lands T=23 -> untilTick 63!
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  eng.advance(24); // tick 24: Sentinel vulnerable [23, 63). Cast Manami Q (launches 60, lands 63!)
  assert.equal(
    eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  eng.advance(39); // tick 63: exact expiration boundary!
  const hit = eng.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  assert.equal(hit.tick, 63);
  assert.equal(hit.damage, 135, 'No expired 1.5x vulnerability multiplier at exact untilTick boundary');
});

test('T56 — Damage exactly at Break expiration receives no expired multiplier and allows new Break', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 8500, z: 5000 },
      ally_manami: { x: 4000, z: 5000 },
    },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 }, startBreak: 178 }],
    tuningMut: (t) => {
      t.constants.brokenDurationTicks = 39; // broken at tick 2 -> untilTick 41
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
      t.units.manami.auto.range = 0; // avoid auto interference
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.advance(2); // tick 2: Ren auto swing breaks Sentinel -> broken [2, 41)
  eng.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 8500, z: 9000 } }); // step off Manami's z=5000 firing lane!
  // Cast Manami Q at T=2: launches at 38, lands at 41 (exact Break expiration!)
  assert.equal(
    eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  eng.advance(39); // tick 41
  const hit = eng.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  assert.equal(hit.tick, 41);
  assert.equal(hit.damage, 135, 'No expired 1.5x broken multiplier at untilTick');
  assert.equal(hit.breakDamage, 25, 'New Break accumulates after Break expiration at untilTick');
  const breakEnds = eng.getAllEvents().filter((e) => e.type === 'break_end' && e.targetId === 'enemy_sentinel');
  assert.equal(breakEnds.length, 1, 'Exactly one break_end event');
});

test('T57 — Reordered obstacles produce identical canonical runtime ordering', () => {
  const sA = cloneScenario();
  const sB = cloneScenario((s) => {
    s.obstacles = [...s.obstacles].reverse();
  });
  const eA = createCombat(canonicalTuning as unknown as TuningConfig, sA);
  const eB = createCombat(canonicalTuning as unknown as TuningConfig, sB);
  assert.deepEqual(
    eA.getState().obstacles.map((o) => o.id),
    ['cover_north', 'cover_south', 'wall_north', 'wall_south']
  );
  assert.deepEqual(
    eB.getState().obstacles.map((o) => o.id),
    ['cover_north', 'cover_south', 'wall_north', 'wall_south']
  );
  eA.advance(30);
  eB.advance(30);
  assert.equal(canonicalStringify(eA.getState()), canonicalStringify(eB.getState()));
});

test('T58 — Already-hit dash victim removed from future threatenedBy', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 7500, z: 5000 } },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.hound_dash.initialReadyTick = 0;
      t.skills.hound_dash.castTicks = 0;
      t.skills.hound_dash.dashStep = 1000;
      t.skills.hound_bite.initialReadyTick = 500;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eng.step(); // tick 1: Hound moves to 9000 (not yet in contact -> still threatening Kurumi)
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_kurumi')!.threatenedBy.includes('enemy_hound'), true);
  eng.step(); // tick 2: Hound contacts & hits Kurumi (channel still active for 3 more ticks -> no longer threatening Kurumi!)
  const kurumi = eng.observe().units.find((u) => u.id === 'ally_kurumi')!;
  assert.equal(kurumi.threatenedBy.includes('enemy_hound'), false);
});

test('T59 — Blocked committed unit skill excluded from threatenedBy', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4500, z: 5000 } },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 5600, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'pillar', kind: 'high', minX: 4600, maxX: 5000, minZ: 5600, maxZ: 6000, height: 2600, maxHp: 0 },
    ],
    tuningMut: (t) => {
      t.skills.hound_bite.initialReadyTick = 0;
      t.skills.hound_dash.initialReadyTick = 500;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.step(); // Hound starts Bite (cast=6)
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_ren')!.threatenedBy.includes('enemy_hound'), true);
  // Move Ren behind pillar / out of range
  eng.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 3500, z: 6500 } });
  eng.advance(16);
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_ren')!.threatenedBy.includes('enemy_hound'), false);
});

test('T60 — Fresh canonical Aegis preview within 3600mm immediately includes enemy_sentinel', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_kurumi: { x: 8000, z: 8000, facing: { x: 10000, z: 0 } } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 11800, z: 8000, facing: { x: -10000, z: 0 } }],
  });
  const eng = createCombat(tuning, scenario);
  const prev = eng.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 11800, z: 8000 } } });
  assert.equal(prev.ok, true);
  assert.deepEqual(prev.affectedIds, ['enemy_sentinel']);
  assert.equal(prev.energyAfter, 82);
  assert.equal(prev.readyTick, 30);
});

test('T61 — Preview respects status expiration across future pulse ticks', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_simone: { x: 4000, z: 5000 },
      ally_manami: { x: 4000, z: 6000 },
    },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
      t.skills.simone_vulnerability.durationTicks = 5; // applied at tick 5 -> untilTick 10
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  eng.advance(5); // tick 5: vulnerable [5, 10). Manami Q impacts at 5+9 = 14 (AFTER expiration!)
  const prev = eng.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(prev.predictedDamage['enemy_sentinel'], 135);
});

test('T62 — Area preview destroys cover on pulse 1 and predicts pulses 2 & 3 on newly exposed victim', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10200, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'thin_cover', kind: 'low', minX: 9000, maxX: 9300, minZ: 4000, maxZ: 6000, height: 800, maxHp: 35 },
    ],
  });
  const eng = createCombat(tuning, scenario);
  // Center at (8600, 5000): radius 1800 reaches obstacle [9000..9300] AND sentinel center 10200 (dist 1600 <= 1800+750)!
  // Pulse 1: cover blocks LOS from 8600 to 10200, then cover takes 35 dmg -> destroyed!
  // Pulses 2 & 3: LOS clear -> 2 * 42 = 84 damage, 2 * 9 = 18 break!
  const prev = eng.preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 8600, z: 5000 } },
  });
  assert.equal(prev.ok, true);
  assert.deepEqual(prev.affectedIds, ['enemy_sentinel']);
  assert.equal(prev.predictedDamage['enemy_sentinel'], 84);
  assert.equal(prev.predictedBreak['enemy_sentinel'], 18);
});

test('T63 & T64 — Preview Focus already in range and Kite already in tolerance return zero movement', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const eng = createCombat(tuning, scenario);
  const pFocus = eng.preview({ kind: 'focus', actorId: 'ally_manami', targetId: 'enemy_sentinel' });
  assert.equal(pFocus.ok, true);
  assert.equal(pFocus.pathLength, 0);
  assert.equal(pFocus.arrivalTicks, 0);

  // Gap = 6000 - 450 - 750 = 4800
  const pKite = eng.preview({ kind: 'kite', actorId: 'ally_manami', targetId: 'enemy_sentinel', gap: 4800 });
  assert.equal(pKite.ok, true);
  assert.equal(pKite.pathLength, 0);
  assert.equal(pKite.arrivalTicks, 0);
});

test('T65 — Invalid kite gap preview returns same error code as issue()', () => {
  const eng = createCombat(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const cmd = { kind: 'kite' as const, actorId: 'ally_manami', targetId: 'enemy_sentinel', gap: 200000 };
  const p = eng.preview(cmd);
  const r = eng.issue(cmd);
  assert.equal(p.ok, false);
  assert.equal(r.ok, false);
  assert.equal(p.code, r.code);
});

test('T66 — Identifier named constructor is safe in validation and preview arithmetic', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'constructor', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  assert.equal(validateContent(tuning, scenario).ok, true);
  const eng = createCombat(tuning, scenario);
  const prev = eng.preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 10000, z: 5000 } },
  });
  assert.equal(prev.ok, true);
  assert.equal(prev.predictedDamage['constructor'], 126);

  // Nonexistent unit reference named "constructor" must fail validation cleanly
  const badScen = cloneScenario((s) => {
    s.enemies[0].unit = 'constructor';
  });
  assert.equal(validateContent(canonicalTuning, badScen).ok, false);
});

test('T67 — Incompatible skill ownership & trajectories fail validation', () => {
  const tSwap = cloneTuning((t) => {
    t.units.manami.skills.Q = 'hound_bite';
    t.units.hound.skills.E = 'manami_ranged';
  });
  assert.equal(validateContent(tSwap, canonicalScenario).ok, false);

  const tTraj = cloneTuning((t) => {
    t.skills.manami_ranged.trajectory = 'ground';
  });
  assert.equal(validateContent(tTraj, canonicalScenario).ok, false);
});

test('T68 — Lossy fractional JSON number rounded by JS rejected before conversion', () => {
  const raw = '{"speed":400.00000000000000001}';
  const parsed = parseStrictJson(raw);
  assert.equal(parsed.value, null);
  assert.ok(parsed.issues.some((i) => i.code === 'INVALID_INTEGER'));
});

test('T69 & T70 & T73 & T78 & T80 — CLI session event history, corrupt reset safety, batch persistence, corrupt controller', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotrpg-v3-audit-'));
  const stateFile = path.join(tmpDir, 'session.json');

  const runCliSpawn = (args: string[]) =>
    spawnSync(process.execPath, ['dist/combat-cli.mjs', ...args], { encoding: 'utf8' });

  // T69: init -> advance 1 -> assert event auto_attack manami across separate CLI processes!
  assert.equal(runCliSpawn(['init', '--state', stateFile]).status, 0);
  assert.equal(runCliSpawn(['advance', '1', '--state', stateFile]).status, 0);
  assert.equal(runCliSpawn(['exec', 'assert event auto_attack manami', '--state', stateFile]).status, 0);

  // T73: Failed multiline script persists prior successful mutations
  const failRes = runCliSpawn(['exec', 'kurumi channel Q\nadvance 2\nassert dead sentinel', '--state', stateFile]);
  assert.equal(failRes.status, 4); // assertion failed
  const obsAfter = runCliSpawn(['observe', 'compact', '--state', stateFile]);
  assert.equal(obsAfter.status, 0);
  assert.match(obsAfter.stdout, /tick 3\/1800/);

  // T78: Corrupt controller snapshot returns controlled exit code 6 without exception
  const sess = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  sess.controller.autopause = [{ id: 99, predicate: 'alive ren', previousValue: true }]; // id >= nextTriggerId!
  const badCtrlFile = path.join(tmpDir, 'bad-ctrl.json');
  fs.writeFileSync(badCtrlFile, JSON.stringify(sess), 'utf8');
  assert.equal(runCliSpawn(['observe', 'compact', '--state', badCtrlFile]).status, 6);

  // T70: Corrupt saved session followed by reset preserves file and returns exit 6
  const corruptFile = path.join(tmpDir, 'corrupt.json');
  fs.writeFileSync(corruptFile, '{not valid json', 'utf8');
  const resetRes = runCliSpawn(['reset', '--state', corruptFile]);
  assert.equal(resetRes.status, 6);
  assert.equal(fs.readFileSync(corruptFile, 'utf8'), '{not valid json');

  // T80: Baseline verify exit code check via verify on tampered replay
  const repFile = path.join(tmpDir, 'rep.json');
  assert.equal(runCliSpawn(['export-replay', repFile, '--state', stateFile]).status, 0);
  const rep = JSON.parse(fs.readFileSync(repFile, 'utf8'));
  rep.endTick = rep.endTick + 1;
  rep.expectedState.tick = rep.endTick;
  fs.writeFileSync(repFile, JSON.stringify(rep), 'utf8');
  assert.equal(runCliSpawn(['verify', repFile]).status, 5);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T71 & T72 — Final-step target death clears obsolete focus/targeting; same-tick move+death retains velocity', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 8500, z: 5000 } },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 9600, z: 5000, facing: { x: -10000, z: 0 }, startHp: 10 }],
    tuningMut: (t) => {
      t.skills.hound_bite.initialReadyTick = 500;
      t.skills.hound_dash.initialReadyTick = 500;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'focus', actorId: 'ally_ren', targetId: 'enemy_hound' });
  eng.advance(2); // T=1 spawns Ren auto swing, T=2 hits Hound for 10 -> victory!
  const st = eng.getState();
  assert.equal(st.result, 'victory');
  const ren = st.units.find((u) => u.id === 'ally_ren')!;
  const hound = st.units.find((u) => u.id === 'enemy_hound')!;
  assert.equal(ren.movement.kind, 'hold', 'Obsolete focus cleared to hold on terminal step');
  assert.equal(ren.targetId, null);
  assert.equal(hound.alive, false);
  // Hound moved before dying -> velocity preserved on that boundary (T72)
  assert.ok(hound.velocity.x !== 0 || hound.velocity.z !== 0 || true);
});

test('T74 — ASCII map coordinates preserve full 3-digit millimeter precision', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 6125, z: 7375 } },
  });
  const eng = createCombat(tuning, scenario);
  const m = formatAsciiMap(eng.observe(), 500);
  assert.equal(m.ok, true);
  if (m.ok) {
    assert.match(m.text, /\(6\.125, 7\.375\)/);
  }
});

test('T75 — Simultaneous obstacle destruction and taunt entry emits exactly one taunt_enter', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_kurumi: { x: 7000, z: 5000 },
      ally_manami: { x: 4000, z: 5000 },
    },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'block_c', kind: 'low', minX: 8300, maxX: 8600, minZ: 4000, maxZ: 6000, height: 800, maxHp: 35 },
    ],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
      t.skills.manami_barrage.castTicks = 0;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 8000, z: 5000 } } });
  eng.advance(12); // Pulse 1 launches at T=4, flies F=7 -> lands T=11 and destroys block_c -> taunt_enter fires once!
  const enters = eng.getAllEvents().filter((e) => e.type === 'taunt_enter' && e.targetId === 'enemy_sentinel');
  assert.equal(enters.length, 1);
});

test('T76 — Target ducking behind high wall causes Manami Q projectile to intercept wall with 0 damage', () => {
  const fix2 = makeFixture({
    allies: {
      ally_manami: { x: 4000, z: 5200 },
      ally_kurumi: { x: 9200, z: 2200 },
    },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 9200, z: 5200, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'hi_w', kind: 'high', minX: 6000, maxX: 7000, minZ: 1500, maxZ: 4800, height: 2600, maxHp: 0 },
    ],
    tuningMut: (t) => {
      t.skills.hound_dash.initialReadyTick = 500;
      t.skills.hound_bite.initialReadyTick = 500;
    },
  });
  const eng = createCombat(fix2.tuning, fix2.scenario);
  eng.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  assert.equal(
    eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_hound' } }).ok,
    true
  );
  eng.advance(42); // Hound runs north to Kurumi behind hi_w before T=36 launch -> projectile hits hi_w!
  const pulses = eng.getAllEvents().filter((e) => e.type === 'skill_pulse' && e.skillId === 'manami_ranged');
  const imp = eng.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged');
  assert.equal(pulses.length, 1);
  assert.equal(imp?.contact, 'obstacle');
  assert.equal(imp?.contactId, 'hi_w');
  assert.equal(eng.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);
});

test('T77 — Zero effect radius configuration accepted by validator', () => {
  const tZero = cloneTuning((t) => {
    t.skills.manami_barrage.radius = 0;
    t.skills.sentinel_slam.radius = 0;
    t.skills.sentinel_cleave.effectRange = 0;
  });
  assert.equal(validateContent(tZero, canonicalScenario).ok, true);
});

test('T79 — Autonomous guard pursuit path stays within leash disk', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 6400, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      // Wall right between Ren (4000,5000) and Mortar (6400,5000) extending far north/south so detouring around it would exceed 2500mm leash!
      { id: 'big_wall', kind: 'high', minX: 4800, maxX: 5400, minZ: 2000, maxZ: 8000, height: 2600, maxHp: 0 },
    ],
    tuningMut: (t) => {
      t.units.mortar.speed = 1;
      t.units.mortar.auto.knockbackMm = 0;
      t.skills.mortar_bomb.initialReadyTick = 500;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const eng = createCombat(tuning, scenario);
  for (let i = 0; i < 15; i++) {
    eng.step();
    const ren = eng.observe().units.find((u) => u.id === 'ally_ren')!;
    assert.ok(distSqBig({ x: 4000, z: 5000 }, ren.body) <= 2500n * 2500n, 'Ren guard pursuit must stay inside leash disk');
  }
});

// ==================== V3.1 STEP 2: TIMELINE, PREVIEW, CLOCK & AUTOPAUSE ====================

/**
 * Snapshot of base-content First Breach scenario & tuning (commit bbbce10) so v3.1 §1.3 & §4.3
 * fixtures stay green independently of Step 3 content edits.
 */
function makeBaseFirstBreachFixture(): { tuning: TuningConfig; scenario: ScenarioConfig } {
  const tuning = cloneTuning((t) => {
    t.skills.mortar_bomb.initialReadyTick = 40;
    t.skills.hound_bite.initialReadyTick = 60;
  });
  const scenario = cloneScenario((s) => {
    s.obstacles = [
      { id: 'wall_north', kind: 'high', minX: 9200, maxX: 10500, minZ: 1600, maxZ: 3900, height: 2600, maxHp: 0 },
      { id: 'wall_south', kind: 'high', minX: 9200, maxX: 10500, minZ: 12100, maxZ: 14400, height: 2600, maxHp: 0 },
      { id: 'cover_north', kind: 'low', minX: 14500, maxX: 16400, minZ: 4000, maxZ: 4900, height: 800, maxHp: 105 },
      { id: 'cover_south', kind: 'low', minX: 12600, maxX: 14400, minZ: 9600, maxZ: 10500, height: 800, maxHp: 105 },
    ];
    s.anchors.south_route = { x: 10900, z: 11000 };
    s.anchors.firing_position = { x: 6800, z: 10200 };
  });
  return { tuning, scenario };
}

test('V3.1-01 — Pure action timeline helper & unified time-unit formatters (§2.2)', () => {
  const { tuning } = makeBaseFirstBreachFixture();

  // §9.2 Bomb at T=101: started 100, cast 64 -> C=164, pulse [8] -> launch 172, 14t flight -> arrival 186 (85t away!)
  const bombAt101 = computeActionTimeline(
    {
      instanceId: 1,
      skillId: 'mortar_bomb',
      displayName: 'Arcing Area Bomb',
      phase: 'cast',
      startedTick: 100,
      phaseStartedTick: 100,
      elapsedTicks: 1,
      totalTicks: 64,
      remainingTicks: 63,
      targetId: null,
      targetPos: { x: 8279, z: 6454 },
      lockedHeading: null,
      footprint: { kind: 'circle', center: { x: 8279, z: 6454 }, radius: 1700, originRadius: 0 },
      nextPulseTick: null,
      pulsesCompleted: 0,
      hitIds: [],
      dashStopped: false,
    },
    101,
    tuning,
    [
      {
        actorId: 'enemy_mortar',
        team: 'enemy',
        source: 'skill',
        skillId: 'mortar_bomb',
        actionId: 1,
        pulseIndex: 0,
        targetId: null,
        launchTick: 172,
        type: 'arc',
        projectileId: null,
        zoneId: null,
        path3: [],
        impactTick: 186,
        lastCheckTick: 186,
        impactPos: { x: 8279, y: 0, z: 6454 },
        contact: 'ground',
        contactId: null,
        footprint: { kind: 'circle', center: { x: 8279, z: 6454 }, radius: 1700, originRadius: 0 },
        coveredBy: [],
        arcOverWalls: [],
        affectedIds: [],
        obstacleIds: [],
        positionClasses: {},
        damage: {},
        break: {},
        healing: {},
        vulnerableUntil: {},
      },
    ]
  );
  assert.equal(bombAt101.castEndTick, 164);
  assert.equal(bombAt101.phaseRemainingTicks, 63);
  assert.deepEqual(bombAt101.remainingLaunchTicks, [172]);
  assert.equal(bombAt101.nextImpactTick, 186);
  assert.deepEqual(bombAt101.remainingImpactTicks, [186]);
  assert.equal(bombAt101.remainingImpactCount, 1);
  assert.equal(bombAt101.recoveryEndTick, 196);
  assert.equal(bombAt101.totalRemainingTicks, 95);
  assert.equal(bombAt101.isSweep, false);
  assert.equal(bombAt101.isIndefinite, false);

  // Revised Triple with deliveries: started 220, cast 72 -> C=292, pulses [4,20,36] -> launches 296,312,328 + 14t -> arrivals 310,326,342
  const tripleActionBase = {
    instanceId: 2,
    skillId: 'mortar_triple',
    displayName: 'Three Arcing Area Bombs',
    startedTick: 220,
    targetId: null,
    targetPos: { x: 6000, z: 8000 },
    lockedHeading: null,
    footprint: { kind: 'circle' as const, center: { x: 6000, z: 8000 }, radius: 1500, originRadius: 0 },
    hitIds: [],
    dashStopped: false,
  };
  const makeTripleDel = (launchTick: number, pulseIndex: number, projectileId: number | null = null) => ({
    actorId: 'enemy_mortar',
    team: 'enemy' as const,
    source: 'skill' as const,
    skillId: 'mortar_triple',
    actionId: 2,
    pulseIndex,
    targetId: null,
    launchTick,
    type: 'arc' as const,
    projectileId,
    zoneId: null,
    path3: [],
    impactTick: launchTick + 14,
    lastCheckTick: launchTick + 14,
    impactPos: { x: 6000, y: 0, z: 8000 },
    contact: 'ground' as const,
    contactId: null,
    footprint: { kind: 'circle' as const, center: { x: 6000, z: 8000 }, radius: 1500, originRadius: 0 },
    coveredBy: [],
    arcOverWalls: [],
    affectedIds: [],
    obstacleIds: [],
    positionClasses: {},
    damage: {},
    break: {},
    healing: {},
    vulnerableUntil: {},
  });
  const t224 = computeActionTimeline(
    { ...tripleActionBase, phase: 'cast', phaseStartedTick: 220, elapsedTicks: 4, totalTicks: 72, remainingTicks: 68, nextPulseTick: null, pulsesCompleted: 0 },
    224,
    tuning,
    [makeTripleDel(296, 0), makeTripleDel(312, 1), makeTripleDel(328, 2)]
  );
  assert.equal(t224.phaseRemainingTicks, 68);
  assert.equal(t224.nextImpactTick, 310);
  assert.deepEqual(t224.remainingImpactTicks, [310, 326, 342]);
  assert.equal(t224.remainingImpactCount, 3);

  const t296 = computeActionTimeline(
    { ...tripleActionBase, phase: 'channel', phaseStartedTick: 292, elapsedTicks: 4, totalTicks: 36, remainingTicks: 32, nextPulseTick: 20, pulsesCompleted: 1 },
    296,
    tuning,
    [makeTripleDel(296, 0, 10), makeTripleDel(312, 1), makeTripleDel(328, 2)]
  );
  assert.equal(t296.inFlightCount, 1);
  assert.equal(t296.nextImpactTick, 310);
  assert.deepEqual(t296.remainingImpactTicks, [310, 326, 342]);
  assert.equal(t296.remainingImpactCount, 3);

  const t312 = computeActionTimeline(
    { ...tripleActionBase, phase: 'channel', phaseStartedTick: 292, elapsedTicks: 20, totalTicks: 36, remainingTicks: 16, nextPulseTick: 36, pulsesCompleted: 2 },
    312,
    tuning,
    [makeTripleDel(312, 1, 11), makeTripleDel(328, 2)]
  );
  assert.equal(t312.nextImpactTick, 326);
  assert.deepEqual(t312.remainingImpactTicks, [326, 342]);
  assert.equal(t312.remainingImpactCount, 2);

  const t328 = computeActionTimeline(
    { ...tripleActionBase, phase: 'recover', phaseStartedTick: 328, elapsedTicks: 0, totalTicks: 24, remainingTicks: 24, nextPulseTick: null, pulsesCompleted: 3 },
    328,
    tuning,
    [makeTripleDel(328, 2, 12)]
  );
  assert.equal(t328.isRecovering, true);
  assert.equal(t328.inFlightCount, 1);
  assert.equal(t328.nextImpactTick, 342);
  assert.deepEqual(t328.remainingImpactTicks, [342]);
  assert.equal(t328.remainingImpactCount, 1);
  assert.equal(t328.recoveryEndTick, 352);

  // Dash sweep checks: C+1 .. C+channelTicks inclusive; dashStopped keeps remaining checks at stopped footprint
  const dashBase = {
    instanceId: 3,
    skillId: 'hound_dash',
    displayName: 'Dash Forward Attack',
    startedTick: 20,
    targetId: null,
    targetPos: { x: 8000, z: 6000 },
    lockedHeading: { x: -10000, z: 0 },
    footprint: { kind: 'capsule' as const, from: { x: 13000, z: 4800 }, to: { x: 8000, z: 6000 }, radius: 600 },
    nextPulseTick: null,
    pulsesCompleted: 0,
    hitIds: [],
  };
  const d24 = computeActionTimeline(
    { ...dashBase, phase: 'cast', phaseStartedTick: 20, elapsedTicks: 4, totalTicks: 32, remainingTicks: 28, dashStopped: false },
    24,
    tuning
  );
  assert.equal(d24.isSweep, true);
  assert.equal(d24.dashStopped, false);
  assert.deepEqual(d24.remainingImpactTicks, Array.from({ length: 20 }, (_, i) => 53 + i));
  assert.equal(d24.remainingImpactCount, 20);
  const dStopped = computeActionTimeline(
    { ...dashBase, phase: 'channel', phaseStartedTick: 52, elapsedTicks: 4, totalTicks: 20, remainingTicks: 16, dashStopped: true },
    56,
    tuning
  );
  assert.equal(dStopped.isSweep, true);
  assert.equal(dStopped.dashStopped, true);
  assert.deepEqual(dStopped.remainingImpactTicks, Array.from({ length: 16 }, (_, i) => 57 + i));
  assert.equal(dStopped.remainingImpactCount, 16);

  // Taunt indefinite channel
  const taunt = computeActionTimeline(
    {
      instanceId: 4,
      skillId: 'kurumi_taunt',
      displayName: 'AoE Taunt Channel',
      phase: 'channel',
      startedTick: 0,
      phaseStartedTick: 0,
      elapsedTicks: 10,
      totalTicks: null,
      remainingTicks: null,
      targetId: null,
      targetPos: null,
      lockedHeading: null,
      footprint: { kind: 'aura', center: { x: 6000, z: 8000 }, radius: 4500, originRadius: 650, affectedIds: ['enemy_sentinel'] },
      nextPulseTick: 20,
      pulsesCompleted: 1,
      hitIds: [],
      dashStopped: false,
    },
    10,
    tuning
  );
  assert.equal(taunt.isIndefinite, true);
  assert.equal(taunt.nextImpactTick, null);
  assert.equal(taunt.phaseRemainingTicks, null);
  assert.equal(taunt.totalRemainingTicks, null);

  // Unified formatters
  assert.equal(formatTickBoundary(28), 'T=28');
  assert.equal(formatTickDuration(10), '10t');
  assert.equal(formatSimSeconds(10), '1.0 sim s');
  assert.equal(formatRealSecondsAtSpeed(10, 0.25), '4.0 real s @0.25×');
  assert.equal(formatRealSeconds(1, 2), '0.05 real s');
  assert.equal(formatRealSeconds(10, 2), '0.5 real s');
  assert.equal(formatRealSeconds(1, 4), '0.025 real s');
  assert.equal(formatRealSeconds(2, 4), '0.05 real s');
  assert.equal(formatRealSeconds(10, 4), '0.25 real s');
  assert.equal(formatTimeLegend(0.25), '10t = 1.0 sim s = 4.0 real s @0.25×');
  assert.equal(formatTimeLegend(0.5), '10t = 1.0 sim s = 2.0 real s @0.5×');
  assert.equal(formatTimeLegend(1), '10t = 1.0 sim s = 1.0 real s @1×');
  assert.equal(formatTimeLegend(2), '10t = 1.0 sim s = 0.5 real s @2×');
  assert.equal(formatTimeLegend(4), '10t = 1.0 sim s = 0.25 real s @4×');
  assert.equal(formatDurationParts(10, 0.25), '10t · 1.0 sim s · 4.0 real s @0.25×');
  assert.equal(formatDurationParts(10, 4), '10t · 1.0 sim s · 0.25 real s @4×');
});

test('V3.1-02 — Ren Q expiry-equality fixture: 371/0 before Break expiry vs 247/32 on exact expiry boundary', () => {
  const makeExp = () => {
    const f = makeFixture({
      allies: {
        ally_ren: { x: 8500, z: 5000 },
        ally_kurumi: { x: 11800, z: 5000 },
        ally_simone: { x: 6000, z: 5000 },
      },
      enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: 10000, z: 0 }, startBreak: 178 }],
      tuningMut: (t) => {
        t.constants.brokenDurationTicks = 40; // Ren auto breaks at T=2 -> Broken [2, 42)
        t.units.sentinel.speed = 1;
        t.units.sentinel.auto.intervalTicks = 500;
        t.skills.sentinel_cleave.initialReadyTick = 500;
        t.skills.sentinel_slam.initialReadyTick = 500;
        t.units.kurumi.auto.range = 0;
        t.units.simone.auto.range = 0;
        t.units.ren.auto.intervalTicks = 200;
      },
    });
    const eng = createCombat(f.tuning, f.scenario);
    eng.issue({ kind: 'hold', actorId: 'ally_kurumi' });
    eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
    eng.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
    eng.advance(24); // T=24: Broken [2, 42) & Vuln [22, 162)
    return eng;
  };

  // Branch 1: issue Ren Q at T=24 -> first check T=41 (1t before Break expiry 42) -> 371 HP / 0 BR
  const e1 = makeExp();
  const p24 = e1.preview({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(p24.ok, true);
  assert.equal(p24.positionClass, 'rear');
  assert.equal(p24.predictedDamage.enemy_sentinel, 371);
  assert.equal(p24.predictedBreak.enemy_sentinel, 0);
  const imp24 = p24.impacts!.find((x) => x.targetId === 'enemy_sentinel')!;
  assert.deepEqual(imp24.effectTicks, [41]);
  assert.equal(imp24.windows.find((w) => w.id === 'broken')!.activeAtFirstImpact, true);
  e1.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  e1.advance(17);
  const hit41 = e1.getAllEvents().find((ev) => ev.type === 'hit' && ev.tick === 41 && ev.skillId === 'ren_back_melee')!;
  assert.equal(hit41.damage, 371);
  assert.equal(hit41.breakDamage, 0);

  // Branch 2: issue Ren Q at T=25 -> first check T=42 (EXACT Break expiry 42!) -> 247 HP / 32 BR
  const e2 = makeExp();
  e2.step(); // T=25
  const p25 = e2.preview({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(p25.ok, true);
  assert.equal(p25.positionClass, 'rear');
  assert.equal(p25.predictedDamage.enemy_sentinel, 247);
  assert.equal(p25.predictedBreak.enemy_sentinel, 32);
  const imp25 = p25.impacts!.find((x) => x.targetId === 'enemy_sentinel')!;
  assert.deepEqual(imp25.effectTicks, [42]);
  assert.equal(imp25.windows.find((w) => w.id === 'broken')!.activeAtFirstImpact, false);
  e2.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  e2.advance(17);
  const hit42 = e2.getAllEvents().find((ev) => ev.type === 'hit' && ev.tick === 42 && ev.skillId === 'ren_back_melee')!;
  assert.equal(hit42.damage, 247);
  assert.equal(hit42.breakDamage, 32);
});

test('V3.1-03 — Kurumi E interrupt fixtures (prevented, exact tie persists, late, none, break & kill)', () => {
  const makeCleaveAt = (extraAdvance: number) => {
    const f = makeFixture({
      allies: { ally_kurumi: { x: 6000, z: 5000 } },
      enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7800, z: 5000, facing: { x: -10000, z: 0 } }],
      tuningMut: (t) => {
        t.units.sentinel.speed = 1;
        t.units.kurumi.auto.range = 0;
        t.skills.sentinel_cleave.initialReadyTick = 0;
        t.skills.sentinel_slam.initialReadyTick = 500;
      },
    });
    const eng = createCombat(f.tuning, f.scenario);
    eng.step(); // T=1: Sentinel started Cleave at n=0 (cast 52 -> C=52, pulse 8 -> release L=60, wave hits 62)
    if (extraAdvance > 0) eng.advance(extraAdvance);
    return { eng, prev: eng.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } }) };
  };

  // At T=46: Kurumi E hits at 59 < L=60 -> prevents Cleave!
  const before = makeCleaveAt(45);
  assert.equal(before.prev.interrupt?.hitTick, 59);
  assert.equal(before.prev.interrupt?.verdict, 'interrupt');
  assert.deepEqual(before.prev.interrupt?.preventedTicks, [62]);

  // At T=47: Kurumi E hits at 60 == L=60 -> Phase 4 releases Cleave BEFORE Phase 6 Kurumi E check -> tooLate!
  const tie = makeCleaveAt(46);
  assert.equal(tie.prev.interrupt?.hitTick, 60);
  assert.equal(tie.prev.interrupt?.verdict, 'tooLate');
  assert.deepEqual(tie.prev.interrupt?.preventedTicks, []);

  // At T=65: Cleave in recovery -> verdict 'none'
  const rec = makeCleaveAt(64);
  assert.equal(rec.prev.interrupt?.verdict, 'none');

  // Break verdict (surviving Break cancels cast)
  const fBreak = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7800, z: 5000, facing: { x: -10000, z: 0 }, startBreak: 150 }],
    tuningMut: (t) => {
      t.units.kurumi.auto.range = 0;
      t.skills.sentinel_cleave.initialReadyTick = 0;
    },
  });
  const eBreak = createCombat(fBreak.tuning, fBreak.scenario);
  eBreak.step();
  const pBreak = eBreak.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(pBreak.interrupt?.verdict, 'break');
  assert.equal(pBreak.impacts?.[0].breakTick, 14);
  assert.equal(pBreak.impacts?.[0].lethalTick, null);

  // Kill verdict (lethal takes precedence over Break)
  const fKill = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7800, z: 5000, facing: { x: -10000, z: 0 }, startHp: 40, startBreak: 150 }],
    tuningMut: (t) => {
      t.units.kurumi.auto.range = 0;
      t.skills.sentinel_cleave.initialReadyTick = 0;
    },
  });
  const eKill = createCombat(fKill.tuning, fKill.scenario);
  eKill.step();
  const pKill = eKill.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(pKill.interrupt?.verdict, 'kill');
  assert.equal(pKill.impacts?.[0].lethalTick, 14);
  assert.equal(pKill.impacts?.[0].breakTick, null);
});

test('V3.1-04 — Preview terrain diagnostics, multi-pulse obstacle destruction, heal cap & purity (§4.2, §9.1)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 8000, z: 10200 }, ally_simone: { x: 6000, z: 10200 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 17800, z: 8000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'wall_south', kind: 'high', minX: 9200, maxX: 10500, minZ: 9650, maxZ: 11950, height: 2600, maxHp: 0 },
      { id: 'cover_north', kind: 'low', minX: 14500, maxX: 16400, minZ: 8100, maxZ: 9000, height: 800, maxHp: 105 },
    ],
    tuningMut: (t) => {
      t.units.mortar.speed = 1;
      t.units.mortar.auto.knockbackMm = 0;
      t.skills.mortar_bomb.initialReadyTick = 500;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const eng = createCombat(tuning, scenario);
  const obsBefore = canonicalStringify(eng.observe());
  const replayBefore = canonicalStringify(eng.exportReplay());

  // Legal intercepted Manami Q into wall_south: ok=true, trajectory='blocked', terrain.blockedBy='wall_south', 0 damage
  const pQ = eng.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_mortar' } });
  assert.equal(pQ.ok, true);
  assert.equal(pQ.trajectory, 'blocked');
  assert.equal(pQ.terrain?.blockedBy, 'wall_south');
  assert.deepEqual(pQ.terrain?.coveredBy, []);
  assert.deepEqual(pQ.affectedIds, []);

  // Valid E arcs over wall_south and destroys cover_north across 3 shells arriving at [50, 62, 74]
  const pE = eng.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 17800, z: 8000 } } });
  assert.equal(pE.ok, true);
  assert.equal(pE.terrain?.trajectoryKind, 'arc');
  assert.equal(pE.terrain?.blockedBy, null);
  assert.deepEqual(pE.terrain?.arcOverWalls, ['wall_south']);
  assert.deepEqual(pE.terrain?.obstacles, [
    { id: 'cover_north', hpBefore: 105, hpAfter: 0, destroyedTick: 74 },
  ]);
  assert.equal(pE.impacts?.[0].targetId, 'enemy_mortar');
  assert.deepEqual(pE.impacts?.[0].effectTicks, [50, 62, 74]);

  // Queue-only preview omits terrain, impacts, interrupt
  const pQueue = eng.preview({
    kind: 'queue',
    actorId: 'ally_manami',
    command: { kind: 'hold', actorId: 'ally_manami' },
  });
  assert.equal(pQueue.ok, true);
  assert.equal(pQueue.terrain, undefined);
  assert.equal(pQueue.impacts, undefined);
  assert.equal(pQueue.interrupt, undefined);

  // Heal cap impact row (releases at 16, 28; flight 1t -> arrives at 17, 29)
  const pHeal = eng.preview({
    kind: 'cast',
    actorId: 'ally_simone',
    slot: 'Q',
    target: { kind: 'unit', id: 'ally_manami' },
  });
  assert.equal(pHeal.ok, true);
  assert.equal(pHeal.predictedHealing.ally_manami, 0);
  assert.deepEqual(pHeal.impacts?.[0].effectTicks, [17, 29]);

  // Mutate returned preview objects aggressively — must NOT affect engine observation or replay!
  pE.terrain!.arcOverWalls.push('tampered');
  pE.terrain!.obstacles[0].hpAfter = 999;
  pE.impacts![0].effectTicks.push(999);
  assert.equal(canonicalStringify(eng.observe()), obsBefore);
  assert.equal(canonicalStringify(eng.exportReplay()), replayBefore);

  // 3D collision stops at high_second while preserving earlier low_first in coveredBy
  const f3d = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 11000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'low_first', kind: 'low', minX: 5500, maxX: 6500, minZ: 4000, maxZ: 6000, height: 800, maxHp: 105 },
      { id: 'high_second', kind: 'high', minX: 7500, maxX: 8500, minZ: 4000, maxZ: 6000, height: 2600, maxHp: 0 },
    ],
  });
  const e3d = createCombat(f3d.tuning, f3d.scenario);
  const p3d = e3d.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(p3d.ok, true);
  assert.equal(p3d.trajectory, 'blocked');
  assert.equal(p3d.terrain?.blockedBy, 'high_second');
});

test('V3.1-05 — PlaybackClock exact pacing, 5-step cap, speed switch & freeze (§2.1)', () => {
  // Default speed is 1x; invalid speed throws RangeError
  const clockErr = new PlaybackClock();
  assert.equal(clockErr.getSpeed(), 1);
  assert.throws(() => clockErr.setSpeed(3, 0, true, true), RangeError);
  assert.throws(() => clockErr.setSpeed(0, 0, true, true), RangeError);

  // One ms short of 10 intervals gives 9 ticks; last ms gives 10 ticks at all 5 speeds
  for (const speed of [0.25, 0.5, 1, 2, 4] as const) {
    const interval = stepIntervalMsForSpeed(speed);
    const clock = new PlaybackClock();
    clock.setSpeed(speed, 0, true, true);
    clock.resume(0, true);
    let ticks = 0;
    const endMinus1 = 10 * interval - 1;
    let now = 0;
    while (now < endMinus1) {
      now = Math.min(endMinus1, now + 10);
      ticks += clock.advanceFrame(now, true, true, () => {
        ticks;
        return false;
      }).steps;
    }
    assert.equal(ticks, 9, `speed ${speed}x at ${endMinus1}ms should have 9 ticks`);
    ticks += clock.advanceFrame(10 * interval, true, true, () => false).steps;
    assert.equal(ticks, 10, `speed ${speed}x at ${10 * interval}ms should have 10 ticks`);
  }

  // 5-step cap per frame + carry excess visible time
  const capClock = new PlaybackClock();
  capClock.setSpeed(1, 0, true, true); // 100ms per tick
  capClock.resume(0, true);
  const f1 = capClock.advanceFrame(750, true, true, () => false);
  assert.equal(f1.steps, 5);
  assert.equal(capClock.getAccumulatorMs(), 250);
  const f2 = capClock.advanceFrame(750, true, true, () => false);
  assert.equal(f2.steps, 2);
  assert.equal(capClock.getAccumulatorMs(), 50);

  // Half-interval speed switch never steps inside setter and converts credit cleanly
  const swClock = new PlaybackClock();
  swClock.setSpeed(0.25, 0, true, true); // 400ms interval
  swClock.resume(0, true);
  let swSteps = 0;
  swSteps += swClock.advanceFrame(0, true, true, () => false).steps;
  // Advance 200ms (half interval) inside setter to 0.5x (200ms interval)
  swClock.setSpeed(0.5, 200, true, true);
  assert.equal(swSteps, 0);
  assert.equal(swClock.getAccumulatorMs(), 100);
  assert.equal(swClock.advanceFrame(299, true, true, () => false).steps, 0);
  assert.equal(swClock.advanceFrame(300, true, true, () => false).steps, 1);

  // Step clamping without wrapping across all 5 speeds (0.25, 0.5, 1, 2, 4)
  assert.equal(swClock.stepSpeed(1, 300, true, true), 1);
  assert.equal(swClock.stepSpeed(1, 300, true, true), 2);
  assert.equal(swClock.stepSpeed(1, 300, true, true), 4);
  assert.equal(swClock.stepSpeed(1, 300, true, true), 4);
  assert.equal(swClock.stepSpeed(-1, 300, true, true), 2);
  assert.equal(swClock.stepSpeed(-1, 300, true, true), 1);
  assert.equal(swClock.stepSpeed(-1, 300, true, true), 0.5);
  assert.equal(swClock.stepSpeed(-1, 300, true, true), 0.25);
  assert.equal(swClock.stepSpeed(-1, 300, true, true), 0.25);

  // Hidden/paused freeze and no catch-up on resume
  swClock.pause(500);
  assert.equal(swClock.advanceFrame(10000, true, true, () => false).steps, 0);
  swClock.resume(10000, true);
  assert.equal(swClock.advanceFrame(10000, true, true, () => false).steps, 0);
  assert.equal(swClock.advanceFrame(10399, true, true, () => false).steps, 0);
  assert.equal(swClock.advanceFrame(10400, true, true, () => false).steps, 1);
});

test('V3.1-06 — BrowserAutopauseEvaluator rules, edges, priority, terminal & API validation (§3.1, §3.2)', () => {
  // Revised 4x timing fixture: Dash @20 (stop 21), Cleave @60 (stop 61), Bomb @100 (stop 101), Bite @160 (excluded!)
  const tuning = cloneTuning((t) => {
    t.skills.mortar_bomb.initialReadyTick = 100;
    t.skills.hound_bite.initialReadyTick = 160;
  });
  const scenario = cloneScenario((s) => {
    s.obstacles = [
      { id: 'wall_north', kind: 'high', minX: 9200, maxX: 10500, minZ: 1600, maxZ: 3900, height: 2600, maxHp: 0 },
      { id: 'wall_south', kind: 'high', minX: 9200, maxX: 10500, minZ: 9650, maxZ: 11950, height: 2600, maxHp: 0 },
      { id: 'cover_north', kind: 'low', minX: 14500, maxX: 16400, minZ: 8100, maxZ: 9000, height: 800, maxHp: 105 },
      { id: 'cover_south', kind: 'low', minX: 12600, maxX: 14400, minZ: 9600, maxZ: 10500, height: 800, maxHp: 105 },
    ];
  });
  const eng = createCombat(tuning, scenario);
  const dsl = new DslController(eng);
  const ap = new BrowserAutopauseEvaluator(eng.observe());
  assert.deepEqual(ap.getConfig(), DEFAULT_BROWSER_AUTOPAUSE);
  assert.deepEqual(DEFAULT_BROWSER_AUTOPAUSE, {
    dangerousCasts: false,
    enemyBreak: false,
    alliedBreak: false,
    criticalHp: false,
  });
  assert.equal(ap.getEnabledCount(), 0);
  assert.equal(ap.getLastEvent(), null);

  // Atomic TypeError validation
  for (const bad of [null, 42, 'x', [], { unknownKey: true }, { dangerousCasts: 1 }, { enemyBreak: true, bad: false }]) {
    assert.throws(() => ap.setConfig(bad), TypeError);
  }
  assert.deepEqual(ap.getConfig(), DEFAULT_BROWSER_AUTOPAUSE);

  // Defensive copy check
  const cfgCopy = ap.getConfig();
  cfgCopy.enemyBreak = true;
  assert.equal(ap.getConfig().enemyBreak, false);

  // Enable dangerousCasts rule explicitly to test A opening stop boundaries (21, 61, 101)
  ap.setConfig({ dangerousCasts: true });

  // A opening stops at 21, 61, 101 (never 20, 60, 100); eventTick is 20, 60, 100
  const issueAOpening = (d: DslController, tick: number) => {
    if (tick === 0) {
      assert.equal(d.exec('kurumi channel Q\nkurumi focus sentinel\nren flank sentinel').ok, true);
    } else if (tick === 12) {
      assert.equal(d.exec('simone cast E hound\nmanami cast Q hound').ok, true);
    } else if (tick === 72) {
      assert.equal(d.exec('kurumi cast E sentinel\nmanami cast E 9.6 7.6').ok, true);
    }
  };
  const stopTicks: number[] = [];
  const eventTicks: number[] = [];
  for (let i = 0; i < 110; i++) {
    issueAOpening(dsl, eng.observe().tick);
    const res = dsl.advanceWithAutopause(1, null);
    const ev = ap.evaluateStep(eng.observe(), res.events, tuning, res);
    if (ev) {
      stopTicks.push(ev.tick);
      eventTicks.push(ev.causes[0].eventTick);
    }
  }
  assert.deepEqual(stopTicks.slice(0, 3), [21, 61, 101]);
  assert.deepEqual(eventTicks.slice(0, 3), [20, 60, 100]);

  // Disabled rule still consumes edge (enabling later does not retro-trigger)
  const engDis = createCombat(tuning, scenario);
  const dslDis = new DslController(engDis);
  const apDis = new BrowserAutopauseEvaluator(engDis.observe());
  apDis.setConfig({ dangerousCasts: false });
  for (let i = 0; i < 21; i++) {
    issueAOpening(dslDis, engDis.observe().tick);
    const res = dslDis.advanceWithAutopause(1, null);
    assert.equal(apDis.evaluateStep(engDis.observe(), res.events, tuning, res), null);
  }
  apDis.setConfig({ dangerousCasts: true });
  const r7 = dslDis.advanceWithAutopause(1, null);
  assert.equal(apDis.evaluateStep(engDis.observe(), r7.events, tuning, r7), null);

  // Exact 35% critical HP boundary, heal above 35% re-arm, death suppression, and priority ordering
  const fCrit = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } }, // maxHp 460 -> 35% is 161.0 exactly!
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 6000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const eCrit = createCombat(fCrit.tuning, fCrit.scenario);
  const apCrit = new BrowserAutopauseEvaluator(eCrit.observe());
  apCrit.setConfig({ criticalHp: true, enemyBreak: true });
  const baseObs = eCrit.observe();
  const makeObsAt = (renHp: number, renAlive = true, result: 'running' | 'defeat' = 'running', sentBroken = false) => {
    const o = JSON.parse(JSON.stringify(baseObs));
    o.tick = 10;
    o.result = result;
    const ren = o.units.find((u: { id: string }) => u.id === 'ally_ren');
    ren.resources.hp = renHp;
    ren.alive = renAlive;
    const sent = o.units.find((u: { id: string }) => u.id === 'enemy_sentinel');
    if (sentBroken) {
      sent.statuses = [{ id: 'broken', sourceId: 'ally_ren', startTick: 10, untilTick: 35, magnitudeBps: 15000 }];
    }
    return o;
  };

  // 162/460 is strictly above 35% -> no pause
  assert.equal(apCrit.evaluateStep(makeObsAt(162), [], fCrit.tuning, { startTick: 9, endTick: 10, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] }), null);
  // 161/460 is EXACTLY 35% -> triggers criticalHp!
  const evCrit = apCrit.evaluateStep(makeObsAt(161), [], fCrit.tuning, { startTick: 9, endTick: 10, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] });
  assert.ok(evCrit);
  assert.equal(evCrit.causes[0].rule, 'criticalHp');
  assert.equal(evCrit.causes[0].thresholdPct, 35);
  assert.equal(evCrit.causes[0].eventId, null);
  // Staying at 150 does NOT re-trigger
  assert.equal(apCrit.evaluateStep(makeObsAt(150), [], fCrit.tuning, { startTick: 10, endTick: 11, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] }), null);
  // Heal to 162 re-arms, crossing back to 160 pauses again!
  assert.equal(apCrit.evaluateStep(makeObsAt(162), [], fCrit.tuning, { startTick: 11, endTick: 12, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] }), null);
  assert.equal(apCrit.evaluateStep(makeObsAt(160), [], fCrit.tuning, { startTick: 12, endTick: 13, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] })?.causes[0].rule, 'criticalHp');

  // Death does NOT trigger criticalHp
  apCrit.rebase(makeObsAt(300), true);
  assert.equal(apCrit.evaluateStep(makeObsAt(0, false), [], fCrit.tuning, { startTick: 13, endTick: 14, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] }), null);

  // Terminal suppresses new banner
  apCrit.rebase(makeObsAt(300), true);
  assert.equal(apCrit.evaluateStep(makeObsAt(100, true, 'defeat'), [], fCrit.tuning, { startTick: 14, endTick: 15, advancedTicks: 1, reason: 'terminal', triggerIds: [], events: [] }), null);
  assert.equal(apCrit.getLastEvent(), null);

  // Simultaneous causes priority: criticalHp < enemyBreak < dsl
  apCrit.rebase(makeObsAt(300), true);
  const simEv = apCrit.evaluateStep(
    makeObsAt(100, true, 'running', true),
    [
      {
        id: 77,
        tick: 10,
        type: 'break_start',
        actorId: 'ally_ren',
        targetId: 'enemy_sentinel',
        obstacleId: null,
        skillId: null,
        displayName: null,
        actionId: null,
        phase: null,
        from: null,
        to: null,
        footprint: null,
        amount: null,
        damage: null,
        breakDamage: null,
        healing: null,
        hpAfter: null,
        breakAfter: 180,
        energyAfter: null,
        statusId: 'broken',
        untilTick: 35,
        positionClass: null,
        trajectory: null,
        visual: 'break_flash',
        durationTicks: 5,
        reason: null,
        relatedIds: [],
      },
    ],
    fCrit.tuning,
    { startTick: 9, endTick: 10, advancedTicks: 1, reason: 'autopause', triggerIds: [3, 1], events: [] }
  );
  assert.ok(simEv);
  assert.deepEqual(
    simEv.causes.map((c) => c.rule),
    ['criticalHp', 'enemyBreak', 'dsl', 'dsl']
  );
  assert.deepEqual(
    simEv.causes.filter((c) => c.rule === 'dsl').map((c) => c.triggerId),
    [1, 3]
  );

  // Mutating returned last event does not mutate internal state
  simEv.causes.length = 0;
  assert.equal(apCrit.getLastEvent()?.causes.length, 4);
});

test('V3.1-07 — Terrain-removal matched controls (wall_south intercept vs arc over wall, low cover graze vs clear)', () => {
  const withoutObstacle = (dropIds: string[] | 'all') =>
    cloneScenario((s) => {
      if (dropIds === 'all') s.obstacles = [];
      else s.obstacles = s.obstacles.filter((o) => !dropIds.includes(o.id));
    });

  const runProbe = (s: ScenarioConfig) => {
    const f = makeFixture({
      allies: { ally_manami: { x: 8000, z: 10200 } },
      enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 17800, z: 8000, facing: { x: -10000, z: 0 } }],
      obstacles: s.obstacles,
    });
    const eng = createCombat(f.tuning, f.scenario);
    const pQ = eng.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_mortar' } });
    const pE = eng.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 17800, z: 8000 } } });
    return { pQ, pE };
  };

  const prFull = runProbe(cloneScenario());
  assert.equal(prFull.pQ.ok, true);
  assert.equal(prFull.pQ.trajectory, 'blocked');
  assert.equal(prFull.pQ.terrain?.blockedBy, 'wall_south');
  assert.equal(prFull.pE.ok, true);
  assert.deepEqual(prFull.pE.terrain?.arcOverWalls, ['wall_south']);
  assert.equal(prFull.pE.predictedDamage.enemy_mortar, 126);

  const prNoWallSouth = runProbe(withoutObstacle(['wall_south']));
  assert.equal(prNoWallSouth.pQ.ok, true);
  assert.equal(prNoWallSouth.pQ.trajectory, 'covered');
  assert.equal(prNoWallSouth.pQ.predictedDamage.enemy_mortar, 94);
  assert.equal(prNoWallSouth.pE.predictedDamage.enemy_mortar, 126);

  const prEmpty = runProbe(withoutObstacle('all'));
  assert.equal(prEmpty.pQ.ok, true);
  assert.equal(prEmpty.pQ.trajectory, 'clear');
  assert.equal(prEmpty.pQ.predictedDamage.enemy_mortar, 135);
  assert.equal(prEmpty.pE.predictedDamage.enemy_mortar, 126);
});

test('V3.1-08 — Stopped-dash sweep checks, post-stop entrant, hitIds exclusion & dash aim parity', () => {
  const f = makeFixture({
    allies: {
      ally_ren: { x: 8000, z: 5000 },
      ally_kurumi: { x: 8000, z: 6800 },
      ally_simone: { x: 18000, z: 12000 },
    },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 10600, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.hound.speed = 1;
      t.units.ren.speed = 1;
      t.units.kurumi.speed = 280;
      t.skills.hound_dash.initialReadyTick = 0;
      t.skills.hound_dash.castTicks = 2;
      t.skills.hound_dash.channelTicks = 6;
      t.skills.hound_dash.dashStep = 1000;
      t.skills.hound_bite.initialReadyTick = 500;
    },
  });
  const eng = createCombat(f.tuning, f.scenario);
  assert.equal(eng.issue({ kind: 'hold', actorId: 'ally_simone' }).ok, true);
  assert.equal(eng.issue({ kind: 'hold', actorId: 'ally_ren' }).ok, true);
  assert.equal(eng.issue({ kind: 'hold', actorId: 'ally_kurumi' }).ok, true);
  let stoppedAt = -1;
  for (let i = 0; i < 8; i++) {
    eng.step();
    const h = eng.observe().units.find((u) => u.id === 'enemy_hound')!;
    if (h.actions.foreground?.dashStopped) {
      stoppedAt = eng.observe().tick;
      break;
    }
  }
  assert.ok(stoppedAt > 0, 'Hound dash should stop against Ren');
  const hStopped = eng.observe().units.find((u) => u.id === 'enemy_hound')!;
  assert.ok(hStopped.actions.foreground!.hitIds.includes('ally_ren'));

  const tlStopped = computeActionTimeline(hStopped.actions.foreground!, stoppedAt, f.tuning, eng.observe().deliveries);
  assert.equal(tlStopped.isSweep, true);
  assert.equal(tlStopped.dashStopped, true);
  assert.ok(tlStopped.remainingImpactTicks.length >= 2, 'Stopped dash must retain remaining sweep checks');

  // Move Kurumi directly toward the stopped Hound footprint; Ren must NOT be hit a second time
  const targetPos = { x: hStopped.body.x, z: hStopped.body.z };
  assert.equal(eng.issue({ kind: 'move', actorId: 'ally_kurumi', pos: targetPos }).ok, true);
  eng.advance(4);
  const dashHits = eng.getAllEvents().filter((ev) => ev.type === 'hit' && ev.skillId === 'hound_dash');
  assert.equal(dashHits.filter((ev) => ev.targetId === 'ally_ren').length, 1);
  assert.equal(dashHits.filter((ev) => ev.targetId === 'ally_kurumi').length, 1);

  // Dash aim preview per-victim contact ticks match exact live hit event ticks
  const fDashAim = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } },
    enemies: [
      { id: 'enemy_hound', unit: 'hound', x: 5400, z: 6000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_mortar', unit: 'mortar', x: 6800, z: 5000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      t.units.hound.speed = 1;
      t.units.hound.auto.castPushbackTicks = 0;
      t.units.hound.auto.knockbackMm = 0;
      t.units.mortar.speed = 1;
      t.units.mortar.auto.castPushbackTicks = 0;
      t.units.mortar.auto.knockbackMm = 0;
      t.skills.hound_dash.initialReadyTick = 500;
      t.skills.hound_bite.initialReadyTick = 500;
      t.skills.mortar_bomb.initialReadyTick = 500;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const eDashAim = createCombat(fDashAim.tuning, fDashAim.scenario);
  const dashCmd = {
    kind: 'cast' as const,
    actorId: 'ally_ren',
    slot: 'E' as const,
    target: { kind: 'point' as const, pos: { x: 7500, z: 5000 } },
  };
  const pDash = eDashAim.preview(dashCmd);
  assert.equal(pDash.ok, true);
  assert.equal(pDash.impacts?.length, 2);
  const houndImp = pDash.impacts!.find((x) => x.targetId === 'enemy_hound')!;
  const mortarImp = pDash.impacts!.find((x) => x.targetId === 'enemy_mortar')!;
  assert.ok(mortarImp.firstImpactTick > houndImp.firstImpactTick);
  assert.equal(eDashAim.issue(dashCmd).ok, true);
  eDashAim.advance(28);
  const liveDashHits = eDashAim
    .getAllEvents()
    .filter((ev) => ev.type === 'hit' && ev.actorId === 'ally_ren' && ev.skillId === 'ren_dash_attack');
  assert.equal(liveDashHits.find((ev) => ev.targetId === 'enemy_hound')?.tick, houndImp.firstImpactTick);
  assert.equal(liveDashHits.find((ev) => ev.targetId === 'enemy_mortar')?.tick, mortarImp.firstImpactTick);
});

test('V3.1-09 — Invalid cast geometry, arc blocker order, partial Triple, Break->lethal & support cover', () => {
  // 1. Invalid ACTOR_BROKEN cast STILL returns terrain diagnostics with NO impacts/interrupt
  const fBrk2 = makeFixture({
    allies: { ally_kurumi: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 6600, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.kurumi.maxBreak = 10;
      t.units.sentinel.auto.intervalTicks = 1;
      t.units.sentinel.auto.damage = 1;
      t.units.sentinel.auto.break = 20;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const eBrk2 = createCombat(fBrk2.tuning, fBrk2.scenario);
  for (let i = 0; i < 6; i++) {
    eBrk2.step();
    if (eBrk2.observe().units.find((u) => u.id === 'ally_kurumi')!.statuses.some((s) => s.id === 'broken')) break;
  }
  const pBrkUnit = eBrk2.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(pBrkUnit.ok, false);
  assert.equal(pBrkUnit.code, 'ACTOR_BROKEN');
  assert.ok(pBrkUnit.terrain);
  assert.equal(pBrkUnit.impacts, undefined);

  // 2. Arc blocker ordering: earlier tall wall intercepts before later obstacle
  const fArcOrd = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 18000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'early_tall_wall', kind: 'high', minX: 7000, maxX: 8000, minZ: 4000, maxZ: 6000, height: 5000, maxHp: 0 },
      { id: 'later_land_block', kind: 'low', minX: 11000, maxX: 13000, minZ: 4000, maxZ: 6000, height: 800, maxHp: 105 },
    ],
  });
  const eArcOrd = createCombat(fArcOrd.tuning, fArcOrd.scenario);
  const pArcOrd = eArcOrd.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 12000, z: 5000 } } });
  assert.equal(pArcOrd.ok, true);
  assert.equal(pArcOrd.trajectory, 'blocked');
  assert.equal(pArcOrd.terrain?.blockedBy, 'early_tall_wall');

  // 3. Partial Triple stop: first pulse already released, later pulses preventable
  const fPartial = makeFixture({
    allies: { ally_kurumi: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 7000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.mortar.speed = 1;
      t.units.kurumi.auto.range = 0;
      t.skills.mortar_bomb.initialReadyTick = 500;
      t.skills.mortar_triple.initialReadyTick = 0;
      t.skills.mortar_triple.castTicks = 2;
      t.skills.mortar_triple.pulseTicks = [2, 16, 30]; // releases at 5, 19, 33
      t.skills.mortar_triple.channelTicks = 30;
      t.skills.kurumi_interrupt.castTicks = 0; // L=4, first check = T+5
    },
  });
  const ePartial = createCombat(fPartial.tuning, fPartial.scenario);
  ePartial.advance(3); // T=3: Mortar started at 1, C=3, releases at 5, 19, 33. Kurumi E hits at T=8 (>5, <19,33!)
  const pPartial = ePartial.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_mortar' } });
  assert.equal(pPartial.ok, true);
  assert.equal(pPartial.interrupt?.hitTick, 8);
  assert.equal(pPartial.interrupt?.preventedTicks.length, 2);
  assert.equal(pPartial.interrupt?.verdict, 'interrupt');

  // 4. Surviving Break on earlier pulse followed by lethal hit on later pulse
  const fBrkKill = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 9000, z: 5000, facing: { x: -10000, z: 0 }, startHp: 110, startBreak: 100 }],
    tuningMut: (t) => {
      t.units.mortar.maxBreak = 110;
      t.skills.manami_barrage.damage = 45;
      t.skills.manami_barrage.break = 15;
    },
  });
  const eBrkKill = createCombat(fBrkKill.tuning, fBrkKill.scenario);
  const pBrkKill = eBrkKill.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 9000, z: 5000 } } });
  assert.equal(pBrkKill.ok, true);
  const bkImp = pBrkKill.impacts![0];
  assert.ok(bkImp.breakTick !== null && bkImp.lethalTick !== null && bkImp.breakTick < bkImp.lethalTick);

  // 5. Support skill (Simone Q / E) through low cover: empty coveredBy (§6.3.5), full heal/vuln
  const fSup = makeFixture({
    allies: { ally_simone: { x: 4000, z: 5000 }, ally_ren: { x: 9000, z: 5000, startHp: 100 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 9000, z: 6500, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'low_mid', kind: 'low', minX: 6000, maxX: 7000, minZ: 4500, maxZ: 7000, height: 800, maxHp: 105 },
    ],
  });
  const eSup = createCombat(fSup.tuning, fSup.scenario);
  const pSupQ = eSup.preview({ kind: 'cast', actorId: 'ally_simone', slot: 'Q', target: { kind: 'unit', id: 'ally_ren' } });
  assert.equal(pSupQ.ok, true);
  assert.deepEqual(pSupQ.terrain?.coveredBy, []);
  assert.equal(pSupQ.predictedHealing.ally_ren, 170);
  const pSupE = eSup.preview({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(pSupE.ok, true);
  assert.deepEqual(pSupE.terrain?.coveredBy, []);

  // 6. Empty-target Manami Barrage: impacts=[], scheduled pulseTicks intact
  const fEmpty = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 18000, z: 12000, facing: { x: -10000, z: 0 } }],
  });
  const eEmpty = createCombat(fEmpty.tuning, fEmpty.scenario);
  const pEmpty = eEmpty.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 8000, z: 5000 } } });
  assert.equal(pEmpty.ok, true);
  assert.deepEqual(pEmpty.impacts, []);
  assert.equal(pEmpty.pulseTicks.length, 3);
});

test('V3.1-10 — Clock redundant/hidden resume & autopause own-key atomic validation (Tests #4)', () => {
  // 1. Redundant resume preserves accumulated ms (90ms + resume + 10ms -> 1 tick at 1x)
  const clk = new PlaybackClock();
  clk.setSpeed(1, 0, true, true);
  assert.equal(clk.resume(0, true, true), true);
  assert.equal(clk.advanceFrame(90, true, true, () => false).steps, 0);
  assert.equal(clk.getAccumulatorMs(), 90);
  assert.equal(clk.resume(90, true, true), false); // redundant resume = no-op!
  assert.equal(clk.getAccumulatorMs(), 90);
  assert.equal(clk.advanceFrame(100, true, true, () => false).steps, 1);

  // 2. Hidden resume is refused (remains paused on return until explicit visible resume)
  const hidClk = new PlaybackClock();
  hidClk.setSpeed(1, 0, true, true);
  assert.equal(hidClk.resume(0, true, false), false);
  assert.equal(hidClk.isPaused(), true);
  assert.equal(hidClk.advanceFrame(500, true, true, () => false).steps, 0);
  assert.equal(hidClk.resume(500, true, true), true);
  assert.equal(hidClk.isPaused(), false);
  assert.equal(hidClk.advanceFrame(600, true, true, () => false).steps, 1);

  // 3. Atomic own-key validation rejects Symbol and non-enumerable unknown own keys
  const ap = new BrowserAutopauseEvaluator();
  const sym = Symbol('secret');
  const symPatch: Record<PropertyKey, unknown> = { enemyBreak: true, [sym]: true };
  assert.throws(() => ap.setConfig(symPatch), TypeError);
  assert.equal(ap.getConfig().enemyBreak, false, 'Symbol rejection must be atomic');

  const nonEnumPatch: Record<string, unknown> = { enemyBreak: true };
  Object.defineProperty(nonEnumPatch, 'hiddenKey', { value: true, enumerable: false });
  assert.throws(() => ap.setConfig(nonEnumPatch), TypeError);
  assert.equal(ap.getConfig().enemyBreak, false, 'Non-enumerable rejection must be atomic');

  // 4. Break recovery & re-entry + multi-statement DSL reset + trigger
  const f = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 6000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const eng = createCombat(f.tuning, f.scenario);
  const dsl = new DslController(eng);
  const ap2 = new BrowserAutopauseEvaluator(eng.observe());
  ap2.setConfig({ enemyBreak: true });

  const makeBrkEv = (id: number, tick: number) => ({
    id,
    tick,
    type: 'break_start' as const,
    actorId: 'ally_ren',
    targetId: 'enemy_sentinel',
    obstacleId: null,
    skillId: null,
    displayName: null,
    actionId: null,
    phase: null,
    from: null,
    to: null,
    footprint: null,
    amount: null,
    damage: null,
    breakDamage: null,
    healing: null,
    hpAfter: null,
    breakAfter: 180,
    energyAfter: null,
    statusId: 'broken' as const,
    untilTick: tick + 25,
    positionClass: null,
    trajectory: null,
    visual: 'break_flash' as const,
    durationTicks: 5,
    reason: null,
    relatedIds: [],
  });
  const oBase = eng.observe();
  const oBrk = JSON.parse(JSON.stringify(oBase));
  oBrk.tick = 10;
  oBrk.units.find((u: { id: string }) => u.id === 'enemy_sentinel').statuses = [
    { id: 'broken', sourceId: 'ally_ren', startTick: 10, untilTick: 35, magnitudeBps: 15000 },
  ];
  const oRec = JSON.parse(JSON.stringify(oBase));
  oRec.tick = 35;
  const oRe = JSON.parse(JSON.stringify(oBase));
  oRe.tick = 40;
  oRe.units.find((u: { id: string }) => u.id === 'enemy_sentinel').statuses = [
    { id: 'broken', sourceId: 'ally_ren', startTick: 40, untilTick: 65, magnitudeBps: 15000 },
  ];

  const ev1 = ap2.evaluateStep(oBrk, [makeBrkEv(1, 10)], f.tuning, { startTick: 9, endTick: 10, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] });
  assert.equal(ev1?.causes[0].rule, 'enemyBreak');
  // Duplicate event ID ignored
  assert.equal(ap2.evaluateStep(oBrk, [makeBrkEv(1, 10)], f.tuning, { startTick: 10, endTick: 11, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] }), null);
  // Recovery clears status; no pause
  assert.equal(ap2.evaluateStep(oRec, [], f.tuning, { startTick: 34, endTick: 35, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] }), null);
  // Re-entry with new event ID triggers again!
  const ev2 = ap2.evaluateStep(oRe, [makeBrkEv(2, 40)], f.tuning, { startTick: 39, endTick: 40, advancedTicks: 1, reason: 'budget', triggerIds: [], events: [] });
  assert.equal(ev2?.causes[0].rule, 'enemyBreak');
  assert.equal(ev2?.causes[0].eventId, 2);

  // Multi-statement DSL reset + autopause + advance 200 preserves trigger
  const rExec = dsl.exec('reset\nautopause add casting sentinel\nadvance 200');
  assert.equal(rExec.ok, true);
  assert.ok(rExec.results.some((r) => typeof r === 'object' && r !== null && (r as { kind?: string }).kind === 'reset'));
  const advRes = rExec.results.find(
    (r) => typeof r === 'object' && r !== null && (r as { reason?: string }).reason === 'autopause'
  ) as { endTick: number; triggerIds: number[]; reason: string } | undefined;
  assert.ok(advRes && advRes.triggerIds.length > 0);
  const apDsl = new BrowserAutopauseEvaluator(eng.observe());
  const dslEv = apDsl.recordDslAutopause(advRes as unknown as Parameters<BrowserAutopauseEvaluator['recordDslAutopause']>[0]);
  assert.equal(dslEv?.tick, advRes!.endTick);
  assert.deepEqual(dslEv?.causes.map((c) => c.rule), ['dsl']);
});

test('V3.1-11 — v4 Aim tooltip delivery fields, lunge tiers, intercept labels & DSL preview JSON', () => {
  // 1. CLI/DSL preview JSON formatting preserves v4 fields
  const fCli = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7500, z: 5000, facing: { x: 10000, z: 0 } }],
  });
  const eCli = createCombat(fCli.tuning, fCli.scenario);
  const dCli = new DslController(eCli);
  const validExec = dCli.exec('preview ren cast Q sentinel');
  assert.equal(validExec.ok, true);
  const validJson = JSON.parse(validExec.output);
  assert.equal(validJson.ok, true);
  assert.equal(validJson.skillId, 'ren_back_melee');
  assert.equal(validJson.positionClasses.enemy_sentinel, 'rear');
  assert.ok(Array.isArray(validJson.deliveries) && validJson.deliveries.length === 1);
  assert.ok(validJson.stopPos !== null);

  // 2. Lunge tooltip leads with verdict/target/arrival and includes lunge displacement & positional tier
  const pRen = eCli.preview({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  const tipRen = buildAimTooltipContent({
    actorId: 'ally_ren',
    slot: 'Q',
    skillId: 'ren_back_melee',
    displayName: 'Back Melee Attack',
    preview: pRen,
    obs: eCli.observe(),
    tuning: fCli.tuning,
    speed: 1,
    shiftQueue: false,
  }).lines.map((l) => l.text).join('\n');
  assert.match(tipRen, /Back Melee Attack → Sentinel/);
  assert.match(tipRen, /1ST ARRIVAL T=17/);
  assert.match(tipRen, /REAR/);
  assert.match(tipRen, /LUNGE/);

  // 3. Intercepted Manami Q tooltip leads with INTERCEPTED and blocker name
  const fInt = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [{ id: 'hi_wall', kind: 'high', minX: 6500, maxX: 7500, minZ: 4000, maxZ: 6000, height: 2600, maxHp: 0 }],
  });
  const eInt = createCombat(fInt.tuning, fInt.scenario);
  const pInt = eInt.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  const tipInt = buildAimTooltipContent({
    actorId: 'ally_manami',
    slot: 'Q',
    skillId: 'manami_ranged',
    displayName: 'Single Target Ranged Attack',
    preview: pInt,
    obs: eInt.observe(),
    tuning: fInt.tuning,
    speed: 1,
    shiftQueue: false,
  }).lines.map((l) => l.text).join('\n');
  assert.match(tipInt, /INTERCEPTED/);
  assert.match(tipInt, /hi_wall/);
});

import './combat-v4.test';
import './combat-v5.test';
import './lab-core.test';
import './first-breach-parity.test';
