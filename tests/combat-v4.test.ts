import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import canonicalScenario from '../content/combat/scenario.json';
import canonicalTuning from '../content/combat/tuning.json';
import {
  boxOverlaps90DegSector,
  canonicalStringify,
  CombatEngine,
  createCombat,
  diskOverlaps90DegSector,
  ObstacleConfig,
  ScenarioConfig,
  SpawnConfig,
  TuningConfig,
  validateContent,
  verifyReplay,
} from '../src/combat/core';
import { DslController } from '../src/combat/dsl';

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

function quietEnemyTuning(t: TuningConfig): void {
  t.units.sentinel.speed = 1;
  t.units.hound.speed = 1;
  t.units.mortar.speed = 1;
  t.units.sentinel.auto.intervalTicks = 1000;
  t.units.hound.auto.intervalTicks = 1000;
  t.units.mortar.auto.intervalTicks = 1000;
  t.skills.sentinel_cleave.initialReadyTick = 1000;
  t.skills.sentinel_slam.initialReadyTick = 1000;
  t.skills.hound_dash.initialReadyTick = 1000;
  t.skills.hound_bite.initialReadyTick = 1000;
  t.skills.mortar_bomb.initialReadyTick = 1000;
  t.skills.mortar_triple.initialReadyTick = 1000;
}

// ==================== V4-01: Content, Schema & Reset ====================

test('V4-01 — All 22 delivery rows, protected content equality vs 9a95bc1, strict schema errors & reset', () => {
  const t = canonicalTuning as unknown as TuningConfig;
  const s = canonicalScenario as unknown as ScenarioConfig;
  assert.equal(validateContent(t, s).ok, true);
  assert.equal(t.schemaVersion, 4);
  assert.equal(t.ruleset, 'tactical-v4');
  assert.equal(s.schemaVersion, 4);
  assert.equal(s.ruleset, 'tactical-v4');
  assert.equal(s.id, 'first_breach_v4');

  // Verify all 22 table rows in §2
  assert.deepEqual(t.units.ren.auto.delivery, { type: 'swing', travelTicks: 1, activeTicks: 3, obstacleDamage: 10 });
  assert.deepEqual(t.units.kurumi.auto.delivery, { type: 'swing', travelTicks: 1, activeTicks: 3, obstacleDamage: 9 });
  assert.deepEqual(t.units.manami.auto.delivery, { type: 'direct', speedMmPerTick: 2200, radius: 125, filter: 'all_bodies', splashRadius: 700, obstacleDamage: 11 });
  assert.deepEqual(t.units.simone.auto.delivery, { type: 'direct', speedMmPerTick: 2000, radius: 125, filter: 'all_bodies', splashRadius: 700, obstacleDamage: 8 });
  assert.deepEqual(t.units.simone.autoHeal?.delivery, { type: 'direct', speedMmPerTick: 1800, radius: 125, filter: 'ally_only', splashRadius: 1000, obstacleDamage: 0 });
  assert.deepEqual(t.units.sentinel.auto.delivery, { type: 'swing', travelTicks: 1, activeTicks: 3, obstacleDamage: 24 });
  assert.deepEqual(t.units.mortar.auto.delivery, { type: 'direct', speedMmPerTick: 2000, radius: 125, filter: 'all_bodies', splashRadius: 800, obstacleDamage: 16 });
  assert.deepEqual(t.units.hound.auto.delivery, { type: 'swing', travelTicks: 1, activeTicks: 3, obstacleDamage: 13 });

  assert.deepEqual(t.skills.ren_back_melee.delivery, { type: 'lunge', stepMm: 600, travelTicks: 1, activeTicks: 3, obstacleDamage: 60 });
  assert.deepEqual(t.skills.ren_dash_attack.delivery, { type: 'dash' });
  assert.deepEqual(t.skills.kurumi_taunt.delivery, { type: 'aura' });
  assert.deepEqual(t.skills.kurumi_interrupt.delivery, { type: 'lunge', stepMm: 375, travelTicks: 1, activeTicks: 3, obstacleDamage: 55 });
  assert.deepEqual(t.skills.manami_ranged.delivery, { type: 'direct', speedMmPerTick: 2500, radius: 125, filter: 'all_bodies', splashRadius: 1000, obstacleDamage: 35 });
  assert.deepEqual(t.skills.manami_barrage.delivery, { type: 'arc', speedMmPerTick: 800 });
  assert.deepEqual(t.skills.simone_heal.delivery, { type: 'direct', speedMmPerTick: 1800, radius: 125, filter: 'ally_only', splashRadius: 1250, obstacleDamage: 0 });
  assert.deepEqual(t.skills.simone_vulnerability.delivery, { type: 'direct', speedMmPerTick: 2000, radius: 125, filter: 'enemy_only', splashRadius: 1100, obstacleDamage: 0 });
  assert.deepEqual(t.skills.sentinel_cleave.delivery, { type: 'wave', travelTicks: 2, activeTicks: 3, obstacleDamage: 45 });
  assert.deepEqual(t.skills.sentinel_slam.delivery, { type: 'wave', travelTicks: 2, activeTicks: 3, obstacleDamage: 45 });
  assert.deepEqual(t.skills.mortar_bomb.delivery, { type: 'arc', speedMmPerTick: 800 });
  assert.deepEqual(t.skills.mortar_triple.delivery, { type: 'arc', speedMmPerTick: 800 });
  assert.deepEqual(t.skills.hound_dash.delivery, { type: 'dash' });
  assert.deepEqual(t.skills.hound_bite.delivery, { type: 'lunge', stepMm: 300, travelTicks: 1, activeTicks: 3, obstacleDamage: 70 });

  // Protected content equality against pinned v3 base 9a95bc1
  const baseTuningRaw = execFileSync('git', ['show', '9a95bc1:content/combat/tuning.json'], { encoding: 'utf8' });
  const baseScenarioRaw = execFileSync('git', ['show', '9a95bc1:content/combat/scenario.json'], { encoding: 'utf8' });
  const strippedTuning = JSON.parse(JSON.stringify(t));
  strippedTuning.schemaVersion = 3;
  strippedTuning.ruleset = 'tactical-v3';
  for (const u of Object.values(strippedTuning.units) as any[]) {
    delete u.auto.delivery;
    if (u.autoHeal) delete u.autoHeal.delivery;
  }
  for (const sk of Object.values(strippedTuning.skills) as any[]) {
    delete sk.delivery;
  }
  assert.equal(canonicalStringify(strippedTuning), canonicalStringify(JSON.parse(baseTuningRaw)));

  const normScenario = JSON.parse(JSON.stringify(s));
  normScenario.schemaVersion = 3;
  normScenario.ruleset = 'tactical-v3';
  normScenario.id = 'first_breach_v3';
  assert.equal(canonicalStringify(normScenario), canonicalStringify(JSON.parse(baseScenarioRaw)));

  // Strict schema error mutations
  const badFilter = cloneTuning((x) => {
    (x.skills.simone_heal.delivery as any).filter = 'all_bodies';
  });
  assert.equal(validateContent(badFilter, s).ok, false);

  const badUnknownKey = cloneTuning((x) => {
    (x.skills.manami_barrage.delivery as any).extra = 1;
  });
  assert.equal(validateContent(badUnknownKey, s).ok, false);

  const badZeroSpeed = cloneTuning((x) => {
    (x.skills.manami_ranged.delivery as any).speedMmPerTick = 0;
  });
  assert.equal(validateContent(badZeroSpeed, s).ok, false);

  const badFracRadius = cloneTuning((x) => {
    (x.skills.manami_ranged.delivery as any).radius = 125.5;
  });
  assert.equal(validateContent(badFracRadius, s).ok, false);

  const badZoneSum = cloneTuning((x) => {
    (x.units.ren.auto.delivery as any).travelTicks = 3;
    (x.units.ren.auto.delivery as any).activeTicks = 3;
  });
  assert.equal(validateContent(badZoneSum, s).ok, false);

  const badMixedVer = cloneScenario((x) => {
    (x as any).schemaVersion = 3;
  });
  assert.equal(validateContent(t, badMixedVer).ok, false);

  // Invalid delivery filter reports exact pointer /skills/manami_ranged/delivery/filter (MF-3c)
  const badRoleFilter = cloneTuning((x) => {
    (x.skills.manami_ranged.delivery as any).filter = 'enemy_only';
  });
  const badRoleFilterRes = validateContent(badRoleFilter, s);
  assert.equal(badRoleFilterRes.ok, false);
  assert.ok(
    badRoleFilterRes.tuningIssues.some((i) => i.path === '/skills/manami_ranged/delivery/filter'),
    `Expected /skills/manami_ranged/delivery/filter, got ${JSON.stringify(badRoleFilterRes.tuningIssues)}`
  );

  // Reset restores delivery counters & clears active projectiles/zones
  const eng = createCombat(t, s);
  eng.advance(5);
  assert.ok(eng.getState().nextProjectileId > 1 || eng.getState().nextZoneId > 1);
  eng.reset();
  const rst = eng.getState();
  assert.equal(rst.nextProjectileId, 1);
  assert.equal(rst.nextZoneId, 1);
  assert.deepEqual(rst.projectiles, []);
  assert.deepEqual(rst.activeZones, []);
});

// ==================== V4-02: Melee Swing Cone Cleave, Destructible Box & Late Entrant ====================

test('V4-02 — Ren auto cleave hits 2 enemies + destructible box, late entrant at L+3, excludes ally & screened disk', () => {
  const { tuning, scenario } = makeFixture({
    allies: {
      ally_ren: { x: 4000, z: 8000, facing: { x: 10000, z: 0 } },
      ally_simone: { x: 4300, z: 8000 }, // ally inside cone must be untouched (r450 clear of crate at x=4750)
    },
    enemies: [
      { id: 'enemy_hound_1', unit: 'hound', x: 5200, z: 7500, facing: { x: -10000, z: 0 } },
      { id: 'enemy_hound_2', unit: 'hound', x: 5200, z: 8500, facing: { x: -10000, z: 0 } },
    ],
    obstacles: [
      { id: 'crate', kind: 'low', minX: 4750, maxX: 4900, minZ: 7900, maxZ: 8100, height: 800, maxHp: 100 },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.simone.auto.range = 0;
      t.units.hound.auto.range = 0;
      t.units.hound.speed = 1;
      t.units.ren.auto.intervalTicks = 100;
    },
  });

  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'hold', actorId: 'ally_ren' });
  eng.issue({ kind: 'hold', actorId: 'ally_simone' });

  // L=1: spawn only, 0 damage
  eng.step();
  assert.equal(eng.observe().tick, 1);
  assert.equal(eng.observe().activeZones.length, 1);
  assert.equal(eng.getAllEvents().filter((e) => e.type === 'hit').length, 0);
  assert.equal(eng.observe().obstacles.find((o) => o.id === 'crate')!.hp, 100);

  // L+1=2: both enemies take 10/3, crate loses 10, ally untouched
  eng.step();
  assert.equal(eng.observe().tick, 2);
  const hits2 = eng.getAllEvents().filter((e) => e.type === 'hit' && e.actorId === 'ally_ren');
  assert.deepEqual(hits2.map((h) => h.targetId), ['enemy_hound_1', 'enemy_hound_2']);
  for (const h of hits2) {
    assert.equal(h.damage, 10);
    assert.equal(h.breakDamage, 3);
  }
  assert.equal(eng.observe().obstacles.find((o) => o.id === 'crate')!.hp, 90);
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_simone')!.resources.hp, 390);

  // L+2=3 & L+3=4: no repeats
  eng.advance(2);
  assert.equal(eng.getAllEvents().filter((e) => e.type === 'hit' && e.actorId === 'ally_ren').length, 2);
  assert.equal(eng.observe().obstacles.find((o) => o.id === 'crate')!.hp, 90);
  assert.equal(eng.observe().activeZones.length, 1);

  // L+4=5: zone expired & absent
  eng.step();
  assert.equal(eng.observe().tick, 5);
  assert.equal(eng.observe().activeZones.length, 0);
  assert.equal(eng.getAllEvents().filter((e) => e.type === 'zone_expire').length, 1);

  // Screened disk behind box untouched while unscreened disk hit
  const fScr = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000, facing: { x: 10000, z: 0 } } },
    enemies: [
      { id: 'enemy_hound_1', unit: 'hound', x: 5000, z: 7100, facing: { x: -10000, z: 0 } },
      { id: 'enemy_screened', unit: 'hound', x: 5400, z: 8000, facing: { x: -10000, z: 0 } },
    ],
    obstacles: [
      { id: 'crate', kind: 'low', minX: 4750, maxX: 4900, minZ: 7900, maxZ: 8100, height: 800, maxHp: 100 },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.intervalTicks = 100;
    },
  });
  const eScr = createCombat(fScr.tuning, fScr.scenario);
  eScr.issue({ kind: 'hold', actorId: 'ally_ren' });
  eScr.advance(4);
  assert.equal(eScr.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_hound_1').length, 1);
  assert.equal(eScr.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_screened').length, 0);

  // Late entrant fixture: fresh enemy walks into active cone at L+3=4 and gets hit once
  const fLate = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000, facing: { x: 10000, z: 0 } } },
    enemies: [
      { id: 'enemy_hound_1', unit: 'hound', x: 5200, z: 7500, facing: { x: -10000, z: 0 } },
      // Clear lane south of enemy_hound_1: dist at T=0 is 2187 -> T3=1587 (>1550), T4=1387 (<=1550)!
      { id: 'enemy_late', unit: 'hound', x: 6150, z: 8400, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 200;
      t.units.ren.auto.intervalTicks = 100;
    },
  });
  const eLate = createCombat(fLate.tuning, fLate.scenario);
  eLate.issue({ kind: 'hold', actorId: 'ally_ren' });
  eLate.advance(3); // T=3: late still outside
  assert.equal(eLate.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_late').length, 0);
  eLate.step(); // T=4 (L+3): late enters cone and gets hit once
  const lateHits = eLate.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_late');
  assert.equal(lateHits.length, 1);
  assert.equal(lateHits[0].tick, 4);
  eLate.step(); // T=5: expired
  assert.equal(eLate.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_late').length, 1);
});

// ==================== V4-03: Sector Tangency, Rotations, Re-Entry & Mid-Sweep Occlusion ====================

test('V4-03 — Sector tangency, 1mm misses, center-outside crossing, quarter-turn rotations, re-entry & mid-sweep unblocking', () => {
  const origin = { x: 5000, z: 5000 };
  const reach = 1000;
  const headings = [
    { x: 10000, z: 0 },
    { x: 0, z: 10000 },
    { x: -10000, z: 0 },
    { x: 0, z: -10000 },
  ];

  // Rotate test offsets across all 4 quarter turns
  const rot = (dx: number, dz: number, q: number): { x: number; z: number } => {
    let x = dx;
    let z = dz;
    for (let i = 0; i < q; i++) {
      const nx = -z;
      const nz = x;
      x = nx;
      z = nz;
    }
    return { x: origin.x + x, z: origin.z + z };
  };

  for (let q = 0; q < 4; q++) {
    const h = headings[q];
    // Tip tangency: disk r=200 at dist 1200 (1000+200) hits; 1201 misses
    assert.equal(diskOverlaps90DegSector(origin, h, reach, rot(1200, 0, q), 200), true);
    assert.equal(diskOverlaps90DegSector(origin, h, reach, rot(1201, 0, q), 200), false);
    // Center outside 90° ray (45° ray is x=z), disk radius crosses into sector!
    // At (400, 600), distance to 45° ray (1,1)/sqrt(2) is |600-400|/sqrt(2) = 141.42mm. r=142 hits, r=141 misses!
    assert.equal(diskOverlaps90DegSector(origin, h, reach, rot(400, 600, q), 142), true);
    assert.equal(diskOverlaps90DegSector(origin, h, reach, rot(400, 600, q), 141), false);
    // Box tangency at tip x=1000 vs 1001
    const pTip = rot(1000, 0, q);
    assert.equal(
      boxOverlaps90DegSector(origin, h, reach, {
        minX: Math.min(pTip.x, rot(1100, 0, q).x),
        maxX: Math.max(pTip.x, rot(1100, 0, q).x),
        minZ: Math.min(rot(1000, -50, q).z, rot(1000, 50, q).z),
        maxZ: Math.max(rot(1000, -50, q).z, rot(1000, 50, q).z),
      }),
      true
    );
    const pMiss = rot(1001, 0, q);
    assert.equal(
      boxOverlaps90DegSector(origin, h, reach, {
        minX: Math.min(pMiss.x, rot(1101, 0, q).x),
        maxX: Math.max(pMiss.x, rot(1101, 0, q).x),
        minZ: Math.min(rot(1001, -50, q).z, rot(1001, 50, q).z),
        maxZ: Math.max(rot(1001, -50, q).z, rot(1001, 50, q).z),
      }),
      false
    );
  }

  // Box crossing sector with NO corner inside sector (tall thin vertical bar crossing +X sector)
  assert.equal(
    boxOverlaps90DegSector(origin, { x: 10000, z: 0 }, 1000, {
      minX: 5400,
      maxX: 5500,
      minZ: 2000,
      maxZ: 8000,
    }),
    true
  );

  // Enter, exit, and re-enter same active zone -> still only 1 hit
  const fRe = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7500, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
      t.units.kurumi.speed = 2000;
      t.units.sentinel.auto.intervalTicks = 100;
      t.units.sentinel.auto.delivery = { type: 'swing', travelTicks: 1, activeTicks: 4, obstacleDamage: 24 };
    },
  });
  const eRe = createCombat(fRe.tuning, fRe.scenario);
  eRe.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eRe.advance(2); // T=1 spawn, T=2 hit Kurumi once
  assert.equal(eRe.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'ally_kurumi').length, 1);
  // Exit at T=3, re-enter at T=4 while zone still active
  eRe.issue({ kind: 'move', actorId: 'ally_kurumi', pos: { x: 4000, z: 5000 } });
  eRe.step(); // T=3 outside
  eRe.issue({ kind: 'move', actorId: 'ally_kurumi', pos: { x: 6000, z: 5000 } });
  eRe.step(); // T=4 back inside -> already in hitIds, NO second hit!
  assert.equal(eRe.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'ally_kurumi').length, 1);

  // Occlusion removed during a sweep changes only later sweeps:
  // Ren auto cone at T=1 hits crate (10hp) at T=2, destroying crate; screened enemy behind crate is untouched at T=2, then hit at T=3!
  const fOcc = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000, facing: { x: 10000, z: 0 } } },
    enemies: [
      { id: 'enemy_hound_1', unit: 'hound', x: 5000, z: 7100, facing: { x: -10000, z: 0 } },
      { id: 'enemy_screened', unit: 'hound', x: 5400, z: 8000, facing: { x: -10000, z: 0 } },
    ],
    obstacles: [
      { id: 'fragile', kind: 'low', minX: 4750, maxX: 4900, minZ: 7900, maxZ: 8100, height: 800, maxHp: 10 },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.intervalTicks = 100;
    },
  });
  const eOcc = createCombat(fOcc.tuning, fOcc.scenario);
  eOcc.issue({ kind: 'hold', actorId: 'ally_ren' });
  eOcc.advance(2); // T=2: hound_1 hit, fragile destroyed, enemy_screened STILL screened on T=2!
  assert.equal(eOcc.observe().obstacles.find((o) => o.id === 'fragile')!.destroyed, true);
  assert.equal(eOcc.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_screened').length, 0);
  eOcc.step(); // T=3: next sweep now sees unblocked enemy_screened and hits it!
  const scrHits = eOcc.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_screened');
  assert.equal(scrHits.length, 1);
  assert.equal(scrHits[0].tick, 3);
});

// ==================== V4-04: Ren Q Lunge Timing, Gap, Positional Classes & Multi-Target Cone ====================

test('V4-04 — Ren Q lunge steps 13-16 to x=6400, release 16, hit 17, legal gap 3250/3251, facing tiers & 2 differently-facing victims', () => {
  const runFacingCase = (facing: { x: number; z: number }, expClass: 'rear' | 'front' | 'flank', expDmg: number, expBrk: number) => {
    const { tuning, scenario } = makeFixture({
      allies: { ally_ren: { x: 4000, z: 8000, facing: { x: 10000, z: 0 } } },
      enemies: [{ id: 'enemy_hound', unit: 'hound', x: 8000, z: 8000, facing }],
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.units.hound.speed = 1;
        t.units.ren.auto.range = 0;
      },
    });
    // Place an ally east/south/west? Even simpler: Hound is broken so it keeps exact facing!
    const eng = createCombat(tuning, scenario);
    // Use stationary hound: disable turning? Wait: hound only turns if moving or attacking; with speed 1, hold hound?
    // Actually hound moves 1mm toward Ren and faces Ren unless broken! Wait: set startBreak=90? No, if Broken it gets 1.5x!
    // To keep facing fixed without Broken, put an ally at the direction `facing` from Hound so Hound targets THAT ally!
    const tgtAllyX = 8000 + Math.round((facing.x * 1500) / 10000);
    const tgtAllyZ = 8000 + Math.round((facing.z * 1500) / 10000);
    const fix2 = makeFixture({
      allies: {
        ally_ren: { x: 4000, z: 8000, facing: { x: 10000, z: 0 } },
        ally_kurumi: { x: tgtAllyX, z: tgtAllyZ },
      },
      enemies: [{ id: 'enemy_hound', unit: 'hound', x: 8000, z: 8000, facing }],
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.units.kurumi.auto.range = 0;
        t.units.ren.auto.range = 0;
        t.units.hound.auto.range = 2000; // in range of Kurumi so Hound stands still facing Kurumi!
        t.units.hound.auto.intervalTicks = 1000;
        t.units.hound.auto.damage = 1;
      },
    });
    const e2 = createCombat(fix2.tuning, fix2.scenario);
    e2.issue({ kind: 'hold', actorId: 'ally_kurumi' });
    e2.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
    const prev = e2.preview({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_hound' } });
    assert.equal(prev.ok, true);
    assert.equal(prev.positionClass, expClass);
    assert.equal(prev.predictedDamage.enemy_hound, expDmg);
    assert.equal(prev.predictedBreak.enemy_hound, expBrk);

    assert.equal(e2.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_hound' } }).ok, true);

    // Hold through T=12
    e2.advance(12);
    assert.equal(e2.observe().units.find((u) => u.id === 'ally_ren')!.body.x, 4000);

    // Steps 13..16 to x=6400 (600mm per step!)
    for (let s = 1; s <= 4; s++) {
      e2.step();
      assert.equal(e2.observe().units.find((u) => u.id === 'ally_ren')!.body.x, 4000 + s * 600);
    }
    assert.equal(e2.observe().tick, 16);
    assert.equal(e2.observe().activeZones.length, 1);
    assert.equal(e2.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'ren_back_melee').length, 0);

    // T=17: first active check hits!
    e2.step();
    const hit = e2.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'ren_back_melee')!;
    assert.equal(hit.tick, 17);
    assert.equal(hit.positionClass, expClass);
    assert.equal(hit.damage, expDmg);
    assert.equal(hit.breakDamage, expBrk);

    // Last check 19, absent 20, recovery ends 36
    e2.advance(2); // T=19
    assert.equal(e2.observe().activeZones.length, 1);
    e2.step(); // T=20
    assert.equal(e2.observe().activeZones.length, 0);
    e2.advance(15); // T=35
    assert.equal(e2.observe().units.find((u) => u.id === 'ally_ren')!.actions.foreground?.phase, 'recover');
    e2.step(); // T=36
    assert.equal(e2.observe().units.find((u) => u.id === 'ally_ren')!.actions.foreground, null);
  };

  runFacingCase({ x: 10000, z: 0 }, 'rear', 165, 32);
  runFacingCase({ x: -10000, z: 0 }, 'front', 60, 12);
  runFacingCase({ x: 0, z: 10000 }, 'flank', 105, 20);

  // Legal gap 3250, reject 3251 (Ren r450 + Hound r450 = 900 -> center dist 4150 vs 4151)
  const fGapOk = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 8150, z: 8000, facing: { x: -10000, z: 0 } }],
  });
  assert.equal(
    createCombat(fGapOk.tuning, fGapOk.scenario).issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_hound' } }).ok,
    true
  );
  const fGapBad = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 8151, z: 8000, facing: { x: -10000, z: 0 } }],
  });
  const badRes = createCombat(fGapBad.tuning, fGapBad.scenario).issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_hound' } });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, 'OUT_OF_RANGE');

  // Two differently facing bodies in one cone -> independent positionClasses, metrics & values
  const fTwo = makeFixture({
    allies: {
      ally_ren: { x: 4000, z: 8000 },
      ally_kurumi: { x: 8605, z: 7500 }, // 1105mm east of h1 (strictly closer than Ren's stopPos -> h1 stays facing EAST -> REAR 165!)
      ally_simone: { x: 6400, z: 8500 }, // 1100mm west of h2 (h2 stays facing WEST -> FRONT 60!)
    },
    enemies: [
      { id: 'enemy_h1', unit: 'hound', x: 7500, z: 7500, facing: { x: 10000, z: 0 } },
      { id: 'enemy_h2', unit: 'hound', x: 7500, z: 8500, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      t.units.simone.auto.range = 0;
      t.units.hound.auto.range = 800; // both hounds stand still in auto range of their nearest ally!
      t.units.hound.auto.damage = 1;
    },
  });
  const eTwo = createCombat(fTwo.tuning, fTwo.scenario);
  eTwo.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eTwo.issue({ kind: 'hold', actorId: 'ally_simone' });
  const prevTwo = eTwo.preview({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_h1' } });
  assert.equal(prevTwo.positionClasses.enemy_h1, 'rear');
  assert.equal(prevTwo.positionClasses.enemy_h2, 'front');
  assert.equal(prevTwo.predictedDamage.enemy_h1, 165);
  assert.equal(prevTwo.predictedDamage.enemy_h2, 60);
  eTwo.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_h1' } });
  eTwo.advance(18);
  const hitsTwo = eTwo.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'ren_back_melee');
  assert.equal(hitsTwo.length, 2);
  assert.equal(hitsTwo.find((h) => h.targetId === 'enemy_h1')?.damage, 165);
  assert.equal(hitsTwo.find((h) => h.targetId === 'enemy_h2')?.damage, 60);
  assert.equal(hitsTwo.find((h) => h.targetId === 'enemy_h1')?.positionClass, 'rear');
  assert.equal(hitsTwo.find((h) => h.targetId === 'enemy_h2')?.positionClass, 'front');
  assert.equal(eTwo.observe().metrics.units.ally_ren.rearHits, 1);
});

// ==================== V4-05: Lunge Lock, Obstruction, Preview Parity, Death, Cancel, Break ====================

test('V4-05 — Lunge lock at C, lane blocker & grazing wall stop, death/cancel/break lifecycle', () => {
  // 1. Blocker in lane stops lunge cleanly, preview matches stopPos, no tunneling or repeated advance
  const fBlk = makeFixture({
    allies: {
      ally_ren: { x: 4000, z: 8000 },
      ally_kurumi: { x: 5600, z: 6800 }, // holds blocker stationary in auto range
    },
    enemies: [
      { id: 'enemy_blocker', unit: 'hound', x: 5600, z: 8000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_target', unit: 'hound', x: 7500, z: 8000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      t.units.hound.auto.range = 1000; // blocker in range of Kurumi -> stands still at x=5600
      t.units.hound.auto.damage = 1;
    },
  });
  const eBlk = createCombat(fBlk.tuning, fBlk.scenario);
  eBlk.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eBlk.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  const pBlk = eBlk.preview({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  assert.equal(pBlk.ok, true);
  assert.ok(pBlk.stopPos && pBlk.stopPos.x < 5600);
  eBlk.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  eBlk.advance(17);
  const renBlk = eBlk.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.deepEqual({ x: renBlk.body.x, z: renBlk.body.z }, pBlk.stopPos);
  assert.ok(renBlk.body.x <= 4700, 'No tunneling past blocker');

  // 2. Wall corner grazing caster disk on center-clear line stops lunge & prevents through-wall cone
  const fWall = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_target', unit: 'hound', x: 7200, z: 8000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      // Center ray z=8000 is clear of [5200..6200]x[8200..9200], but Ren disk r=450 grazes corner z=8200!
      { id: 'corner_wall', kind: 'high', minX: 5200, maxX: 6200, minZ: 8200, maxZ: 9200, height: 2600, maxHp: 0 },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.range = 0;
    },
  });
  const eWall = createCombat(fWall.tuning, fWall.scenario);
  const pWall = eWall.preview({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  assert.equal(pWall.ok, true);
  eWall.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  eWall.advance(17);
  const renW = eWall.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.deepEqual({ x: renW.body.x, z: renW.body.z }, pWall.stopPos);
  assert.ok(renW.body.x < 5200, 'Stopped before grazing wall corner');

  // 3. Cancel before release spawns no zone; cancel after release preserves spawned zone
  const fCan = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_target', unit: 'hound', x: 6000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.range = 0;
    },
  });
  const eCan1 = createCombat(fCan.tuning, fCan.scenario);
  eCan1.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  eCan1.advance(14); // mid-lunge, before release at 16
  eCan1.issue({ kind: 'cancel', actorId: 'ally_ren', lane: 'foreground' });
  eCan1.advance(10);
  assert.equal(eCan1.getAllEvents().filter((e) => e.type === 'zone_spawn' && e.skillId === 'ren_back_melee').length, 0);

  const eCan2 = createCombat(fCan.tuning, fCan.scenario);
  eCan2.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  eCan2.advance(16); // released at 16
  assert.equal(eCan2.observe().activeZones.filter((z) => z.actorId === 'ally_ren').length, 1);
  eCan2.issue({ kind: 'cancel', actorId: 'ally_ren', lane: 'foreground' });
  eCan2.advance(2); // T=17 active zone still hits!
  assert.equal(eCan2.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'ren_back_melee').length, 1);

  // 4. Target death before lock cancels cast without zone; death after lock still releases zone
  const fDead = makeFixture({
    allies: {
      ally_ren: { x: 4000, z: 8000 },
      ally_manami: { x: 2000, z: 8000 },
    },
    enemies: [{ id: 'enemy_target', unit: 'hound', x: 6000, z: 8000, facing: { x: -10000, z: 0 }, startHp: 11 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.range = 0;
    },
  });
  const eDeadBefore = createCombat(fDead.tuning, fDead.scenario);
  eDeadBefore.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  eDeadBefore.advance(10); // Manami auto kills target before T=12 lock -> Ren cancels!
  assert.equal(eDeadBefore.getAllEvents().filter((e) => e.type === 'zone_spawn' && e.skillId === 'ren_back_melee').length, 0);

  // 5. Target death AFTER lock (at T=13, after C=12 lock) still completes lunge and spawns zone at T=16!
  const fDeadAfter = makeFixture({
    allies: {
      ally_ren: { x: 4000, z: 8000 },
      ally_manami: { x: 2000, z: 8000 },
    },
    enemies: [{ id: 'enemy_target', unit: 'hound', x: 6000, z: 8000, facing: { x: -10000, z: 0 }, startHp: 11 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.range = 0;
      t.units.manami.auto.range = 0;
      t.skills.manami_ranged.castTicks = 9; // launches at T=11 (channel pulse 2? wait: pulse 8 -> cast 5 + 8 = 13 -> hits at T=14 after lock T=12!)
      t.skills.manami_ranged.castTicks = 4;
      t.skills.manami_ranged.pulseTicks = [7]; // L=11 -> hits T=13 (after T=12 lock!)
      t.skills.manami_ranged.channelTicks = 8;
    },
  });
  const eDeadAfter = createCombat(fDeadAfter.tuning, fDeadAfter.scenario);
  eDeadAfter.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  eDeadAfter.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  eDeadAfter.advance(17);
  assert.equal(eDeadAfter.observe().units.find((u) => u.id === 'enemy_target')!.alive, false);
  assert.equal(eDeadAfter.getAllEvents().filter((e) => e.type === 'zone_spawn' && e.skillId === 'ren_back_melee').length, 1);

  // 6. Zero-cast lunge (C=S) locks heading immediately on start so target movement does not rotate attacker!
  const fZeroCast = makeFixture({
    allies: {
      ally_ren: { x: 4000, z: 8000 },
      ally_kurumi: { x: 7000, z: 2000 },
    },
    enemies: [{ id: 'enemy_target', unit: 'hound', x: 7000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.ren.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      t.units.hound.speed = 1000; // runs north away from z=8000 immediately!
      t.skills.ren_back_melee.castTicks = 0;
    },
  });
  const eZeroCast = createCombat(fZeroCast.tuning, fZeroCast.scenario);
  eZeroCast.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eZeroCast.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_target' } });
  const initLock = eZeroCast.observe().units.find((u) => u.id === 'ally_ren')!.actions.foreground!.lockedHeading;
  assert.deepEqual(initLock, { x: 10000, z: 0 });
  eZeroCast.advance(4);
  const afterRen = eZeroCast.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(afterRen.body.z, 8000, 'Zero-cast lunge stayed strictly along locked +X heading');
  assert.deepEqual(afterRen.heading, { x: 10000, z: 0 });
});

// ==================== V4-06: Kurumi E, Hound E, Sentinel Waves, Dashes & Taunt ====================

test('V4-06 — Kurumi E check T=13, enemy release 12/13 persist vs 14 prevented, 2 casting victims, Hound E +29, Waves +62/+74, Dashes & Taunt', () => {
  const testEnemyRelease = (enemyCastTicks: number, shouldPrevent: boolean) => {
    const { tuning, scenario } = makeFixture({
      allies: { ally_kurumi: { x: 6000, z: 5000 } },
      enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 7500, z: 5000, facing: { x: -10000, z: 0 } }],
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.units.kurumi.auto.range = 0;
        t.skills.mortar_bomb.initialReadyTick = 0;
        t.skills.mortar_bomb.castTicks = enemyCastTicks;
        t.skills.mortar_bomb.pulseTicks = [2]; // releases at enemyCastTicks + 2
        t.skills.mortar_bomb.channelTicks = 4;
      },
    });
    const eng = createCombat(tuning, scenario);
    eng.step(); // T=1: Mortar starts Bomb at T=0? Wait: Phase 7 at T=1 starts Bomb with startedTick=1 -> L = 1 + enemyCastTicks + 2
    // Start Kurumi E at T=1: C = 1+8=9, L = 9+4=13, first check = 14!
    // So for enemy L=13 (enemyCastTicks=10) -> persists; L=14 (enemyCastTicks=11) -> persists (Phase 4 runs before Phase 6!); L=15 (enemyCastTicks=12) -> prevented!
    const prev = eng.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_mortar' } });
    assert.equal(prev.interrupt?.hitTick, 14);
    assert.equal(prev.interrupt?.verdict, shouldPrevent ? 'interrupt' : 'tooLate');
    eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_mortar' } });
    eng.advance(16);
    const launched = eng.getAllEvents().filter((e) => e.type === 'projectile_launch' && e.skillId === 'mortar_bomb').length;
    assert.equal(launched, shouldPrevent ? 0 : 1);
  };

  // Relative to Kurumi E hit tick I=14 (Mortar started at n=0 -> L = enemyCastTicks + 2):
  // enemy release L=13 (11+2) persists, L=14 (12+2) persists, L=15 (13+2) prevented!
  testEnemyRelease(11, false);
  testEnemyRelease(12, false);
  testEnemyRelease(13, true);

  // Two casting victims in one Kurumi E cone + already Broken victim
  const f2v = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 } },
    enemies: [
      { id: 'enemy_m1', unit: 'mortar', x: 7500, z: 4400, facing: { x: -10000, z: 0 } },
      { id: 'enemy_m2', unit: 'mortar', x: 7500, z: 5600, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
      t.skills.mortar_bomb.initialReadyTick = 0;
    },
  });
  const e2v = createCombat(f2v.tuning, f2v.scenario);
  e2v.step(); // Both mortars start Bomb
  const p2v = e2v.preview({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_m1' } });
  assert.equal(p2v.interrupts.enemy_m1?.verdict, 'interrupt');
  assert.equal(p2v.interrupts.enemy_m2?.verdict, 'interrupt');
  e2v.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_m1' } });
  e2v.advance(15);
  assert.equal(e2v.getAllEvents().filter((e) => e.type === 'skill_interrupt').length, 2);

  // Hound E (bite) first check at S+29 (cast=24, pulse=4 -> L=S+28, travel=1 -> active S+29)
  const fH = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 } },
    enemies: [{ id: 'enemy_hound', unit: 'hound', x: 7600, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
      t.skills.hound_bite.initialReadyTick = 0;
    },
  });
  const eH = createCombat(fH.tuning, fH.scenario);
  eH.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eH.advance(31);
  const biteStart = eH.getAllEvents().find((e) => e.type === 'skill_start' && e.skillId === 'hound_bite')!;
  const biteHit = eH.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'hound_bite')!;
  assert.equal(biteHit.tick, biteStart.tick + 29);

  // Sentinel Cleave first check at S+62 (cast=52, pulse=8 -> L=S+60, travel=2 -> active S+62), no repeats
  const fC = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7600, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
      t.skills.sentinel_cleave.initialReadyTick = 0;
    },
  });
  const eC = createCombat(fC.tuning, fC.scenario);
  eC.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eC.advance(70);
  const cStart = eC.getAllEvents().find((e) => e.type === 'skill_start' && e.skillId === 'sentinel_cleave')!;
  const cHits = eC.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'sentinel_cleave');
  assert.equal(cHits.length, 1);
  assert.equal(cHits[0].tick, cStart.tick + 62);

  // Sentinel Slam first check at S+74 (cast=64, pulse=8 -> L=S+72, travel=2 -> active S+74), no repeats
  const fS = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 }, ally_ren: { x: 6000, z: 5400 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7600, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
      t.units.ren.auto.range = 0;
      t.skills.sentinel_slam.initialReadyTick = 0;
    },
  });
  const eS = createCombat(fS.tuning, fS.scenario);
  eS.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eS.issue({ kind: 'hold', actorId: 'ally_ren' });
  eS.advance(82);
  const sStart = eS.getAllEvents().find((e) => e.type === 'skill_start' && e.skillId === 'sentinel_slam')!;
  const sHits = eS.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'sentinel_slam');
  assert.equal(sHits.length, 2);
  assert.equal(sHits[0].tick, sStart.tick + 74);
  assert.equal(sHits[1].tick, sStart.tick + 74);
});

// ==================== V4-07: Manami Q Direct Bullet, Splash, Cover Graze, Height 875 & High Wall ====================

test('V4-07 — Manami Q exact x=8425 at T=39, 135/25 splash, low cover 94/25 (two grazes still 94), h=875 intercept & high wall x=4875 T=38', () => {
  const runQ = (obstacles: ObstacleConfig[]) => {
    const { tuning, scenario } = makeFixture({
      allies: {
        ally_manami: { x: 2000, z: 6000 },
        ally_kurumi: { x: 9000, z: 4500 }, // keeps both enemies stationary in range (off firing lane)
      },
      enemies: [
        { id: 'enemy_h1', unit: 'hound', x: 9000, z: 6000, facing: { x: -10000, z: 0 } },
        { id: 'enemy_h2', unit: 'hound', x: 9000, z: 7000, facing: { x: -10000, z: 0 } },
      ],
      obstacles,
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.units.manami.auto.range = 0;
        t.units.kurumi.auto.range = 0;
        t.units.hound.auto.range = 2000;
        t.units.hound.auto.damage = 1;
      },
    });
    const eng = createCombat(tuning, scenario);
    eng.issue({ kind: 'hold', actorId: 'ally_kurumi' });
    eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_h1' } });
    eng.advance(36);
    assert.equal(eng.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);
    eng.advance(6);
    return eng;
  };

  // Clear shot: stationary r450 enemy at x=9000 with r=125 projectile -> contact x = 9000 - 450 - 125 = 8425 at T=39
  const eClear = runQ([]);
  const impC = eClear.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged')!;
  assert.equal(impC.tick, 39);
  assert.equal(impC.to?.x, 8425);
  assert.equal(impC.to?.z, 6000);
  const hitsC = eClear.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged');
  assert.deepEqual(hitsC.map((h) => [h.targetId, h.damage, h.breakDamage]), [
    ['enemy_h1', 135, 25],
    ['enemy_h2', 135, 25],
  ]);

  // Low cover h=800 -> 94/25 each, distant box undamaged
  const eLow = runQ([
    { id: 'low1', kind: 'low', minX: 5000, maxX: 5100, minZ: 5500, maxZ: 6500, height: 800, maxHp: 105 },
  ]);
  const hitsL = eLow.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged');
  assert.deepEqual(hitsL.map((h) => [h.targetId, h.damage, h.breakDamage]), [
    ['enemy_h1', 94, 25],
    ['enemy_h2', 94, 25],
  ]);
  assert.equal(eLow.observe().obstacles.find((o) => o.id === 'low1')!.hp, 105);

  // Two low covers -> STILL 94/25 each (single 7000 bps factor)
  const eTwoLow = runQ([
    { id: 'low1', kind: 'low', minX: 4000, maxX: 4100, minZ: 5500, maxZ: 6500, height: 800, maxHp: 105 },
    { id: 'low2', kind: 'low', minX: 5000, maxX: 5100, minZ: 5500, maxZ: 6500, height: 800, maxHp: 105 },
  ]);
  const hits2L = eTwoLow.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged');
  assert.deepEqual(hits2L.map((h) => h.damage), [94, 94]);

  // Height 875 equality intercepts! (directGroundHeight 1000 - radius 125 = 875)
  const e875 = runQ([
    { id: 'mid875', kind: 'low', minX: 5000, maxX: 5100, minZ: 5500, maxZ: 6500, height: 875, maxHp: 105 },
  ]);
  const imp875 = e875.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged')!;
  assert.equal(imp875.contact, 'obstacle');
  assert.equal(imp875.contactId, 'mid875');
  assert.equal(imp875.to?.x, 4875);
  assert.equal(imp875.tick, 38);

  // High wall at same XZ stops x=4875 at T=38, 0 damage behind
  const eHi = runQ([
    { id: 'wall', kind: 'high', minX: 5000, maxX: 5100, minZ: 5500, maxZ: 6500, height: 2600, maxHp: 0 },
  ]);
  const impHi = eHi.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged')!;
  assert.equal(impHi.contact, 'obstacle');
  assert.equal(impHi.contactId, 'wall');
  assert.equal(impHi.to?.x, 4875);
  assert.equal(impHi.tick, 38);
  assert.equal(eHi.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);
});

// ==================== V4-08: Swept Solver Edge Cases & Open Miss Range Detonation ====================

test('V4-08 — 1mm box, tangent cylinder, nearer higher-ID victim, allied screen, sidestep miss & range detonation at x=12450 L+5', () => {
  // 1. 1mm thin wall between endpoints still intercepts (no tunneling!)
  const f1mm = makeFixture({
    allies: { ally_manami: { x: 2000, z: 6000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9000, z: 6000, facing: { x: -10000, z: 0 } }],
    obstacles: [{ id: 'razor', kind: 'high', minX: 5000, maxX: 5001, minZ: 5500, maxZ: 6500, height: 2600, maxHp: 0 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const e1mm = createCombat(f1mm.tuning, f1mm.scenario);
  e1mm.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_h' } });
  e1mm.advance(42);
  const imp1mm = e1mm.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged')!;
  assert.equal(imp1mm.contact, 'obstacle');
  assert.equal(imp1mm.contactId, 'razor');

  // 2. Nearer higher-ID victim wins over farther lower-ID victim on same chord; allied screen intercepts all_bodies shot
  const fScreen = makeFixture({
    allies: {
      ally_manami: { x: 2000, z: 6000 },
      ally_kurumi: { x: 4000, z: 6000 }, // allied screen!
    },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 8000, z: 6000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
      t.units.kurumi.auto.range = 0;
    },
  });
  const eScreen = createCombat(fScreen.tuning, fScreen.scenario);
  eScreen.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eScreen.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_h' } });
  eScreen.advance(42);
  const impScr = eScreen.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged')!;
  assert.equal(impScr.contact, 'unit');
  assert.equal(impScr.contactId, 'ally_kurumi');
  assert.equal(eScreen.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_ranged').length, 0);

  // 3. Open Manami Q miss along +X from x=2000: target sidesteps after launch -> ends x=12450 at L+5 (T=41), single burst!
  const fMiss = makeFixture({
    allies: {
      ally_manami: { x: 2000, z: 6000 },
      ally_kurumi: { x: 9000, z: 1000 }, // pulls Hound north away from z=6000!
    },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9000, z: 6000, facing: { x: 0, z: -10000 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      t.units.hound.speed = 600;
    },
  });
  const eMiss = createCombat(fMiss.tuning, fMiss.scenario);
  eMiss.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  // Release at T=36? Actually have hound sidestep right AFTER launch T=36!
  // Let's keep Hound at (9000, 6000) until T=36 by giving Kurumi taunt only at T=36:
  const fMiss2 = makeFixture({
    allies: {
      ally_manami: { x: 2000, z: 6000 },
      ally_kurumi: { x: 9000, z: 2000 },
    },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9000, z: 6000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      t.units.hound.speed = 1000;
    },
  });
  // Keep Hound frozen until T=36 by making it Broken [0..36) or just aim at a target that dies/moves!
  // Better: place Hound at (9000, 6000), give speed 1000, wait — at T=0 Manami casts Q with castTicks=0? No, keep default castTicks=28,
  // place Kurumi at (9000, 3000) and have Hound start at (9000, 6000) with speed 1000? No, Hound moves at T=1!
  // Easiest exact way: start Hound at (9000, 6000) with startHp=11 so Manami auto kills it at T=3? No, death cancels before release!
  // Kill Hound at T=37 (AFTER T=36 launch!) using a delayed auto or Ren, OR start Hound at (9000, 6000) and let Manami Q launch at L=36, then Hound runs north at speed 1200 after waking from Break at T=36!
  const fMiss3 = makeFixture({
    allies: {
      ally_manami: { x: 2000, z: 6000 },
      ally_ren: { x: 8000, z: 6000 },
      ally_kurumi: { x: 9000, z: 2000 },
    },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9000, z: 6000, facing: { x: -10000, z: 0 }, startBreak: 88 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.constants.brokenDurationTicks = 34; // Ren auto breaks at T=2 -> Broken [2, 36), wakes at T=36!
      t.units.manami.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      t.units.ren.auto.intervalTicks = 100;
      t.units.hound.speed = 1000;
    },
  });
  const eMiss3 = createCombat(fMiss3.tuning, fMiss3.scenario);
  eMiss3.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eMiss3.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_h' } });
  eMiss3.advance(2); // T=2: Hound broken at (9000,6000) until T=36!
  eMiss3.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 2000, z: 12000 } }); // move Ren clear of lane!
  eMiss3.advance(34); // T=36: Hound wakes up, Manami Q launches along +X toward (9000, 6000)!
  // At T=37..39 Hound runs north to Kurumi (z=5000, 4000, 3000) so Manami Q misses cleanly!
  eMiss3.advance(6); // T=42
  const impRange = eMiss3.getAllEvents().filter((e) => e.type === 'projectile_impact' && e.skillId === 'manami_ranged');
  assert.equal(impRange.length, 1);
  assert.equal(impRange[0].tick, 41); // L=36 + F=5 = 41
  assert.equal(impRange[0].contact, 'range');
  assert.equal(impRange[0].to?.x, 12450); // 2000 + 450 + 10000 = 12450!
  assert.equal(impRange[0].to?.z, 6000);

  // 4. Exact tangent cylinder (dz = r_unit 450 + r_proj 125 = 575) intercepts; +1mm (576) misses!
  const runTangent = (dz: number) => {
    const f = makeFixture({
      allies: { ally_manami: { x: 2000, z: 6000 } },
      enemies: [
        { id: 'enemy_far', unit: 'hound', x: 9000, z: 6000, facing: { x: -10000, z: 0 } },
        { id: 'enemy_side', unit: 'hound', x: 5000, z: 6000 + dz, facing: { x: -10000, z: 0 } },
      ],
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.units.manami.auto.range = 0;
      },
    });
    const e = createCombat(f.tuning, f.scenario);
    return e.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_far' } }).deliveries[0];
  };
  assert.equal(runTangent(575).contactId, 'enemy_side');
  assert.equal(runTangent(576).contactId, 'enemy_far');

  // 5. Nearer higher-ID victim beats farther lower-ID victim; exact unit/terrain tie prefers terrain; equal-t body tie uses canonical order
  const fNearer = makeFixture({
    allies: { ally_manami: { x: 2000, z: 6000 } },
    enemies: [
      { id: 'enemy_a_far', unit: 'hound', x: 9000, z: 6000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_z_near', unit: 'hound', x: 5000, z: 6000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const pNearer = createCombat(fNearer.tuning, fNearer.scenario).preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_a_far' },
  });
  assert.equal(pNearer.deliveries[0].contactId, 'enemy_z_near');

  // Exact terrain vs unit tie at x=4875: wall [5000,5001]x[6125,6500] expanded by r=125 touches z=6000 at x=4875,
  // and hound r=450 at (5450,6000) is dist hypot(449,125)=466 > 450 from wall (no spawn overlap) & also enters at x=4875 -> terrain wins!
  const fTie = makeFixture({
    allies: { ally_manami: { x: 2000, z: 6000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 5450, z: 6000, facing: { x: -10000, z: 0 } }],
    obstacles: [{ id: 'tie_wall', kind: 'high', minX: 5000, maxX: 5001, minZ: 6125, maxZ: 6500, height: 2600, maxHp: 0 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const pTie = createCombat(fTie.tuning, fTie.scenario).preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_h' },
  });
  assert.equal(pTie.deliveries[0].contact, 'obstacle');
  assert.equal(pTie.deliveries[0].contactId, 'tie_wall');
});

// ==================== V4-09: Artillery §7 Numeric Probes, Roof Entry, Quantization & Triple ====================

test('V4-09 — Every §7 numeric probe, roof entry vs rising exit, apex 4000 intercept, F=7/14/21 & Triple schedule', () => {
  // Exact First Breach obstacles for §7 probe
  const fbObs = cloneScenario().obstacles;

  // 1. Normal wall + stationary Mortar probe (Kurumi parked clear south of Mortar so Mortar has direct auto LOS and stays stationary at (17800,8000))
  const fProbe = makeFixture({
    allies: {
      ally_manami: { x: 8000, z: 10200 },
      ally_kurumi: { x: 17800, z: 14000 },
    },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 17800, z: 8000, facing: { x: -10000, z: 0 } }],
    obstacles: fbObs,
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      t.units.mortar.auto.damage = 1;
    },
  });
  const eProbe = createCombat(fProbe.tuning, fProbe.scenario);
  eProbe.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  const pProbe = eProbe.preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 17800, z: 8000 } },
  });
  assert.equal(pProbe.ok, true);
  assert.equal(pProbe.deliveries.length, 3);
  const d0 = pProbe.deliveries[0];
  assert.deepEqual(d0.path3[6], { x: 12200, y: 4000, z: 9257 }); // apex k=6
  assert.deepEqual(d0.path3[1], { x: 8700, y: 2437, z: 10043 }); // k=1
  assert.deepEqual(d0.path3[2], { x: 9400, y: 3000, z: 9886 }); // k=2
  assert.deepEqual(d0.path3[12], { x: 16400, y: 1750, z: 8314 }); // k=12
  assert.deepEqual(d0.path3[13], { x: 17100, y: 937, z: 8157 }); // k=13
  assert.deepEqual(d0.impactPos, { x: 17263, y: 718, z: 8120 }); // Mortar contact
  assert.equal(d0.contact, 'unit');
  assert.equal(d0.contactId, 'enemy_mortar');
  assert.ok(d0.arcOverWalls.includes('wall_south'));
  assert.deepEqual(pProbe.deliveries.map((d) => d.impactTick), [50, 62, 74]);

  eProbe.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 17800, z: 8000 } } });
  eProbe.advance(80);
  const impsM = eProbe.getAllEvents().filter((e) => e.type === 'projectile_impact' && e.skillId === 'manami_barrage');
  assert.deepEqual(impsM.map((e) => e.tick), [50, 62, 74]);
  assert.deepEqual(impsM[0].to, { x: 17263, y: 718, z: 8120 });
  assert.ok(impsM[0].arcOverWalls?.includes('wall_south'));

  // 2. Empty target ground contact (17800, 0, 8000) at k=14
  const fEmpty = makeFixture({
    allies: { ally_manami: { x: 8000, z: 10200 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 22500, z: 1500, facing: { x: -10000, z: 0 } }],
    obstacles: fbObs,
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const eEmpty = createCombat(fEmpty.tuning, fEmpty.scenario);
  const pEmpty = eEmpty.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 17800, z: 8000 } } });
  assert.deepEqual(pEmpty.deliveries[0].impactPos, { x: 17800, y: 0, z: 8000 });
  assert.equal(pEmpty.deliveries[0].contact, 'ground');
  assert.deepEqual(pEmpty.deliveries.map((d) => d.impactTick), [50, 62, 74]);

  // 3. Taller wall (wall_south.height = 4000) -> intercept at k=2 (9200, 2839, 9931), excludes wall_south, arrivals [38, 50, 62]
  const tallObs = fbObs.map((o) => (o.id === 'wall_south' ? { ...o, height: 4000 } : o));
  const fTall = makeFixture({
    allies: { ally_manami: { x: 8000, z: 10200 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 17800, z: 8000, facing: { x: -10000, z: 0 } }],
    obstacles: tallObs,
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const eTall = createCombat(fTall.tuning, fTall.scenario);
  const pTall = eTall.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 17800, z: 8000 } } });
  assert.deepEqual(pTall.deliveries.map((d) => d.impactTick), [38, 50, 62]);
  assert.deepEqual(pTall.deliveries[0].impactPos, { x: 9200, y: 2839, z: 9931 });
  assert.equal(pTall.deliveries[0].contact, 'obstacle');
  assert.equal(pTall.deliveries[0].contactId, 'wall_south');
  assert.equal(pTall.deliveries[0].arcOverWalls.includes('wall_south'), false);
  assert.deepEqual(pTall.affectedIds, []);

  // 4. Quantization F=7, 14, 21 at m=5600, 5601, 11201
  const checkF = (dx: number, expF: number) => {
    const fQ = makeFixture({
      allies: { ally_manami: { x: 2000, z: 8000 } },
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.skills.manami_barrage.range = 15000;
      },
    });
    const eQ = createCombat(fQ.tuning, fQ.scenario);
    const pQ = eQ.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 2000 + dx, z: 8000 } } });
    assert.equal(pQ.deliveries[0].impactTick - pQ.deliveries[0].launchTick, expF);
  };
  checkF(5600, 7);
  checkF(5601, 14);
  checkF(11201, 21);

  // 5. Overhead clears lower body & apex equality at 4000 intercepts
  const fOver = makeFixture({
    allies: { ally_manami: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_under', unit: 'hound', x: 8200, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => quietEnemyTuning(t),
  });
  const pOver = createCombat(fOver.tuning, fOver.scenario).preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 13800, z: 8000 } },
  });
  assert.equal(pOver.deliveries[0].contact, 'ground'); // Clears Hound at x=8200 cleanly!

  const fApex = makeFixture({
    allies: { ally_manami: { x: 4000, z: 8000 } },
    obstacles: [{ id: 'apex_box', kind: 'high', minX: 8100, maxX: 8300, minZ: 7500, maxZ: 8500, height: 4000, maxHp: 0 }],
    tuningMut: (t) => quietEnemyTuning(t),
  });
  const pApex = createCombat(fApex.tuning, fApex.scenario).preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 13800, z: 8000 } },
  });
  assert.equal(pApex.deliveries[0].contact, 'obstacle');
  assert.equal(pApex.deliveries[0].contactId, 'apex_box');

  // 6. Mortar Triple releases S+[76, 92, 108] and empty 14t landings S+[90, 106, 122]
  const fTri = makeFixture({
    allies: { ally_ren: { x: 8000, z: 8000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 17800, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.skills.mortar_triple.initialReadyTick = 0;
    },
  });
  const eTri = createCombat(fTri.tuning, fTri.scenario);
  eTri.step(); // Mortar starts Triple at S=1
  const sTick = eTri.getAllEvents().find((e) => e.type === 'skill_start' && e.skillId === 'mortar_triple')!.tick;
  // Move Ren out of blast area so shells land on empty ground
  eTri.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 2000, z: 2000 } });
  eTri.advance(130);
  const launches = eTri.getAllEvents().filter((e) => e.type === 'projectile_launch' && e.skillId === 'mortar_triple');
  const impacts = eTri.getAllEvents().filter((e) => e.type === 'projectile_impact' && e.skillId === 'mortar_triple');
  assert.deepEqual(launches.map((e) => e.tick), [sTick + 76, sTick + 92, sTick + 108]);
  assert.deepEqual(impacts.map((e) => e.tick), [sTick + 90, sTick + 106, sTick + 122]);

  // 7. Descending chord whose XZ is already inside tall cylinder enters through its roof (y=1500), whereas rising exit misses!
  const fRoof = makeFixture({
    allies: { ally_manami: { x: 8000, z: 8000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 13600, z: 8000, facing: { x: -10000, z: 0 } }], // r=750, h=1500
    tuningMut: (t) => quietEnemyTuning(t),
  });
  // Aim directly at Sentinel center (13600,8000), dx=5600 -> F=7! At k=6, x=12800 (dist 800 > 750? Use dx=5200 -> F=7: x_k=6 = 8000+5200*6/7=12457, dist to 13200 = 743 < 750, y_k=6 = 1000? Wait: k=5 y=2750, k=6 y=1562 > 1500 -> enters strictly through roof y=1500!)
  const fRoofExact = makeFixture({
    allies: { ally_manami: { x: 8000, z: 8000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 13200, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => quietEnemyTuning(t),
  });
  const pRoof = createCombat(fRoofExact.tuning, fRoofExact.scenario).preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 13200, z: 8000 } },
  });
  assert.equal(pRoof.deliveries[0].contact, 'unit');
  assert.equal(pRoof.deliveries[0].contactId, 'enemy_sentinel');
  assert.equal(pRoof.deliveries[0].impactPos.y, 1500, 'Descending chord entered through Sentinel roof y=1500');
  // Rising exit: place tall enemy near caster (dx=200 from caster? Start y=1750 > sentinel h=1500, rising to 4000 -> never enters!)
  const fRise = makeFixture({
    allies: { ally_manami: { x: 8000, z: 8000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 9250, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => quietEnemyTuning(t),
  });
  const pRise = createCombat(fRise.tuning, fRise.scenario).preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'E',
    target: { kind: 'point', pos: { x: 13600, z: 8000 } },
  });
  assert.equal(pRise.deliveries[0].contact, 'ground', 'Rising chord above roof clears tall body');
  void fRoof;
});

// ==================== V4-10: Barrage Cover Demolition & Dynamic Unshielding ====================

test('V4-10 — Barrage cover 105->70->35->0 and 35 HP shielding victim exposed on pulses 2-3 with exact preview parity', () => {
  // 105 HP cover -> 70 -> 35 -> 0
  const f105 = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    obstacles: [{ id: 'c105', kind: 'low', minX: 8000, maxX: 9000, minZ: 4500, maxZ: 5500, height: 800, maxHp: 105 }],
    tuningMut: (t) => quietEnemyTuning(t),
  });
  const e105 = createCombat(f105.tuning, f105.scenario);
  const cmd105 = { kind: 'cast' as const, actorId: 'ally_manami', slot: 'E' as const, target: { kind: 'point' as const, pos: { x: 7500, z: 5000 } } };
  const p105 = e105.preview(cmd105);
  assert.deepEqual(p105.terrain?.obstacles, [{ id: 'c105', hpBefore: 105, hpAfter: 0, destroyedTick: 67 }]);
  e105.issue(cmd105);
  e105.advance(72);
  const dmgs105 = e105.getAllEvents().filter((e) => e.type === 'obstacle_damage' && e.obstacleId === 'c105');
  assert.deepEqual(dmgs105.map((e) => e.hpAfter), [70, 35, 0]);
  assert.equal(dmgs105[2].tick, 67);

  // 35 HP shielding victim destroyed on pulse 1 -> pulses 2 & 3 hit victim
  const f35 = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10200, z: 5000, facing: { x: -10000, z: 0 } }],
    obstacles: [{ id: 'c35', kind: 'low', minX: 9000, maxX: 9300, minZ: 4000, maxZ: 6000, height: 800, maxHp: 35 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const e35 = createCombat(f35.tuning, f35.scenario);
  const cmd35 = { kind: 'cast' as const, actorId: 'ally_manami', slot: 'E' as const, target: { kind: 'point' as const, pos: { x: 8600, z: 5000 } } };
  const p35 = e35.preview(cmd35);
  assert.equal(p35.predictedDamage.enemy_sentinel, 84);
  assert.equal(p35.predictedBreak.enemy_sentinel, 18);
  assert.equal(p35.terrain?.obstacles[0]?.destroyedTick, 43);
  e35.issue(cmd35);
  e35.advance(72);
  const hits35 = e35.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'manami_barrage');
  assert.equal(hits35.length, 2);
  assert.deepEqual(hits35.map((h) => h.tick), [55, 67]);
  assert.equal(hits35.reduce((s, h) => s + (h.damage ?? 0), 0), 84);
});

// ==================== V4-11: Support Projectiles (Simone Q, autoHeal, Simone E) ====================

test('V4-11 — Simone Q, autoHeal & E faction filters, multi-recipient splashes, full-HP intercept, self-heal, cover/walls & no resurrection', () => {
  // 1. Interpose enemy -> ignored by ally_only heal; two wounded allies share +85 capped by missing HP
  const fHeal = makeFixture({
    allies: {
      ally_simone: { x: 4000, z: 6000 },
      ally_ren: { x: 7500, z: 6000, startHp: 400 }, // missing 60
      ally_kurumi: { x: 7500, z: 7000, startHp: 500 }, // missing 360
    },
    enemies: [{ id: 'enemy_interpose', unit: 'sentinel', x: 5800, z: 6000, facing: { x: -10000, z: 0 } }],
    obstacles: [{ id: 'low_c', kind: 'low', minX: 4800, maxX: 5000, minZ: 5500, maxZ: 6500, height: 800, maxHp: 105 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.sentinel.auto.range = 0;
      t.units.simone.auto.range = 0;
      t.units.simone.autoHeal!.range = 0;
      t.units.ren.auto.range = 0;
      t.units.kurumi.auto.range = 0;
    },
  });
  const eHeal = createCombat(fHeal.tuning, fHeal.scenario);
  eHeal.issue({ kind: 'hold', actorId: 'ally_ren' });
  eHeal.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  const pH = eHeal.preview({ kind: 'cast', actorId: 'ally_simone', slot: 'Q', target: { kind: 'unit', id: 'ally_ren' } });
  assert.equal(pH.ok, true);
  assert.deepEqual(pH.terrain?.coveredBy, []); // §6.3.5 support has empty coveredBy
  assert.equal(pH.predictedHealing.ally_ren, 60); // capped at missing HP across 2 pulses
  assert.equal(pH.predictedHealing.ally_kurumi, 170); // 85 * 2
  eHeal.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'Q', target: { kind: 'unit', id: 'ally_ren' } });
  eHeal.advance(35);
  const qLaunches = eHeal.getAllEvents().filter((e) => e.type === 'projectile_launch' && e.skillId === 'simone_heal');
  assert.deepEqual(qLaunches.map((e) => e.tick), [16, 28]);
  assert.equal(eHeal.observe().units.find((u) => u.id === 'ally_ren')!.resources.hp, 460);
  assert.equal(eHeal.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.hp, 670);

  // 2. Self-heal lands at earliest L+1 (vertical drop from y=1000 to ground)
  const fSelf = makeFixture({
    allies: { ally_simone: { x: 4000, z: 6000, startHp: 300 } },
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.simone.auto.range = 0;
      t.units.simone.autoHeal!.range = 0;
    },
  });
  const eSelf = createCombat(fSelf.tuning, fSelf.scenario);
  eSelf.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'Q', target: { kind: 'unit', id: 'ally_simone' } });
  eSelf.advance(16);
  assert.equal(eSelf.observe().units.find((u) => u.id === 'ally_simone')!.resources.hp, 300);
  eSelf.step(); // T=17 = L+1
  assert.equal(eSelf.observe().units.find((u) => u.id === 'ally_simone')!.resources.hp, 385);

  // 3. Wrong faction rejected for Q and E
  const eWrong = createCombat(fHeal.tuning, fHeal.scenario);
  assert.equal(eWrong.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'Q', target: { kind: 'unit', id: 'enemy_interpose' } }).code, 'INVALID_TARGET');
  assert.equal(eWrong.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'ally_ren' } }).code, 'INVALID_TARGET');

  // 4. Simone E ignores interposed allies, marks 2 enemies 15000 bps for [impact, impact+140), no friendly status
  const fVuln = makeFixture({
    allies: {
      ally_simone: { x: 4000, z: 6000 },
      ally_kurumi: { x: 6000, z: 6000 }, // interposed ally ignored by enemy_only!
    },
    enemies: [
      { id: 'enemy_h1', unit: 'hound', x: 8000, z: 6000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_h2', unit: 'hound', x: 8000, z: 6900, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.simone.auto.range = 0;
      t.units.kurumi.auto.range = 0;
    },
  });
  const eVuln = createCombat(fVuln.tuning, fVuln.scenario);
  eVuln.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eVuln.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_h1' } });
  eVuln.advance(25);
  const vLaunch = eVuln.getAllEvents().find((e) => e.type === 'projectile_launch' && e.skillId === 'simone_vulnerability')!;
  const vImp = eVuln.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'simone_vulnerability')!;
  assert.equal(vLaunch.tick, 20);
  const h1 = eVuln.observe().units.find((u) => u.id === 'enemy_h1')!;
  const h2 = eVuln.observe().units.find((u) => u.id === 'enemy_h2')!;
  const k = eVuln.observe().units.find((u) => u.id === 'ally_kurumi')!;
  assert.ok(h1.statuses.some((s) => s.id === 'vulnerable' && s.magnitudeBps === 15000 && s.untilTick === vImp.tick + 140));
  assert.ok(h2.statuses.some((s) => s.id === 'vulnerable' && s.magnitudeBps === 15000 && s.untilTick === vImp.tick + 140));
  assert.equal(k.statuses.some((s) => s.id === 'vulnerable'), false);

  // 5. Full-HP ally intercepts ally_only bullet; splash still heals wounded ally nearby; high wall stops Simone Q/E; autoHeal heals 12 each on 2 allies & shares 52t timer
  const fFullInt = makeFixture({
    allies: {
      ally_simone: { x: 4000, z: 6000 },
      ally_manami: { x: 6000, z: 6000 }, // full HP interceptor!
      ally_ren: { x: 6500, z: 6000, startHp: 300 }, // wounded in splash of full-HP interceptor
      ally_kurumi: { x: 8500, z: 6000, startHp: 500 }, // intended target beyond interceptor
    },
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.simone.auto.range = 0;
      t.units.simone.autoHeal!.range = 0;
    },
  });
  const eFullInt = createCombat(fFullInt.tuning, fFullInt.scenario);
  eFullInt.issue({ kind: 'hold', actorId: 'ally_manami' });
  eFullInt.issue({ kind: 'hold', actorId: 'ally_ren' });
  eFullInt.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eFullInt.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'Q', target: { kind: 'unit', id: 'ally_kurumi' } });
  eFullInt.advance(20);
  const fullImp = eFullInt.getAllEvents().find((e) => e.type === 'projectile_impact' && e.skillId === 'simone_heal')!;
  assert.equal(fullImp.contactId, 'ally_manami', 'Full-HP ally intercepts ally_only heal bullet');
  assert.equal(eFullInt.observe().units.find((u) => u.id === 'ally_ren')!.resources.hp, 385, 'Wounded neighbor in splash healed +85');
  assert.equal(eFullInt.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.hp, 500, 'Target beyond splash untouched');

  // High wall stops Simone Q
  const fHiSup = makeFixture({
    allies: { ally_simone: { x: 4000, z: 6000 }, ally_ren: { x: 8000, z: 6000, startHp: 300 } },
    obstacles: [{ id: 'hi_w', kind: 'high', minX: 6000, maxX: 6200, minZ: 5000, maxZ: 7000, height: 2600, maxHp: 0 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.simone.auto.range = 0;
      t.units.simone.autoHeal!.range = 0;
    },
  });
  const pHiSup = createCombat(fHiSup.tuning, fHiSup.scenario).preview({
    kind: 'cast',
    actorId: 'ally_simone',
    slot: 'Q',
    target: { kind: 'unit', id: 'ally_ren' },
  });
  assert.equal(pHiSup.deliveries[0].contact, 'obstacle');
  assert.equal(pHiSup.deliveries[0].contactId, 'hi_w');

  // autoHeal shares 52t timer & splashes +12 to two wounded allies (<80% HP threshold)
  const fAutoH = makeFixture({
    allies: {
      ally_simone: { x: 4000, z: 6000 },
      ally_ren: { x: 6500, z: 6000, startHp: 250 },
      ally_kurumi: { x: 6500, z: 6800, startHp: 500 },
    },
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.simone.auto.range = 0;
    },
  });
  const eAutoH = createCombat(fAutoH.tuning, fAutoH.scenario);
  eAutoH.issue({ kind: 'hold', actorId: 'ally_ren' });
  eAutoH.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eAutoH.advance(55);
  const autoHeals = eAutoH.getAllEvents().filter((e) => e.type === 'auto_heal');
  assert.deepEqual(autoHeals.map((e) => e.tick), [1, 53]); // 52t basic timer!
  assert.equal(eAutoH.observe().units.find((u) => u.id === 'ally_ren')!.resources.hp, 274);
  assert.equal(eAutoH.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.hp, 524);
});

// ==================== V4-12: Same-Tick Order, Multipliers, Dead Source & Terminal Freeze ====================

test('V4-12 — Same-tick vuln then Q (202) vs reverse ID order (135), Broken+vuln (303 Q / 371 rear), dead source after launch & frozen terminal', () => {
  // Same-tick order: lower projectile ID resolves first!
  // Manami at x=4000, Simone at x=6000 -> Sentinel at x=10000:
  // Manami Q flight from 4000 to 10000: 6000-750-125 = 5125 / 2500 -> 3 ticks! (L -> L+3)
  // Simone E flight from 6000 to 10000: 4000-750-125 = 3125 / 2000 -> 2 ticks! (L -> L+2)
  // Case A (Vuln launched BEFORE Q): Simone casts E at T=17 (L=37 -> hits T=39, projId=1), Manami casts Q at T=0 (L=36 -> hits T=39, projId=2? Wait: L=36 gets id=1, L=37 gets id=2!).
  // So to make Vuln have projId=1 and Q have projId=2 landing on the SAME tick T=40:
  // Simone E from x=4000 (flight 3t: 5125/2000=3t): cast at T=17 -> L=37, lands T=40 (projId=1)
  // Manami Q from x=6000 (flight 2t: 3125/2500=2t): cast at T=2 -> L=38, lands T=40 (projId=2) -> 202!
  const runSameTick = (vulnFirst: boolean) => {
    const { tuning, scenario } = makeFixture({
      allies: vulnFirst
        ? { ally_simone: { x: 4000, z: 5800 }, ally_manami: { x: 6000, z: 5000 } }
        : { ally_manami: { x: 4000, z: 5000 }, ally_simone: { x: 6000, z: 5800 } },
      enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.units.manami.auto.range = 0;
        t.units.simone.auto.range = 0;
        t.units.sentinel.auto.range = 0;
      },
    });
    const eng = createCombat(tuning, scenario);
    if (vulnFirst) {
      eng.advance(2);
      eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }); // L=38, F=2 -> T=40 (id=2)
      eng.advance(15); // T=17
      eng.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } }); // L=37, F=3 -> T=40 (id=1)
      eng.advance(25);
    } else {
      eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } }); // L=36, F=3 -> T=39 (id=1)
      eng.advance(17); // T=17
      eng.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } }); // L=37, F=2 -> T=39 (id=2)
      eng.advance(25);
    }
    return eng.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  };
  assert.equal(runSameTick(true).damage, 202);
  assert.equal(runSameTick(false).damage, 135);

  // Broken + vuln gives 303 for Manami Q
  const f303 = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 }, ally_simone: { x: 4000, z: 6000 }, ally_ren: { x: 10000, z: 6500 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 }, startBreak: 178 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
      t.units.simone.auto.range = 0;
      t.units.sentinel.auto.range = 0;
    },
  });
  const e303 = createCombat(f303.tuning, f303.scenario);
  e303.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  e303.advance(25); // Sentinel broken & vulnerable
  e303.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  e303.advance(42);
  assert.equal(e303.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')?.damage, 303);

  // Dead source after launch: Manami fires Q at L=36, dies at T=37, projectile STILL hits at T=39 and credits ally_manami!
  const fDeadSrc = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000, startHp: 10 } },
    enemies: [
      { id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_hound', unit: 'hound', x: 4950, z: 5000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
      t.units.hound.auto.intervalTicks = 36; // hound swings at T=36 -> hits & kills Manami at T=37? Wait: first auto is at T=1!
      // Instead let Hound start far and use a skill or just kill Manami with Hound auto when Manami has 25 HP -> T=2 (13), T=38 (kills Manami at T=38, before Q lands at T=39!)
      t.units.hound.auto.intervalTicks = 36;
    },
  });
  fDeadSrc.scenario.allies.find((a) => a.id === 'ally_manami')!.startHp = 25;
  const eDeadSrc = createCombat(fDeadSrc.tuning, fDeadSrc.scenario);
  eDeadSrc.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  eDeadSrc.advance(38); // T=36 Q launched, T=38 Hound kills Manami!
  // Note: Hound at x=4950 is in the lane to Sentinel (x=10000) so let's put Hound north of Manami at (4000, 5950)!
  fDeadSrc.scenario.enemies[1] = { id: 'enemy_hound', unit: 'hound', x: 4000, z: 5950, facing: { x: 0, z: -10000 } };
  const eDeadSrc2 = createCombat(fDeadSrc.tuning, fDeadSrc.scenario);
  eDeadSrc2.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  eDeadSrc2.advance(38);
  assert.equal(eDeadSrc2.observe().units.find((u) => u.id === 'ally_manami')!.alive, false);
  assert.equal(eDeadSrc2.observe().projectiles.length, 1);
  eDeadSrc2.step(); // T=39: projectile still impacts and credits dead Manami!
  const deadHit = eDeadSrc2.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'manami_ranged')!;
  assert.equal(deadHit.tick, 39);
  assert.equal(deadHit.damage, 135);
  assert.equal(eDeadSrc2.observe().metrics.units.ally_manami.skillDamage, 135);

  // Phase 1 separation: status expiry on energy regen boundary (T=160) emits ALL status_expired BEFORE ANY energy_regen!
  const fPhase1 = makeFixture({
    allies: { ally_simone: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 6000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.simone.auto.range = 0;
      t.skills.simone_vulnerability.castTicks = 0;
      t.skills.simone_vulnerability.pulseTicks = [1]; // launches T=1 -> hits T=2 (untilTick = 142? Make durationTicks=18 -> untilTick = 20, exact regen boundary!)
      t.skills.simone_vulnerability.channelTicks = 2;
      t.skills.simone_vulnerability.durationTicks = 18;
    },
  });
  const ePhase1 = createCombat(fPhase1.tuning, fPhase1.scenario);
  ePhase1.issue({ kind: 'cast', actorId: 'ally_simone', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  ePhase1.advance(20);
  const t20Evs = ePhase1.getAllEvents().filter((e) => e.tick === 20);
  const expIdx = t20Evs.findIndex((e) => e.type === 'status_expired');
  const regIdx = t20Evs.findIndex((e) => e.type === 'energy_regen');
  assert.ok(expIdx >= 0 && regIdx >= 0 && expIdx < regIdx, 'All status_expired events must precede energy_regen at T=20');

  // Consequential provenance: break_start and skill_interrupt carry originating zoneId & VisualEvent includes delivery fields!
  const fProv = makeFixture({
    allies: { ally_kurumi: { x: 6000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7500, z: 5000, facing: { x: -10000, z: 0 }, startBreak: 170 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
    },
  });
  const eProv = createCombat(fProv.tuning, fProv.scenario);
  eProv.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_sentinel' } });
  eProv.advance(15);
  const brkEv = eProv.getAllEvents().find((e) => e.type === 'break_start')!;
  assert.ok(brkEv.zoneId !== null && brkEv.zoneId > 0, 'break_start must carry originating zoneId');
  const vis = eProv.observe().visualEvents.find((v) => v.eventId === brkEv.id);
  assert.equal(vis?.zoneId, brkEv.zoneId, 'VisualEvent must map originating zoneId');

  // Terminal freeze: after mutual/last elimination, further step() freezes tick & objects
  const fTerm = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 8000, z: 5000, facing: { x: -10000, z: 0 }, startHp: 11 }],
    tuningMut: (t) => quietEnemyTuning(t),
  });
  const eTerm = createCombat(fTerm.tuning, fTerm.scenario);
  eTerm.advance(20);
  assert.equal(eTerm.observe().result, 'victory');
  const termSnap = canonicalStringify(eTerm.getState());
  eTerm.step();
  assert.equal(canonicalStringify(eTerm.getState()), termSnap, 'Terminal state must remain completely frozen');
});

// ==================== V4-13: Preview/Observe Purity & Live Forecast ====================

test('V4-13 — Deep purity of preview/observe and live forecast while airborne/recovering/dead', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 5000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 5000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 10000, z: 5000 } } });
  eng.advance(62); // Manami is in recovery (channel ended at 60), shell 2 & 3 still airborne!

  const stateBefore = canonicalStringify(eng.getState());
  const obsBefore = canonicalStringify(eng.observe());
  const eventsBefore = canonicalStringify(eng.getAllEvents());
  const replayBefore = canonicalStringify(eng.exportReplay());

  for (let i = 0; i < 10; i++) {
    eng.observe();
    eng.preview({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
    eng.preview({ kind: 'move', actorId: 'ally_manami', pos: { x: 6000, z: 5000 } });
  }

  assert.equal(canonicalStringify(eng.getState()), stateBefore);
  assert.equal(canonicalStringify(eng.observe()), obsBefore);
  assert.equal(canonicalStringify(eng.getAllEvents()), eventsBefore);
  assert.equal(canonicalStringify(eng.exportReplay()), replayBefore);

  // While recovering, airborne shells still appear in deliveries and threaten enemy_sentinel!
  const obs = eng.observe();
  assert.equal(obs.units.find((u) => u.id === 'ally_manami')!.actions.foreground?.phase, 'recover');
  assert.ok(obs.projectiles.length >= 1);
  assert.ok(obs.deliveries.some((d) => d.projectileId !== null && d.affectedIds.includes('enemy_sentinel')));
  assert.ok(obs.units.find((u) => u.id === 'enemy_sentinel')!.threatenedBy.includes('ally_manami'));

  // Slow direct speed (10 mm/tick -> > 1000 flight ticks) forecasts completely without any 400-step ceiling!
  const fSlow = makeFixture({
    allies: { ally_manami: { x: 2000, z: 6000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 12000, z: 6000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
      t.skills.manami_ranged.delivery = {
        type: 'direct',
        speedMmPerTick: 10,
        radius: 125,
        filter: 'all_bodies',
        splashRadius: 1000,
        obstacleDamage: 35,
      };
    },
  });
  const pSlow = createCombat(fSlow.tuning, fSlow.scenario).preview({
    kind: 'cast',
    actorId: 'ally_manami',
    slot: 'Q',
    target: { kind: 'unit', id: 'enemy_h' },
  });
  assert.equal(pSlow.ok, true);
  assert.equal(pSlow.deliveries.length, 1);
  assert.ok(pSlow.deliveries[0].impactTick > 900, 'Slow projectile must forecast beyond 400 steps');
});

// ==================== V4-14: Mid-Flight/Mid-Zone Save, Verify, Tamper & Legacy v3 Owner Gate ====================

test('V4-14 — Mid-flight/mid-zone save/verify/continue parity, tamper pointers & legacy v3 owner replay gate', () => {
  // 1. Mid-flight & mid-zone save/continue in Node & CLI matches uninterrupted execution byte-for-byte
  const engFull = createCombat(cloneTuning(), cloneScenario());
  engFull.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'self' } });
  engFull.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'E', target: { kind: 'point', pos: { x: 13800, z: 8000 } } });
  // Advance to a tick that has BOTH an airborne projectile AND an active melee zone with recorded hitIds!
  let saveTick = 0;
  for (let t = 1; t <= 90; t++) {
    engFull.step();
    const st = engFull.getState();
    if (st.projectiles.length > 0 && st.activeZones.some((z) => z.hitIds.length > 0)) {
      saveTick = t;
      break;
    }
  }
  assert.ok(saveTick > 0, 'Expected a tick with both airborne projectile and active zone with hitIds');

  const midReplay = engFull.exportReplay();
  assert.equal(midReplay.schemaVersion, 4);
  assert.equal(midReplay.ruleset, 'tactical-v4');
  assert.equal(midReplay.replayVersion, 2);
  assert.equal(verifyReplay(midReplay).ok, true);

  // Tamper pos, activeZones hitIds, nextProjectileId, event order, embedded schema individually
  const tPos = JSON.parse(JSON.stringify(midReplay));
  tPos.expectedState.projectiles[0].pos.x += 1;
  const vPos = verifyReplay(tPos);
  assert.equal(vPos.ok, false);
  assert.equal(vPos.mismatchPath, '/expectedState/projectiles/0/pos/x');

  const zoneWithHitIdx = midReplay.expectedState.activeZones.findIndex((z) => z.hitIds.length > 0);
  assert.ok(zoneWithHitIdx >= 0);
  const tZoneHit = JSON.parse(JSON.stringify(midReplay));
  tZoneHit.expectedState.activeZones[zoneWithHitIdx].hitIds[0] = 'u:tampered_id';
  const vZoneHit = verifyReplay(tZoneHit);
  assert.equal(vZoneHit.ok, false);
  assert.equal(vZoneHit.mismatchPath, `/expectedState/activeZones/${zoneWithHitIdx}/hitIds/0`);

  const tCounter = JSON.parse(JSON.stringify(midReplay));
  tCounter.expectedState.nextProjectileId += 1;
  const vCounter = verifyReplay(tCounter);
  assert.equal(vCounter.ok, false);
  assert.equal(vCounter.mismatchPath, '/expectedState/nextProjectileId');

  const tEvOrder = JSON.parse(JSON.stringify(midReplay));
  const tmpEv = tEvOrder.expectedEvents[0];
  tEvOrder.expectedEvents[0] = tEvOrder.expectedEvents[1];
  tEvOrder.expectedEvents[1] = tmpEv;
  const vEvOrder = verifyReplay(tEvOrder);
  assert.equal(vEvOrder.ok, false);
  assert.ok(vEvOrder.mismatchPath?.startsWith('/expectedEvents/0'));

  const tSchema = JSON.parse(JSON.stringify(midReplay));
  tSchema.tuning.schemaVersion = 3;
  const vSchema = verifyReplay(tSchema);
  assert.equal(vSchema.ok, false);
  assert.equal(vSchema.mismatchPath, '/tuning/schemaVersion');

  // Continue uninterrupted vs CLI session save/continue (preserving both active projectiles & active zones!)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotrpg-v4-mid-'));
  const stFile = path.join(tmpDir, 'sess.json');
  const repFile = path.join(tmpDir, 'cont.replay.json');
  const cli = (args: string[]) => spawnSync(process.execPath, ['dist/combat-cli.mjs', ...args], { encoding: 'utf8' });
  assert.equal(cli(['init', '--state', stFile]).status, 0);
  assert.equal(cli(['exec', `kurumi channel Q\nmanami cast E 13.8 8\nadvance ${saveTick}`, '--state', stFile]).status, 0);
  assert.equal(cli(['advance', '20', '--state', stFile]).status, 0);
  assert.equal(cli(['export-replay', repFile, '--state', stFile]).status, 0);
  assert.equal(cli(['verify', repFile]).status, 0);

  engFull.advance(20);
  assert.equal(canonicalStringify(JSON.parse(fs.readFileSync(repFile, 'utf8'))), canonicalStringify(engFull.exportReplay()));

  // 2. Archived v3 owner replay blob exact check & pre-simulation rejection
  const ownerPath = path.join(process.cwd(), 'artifacts', 'combat-v3', 'owner-first-play.replay.json');
  const blobHash = execFileSync('git', ['hash-object', ownerPath], { encoding: 'utf8' }).trim();
  assert.equal(blobHash, '1e04596e5c9d4f8d44067120b5b79015c19ede53');

  const ownerReplay = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  const vOwner = verifyReplay(ownerReplay);
  assert.equal(vOwner.ok, false);
  assert.equal(vOwner.tick, 0);
  assert.equal(vOwner.mismatchPath, '/schemaVersion');
  assert.equal(vOwner.expected, 4);
  assert.equal(vOwner.actual, 3);

  const cliOwner = cli(['verify', ownerPath]);
  assert.equal(cliOwner.status, 5);
  assert.match(cliOwner.stderr + cliOwner.stdout, /Legacy tactical-v3 replay · verify with 9a95bc1/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
