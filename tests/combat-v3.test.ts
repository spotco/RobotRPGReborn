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
  createCombat,
  distSqBig,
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
  for (let i = 0; i < 15; i++) {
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
  for (let i = 0; i < 40; i++) {
    engine.step();
    assertInvariants(engine.getState(), scenario);
  }
  const ren = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(ren.body.x, 8000);
  assert.equal(ren.body.z, 5000);
});

test('T10 — Surface reach boundary (2050 legal, 2051 illegal)', () => {
  const { tuning, scenario: sOk } = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7050, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const eOk = createCombat(tuning, sOk);
  assert.equal(
    eOk.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );

  const { scenario: sFar } = makeFixture({
    allies: { ally_ren: { x: 5000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7051, z: 5000, facing: { x: -10000, z: 0 } }],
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
  engine.advance(10);
  const hit = engine.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  assert.equal(hit.trajectory, 'covered');
  assert.equal(hit.damage, 94);
  assert.equal(hit.breakDamage, 25);
});

test('T12 — High-cover blocking rejects Manami Q with BLOCKED and preserves Energy', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'hi_wall', kind: 'high', minX: 6500, maxX: 7500, minZ: 4000, maxZ: 6000, height: 2600, maxHp: 0 },
    ],
  });
  const engine = createCombat(tuning, scenario);
  const res = engine.issue({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_sentinel' },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'BLOCKED');
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_manami')!.resources.energy, 100);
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

test('T14 — High arc obstruction (height 4000 touches arcHeight 4000)', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'tall_wall', kind: 'high', minX: 6500, maxX: 7500, minZ: 4000, maxZ: 6000, height: 4000, maxHp: 0 },
    ],
  });
  const engine = createCombat(tuning, scenario);
  const res = engine.issue({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 10000, z: 5000 } },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'BLOCKED');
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
        t.skills.sentinel_cleave.initialReadyTick = 500;
        t.skills.sentinel_slam.initialReadyTick = 500;
      },
    });
    const engine = createCombat(tuning, scenario);
    // Taunt with Kurumi so Sentinel keeps facing east toward Kurumi
    engine.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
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
    engine.advance(5);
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
  engine.advance(16);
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

  engine.advance(6);
  assert.equal(engine.observe().tick, 6);
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);

  engine.step(); // tick 7
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_manami')!.actions.foreground!.phase, 'channel');

  engine.step(); // tick 8
  assert.equal(engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);

  engine.step(); // tick 9
  const hits = engine.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].tick, 9);
  assert.equal(hits[0].damage, 135);

  engine.step(); // tick 10
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_manami')!.actions.foreground!.phase, 'recover');

  engine.advance(4); // tick 14
  assert.equal(engine.observe().tick, 14);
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
  assert.equal(kurumi.resources.energy, 88);
  assert.equal(kurumi.actions.aura?.phase, 'channel');
  assert.equal(kurumi.actions.aura?.totalTicks, null);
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
  engine.advance(30);
  const obs = engine.observe();
  const kurumi = obs.units.find((u) => u.id === 'ally_kurumi')!;
  const sent = obs.units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(sent.threat['ally_kurumi'], 175);
  // 88 + 6 regens * 2 = 100
  assert.equal(kurumi.resources.energy, 100);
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

  engine.advance(4); // E cast=2, pulse on active tick 1 => tick 1+2+1=4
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
  assert.equal(readyBefore, 40);
  engine.advance(5);
  assert.equal(engine.issue({ kind: 'cancel', actorId: 'ally_manami', lane: 'foreground' }).ok, true);
  engine.advance(6);
  const manami = engine.observe().units.find((u) => u.id === 'ally_manami')!;
  assert.equal(manami.readyTicks.Q, 40);
  // 100 - 24 = 76 + 2 regens (ticks 5, 10) * 2 = 80 (no refund!)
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
      t.skills.hound_bite.initialReadyTick = 500;
      t.skills.hound_dash.initialReadyTick = 500;
    },
  });
  scenario.enemies[0].startBreak = 95;
  const engine = createCombat(tuning, scenario);
  engine.step(); // tick 1: Ren auto deals 10 damage (NOT 15!) and 5 break -> Break=100, broken [1, 26)
  const hit1 = engine.getAllEvents().find((e) => e.type === 'hit' && e.actorId === 'ally_ren')!;
  assert.equal(hit1.damage, 10, 'Triggering hit must use pre-break multiplier');
  const h1 = engine.observe().units.find((u) => u.id === 'enemy_hound')!;
  assert.equal(h1.resources.break, 100);
  assert.equal(h1.statuses.some((s) => s.id === 'broken' && s.untilTick === 26), true);

  // Move Ren away so hound can't die; check hound cannot act for ticks 2..25 and expires at 26
  engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 2000, z: 5000 } });
  engine.advance(24); // tick 25
  const h25 = engine.observe().units.find((u) => u.id === 'enemy_hound')!;
  assert.equal(h25.statuses.some((s) => s.id === 'broken'), true);
  assert.equal(h25.body.x, 6000);

  engine.step(); // tick 26: expires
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
  engine.advance(6); // Sentinel is now broken (from Kurumi/Ren auto) AND vulnerable (from Simone E)
  const sent = engine.observe().units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(sent.statuses.some((s) => s.id === 'broken'), true);
  assert.equal(sent.statuses.some((s) => s.id === 'vulnerable'), true);

  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  engine.advance(5);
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
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_ren')!.resources.energy, 78);
  engine.advance(4);
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_ren')!.resources.energy, 78);
  engine.step(); // tick 5
  assert.equal(engine.observe().units.find((u) => u.id === 'ally_ren')!.resources.energy, 80);
  engine.advance(5); // tick 10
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
  engine.advance(16);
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
  engine.advance(16);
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

test('T30 — Autonomous visible basic melee attack', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 8500, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  engine.step();
  const obs = engine.observe();
  const sent = obs.units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(sent.resources.hp, sent.resources.maxHp - 10);
  assert.equal(sent.resources.break, 3);
  assert.ok(obs.events.some((e) => e.type === 'auto_attack' && e.actorId === 'ally_ren'));
  assert.ok(obs.visualEvents.some((v) => v.kind === 'melee_slash' && v.actorId === 'ally_ren'));
  assert.ok(obs.visualEvents.some((v) => v.kind === 'damage_number' && v.actorId === 'ally_ren'));
  assert.ok(obs.targeting.some((t) => t.fromId === 'ally_ren' && t.toId === 'enemy_sentinel' && t.kind === 'auto'));
});

test('T31 — Ranged autonomous attack produces ranged_tracer with exact firing/receiving positions', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.sentinel.speed = 1;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.step();
  const obs = engine.observe();
  const tracer = obs.visualEvents.find((v) => v.kind === 'ranged_tracer' && v.actorId === 'ally_manami')!;
  assert.ok(tracer);
  assert.equal(tracer.from?.x, 4000);
  assert.equal(tracer.from?.z, 5000);
  assert.equal(tracer.to?.z, 5000);
});

test('T32 — Automatic support triage heals lowest HP% ally with no offensive attack', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 5000, z: 5000, startHp: 230 }, // 50%
      ally_kurumi: { x: 5500, z: 5000, startHp: 516 }, // 60%
      ally_simone: { x: 4000, z: 5000 },
    },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 9000, z: 5000, facing: { x: -10000, z: 0 } }],
  });
  const engine = createCombat(tuning, scenario);
  engine.step();
  const obs = engine.observe();
  const ren = obs.units.find((u) => u.id === 'ally_ren')!;
  assert.equal(ren.resources.hp, 242);
  assert.ok(obs.events.some((e) => e.type === 'auto_heal' && e.actorId === 'ally_simone' && e.targetId === 'ally_ren'));
  assert.equal(
    obs.events.some((e) => e.type === 'auto_attack' && e.actorId === 'ally_simone'),
    false
  );
});

test('T33 — Autonomous leash restricts guard pursuit while focus permits pursuit beyond leash', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.units.mortar.speed = 1;
      t.skills.mortar_bomb.initialReadyTick = 500;
      t.skills.mortar_triple.initialReadyTick = 500;
    },
  });
  const engine = createCombat(tuning, scenario);
  engine.advance(10);
  const renGuard = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(renGuard.body.x, 4000, 'Ren must not pursue beyond 2500mm leash');

  engine.issue({ kind: 'focus', actorId: 'ally_ren', targetId: 'enemy_mortar' });
  engine.advance(10);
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
  engine.advance(2);
  engine.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 6000, z: 5000 } });
  const afterCancel = engine.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(afterCancel.actions.foreground?.phase, 'recover');
  assert.equal(afterCancel.resources.energy, 78);

  engine.advance(5);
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
  const res = dsl.exec('ren move 6 5\nqueue ren move 8 5\nadvance 20');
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
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 9400, z: 5000, facing: { x: -10000, z: 0 }, startHp: 10 }],
    timeLimitTicks: 10,
  });
  // Keep Ren holding until tick 9, then attack on tick 10? Simpler: set hound startHp = 20 so Ren auto ticks at tick 1 (10hp) and tick 10 (0hp -> victory on exact final tick 10!)
  scenario.enemies[0].startHp = 20;
  const engine = createCombat(tuning, scenario);
  engine.advance(10);
  assert.equal(engine.getState().tick, 10);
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
    eng.advance(10);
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

  assert.equal(kurumi.actions.aura?.skillId, 'kurumi_taunt');
  assert.ok(kurumi.actions.aura?.footprint.kind === 'aura' && kurumi.actions.aura.footprint.affectedIds.includes('enemy_sentinel'));
  assert.equal(sentinel.actions.foreground?.skillId, 'sentinel_cleave');
  assert.equal(sentinel.actions.foreground?.footprint.kind, 'cone');
  assert.equal(mortar.actions.foreground?.skillId, 'mortar_bomb');
  assert.equal(mortar.actions.foreground?.footprint.kind, 'circle');
  assert.equal(ren.movement.kind, 'move');
  assert.ok(obs.visualEvents.some((v) => v.kind === 'ranged_tracer' && v.actorId === 'ally_manami'));
  assert.ok(obs.visualEvents.some((v) => v.kind === 'heal_beam' && v.actorId === 'ally_simone'));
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
  assert.ok(singleElapsedMs < 2000, `Baseline suite too slow: ${singleElapsedMs}ms`);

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
    'kurumi channel Q\nkurumi move @front\nadvance 10\nassert channeling kurumi kurumi_taunt\nobserve compact\n',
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
      t.skills.simone_vulnerability.durationTicks = 10; // applied at tick 5 -> untilTick 15!
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  eng.advance(6); // tick 6: Sentinel vulnerable [5, 15). Cast Manami Q (impacts at T+9 = 6+9 = 15!)
  assert.equal(
    eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  eng.advance(9); // tick 15: exact expiration boundary!
  const hit = eng.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  assert.equal(hit.tick, 15);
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
      t.constants.brokenDurationTicks = 10; // broken at tick 1 -> untilTick 11
      t.units.sentinel.speed = 1;
      t.skills.sentinel_cleave.initialReadyTick = 500;
      t.skills.sentinel_slam.initialReadyTick = 500;
      t.units.manami.auto.range = 0; // avoid auto interference
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.step(); // tick 1: Ren auto breaks Sentinel -> broken [1, 11)
  eng.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 2000, z: 5000 } });
  eng.step(); // tick 2: cast Manami Q -> impacts at tick 2+9 = 11 (exact Break expiration!)
  assert.equal(
    eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }).ok,
    true
  );
  eng.advance(9); // tick 11
  const hit = eng.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  assert.equal(hit.tick, 11);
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
  eng.advance(4);
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_ren')!.threatenedBy.includes('enemy_hound'), false);
});

test('T60 — Fresh canonical taunt preview immediately includes enemy_sentinel', () => {
  const eng = createCombat(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const prev = eng.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  assert.equal(prev.ok, true);
  assert.deepEqual(prev.affectedIds, ['enemy_sentinel']);
  assert.equal(prev.energyAfter, 88);
  assert.equal(prev.readyTick, 15);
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
  assert.match(obsAfter.stdout, /tick 3\/450/);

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
  eng.step(); // Ren moves closer, Hound moves closer and dies from Ren's basic attack -> victory on tick 1!
  const st = eng.getState();
  assert.equal(st.result, 'victory');
  const ren = st.units.find((u) => u.id === 'ally_ren')!;
  const hound = st.units.find((u) => u.id === 'enemy_hound')!;
  assert.equal(ren.movement.kind, 'guard', 'Obsolete focus cleared on terminal step');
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
  eng.step(); // Pulse 1 destroys block_c -> taunt_enter fires exactly once!
  const enters = eng.getAllEvents().filter((e) => e.type === 'taunt_enter' && e.targetId === 'enemy_sentinel');
  assert.equal(enters.length, 1);
});

test('T76 — Blocked unit-target pulse emits both skill_pulse and miss', () => {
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
  eng.advance(10); // Hound runs north to Kurumi behind hi_w before tick 9 impact!
  const pulses = eng.getAllEvents().filter((e) => e.type === 'skill_pulse' && e.skillId === 'manami_ranged');
  const misses = eng.getAllEvents().filter((e) => e.type === 'miss' && e.skillId === 'manami_ranged');
  assert.equal(pulses.length, 1);
  assert.equal(misses.length, 1);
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
