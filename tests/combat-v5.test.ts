import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import canonicalScenario from '../content/combat/scenario.json';
import canonicalTuning from '../content/combat/tuning.json';
import {
  canonicalStringify,
  computeActionTimeline,
  createCombat,
  ObstacleConfig,
  ScenarioConfig,
  SpawnConfig,
  TuningConfig,
  validateContent,
  verifyReplay,
} from '../src/combat/core';
import { DslController, runBaselineTeamAuto } from '../src/combat/dsl';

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

function quietEnemyTuning(t: TuningConfig): void {
  t.skills.sentinel_cleave.initialReadyTick = 900;
  t.skills.sentinel_slam.initialReadyTick = 900;
  t.skills.mortar_bomb.initialReadyTick = 900;
  t.skills.mortar_triple.initialReadyTick = 900;
  t.skills.hound_dash.initialReadyTick = 900;
  t.skills.hound_bite.initialReadyTick = 900;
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

// ==================== V5-01: Schema v5 Validation, Legacy Replay Rejection & Artifact Immutability ====================

test('V5-01 — Schema v5 validation, weights, knockback/pushback, Aegis, tactics & legacy v3/v4 replay rejection', () => {
  const t = canonicalTuning as unknown as TuningConfig;
  const s = canonicalScenario as unknown as ScenarioConfig;
  assert.equal(validateContent(t, s).ok, true);
  assert.equal(t.schemaVersion, 5);
  assert.equal(t.ruleset, 'tactical-v5');
  assert.equal(s.schemaVersion, 5);
  assert.equal(s.ruleset, 'tactical-v5');
  assert.equal(s.id, 'first_breach_v5');

  // Weights, leashes, Sentinel speed, 7 built-in tactics
  assert.equal(t.units.ren.weight, 100);
  assert.equal(t.units.kurumi.weight, 160);
  assert.equal(t.units.sentinel.weight, 250);
  assert.equal(t.units.sentinel.speed, 52);
  assert.equal(t.units.ren.leash, 0);
  assert.equal(Object.keys(t.tactics).length, 7);
  assert.ok(t.tactics.vanguard_shield && t.tactics.flank_striker && t.tactics.ranged_fire && t.tactics.triage_support);
  assert.ok(t.tactics.aggressive && t.tactics.defensive_hold && t.tactics.hold_fire);

  // Strict schema rejection checks
  assert.equal(validateContent(cloneTuning((x) => { x.units.ren.weight = 0; }), s).ok, false);
  assert.equal(validateContent(cloneTuning((x) => { x.units.ren.defaultTactic = 'nonexistent'; }), s).ok, false);
  assert.equal(validateContent(cloneTuning((x) => { x.skills.ren_back_melee.knockbackMm = -1; }), s).ok, false);
  assert.equal(validateContent(cloneTuning((x) => { x.constants.castPushbackCapBps = 12000; }), s).ok, false);

  // Reject both v3 AND v4 replays cleanly
  const v3Owner = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'artifacts', 'combat-v3', 'owner-first-play.replay.json'), 'utf8')
  );
  const verV3 = verifyReplay(v3Owner);
  assert.equal(verV3.ok, false);
  assert.equal(verV3.mismatchPath, '/schemaVersion');
  assert.equal(verV3.expected, 5);
  assert.equal(verV3.actual, 3);

  const v4ReplayPath = path.join(process.cwd(), 'artifacts', 'combat-v4', 'tactical-a.replay.json');
  if (fs.existsSync(v4ReplayPath)) {
    const v4Rep = JSON.parse(fs.readFileSync(v4ReplayPath, 'utf8'));
    const verV4 = verifyReplay(v4Rep);
    assert.equal(verV4.ok, false);
    assert.equal(verV4.mismatchPath, '/schemaVersion');
    assert.equal(verV4.expected, 5);
    assert.equal(verV4.actual, 4);
  }

  // Protected v3/v4 artifacts remain untouched vs base commit
  const diffOut = execFileSync(
    'git',
    ['diff', '522aea6', '--', 'artifacts/combat-v3/', 'artifacts/combat-v4/', 'scripts/certify-v31.mjs', 'scripts/certify-v4.mjs'],
    { encoding: 'utf8' }
  ).trim();
  assert.equal(diffOut, '', 'v3/v4 artifacts and certification scripts must remain immutable');
});

// ==================== V5-02: Hold-by-Default Ally Movement & Idle Auto-Facing ====================

test('V5-02 — Hold-by-default ally movement, move cancels focus & holds, idle auto-facing works', () => {
  const { tuning, scenario } = makeFixture({
    allies: { ally_ren: { x: 4000, z: 8000, facing: { x: 0, z: 10000 } } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 7000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.sentinel.speed = 1;
      t.units.sentinel.auto.range = 0;
    },
  });
  const eng = createCombat(tuning, scenario);
  // Starts in hold (NOT guard!)
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_ren')!.movement.kind, 'hold');

  // Step 5 ticks: Ren does NOT move closer to Sentinel even though Sentinel is only 2000mm away,
  // AND idle Ren automatically faces east toward Sentinel!
  eng.advance(5);
  const renIdle = eng.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(renIdle.body.x, 4000);
  assert.equal(renIdle.body.z, 8000);
  assert.equal(renIdle.heading.x, 10000);
  assert.equal(renIdle.heading.z, 0);

  // Focus chases enemy; move cancels chase and arrives in hold without running back!
  assert.equal(eng.issue({ kind: 'focus', actorId: 'ally_ren', targetId: 'enemy_sentinel' }).ok, true);
  eng.advance(6);
  const renChased = eng.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.ok(renChased.body.x > 4200, 'Focus must chase enemy');
  assert.equal(renChased.movement.kind, 'focus');

  // Right-click ground away from AoE cancels focus and finishes in hold
  assert.equal(eng.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 3500, z: 6000 } }).ok, true);
  eng.advance(60);
  const renSafe = eng.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(renSafe.body.x, 3500);
  assert.equal(renSafe.body.z, 6000);
  assert.equal(renSafe.movement.kind, 'hold');

  // Wait another 40 ticks -> stays parked at (3500, 6000), NEVER drifts back toward Sentinel!
  eng.advance(40);
  const renStillSafe = eng.observe().units.find((u) => u.id === 'ally_ren')!;
  assert.equal(renStillSafe.body.x, 3500);
  assert.equal(renStillSafe.body.z, 6000);
  assert.equal(renStillSafe.movement.kind, 'hold');
});

// ==================== V5-03: Weight-Scaled Knockback, Broken 1.5x, DR Ladder & Micro Auto Feel ====================

test('V5-03 — Weight-scaled knockback, Broken 1.5x, DR ladder (100/50/25/0%) & melee autos never self-kite', () => {
  // 1. Weight scaling: Ren Q rear (580mm raw) vs Hound (weight 100 -> 580mm) vs Sentinel (weight 250 -> 232mm)
  const testKbDist = (enemyUnit: 'hound' | 'sentinel', startBreak = 0): number => {
    const { tuning, scenario } = makeFixture({
      allies: {
        ally_ren: { x: 6000, z: 8000 },
        ally_kurumi: { x: 11000, z: 8000 },
      },
      enemies: [{ id: 'enemy_t', unit: enemyUnit, x: 9000, z: 8000, facing: { x: 10000, z: 0 }, startBreak }],
      tuningMut: (t) => {
        quietEnemyTuning(t);
        t.units[enemyUnit].speed = 1;
        t.units[enemyUnit].auto.range = 0;
        t.units.ren.auto.range = 0;
        t.units.kurumi.auto.range = 0;
      },
    });
    const eng = createCombat(tuning, scenario);
    eng.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 9000, z: 8000 } } });
    eng.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_t' } });
    eng.advance(20);
    const kbEv = eng.getAllEvents().find((e) => e.type === 'knockback' && e.targetId === 'enemy_t');
    return kbEv?.amount ?? 0;
  };
  assert.equal(testKbDist('hound'), 520);
  assert.equal(testKbDist('sentinel'), 208);

  // 2. Broken 1.5x knockback on Hound: 520 * 1.5 = 780mm!
  const { tuning: tBrk, scenario: sBrk } = makeFixture({
    allies: {
      ally_ren: { x: 6000, z: 8000 },
      ally_kurumi: { x: 10500, z: 8000 },
    },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9000, z: 8000, facing: { x: 10000, z: 0 }, startBreak: 89 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.ren.auto.range = 0;
      t.units.kurumi.auto.knockbackMm = 0;
      t.units.kurumi.auto.intervalTicks = 1000;
    },
  });
  const eBrk = createCombat(tBrk, sBrk);
  eBrk.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 9000, z: 8000 } } });
  eBrk.advance(4); // Kurumi auto breaks Hound at T=2!
  assert.equal(eBrk.observe().units.find((u) => u.id === 'enemy_h')!.statuses.some((s) => s.id === 'broken'), true);
  // Move Kurumi north so Hound has unobstructed open floor east for the full 780mm knockback!
  eBrk.issue({ kind: 'cancel', actorId: 'ally_kurumi', lane: 'aura' });
  eBrk.issue({ kind: 'move', actorId: 'ally_kurumi', pos: { x: 10500, z: 6000 } });
  eBrk.advance(20);
  eBrk.issue({ kind: 'cast', actorId: 'ally_ren', slot: 'Q', target: { kind: 'unit', id: 'enemy_h' } });
  eBrk.advance(20);
  const brkKbEv = eBrk.getAllEvents().find((e) => e.type === 'knockback' && e.skillId === 'ren_back_melee');
  assert.equal(brkKbEv?.amount, 780);

  // 3. DR ladder (100% -> 50% -> 25% -> 0% over 60t): 4 heavy shoves of 200mm raw on weight-100 Hound -> 200, 100, 50, 0!
  const { tuning: tDr, scenario: sDr } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 7000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.hound.maxHp = 5000;
      t.units.hound.maxBreak = 5000;
      t.units.manami.auto.intervalTicks = 5;
      t.units.manami.auto.knockbackMm = 200;
    },
  });
  const eDr = createCombat(tDr, sDr);
  eDr.advance(30);
  const kbEvs = eDr.getAllEvents().filter((e) => e.type === 'knockback' && e.targetId === 'enemy_h');
  assert.deepEqual(kbEvs.slice(0, 3).map((e) => e.amount), [200, 100, 50]);
  // 4th hit within 60t window is 0mm (immune!) so no 4th knockback event before window expires!
  assert.equal(kbEvs.length, 3);

  // 4. Micro melee auto knockback never self-kites Ren out of his own 900mm melee range!
  const { tuning: tMicro, scenario: sMicro } = makeFixture({
    allies: { ally_ren: { x: 8000, z: 8000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9200, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.hound.maxHp = 5000;
      t.units.hound.maxBreak = 5000;
    },
  });
  const eMicro = createCombat(tMicro, sMicro);
  eMicro.advance(160); // 4+ Ren auto swings
  const renHits = eMicro.getAllEvents().filter((e) => e.type === 'hit' && e.actorId === 'ally_ren');
  assert.ok(renHits.length >= 4, `Ren should keep hitting without self-kiting, got ${renHits.length}`);
});

// ==================== V5-04: Wall-Slam Bonus Damage/Break, Cover Damage & Unit-Stop Exclusion ====================

test('V5-04 — Wall-slam bonus damage/Break on obstacles & arena boundary, cover damage, and unit-stop exclusion', () => {
  // 1. Knock Hound into destructible low cover -> wall_slam + obstacle damage!
  const { tuning: tObs, scenario: sObs } = makeFixture({
    allies: { ally_kurumi: { x: 7500, z: 8000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9200, z: 8000, facing: { x: -10000, z: 0 } }],
    obstacles: [
      { id: 'slam_cover', kind: 'low', minX: 9800, maxX: 10400, minZ: 7000, maxZ: 9000, height: 800, maxHp: 100 },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.kurumi.auto.range = 0;
    },
  });
  const eObs = createCombat(tObs, sObs);
  eObs.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_h' } });
  eObs.advance(20);
  const slamEv = eObs.getAllEvents().find((e) => e.type === 'wall_slam' && e.targetId === 'enemy_h');
  assert.ok(slamEv, 'Expected wall_slam when Hound is shoved into slam_cover');
  assert.equal(slamEv!.damage, 35); // weight 100 -> base 35
  assert.equal(slamEv!.breakDamage, 18);
  assert.equal(slamEv!.obstacleId, 'slam_cover');
  const coverAfter = eObs.observe().obstacles.find((o) => o.id === 'slam_cover')!;
  assert.ok(coverAfter.hp <= 100 - 15, 'Cover must take wall-slam obstacle damage');

  // 2. Arena boundary wall-slam (Hound pinned near east wall x=23500)
  const { tuning: tWall, scenario: sWall } = makeFixture({
    allies: { ally_kurumi: { x: 21800, z: 8000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 23450, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.kurumi.auto.range = 0;
    },
  });
  const eWall = createCombat(tWall, sWall);
  eWall.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_h' } });
  eWall.advance(20);
  const bSlam = eWall.getAllEvents().find((e) => e.type === 'wall_slam' && e.targetId === 'enemy_h');
  assert.ok(bSlam, 'Expected wall_slam against arena boundary');
  assert.equal(bSlam!.obstacleId, null);
  assert.equal(bSlam!.damage, 35);

  // 3. Unit-stop exclusion: shoving Hound into another enemy must NOT trigger wall_slam!
  const { tuning: tUnit, scenario: sUnit } = makeFixture({
    allies: { ally_kurumi: { x: 7500, z: 8000 } },
    enemies: [
      { id: 'enemy_h1', unit: 'hound', x: 9200, z: 8000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_s2', unit: 'sentinel', x: 10450, z: 8000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.sentinel.speed = 1;
      t.units.sentinel.auto.range = 0;
      t.units.kurumi.auto.range = 0;
    },
  });
  const eUnit = createCombat(tUnit, sUnit);
  eUnit.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_h1' } });
  eUnit.advance(20);
  assert.equal(
    eUnit.getAllEvents().some((e) => e.type === 'wall_slam'),
    false,
    'Unit-body collision during knockback must NOT trigger wall_slam'
  );
});

// ==================== V5-05: Cast Pushback (Cast-Only, Weight-Scaled, DR, +35% Cap) & Casting Footprint Shift ====================

test('V5-05 — Cast pushback is cast-only, weight-scaled, DR-capped at +35%, updates timeline & shifts casting Sentinel footprint', () => {
  // 1. Cast pushback on Mortar Triple (castTicks 44 -> cap floor(44*3500/10000)=15, weight 100):
  // Manami Q pushback = 8t -> hit1: +8t, hit2 (DR 50%): +4t -> total +12t (capped at +15t), timeline shifts!
  const { tuning, scenario } = makeFixture({
    allies: { ally_manami: { x: 6000, z: 8000 } },
    enemies: [{ id: 'enemy_mortar', unit: 'mortar', x: 12000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.mortar_bomb.initialReadyTick = 900;
      t.skills.mortar_triple.initialReadyTick = 0;
      t.skills.mortar_triple.castTicks = 80; // cap = floor(80 * 0.35) = 28
      t.units.manami.auto.intervalTicks = 10;
      t.units.manami.auto.castPushbackTicks = 30; // Mortar weight 150 -> floor(30*100/150)=20, DR 50%=10 -> capped at 28!
      t.units.manami.auto.damage = 1;
      t.units.manami.auto.break = 0;
      t.units.manami.auto.knockbackMm = 0;
    },
  });
  const eng = createCombat(tuning, scenario);
  eng.step(); // T=1: Mortar starts mortar_triple (castTicks=80)
  const fg0 = eng.observe().units.find((u) => u.id === 'enemy_mortar')!.actions.foreground!;
  assert.equal(fg0.totalTicks, 80);
  const tl0 = computeActionTimeline(fg0, 1, tuning, eng.observe().deliveries);

  eng.advance(45);
  const fgMid = eng.observe().units.find((u) => u.id === 'enemy_mortar')!.actions.foreground!;
  assert.equal(fgMid.phase, 'cast');
  assert.equal(fgMid.castPushbackTotal, 28, 'Pushback must cap at exact +35% of base castTicks');
  assert.equal(fgMid.totalTicks, 80 + 28);
  const tlMid = computeActionTimeline(fgMid, eng.observe().tick, tuning, eng.observe().deliveries);
  assert.equal(tlMid.nextImpactTick! - tl0.nextImpactTick!, 28, 'Timeline must reflect cast pushback exactly');

  // Verify zero pushback during channel/recover phases!
  eng.advance(80);
  const pbEvents = eng.getAllEvents().filter((e) => e.type === 'cast_pushback' && e.targetId === 'enemy_mortar');
  const totalPbFromEvents = pbEvents.reduce((s, e) => s + (e.amount ?? 0), 0);
  assert.equal(totalPbFromEvents, 28);

  // 2. Casting Sentinel Cleave cone origin shifts when knocked back!
  const { tuning: tShift, scenario: sShift } = makeFixture({
    allies: { ally_kurumi: { x: 8000, z: 9500 }, ally_manami: { x: 3500, z: 8000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      t.skills.sentinel_cleave.initialReadyTick = 0;
      t.skills.sentinel_slam.initialReadyTick = 900;
      t.units.kurumi.auto.range = 0;
      t.units.manami.auto.range = 0;
      t.skills.manami_ranged.castTicks = 4;
    },
  });
  const eShift = createCombat(tShift, sShift);
  eShift.step(); // T=1 Sentinel starts Cleave at x=10000
  const fpBefore = eShift.observe().units.find((u) => u.id === 'enemy_sentinel')!.actions.foreground!.footprint;
  assert.equal(fpBefore.kind, 'cone');
  if (fpBefore.kind === 'cone') assert.equal(fpBefore.origin.x, 10000);

  eShift.issue({ kind: 'cast', actorId: 'ally_manami', slot: 'Q', target: { kind: 'unit', id: 'enemy_sentinel' } });
  eShift.advance(20);
  const sAfter = eShift.observe().units.find((u) => u.id === 'enemy_sentinel')!;
  assert.ok(sAfter.body.x > 10000, 'Sentinel should be knocked back east');
  assert.equal(sAfter.actions.foreground?.footprint.kind, 'cone');
  if (sAfter.actions.foreground?.footprint.kind === 'cone') {
    assert.equal(sAfter.actions.foreground.footprint.origin.x, sAfter.body.x, 'Casting Cleave cone origin must track knocked-back Sentinel');
  }
});

// ==================== V5-06: Anti-Kiting (Stationary Ranged Fire & Relentless Advance) ====================

test('V5-06 — Stationary ranged basic fire & enemy melee Relentless Advance (+35% speed, 50% KB resist after 20t chase)', () => {
  // 1. Stationary ranged basic fire: Manami moving does NOT shoot basic autos; once stopped she fires!
  const { tuning: tStat, scenario: sStat } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 10000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.sentinel.speed = 1;
      t.units.sentinel.auto.range = 0;
    },
  });
  const eStat = createCombat(tStat, sStat);
  eStat.issue({ kind: 'move', actorId: 'ally_manami', pos: { x: 4000, z: 3000 } });
  eStat.advance(30); // still moving the entire time!
  assert.equal(
    eStat.getAllEvents().filter((e) => e.type === 'auto_attack' && e.actorId === 'ally_manami').length,
    0,
    'Moving ranged unit must NOT fire basic autos while running'
  );
  eStat.issue({ kind: 'hold', actorId: 'ally_manami' });
  eStat.advance(5);
  assert.ok(
    eStat.getAllEvents().some((e) => e.type === 'auto_attack' && e.actorId === 'ally_manami'),
    'Stationary ranged unit fires basic auto once holding'
  );

  // 2. Relentless Advance: Sentinel chasing unengaged for 20t activates relentlessActive (+35% speed & 50% KB resist)
  const { tuning: tRel, scenario: sRel } = makeFixture({
    allies: { ally_manami: { x: 2000, z: 8000 } },
    enemies: [{ id: 'enemy_sentinel', unit: 'sentinel', x: 16000, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.manami.auto.range = 0;
    },
  });
  const eRel = createCombat(tRel, sRel);
  eRel.advance(19);
  assert.equal(eRel.observe().units.find((u) => u.id === 'enemy_sentinel')!.relentlessActive, false);
  eRel.step(); // tick 20 -> activates!
  const sRelObs = eRel.observe().units.find((u) => u.id === 'enemy_sentinel')!;
  assert.equal(sRelObs.relentlessActive, true);

  const xBefore = sRelObs.body.x;
  eRel.step(); // tick 21 -> moves 70mm (roundDiv(52 * 13500, 10000) = 70)!
  const xAfter = eRel.observe().units.find((u) => u.id === 'enemy_sentinel')!.body.x;
  assert.equal(xBefore - xAfter, 70, 'Relentless Advance Sentinel must move at 70 mm/t (+35%)');
});

// ==================== V5-07: Kurumi Directional Aegis Bulwark + Pulse + Shield Intercept + Charged Counter-Bash ====================

test('V5-07 — Kurumi Aegis Bulwark: 360° activation taunt, 120° frontal pulse/shield/mitigation, flank bypass, reorient & charged E bash', () => {
  // 1. 360° initial taunt burst + 55% move speed + 120° frontal pulse at T=40 + reorient
  const { tuning: tAeg, scenario: sAeg } = makeFixture({
    allies: { ally_kurumi: { x: 8000, z: 8000, facing: { x: 10000, z: 0 } } },
    enemies: [
      { id: 'enemy_front', unit: 'hound', x: 10200, z: 8000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_rear', unit: 'hound', x: 5800, z: 8000, facing: { x: 10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.kurumi.auto.range = 0;
    },
  });
  const eAeg = createCombat(tAeg, sAeg);
  assert.equal(
    eAeg.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 11000, z: 8000 } } }).ok,
    true
  );
  // Both front and rear enemies get +100 activation threat!
  const obs0 = eAeg.observe();
  assert.equal(obs0.units.find((u) => u.id === 'enemy_front')!.threat.ally_kurumi, 100);
  assert.equal(obs0.units.find((u) => u.id === 'enemy_rear')!.threat.ally_kurumi, 100);
  // Only front enemy is held inside the sustained 120° frontal cone!
  assert.equal(obs0.units.find((u) => u.id === 'enemy_front')!.forcedTargetId, 'ally_kurumi');
  assert.equal(obs0.units.find((u) => u.id === 'enemy_rear')!.forcedTargetId, null);

  // Move speed reduced to 55% (roundDiv(70 * 5500, 10000) = 39 mm/t)
  eAeg.issue({ kind: 'move', actorId: 'ally_kurumi', pos: { x: 8000, z: 7000 } });
  eAeg.step();
  assert.equal(8000 - eAeg.observe().units.find((u) => u.id === 'ally_kurumi')!.body.z, 39);
  eAeg.issue({ kind: 'hold', actorId: 'ally_kurumi' });
  eAeg.advance(39); // T=40 -> 1st kinetic pulse hits enemy_front (in 120° cone) and NOT enemy_rear!
  const pulseHits = eAeg.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'kurumi_aegis');
  assert.equal(pulseHits.length, 1);
  assert.equal(pulseHits[0].targetId, 'enemy_front');
  assert.equal(pulseHits[0].damage, 10);

  // Re-orient west without cancelling aura (costs 6 EN, 30t CD)
  const enBeforeReorient = eAeg.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.energy;
  assert.equal(
    eAeg.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 5000, z: 8000 } } }).ok,
    true
  );
  assert.equal(eAeg.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.energy, enBeforeReorient - 6);
  assert.ok(eAeg.getAllEvents().some((e) => e.type === 'aegis_reorient'));

  // 2. Frontal projectile shield intercept (1150mm), rear ally splash occlusion, flank/rear bypass, block -> -25t E CD & +1 charge -> empowered E bash!
  const { tuning: tSh, scenario: sSh } = makeFixture({
    allies: {
      ally_kurumi: { x: 8000, z: 8000, facing: { x: 10000, z: 0 } },
      ally_simone: { x: 7100, z: 8000 }, // directly behind Kurumi's shield plane (within 800mm mortar auto splash of shield contact!)
    },
    enemies: [
      { id: 'enemy_mortar', unit: 'mortar', x: 14000, z: 8000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
      t.units.simone.auto.range = 0;
      if (t.units.simone.autoHeal) t.units.simone.autoHeal.range = 0;
      t.units.mortar.speed = 1;
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0; // disable back hound for shield test first
    },
  });
  const eSh = createCombat(tSh, sSh);
  // Put Kurumi E on cooldown by spending it? Or set readyTick manually via initialReadyTick:
  eSh.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 14000, z: 8000 } } });
  eSh.advance(10); // Mortar direct round hits Kurumi's frontal shield at 1150mm!
  const shImpact = eSh.getAllEvents().find((e) => e.type === 'projectile_impact' && e.contact === 'shield');
  assert.ok(shImpact, 'Enemy direct round must intercept on Kurumi 1150mm frontal Aegis shield');
  const kHit = eSh.getAllEvents().find((e) => e.type === 'hit' && e.targetId === 'ally_kurumi');
  assert.equal(kHit?.damage, 11, 'Frontal Aegis (7000 bps) must reduce Mortar auto 16 -> 11 damage');
  assert.equal(
    eSh.getAllEvents().some((e) => e.type === 'hit' && e.targetId === 'ally_simone'),
    false,
    'Ally behind Kurumi shield plane must be occluded from intercepted splash'
  );
  assert.equal(eSh.observe().units.find((u) => u.id === 'ally_kurumi')!.aegisCharges, 1);

  // Now verify rear attack bypasses Aegis (100% damage, 0 charges) AND empowered Counter-Bash consumes charges for +20 dmg / +12 BR / +100mm KB!
  const { tuning: tEmp, scenario: sEmp } = makeFixture({
    allies: { ally_kurumi: { x: 8000, z: 8000, facing: { x: 10000, z: 0 } } },
    enemies: [
      { id: 'enemy_front', unit: 'hound', x: 9300, z: 8000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_rear', unit: 'hound', x: 6700, z: 8000, facing: { x: 10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.intervalTicks = 10;
      t.units.kurumi.auto.range = 0;
      t.skills.kurumi_interrupt.initialReadyTick = 100;
    },
  });
  const eEmp = createCombat(tEmp, sEmp);
  eEmp.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 10000, z: 8000 } } });
  eEmp.advance(25); // Front hound hits twice -> 2 blocks (2 charges, E CD reduced by 50t from 100 -> 50!), rear hound deals full 13 dmg!
  const rearHits = eEmp.getAllEvents().filter((e) => e.type === 'hit' && e.actorId === 'enemy_rear' && e.targetId === 'ally_kurumi');
  assert.ok(rearHits.length >= 1 && rearHits[0].damage === 13, 'Rear attack must bypass Aegis for full 13 damage');
  const frontHits = eEmp.getAllEvents().filter((e) => e.type === 'hit' && e.actorId === 'enemy_front' && e.targetId === 'ally_kurumi');
  assert.ok(frontHits.length >= 2 && frontHits[0].damage === 9, 'Frontal attack (7000 bps) must be reduced 13 -> 9');

  const kReady = eEmp.observe().units.find((u) => u.id === 'ally_kurumi')!;
  assert.ok(kReady.aegisCharges >= 2);
  assert.ok(kReady.skills.E.cooldownRemainingTicks < 75, 'Aegis blocks must reduce Kurumi E cooldown by 15t per block');

  // Advance until E is ready and bash enemy_front with charges!
  const chargesBeforeBash = Math.min(3, kReady.aegisCharges);
  eEmp.advance(kReady.skills.E.cooldownRemainingTicks);
  const cAtCast = eEmp.observe().units.find((u) => u.id === 'ally_kurumi')!.aegisCharges;
  assert.ok(cAtCast >= chargesBeforeBash);
  assert.equal(
    eEmp.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'E', target: { kind: 'unit', id: 'enemy_front' } }).ok,
    true
  );
  eEmp.advance(16);
  const bashHit = eEmp.getAllEvents().find((e) => e.type === 'hit' && e.skillId === 'kurumi_interrupt')!;
  assert.ok(bashHit, 'Empowered Counter-Bash must hit');
  assert.ok(bashHit.damage! >= 55 + 15 * 2, `Expected empowered bash >= 85 dmg, got ${bashHit.damage}`);
  assert.equal(eEmp.observe().units.find((u) => u.id === 'ally_kurumi')!.aegisCharges, 0, 'Charges must be consumed on E release');
});

// ==================== V5-08: Team Auto Mode, Tactic Switching, Manual Override Grace & aiControlled NPC ====================

test('V5-08 — Team Auto Mode deterministic replay, tactics, 50t manual override grace & aiControlled allied NPC', () => {
  const t = cloneTuning();
  const s = cloneScenario();

  // 1. Team Auto baseline is bit-for-bit deterministic, advances all 4 allies, casts skills, & verifies replay!
  const run1 = runBaselineTeamAuto(t, s);
  const run2 = runBaselineTeamAuto(t, s);
  assert.equal(run1.report.replayVerified, true);
  assert.equal(canonicalStringify(run1.replay), canonicalStringify(run2.replay));
  assert.equal(run1.replay.options?.teamAutoMode, true);
  assert.ok(run1.replay.expectedEvents.some((e) => e.type === 'skill_start' && e.actorId === 'ally_kurumi' && e.skillId === 'kurumi_aegis'));
  assert.ok(run1.replay.expectedEvents.some((e) => e.type === 'aegis_block' && e.actorId === 'ally_kurumi'));

  // 2. Manual override grace window (50t) protects manual orders while Team Auto is ON
  const eng = createCombat(t, s);
  const dsl = new DslController(eng);
  assert.equal(dsl.exec('team_auto on').ok, true);
  assert.equal(eng.observe().teamAutoMode, true);
  assert.ok(eng.getAllEvents().some((e) => e.type === 'team_auto_changed' && e.reason === 'on'));
  assert.equal(dsl.exec('ren tactic defensive_hold').ok, true);
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_ren')!.tacticId, 'defensive_hold');

  // Issue manual hold to Kurumi at T=0 -> manualOverrideUntilTick = 50 -> Kurumi does NOT move or cast Aegis for 49 ticks!
  const kSpawnX = eng.observe().units.find((u) => u.id === 'ally_kurumi')!.body.x;
  assert.equal(dsl.exec('kurumi hold').ok, true);
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_kurumi')!.manualOverrideUntilTick, 50);
  eng.advance(45);
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_kurumi')!.body.x, kSpawnX);
  assert.equal(eng.observe().units.find((u) => u.id === 'ally_kurumi')!.actions.aura, null);

  // After T=50, Team Auto resumes control of Kurumi!
  eng.advance(15);
  const kResumed = eng.observe().units.find((u) => u.id === 'ally_kurumi')!;
  assert.ok(kResumed.body.x > kSpawnX || kResumed.actions.aura !== null, 'Team Auto should resume after 50t override grace');

  // 3. aiControlled allied NPC acts even when teamAutoMode === false AND rejects player commands with NOT_CONTROLLABLE!
  const npcScen = cloneScenario((sc) => {
    sc.allies[0].aiControlled = true; // Ren becomes an allied NPC!
  });
  const npcEng = createCombat(t, npcScen);
  assert.equal(npcEng.observe().teamAutoMode, false);
  const rej = npcEng.issue({ kind: 'move', actorId: 'ally_ren', pos: { x: 5000, z: 5000 } });
  assert.equal(rej.ok, false);
  assert.equal(rej.code, 'NOT_CONTROLLABLE');

  npcEng.advance(30);
  const npcRen = npcEng.observe().units.find((u) => u.id === 'ally_ren')!;
  const manualKurumi = npcEng.observe().units.find((u) => u.id === 'ally_kurumi')!;
  assert.ok(npcRen.body.x > 4300, 'aiControlled allied NPC must act autonomously even with teamAutoMode OFF');
  assert.equal(manualKurumi.body.x, kSpawnX, 'Manual ally must stay in hold when teamAutoMode OFF');
  assert.equal(verifyReplay(npcEng.exportReplay()).ok, true);
});

test('V5-09 — Kurumi wide 150° shallow knockback cone autoattack (unaffected by Aegis) & Simone ranged-only autoattack', () => {
  // 1. Kurumi sweeps two enemies spread ~130° apart within shallow 1050mm gap, knocking both back, even while Aegis is up
  const { tuning: tK, scenario: sK } = makeFixture({
    allies: {
      ally_kurumi: { x: 8000, z: 8000, facing: { x: 10000, z: 0 } },
    },
    enemies: [
      { id: 'enemy_h1', unit: 'hound', x: 9400, z: 7200, facing: { x: -10000, z: 0 } },
      { id: 'enemy_h2', unit: 'hound', x: 8850, z: 9150, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
    },
  });
  assert.equal(tK.units.kurumi.auto.coneDegrees, 150);
  assert.ok(tK.units.kurumi.auto.damage < tK.units.ren.auto.damage, 'Kurumi auto damage must be less than Ren');
  assert.ok(tK.units.kurumi.auto.knockbackMm > tK.units.ren.auto.knockbackMm, 'Kurumi auto KB must exceed Ren');

  const eK = createCombat(tK, sK);
  // Raise Aegis first — verify Aegis does not block her wide melee autoattack!
  eK.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 10000, z: 8000 } } });
  eK.advance(6);
  const kAutoEvs = eK.getAllEvents().filter((e) => e.type === 'auto_attack' && e.actorId === 'ally_kurumi');
  assert.ok(kAutoEvs.length >= 1, 'Kurumi must still autoattack while Aegis is active');
  assert.equal(kAutoEvs[0].footprint?.kind, 'cone');
  if (kAutoEvs[0].footprint?.kind === 'cone') {
    assert.equal(kAutoEvs[0].footprint.degrees, 150);
  }
  const kAutoHits = eK.getAllEvents().filter((e) => e.type === 'hit' && e.actorId === 'ally_kurumi' && e.skillId === null);
  assert.ok(kAutoHits.length >= 2, `Wide 150° cone should hit both flanking enemies (got ${kAutoHits.length})`);
  const kAutoKbs = eK.getAllEvents().filter((e) => e.type === 'knockback' && e.actorId === 'ally_kurumi' && e.skillId === null);
  assert.ok(kAutoKbs.length >= 2, 'Kurumi wide autoattack must apply knockback to hit enemies');

  // 2. Simone has no autoHeal in canonical tuning — fires ranged attack even when an ally is wounded!
  const { tuning: tS, scenario: sS } = makeFixture({
    allies: {
      ally_simone: { x: 5000, z: 8000, facing: { x: 10000, z: 0 } },
      ally_kurumi: { x: 7500, z: 6500, facing: { x: 10000, z: 0 } },
    },
    enemies: [
      { id: 'enemy_mortar', unit: 'mortar', x: 10500, z: 8000, facing: { x: -10000, z: 0 } },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.kurumi.auto.range = 0;
      t.units.mortar.speed = 1;
      t.units.mortar.auto.damage = 450; // wounds Kurumi below 50% HP on first shot
      t.units.mortar.auto.intervalTicks = 200;
    },
  });
  assert.equal(tS.units.simone.autoHeal, undefined, 'Simone must have no autoHeal in canonical tuning');
  const eS = createCombat(tS, sS);
  eS.advance(60);
  const kAfter = eS.observe().units.find((u) => u.id === 'ally_kurumi')!;
  assert.ok(kAfter.resources.hp < kAfter.resources.maxHp * 0.6, 'Kurumi must be wounded below 60% HP');
  const autoHeals = eS.getAllEvents().filter((e) => e.type === 'auto_heal');
  const simoneShots = eS.getAllEvents().filter((e) => e.type === 'auto_attack' && e.actorId === 'ally_simone');
  assert.equal(autoHeals.length, 0, 'Simone must perform zero auto-heals');
  assert.ok(simoneShots.length >= 2, 'Simone must keep firing her ranged autoattack even while ally is wounded');
});

// ==================== V5-10: Deterministic Break Decay (Grace Delay, Zero-Break Non-Reset, Clamp, Broken Guard & Replay) ====================

test('V5-10 — Break decay: post-hit grace delay, 0-break non-reset, exact integer rate, clamp at 0, broken guard & replay determinism', () => {
  const baseScen = cloneScenario();
  // 1. Validation bounds on breakDecay constants
  assert.equal(validateContent(cloneTuning((x) => { x.constants.breakDecayDelayTicks = -1; }), baseScen).ok, false);
  assert.equal(validateContent(cloneTuning((x) => { x.constants.breakDecayIntervalTicks = 0; }), baseScen).ok, false);
  assert.equal(validateContent(cloneTuning((x) => { x.constants.breakDecayRateBps = -1; }), baseScen).ok, false);
  assert.equal(validateContent(cloneTuning((x) => { x.constants.breakDecayRateBps = 10001; }), baseScen).ok, false);
  assert.equal(validateContent(cloneTuning((x) => { x.constants.breakDecayRateBps = 0; }), baseScen).ok, true);

  // 2. Grace delay (60t) + 0-break hit does NOT reset delay + exact proportional integer decay + clamp at 0
  // Kurumi (maxBreak=160 -> roundDiv(160*300,10000)=5/s) & Hound (maxBreak=90 -> roundDiv(90*300,10000)=3/s)
  const { tuning: tDec, scenario: sDec } = makeFixture({
    allies: {
      ally_kurumi: { x: 6000, z: 4000, startBreak: 12 },
      ally_manami: { x: 3000, z: 8000 },
    },
    enemies: [
      { id: 'enemy_h', unit: 'hound', x: 9000, z: 8000, facing: { x: -10000, z: 0 }, startBreak: 20 },
    ],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.kurumi.auto.range = 0;
      // Manami hits enemy_h with 0-break autos — must NOT reset enemy_h's break decay delay!
      t.units.manami.auto.damage = 1;
      t.units.manami.auto.break = 0;
      t.units.manami.auto.knockbackMm = 0;
      t.units.manami.auto.intervalTicks = 20;
    },
  });
  const eDec = createCombat(tDec, sDec);
  eDec.advance(59); // T=59: still inside 60t grace delay -> zero decay!
  assert.equal(eDec.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.break, 12);
  assert.equal(eDec.observe().units.find((u) => u.id === 'enemy_h')!.resources.break, 20);
  // Confirm Manami actually landed 0-break hits during grace without resetting enemy_h's timer!
  const zeroBrkHits = eDec.getAllEvents().filter((e) => e.type === 'hit' && e.targetId === 'enemy_h' && e.breakDamage === 0);
  assert.ok(zeroBrkHits.length >= 2, 'Manami should have landed 0-break hits during grace');

  // T=60: first decay fires! Kurumi 12 -> 7 (-5), Hound 20 -> 17 (-3)
  eDec.step();
  assert.equal(eDec.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.break, 7);
  assert.equal(eDec.observe().units.find((u) => u.id === 'enemy_h')!.resources.break, 17);

  // T=69: mid-interval -> still 7 and 17
  eDec.advance(9);
  assert.equal(eDec.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.break, 7);
  assert.equal(eDec.observe().units.find((u) => u.id === 'enemy_h')!.resources.break, 17);

  // T=70: second decay! Kurumi 7 -> 2 (-5), Hound 17 -> 14 (-3)
  eDec.step();
  assert.equal(eDec.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.break, 2);
  assert.equal(eDec.observe().units.find((u) => u.id === 'enemy_h')!.resources.break, 14);

  // T=80: Kurumi clamps cleanly 2 -> 0 (amount=2), Hound 14 -> 11 (-3)
  eDec.advance(10);
  assert.equal(eDec.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.break, 0);
  assert.equal(eDec.observe().units.find((u) => u.id === 'enemy_h')!.resources.break, 11);

  // T=100: Kurumi stays at 0 with NO extra break_decay events after T=80
  eDec.advance(20);
  const kDecays = eDec.getAllEvents().filter((e) => e.type === 'break_decay' && e.targetId === 'ally_kurumi');
  assert.deepEqual(
    kDecays.map((e) => ({ tick: e.tick, amount: e.amount, breakAfter: e.breakAfter })),
    [
      { tick: 60, amount: 5, breakAfter: 7 },
      { tick: 70, amount: 5, breakAfter: 2 },
      { tick: 80, amount: 2, breakAfter: 0 },
    ]
  );

  // 3. Actual break damage (>0) resets the 60-tick grace delay cleanly
  const { tuning: tRst, scenario: sRst } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_s', unit: 'sentinel', x: 8000, z: 8000, facing: { x: -10000, z: 0 }, startBreak: 50 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.sentinel.speed = 1;
      t.units.sentinel.auto.range = 0;
      t.units.manami.auto.intervalTicks = 200; // fires once at T=1, lands ~T=3 (+3 BRK -> 53)
      t.units.manami.auto.damage = 1;
      t.units.manami.auto.break = 3;
      t.units.manami.auto.knockbackMm = 0;
    },
  });
  const eRst = createCombat(tRst, sRst);
  eRst.advance(10);
  const hitEv = eRst.getAllEvents().find((e) => e.type === 'hit' && e.targetId === 'enemy_s')!;
  assert.ok(hitEv && hitEv.breakDamage === 3);
  const hitTick = hitEv.tick;
  assert.equal(eRst.observe().units.find((u) => u.id === 'enemy_s')!.lastBreakDamageTick, hitTick);
  // Advance to hitTick + 59 -> STILL 53 (no decay yet!)
  eRst.advance(hitTick + 59 - eRst.observe().tick);
  assert.equal(eRst.observe().units.find((u) => u.id === 'enemy_s')!.resources.break, 53);
  // Advance 1 tick to hitTick + 60 -> Sentinel (maxBreak=180 -> 5/s) decays 53 -> 48!
  eRst.step();
  assert.equal(eRst.observe().units.find((u) => u.id === 'enemy_s')!.resources.break, 48);

  // 4. While BROKEN, break meter must NOT decay — remains at maxBreak for full 100t, then resets to 0 on break_end
  const { tuning: tBrk, scenario: sBrk } = makeFixture({
    allies: { ally_manami: { x: 4000, z: 8000 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 8000, z: 8000, facing: { x: -10000, z: 0 }, startBreak: 88 }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.range = 0;
      t.units.manami.auto.intervalTicks = 500;
      t.units.manami.auto.damage = 1;
      t.units.manami.auto.break = 5;
      t.units.manami.auto.knockbackMm = 0;
    },
  });
  const eBrk = createCombat(tBrk, sBrk);
  eBrk.advance(10);
  const brkStart = eBrk.getAllEvents().find((e) => e.type === 'break_start' && e.targetId === 'enemy_h')!;
  assert.ok(brkStart, 'Hound must break from initial shot');
  // Advance 80 ticks into the 100-tick broken window (> 60t grace delay!) -> MUST still be 90/90 with 0 break_decay events!
  eBrk.advance(brkStart.tick + 80 - eBrk.observe().tick);
  const hMidBrk = eBrk.observe().units.find((u) => u.id === 'enemy_h')!;
  assert.equal(hMidBrk.resources.break, 90);
  assert.equal(eBrk.getAllEvents().filter((e) => e.type === 'break_decay' && e.targetId === 'enemy_h').length, 0);
  // Advance past brokenDurationTicks (100t) -> break_end resets cleanly to 0
  eBrk.advance(brkStart.tick + 105 - eBrk.observe().tick);
  const hPostBrk = eBrk.observe().units.find((u) => u.id === 'enemy_h')!;
  assert.equal(hPostBrk.resources.break, 0);
  assert.equal(hPostBrk.statuses.some((s) => s.id === 'broken'), false);
  assert.equal(eBrk.getAllEvents().filter((e) => e.type === 'break_decay' && e.targetId === 'enemy_h').length, 0);

  // 5. Fully-blocked 0-break Aegis hit (frontBreakBps=0) does NOT reset Kurumi's break decay timer
  const { tuning: tAegZero, scenario: sAegZero } = makeFixture({
    allies: { ally_kurumi: { x: 8000, z: 8000, facing: { x: 10000, z: 0 }, startBreak: 30 } },
    enemies: [{ id: 'enemy_h', unit: 'hound', x: 9300, z: 8000, facing: { x: -10000, z: 0 } }],
    tuningMut: (t) => {
      quietEnemyTuning(t);
      t.units.hound.speed = 1;
      t.units.hound.auto.intervalTicks = 20;
      t.units.kurumi.auto.range = 0;
      t.skills.kurumi_aegis.frontBreakBps = 0; // full break block
    },
  });
  const eAegZero = createCombat(tAegZero, sAegZero);
  eAegZero.issue({ kind: 'cast', actorId: 'ally_kurumi', slot: 'Q', target: { kind: 'point', pos: { x: 10000, z: 8000 } } });
  eAegZero.advance(60); // Hound lands blocked 0-break hits during T=1..59; at T=60 Kurumi MUST still decay 30 -> 25!
  const kAegBlocks = eAegZero.getAllEvents().filter((e) => e.type === 'aegis_block' && e.actorId === 'ally_kurumi');
  assert.ok(kAegBlocks.length >= 2, 'Kurumi must have blocked Hound attacks with Aegis');
  assert.equal(eAegZero.observe().units.find((u) => u.id === 'ally_kurumi')!.resources.break, 25);

  // 6. Full replay verification & bit-for-bit determinism
  assert.equal(verifyReplay(eDec.exportReplay()).ok, true);
  assert.equal(verifyReplay(eRst.exportReplay()).ok, true);
  assert.equal(verifyReplay(eBrk.exportReplay()).ok, true);
  assert.equal(verifyReplay(eAegZero.exportReplay()).ok, true);
});
