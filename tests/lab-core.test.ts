import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import canonicalScenario from '../content/combat/scenario.json';
import canonicalTuning from '../content/combat/tuning.json';
import sharedAssetsJson from '../content/shared/assets.json';
import {
  canonicalStringify,
  createCombat,
  getGroundElevationAt,
  isSegmentElevationLegal,
  ObjectiveConfig,
  parseStrictJson,
  ScenarioConfig,
  TuningConfig,
  validateContent,
  validateScenario,
  validateTuning,
  verifyReplay,
} from '../src/combat/core';
import { DslController, formatAsciiMap } from '../src/combat/dsl';
import {
  LevelPackageError,
  LevelPackageManifest,
  resolveLevelPackage,
  SharedAssetLibrary,
} from '../src/combat/levels';
import { loadSharedAssetLibrary } from '../src/combat/levels/node-loader';

const sharedAssets = sharedAssetsJson as unknown as SharedAssetLibrary;

function makeLabTuning(mut?: (t: TuningConfig) => void): TuningConfig {
  const t: TuningConfig = {
    schemaVersion: 6,
    ruleset: 'tactical-lab-v6',
    constants: JSON.parse(JSON.stringify(sharedAssets.constants)),
    tactics: JSON.parse(JSON.stringify(sharedAssets.tactics)),
    units: JSON.parse(JSON.stringify(sharedAssets.units)),
    skills: JSON.parse(JSON.stringify(sharedAssets.skills)),
  };
  if (mut) mut(t);
  return t;
}

function makeLabScenario(mut?: (s: ScenarioConfig) => void): ScenarioConfig {
  const s: ScenarioConfig = {
    schemaVersion: 6,
    ruleset: 'tactical-lab-v6',
    id: 'lab_test_arena',
    displayName: 'Lab Test Arena',
    arena: { width: 20000, depth: 14000 },
    timeLimitTicks: 600,
    objective: { kind: 'eliminateAll', minimumSurvivingAllies: 1 },
    allies: [
      { id: 'ally_warden', unit: 'vanguard_warden', x: 4000, z: 7000, facing: { x: 10000, z: 0 } },
      { id: 'ally_sniper', unit: 'arc_sniper', x: 2500, z: 9000, facing: { x: 10000, z: 0 } },
      { id: 'ally_eng', unit: 'field_engineer', x: 2500, z: 5000, facing: { x: 10000, z: 0 } },
      { id: 'ally_striker', unit: 'assault_striker', x: 4500, z: 5000, facing: { x: 10000, z: 0 } },
    ],
    enemies: [
      { id: 'enemy_sapper', unit: 'breach_sapper', x: 12000, z: 7000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_stalker', unit: 'flank_stalker', x: 11000, z: 5000, facing: { x: -10000, z: 0 } },
    ],
    obstacles: [],
    anchors: {
      mid: { x: 10000, z: 7000 },
      high_pad: { x: 14000, z: 7000 },
    },
  };
  if (mut) mut(s);
  return s;
}

test('LAB-01 — First Breach v5 golden parity: all pinned baseline replays verify byte-for-byte & v5 omits v6 keys', () => {
  const eng = createCombat(canonicalTuning as unknown as TuningConfig, canonicalScenario as unknown as ScenarioConfig);
  const st = eng.getState();
  const obs = eng.observe();

  assert.equal(obs.schemaVersion, 5);
  assert.equal(obs.ruleset, 'tactical-v5');
  // Strictly omitted v6-only properties on v5
  assert.equal('terrainZones' in st, false);
  assert.equal('dynamicHazards' in st, false);
  assert.equal('waves' in st, false);
  assert.equal('objectiveState' in st, false);
  assert.equal('shieldHp' in st.units[0], false);
  assert.equal('elevationMm' in st.units[0], false);
  assert.equal('platforms' in obs, false);
  assert.equal('ramps' in obs, false);
  assert.equal('objectiveState' in obs, false);

  const baselineDir = 'e:\\dev\\RobotRPGReborn\\artifacts\\baseline-ec36719';
  if (fs.existsSync(baselineDir)) {
    const replayFiles = fs.readdirSync(baselineDir).filter((f) => f.endsWith('.replay.json')).sort();
    assert.ok(replayFiles.length >= 7, `Expected >= 7 baseline replays, found ${replayFiles.length}`);
    for (const file of replayFiles) {
      const raw = fs.readFileSync(path.join(baselineDir, file), 'utf8');
      const parsed = parseStrictJson(raw);
      assert.equal(parsed.issues.length, 0, `${file} failed strict JSON parse`);
      const ver = verifyReplay(parsed.value);
      assert.equal(
        ver.ok,
        true,
        `Baseline replay ${file} mismatch at ${ver.mismatchPath} (tick ${ver.tick}): expected ${JSON.stringify(ver.expected)}, got ${JSON.stringify(ver.actual)}`
      );
    }
  }
});

test('LAB-02 — Isolated versioned level packages, pinned shared asset resolution, local overrides & variants', () => {
  const diskShared = loadSharedAssetLibrary(process.cwd());
  assert.equal(diskShared.assetLibraryVersion, 1);
  const beforeSharedSnap = canonicalStringify(diskShared);

  const manifestA: LevelPackageManifest = {
    packageVersion: 1,
    id: 'pkg_alpha',
    version: '1.0.0',
    displayName: 'Alpha Trial',
    subtitle: 'Isolation Test A',
    category: 'custom',
    tags: ['test', 'alpha'],
    author: 'Lab Test',
    description: 'Uses shared assets with local HP override and hard variant.',
    sharedAssetsVersion: 1,
    tuningFile: 'tuning.json',
    scenarioFile: 'scenario.json',
    overrides: {
      tuning: {
        units: {
          vanguard_warden: { maxHp: 1100 },
        },
      },
    },
    variants: {
      hard: {
        displayName: 'Hard Mode',
        description: 'Boosted enemy HP and faster time limit.',
        tuningOverrides: {
          units: {
            breach_sapper: { maxHp: 900 },
          },
        },
        scenarioOverrides: {
          timeLimitTicks: 400,
        },
      },
    },
  };

  const rawTuningA = {
    schemaVersion: 6,
    ruleset: 'tactical-lab-v6',
    extendsShared: true,
    sharedRefs: {
      units: ['vanguard_warden', 'arc_sniper', 'field_engineer', 'assault_striker', 'breach_sapper', 'flank_stalker'],
      skills: [
        'lab_barrier_dome',
        'kurumi_interrupt',
        'lab_piercing_rail',
        'lab_vortex_pull',
        'lab_repair_field',
        'lab_proximity_mine',
        'lab_overdrive_buff',
        'lab_cleanse_surge',
        'lab_cripple_pulse',
        'hound_dash',
      ],
      tactics: ['vanguard_shield', 'ranged_fire', 'triage_support', 'flank_striker', 'objective_push'],
    },
  };
  const rawScenarioA = makeLabScenario();

  const resolvedDefault = resolveLevelPackage({
    manifest: manifestA,
    rawTuning: rawTuningA,
    rawScenario: rawScenarioA,
    sharedAssets: diskShared,
  });
  assert.equal(resolvedDefault.variantId, null);
  assert.equal(resolvedDefault.tuning.units.vanguard_warden.maxHp, 1100);
  assert.equal(resolvedDefault.tuning.units.breach_sapper.maxHp, 560);
  assert.equal(resolvedDefault.scenario.timeLimitTicks, 600);
  // Visual pinned from shared library automatically
  assert.equal(resolvedDefault.tuning.units.vanguard_warden.visual?.model, '/assets/models/bastion_04.glb');

  const resolvedHard = resolveLevelPackage({
    manifest: manifestA,
    rawTuning: rawTuningA,
    rawScenario: rawScenarioA,
    sharedAssets: diskShared,
    variantId: 'hard',
  });
  assert.equal(resolvedHard.variantId, 'hard');
  assert.equal(resolvedHard.tuning.units.breach_sapper.maxHp, 900);
  assert.equal(resolvedHard.scenario.timeLimitTicks, 400);

  // Zero mutation of shared library or sibling resolution
  assert.equal(canonicalStringify(diskShared), beforeSharedSnap);
  assert.equal(resolvedDefault.tuning.units.breach_sapper.maxHp, 560);

  // Reject unknown variant and sharedAssetsVersion mismatch
  assert.throws(
    () =>
      resolveLevelPackage({
        manifest: manifestA,
        rawTuning: rawTuningA,
        rawScenario: rawScenarioA,
        sharedAssets: diskShared,
        variantId: 'nonexistent',
      }),
    (err: unknown) => err instanceof LevelPackageError && err.code === 'UNKNOWN_VARIANT'
  );
  assert.throws(
    () =>
      resolveLevelPackage({
        manifest: { ...manifestA, sharedAssetsVersion: 99 },
        rawTuning: rawTuningA,
        rawScenario: rawScenarioA,
        sharedAssets: diskShared,
      }),
    (err: unknown) => err instanceof LevelPackageError && err.code === 'SHARED_ASSETS_VERSION_MISMATCH'
  );
});

test('LAB-03 — Strict v6 schema validation rejects invalid geometry, refs, costs & types while allowing flexible squads', () => {
  // Valid custom 2-ally squad sharing a skill across units
  const tOk = makeLabTuning((t) => {
    t.units.vanguard_warden.skills.E = 'lab_cleanse_surge'; // shared with assault_striker
  });
  const sOk = makeLabScenario((s) => {
    s.allies = [
      { id: 'ally_one', unit: 'vanguard_warden', x: 3000, z: 6000, facing: { x: 10000, z: 0 } },
      { id: 'ally_two', unit: 'arc_sniper', x: 3000, z: 8000, facing: { x: 10000, z: 0 } },
    ];
  });
  assert.equal(validateContent(tOk, sOk).ok, true);

  // Unaffordable skill
  const tUnaff = makeLabTuning((t) => {
    t.skills.lab_barrier_dome.energy = 150;
  });
  assert.ok(validateTuning(tUnaff).some((i) => i.code === 'UNAFFORDABLE_SKILL'));

  // Height !== radius * 2
  const tHeight = makeLabTuning((t) => {
    t.units.arc_sniper.height = 1000;
  });
  assert.ok(validateTuning(tHeight).some((i) => i.code === 'INVALID_HEIGHT'));

  // Overlapping platforms & flat ramp
  const sBadTerrain = makeLabScenario((s) => {
    s.platforms = [
      { id: 'plat_a', minX: 6000, maxX: 10000, minZ: 4000, maxZ: 8000, elevationMm: 1000 },
      { id: 'plat_b', minX: 9000, maxX: 12000, minZ: 5000, maxZ: 9000, elevationMm: 1000 },
    ];
    s.ramps = [
      {
        id: 'ramp_flat',
        minX: 4000,
        maxX: 6000,
        minZ: 5000,
        maxZ: 7000,
        fromElevationMm: 1000,
        toElevationMm: 1000,
        axis: 'x',
        ascendingDir: 1,
      },
    ];
  });
  const sIssues = validateScenario(sBadTerrain, tOk);
  assert.ok(sIssues.some((i) => i.code === 'OVERLAPPING_PLATFORM'));
  assert.ok(sIssues.some((i) => i.code === 'INVALID_RAMP_ELEVATION'));

  // Bad wave trigger & bad objective references
  const sBadRefs = makeLabScenario((s) => {
    s.objective = { kind: 'captureZone', zoneIds: ['missing_zone'], holdTicks: 50, minimumSurvivingAllies: 1 };
    s.waves = [
      {
        id: 'w1',
        trigger: { kind: 'unit_dead', unitId: 'missing_unit' },
        spawns: [{ id: 'w1_e1', unit: 'flank_stalker', x: 16000, z: 7000, facing: { x: -10000, z: 0 } }],
      },
    ];
  });
  const refIssues = validateScenario(sBadRefs, tOk);
  assert.ok(refIssues.some((i) => i.code === 'UNKNOWN_ZONE_REF'));
  assert.ok(refIssues.some((i) => i.code === 'UNKNOWN_UNIT_REF'));

  // Unknown field & negative zero rejected
  const negZero = parseStrictJson('{"a": -0}');
  assert.ok(negZero.issues.some((i) => i.code === 'NEGATIVE_ZERO'));
});

test('LAB-04 — All 8 composable v6 skill primitives (shield, buff, debuff, pull, line, placeHazard, cleanse, areaHeal) + preview & replay parity', () => {
  const tuning = makeLabTuning((t) => {
    // Quiet enemy skills so we control every interaction deterministically
    for (const sk of Object.values(t.skills)) {
      sk.initialReadyTick = 0;
    }
    t.units.breach_sapper.skills = { Q: 'lab_cripple_pulse', E: 'lab_mark_target' };
    t.skills.lab_cripple_pulse.initialReadyTick = 900;
    t.skills.lab_mark_target.initialReadyTick = 900;
    t.skills.hound_dash.initialReadyTick = 900;
  });

  const scenario = makeLabScenario((s) => {
    s.allies = [
      { id: 'ally_warden', unit: 'vanguard_warden', x: 5000, z: 7000, facing: { x: 10000, z: 0 }, startHp: 600 },
      { id: 'ally_sniper', unit: 'arc_sniper', x: 3500, z: 7000, facing: { x: 10000, z: 0 }, startHp: 250 },
      { id: 'ally_eng', unit: 'field_engineer', x: 4000, z: 5800, facing: { x: 10000, z: 0 }, startHp: 300 },
      { id: 'ally_striker', unit: 'assault_striker', x: 5000, z: 5800, facing: { x: 10000, z: 0 }, startHp: 350 },
    ];
    s.enemies = [
      { id: 'enemy_e1', unit: 'breach_sapper', x: 9500, z: 7000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_e2', unit: 'flank_stalker', x: 11200, z: 7000, facing: { x: -10000, z: 0 } },
    ];
    s.obstacles = [
      { id: 'mid_cover', kind: 'low', minX: 7200, maxX: 8000, minZ: 6400, maxZ: 7600, height: 800, maxHp: 100 },
    ];
  });

  const engine = createCombat(tuning, scenario);

  // 1. Shield (vanguard_warden Q: lab_barrier_dome)
  const prevShield = engine.preview({
    kind: 'cast',
    actorId: 'ally_warden',
    slot: 'Q',
    target: { kind: 'point', pos: { x: 5000, z: 7000 } },
  });
  assert.equal(prevShield.ok, true);
  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_warden', slot: 'Q', target: { kind: 'point', pos: { x: 5000, z: 7000 } } }).ok,
    true
  );

  // 2. Buff (assault_striker Q: lab_overdrive_buff -> haste)
  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_striker', slot: 'Q', target: { kind: 'self' } }).ok,
    true
  );

  // 3. Line (arc_sniper Q: lab_piercing_rail -> pierces low cover & hits both aligned enemies!)
  const prevLine = engine.preview({
    kind: 'cast',
    actorId: 'ally_sniper',
    slot: 'Q',
    target: { kind: 'point', pos: { x: 11200, z: 7000 } },
  });
  assert.equal(prevLine.ok, true);
  assert.equal(prevLine.footprint.kind, 'capsule');
  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_sniper', slot: 'Q', target: { kind: 'point', pos: { x: 11200, z: 7000 } } }).ok,
    true
  );

  // 4. AreaHeal (field_engineer Q: lab_repair_field -> heals allies + grants shield)
  assert.equal(
    engine.issue({ kind: 'cast', actorId: 'ally_eng', slot: 'Q', target: { kind: 'point', pos: { x: 4500, z: 6500 } } }).ok,
    true
  );

  engine.advance(55);
  const evs1 = engine.getAllEvents();
  assert.ok(evs1.some((e) => e.type === 'shield_applied' && e.targetId === 'ally_warden'));
  assert.ok(evs1.some((e) => e.type === 'status_applied' && e.statusId === 'haste' && e.targetId === 'ally_striker'));
  assert.ok(evs1.some((e) => e.type === 'heal' && e.skillId === 'lab_repair_field'));
  // Piercing rail damaged cover AND hit enemy_e1
  assert.ok(evs1.some((e) => e.type === 'obstacle_damage' && e.obstacleId === 'mid_cover' && e.skillId === 'lab_piercing_rail'));
  assert.ok(evs1.some((e) => e.type === 'hit' && e.skillId === 'lab_piercing_rail' && e.targetId === 'enemy_e1'));

  // 5. Pull (arc_sniper E: lab_vortex_pull) & 6. PlaceHazard (field_engineer E: lab_proximity_mine)
  const e1BeforePull = engine.getState().units.find((u) => u.id === 'enemy_e1')!;
  assert.equal(
    engine.issue({
      kind: 'cast',
      actorId: 'ally_sniper',
      slot: 'E',
      target: { kind: 'point', pos: { x: e1BeforePull.body.x - 1500, z: e1BeforePull.body.z } },
    }).ok,
    true
  );
  assert.equal(
    engine.issue({
      kind: 'cast',
      actorId: 'ally_eng',
      slot: 'E',
      target: { kind: 'point', pos: { x: e1BeforePull.body.x, z: e1BeforePull.body.z } },
    }).ok,
    true
  );

  engine.advance(60);
  const evs2 = engine.getAllEvents();
  assert.ok(evs2.some((e) => e.type === 'pull' && e.skillId === 'lab_vortex_pull'));
  assert.ok(evs2.some((e) => e.type === 'dynamic_hazard_spawn' && e.skillId === 'lab_proximity_mine'));
  assert.ok(evs2.some((e) => e.type === 'hazard_pulse' && e.skillId === 'lab_proximity_mine'));

  // 7. Debuff & 8. Cleanse: let enemy apply debuff or test cleanse directly
  // Give ally_warden a debuff by enabling enemy_e1's lab_cripple_pulse on a clean mini-fixture
  const tDebuff = makeLabTuning((t) => {
    t.skills.lab_cripple_pulse.initialReadyTick = 0;
    t.skills.lab_cripple_pulse.castTicks = 2;
    t.skills.lab_cripple_pulse.channelTicks = 4;
    t.skills.lab_cripple_pulse.pulseTicks = [1];
  });
  const sDebuff = makeLabScenario((s) => {
    s.allies = [
      { id: 'ally_striker', unit: 'assault_striker', x: 6000, z: 7000, facing: { x: 10000, z: 0 }, startHp: 350, startBreak: 50 },
    ];
    s.enemies = [
      { id: 'enemy_sapper', unit: 'breach_sapper', x: 10000, z: 7000, facing: { x: -10000, z: 0 } },
    ];
    s.allies[0].tactic = 'hold_fire';
  });
  // Put cripple pulse on Q for sapper
  tDebuff.units.breach_sapper.skills = { Q: 'lab_cripple_pulse', E: 'lab_mark_target' };
  const engDebuff = createCombat(tDebuff, sDebuff);
  engDebuff.advance(25);
  assert.ok(
    engDebuff.getAllEvents().some((e) => e.type === 'status_applied' && e.statusId === 'slow' && e.targetId === 'ally_striker'),
    'Expected enemy debuff skill to apply slow'
  );
  // Cast cleanse (assault_striker E: lab_cleanse_surge)
  assert.equal(
    engDebuff.issue({ kind: 'cast', actorId: 'ally_striker', slot: 'E', target: { kind: 'point', pos: { x: 6000, z: 7000 } } }).ok,
    true
  );
  engDebuff.advance(15);
  const strikerAfter = engDebuff.getState().units.find((u) => u.id === 'ally_striker')!;
  assert.equal(strikerAfter.statuses.some((s) => s.id === 'slow'), false, 'Cleanse should remove slow');
  assert.ok(engDebuff.getAllEvents().some((e) => e.type === 'cleanse' && e.targetId === 'ally_striker'));

  // Full v6 replay canonical verification!
  const ver1 = verifyReplay(engine.exportReplay());
  assert.equal(ver1.ok, true, `v6 replay failed at ${ver1.mismatchPath}`);
  const ver2 = verifyReplay(engDebuff.exportReplay());
  assert.equal(ver2.ok, true, `v6 debuff/cleanse replay failed at ${ver2.mismatchPath}`);
});

test('LAB-05 — Greybox terrain: platforms, ledge blocking, ramp traversal, high-ground bonus, slow/boost zones & periodic hazards', () => {
  const platforms = [{ id: 'high_deck', minX: 8000, maxX: 14000, minZ: 4000, maxZ: 10000, elevationMm: 1200 }];
  const ramps = [
    {
      id: 'west_ramp',
      minX: 5500,
      maxX: 8000,
      minZ: 6000,
      maxZ: 8000,
      fromElevationMm: 0,
      toElevationMm: 1200,
      axis: 'x' as const,
      ascendingDir: 1 as const,
    },
  ];

  // Elevation sampling & ledge blocking unit checks
  assert.equal(getGroundElevationAt({ x: 3000, z: 7000 }, platforms, ramps), 0);
  assert.equal(getGroundElevationAt({ x: 6750, z: 7000 }, platforms, ramps), 600);
  assert.equal(getGroundElevationAt({ x: 10000, z: 7000 }, platforms, ramps), 1200);
  // Stepping directly over south cliff of platform is blocked!
  assert.equal(isSegmentElevationLegal({ x: 10000, z: 3000 }, { x: 10000, z: 5000 }, platforms, ramps, 450), false);
  // Walking up west_ramp from x=5000 to x=9000 at z=7000 is legal!
  assert.equal(isSegmentElevationLegal({ x: 5000, z: 7000 }, { x: 9000, z: 7000 }, platforms, ramps, 450), true);

  // Pathfinding routes around cliff up the ramp onto platform
  const tuning = makeLabTuning((t) => {
    for (const sk of Object.values(t.skills)) sk.initialReadyTick = 900;
  });
  const scenario = makeLabScenario((s) => {
    s.platforms = platforms;
    s.ramps = ramps;
    s.terrainZones = [
      {
        id: 'mud_patch',
        kind: 'slow',
        shape: 'rect',
        minX: 3000,
        maxX: 5000,
        minZ: 9000,
        maxZ: 11500,
        moveCostBps: 5000,
      },
      {
        id: 'hazard_vent',
        kind: 'hazard',
        shape: 'circle',
        x: 11000,
        z: 12000,
        radius: 1500,
        damagePerPulse: 40,
        breakPerPulse: 15,
        pulseIntervalTicks: 10,
        initialDelayTicks: 5,
        activeDurationTicks: 25,
        inactiveDurationTicks: 20,
        telegraphTicks: 5,
        affectsTeams: 'all',
      },
    ];
    s.allies = [
      // Starts south of cliff — must route west to west_ramp and climb up to (10000, 7000)
      { id: 'ally_climber', unit: 'assault_striker', x: 9000, z: 2500, facing: { x: 0, z: 10000 } },
      // Starts on high ground overlooking low cover
      { id: 'ally_hg', unit: 'arc_sniper', x: 10000, z: 7000, facing: { x: 10000, z: 0 } },
      // Starts inside mud patch to verify slow speed
      { id: 'ally_mud', unit: 'assault_striker', x: 3500, z: 10000, facing: { x: 10000, z: 0 } },
      // Starts inside hazard vent to verify telegraph -> pulse -> hit
      { id: 'ally_haz', unit: 'vanguard_warden', x: 11000, z: 12000, facing: { x: 10000, z: 0 } },
    ];
    s.enemies = [
      { id: 'enemy_low', unit: 'breach_sapper', x: 17500, z: 7000, facing: { x: -10000, z: 0 } },
    ];
    s.obstacles = [];
  });

  const engine = createCombat(tuning, scenario);
  assert.equal(engine.getState().units.find((u) => u.id === 'ally_hg')!.elevationMm, 1200);
  assert.equal(engine.getState().units.find((u) => u.id === 'ally_climber')!.elevationMm, 0);

  // Command climber onto elevated platform
  const movePrev = engine.preview({ kind: 'move', actorId: 'ally_climber', pos: { x: 10000, z: 7000 } });
  assert.equal(movePrev.ok, true);
  assert.ok(movePrev.path.length >= 3, `Expected ramp detour path (>=3 waypoints), got ${movePrev.path.length}`);
  assert.equal(engine.issue({ kind: 'move', actorId: 'ally_climber', pos: { x: 10000, z: 7000 } }).ok, true);
  assert.equal(engine.issue({ kind: 'move', actorId: 'ally_mud', pos: { x: 5000, z: 10000 } }).ok, true);

  engine.advance(140);
  const climberAfter = engine.getState().units.find((u) => u.id === 'ally_climber')!;
  assert.equal(climberAfter.elevationMm, 1200, 'Climber should reach 1200mm platform via ramp');

  // Verify hazard telegraph + pulse + hit occurred on ally_haz
  const evs = engine.getAllEvents();
  assert.ok(evs.some((e) => e.type === 'hazard_telegraph' && e.reason === 'hazard_vent'));
  assert.ok(evs.some((e) => e.type === 'hazard_hit' && e.targetId === 'ally_haz'));
  assert.ok((engine.getState().metrics.hazardHits ?? 0) > 0);

  // Verify high ground damage bonus: arc_sniper auto base damage is 14 -> 14 * 11500 / 10000 = 16!
  const hgHits = evs.filter((e) => e.type === 'hit' && e.actorId === 'ally_hg' && e.targetId === 'enemy_low');
  assert.ok(hgHits.length > 0, 'High-ground sniper should hit low-ground enemy');
  assert.equal(hgHits[0].damage, 16, 'High ground +15% damage bonus should turn 14 auto damage into 16');

  assert.equal(verifyReplay(engine.exportReplay()).ok, true);
});

test('LAB-06 — Flexible objectives (captureZone, defendTarget, survive, destroyObstacles, defeatTargets, compound) & wave triggers', () => {
  const tuning = makeLabTuning((t) => {
    for (const sk of Object.values(t.skills)) sk.initialReadyTick = 900;
  });

  // 1. captureZone + wave triggered by zone_entered & objective_progress
  const sCap = makeLabScenario((s) => {
    s.timeLimitTicks = 300;
    s.terrainZones = [
      { id: 'zone_alpha', kind: 'capture', shape: 'circle', x: 6000, z: 7000, radius: 1800, label: 'Alpha Point' },
    ];
    s.objective = { kind: 'captureZone', zoneIds: ['zone_alpha'], holdTicks: 25, requireUncontested: true, minimumSurvivingAllies: 1 };
    s.allies = [{ id: 'ally_cap', unit: 'vanguard_warden', x: 6000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_far', unit: 'breach_sapper', x: 18000, z: 12000, facing: { x: -10000, z: 0 } }];
    s.waves = [
      {
        id: 'wave_entry',
        label: 'Zone Response',
        trigger: { kind: 'zone_entered', zoneId: 'zone_alpha', team: 'ally' },
        telegraphTicks: 5,
        spawns: [{ id: 'w_stalker', unit: 'flank_stalker', x: 17000, z: 2000, facing: { x: -10000, z: 0 } }],
      },
      {
        id: 'wave_prog',
        label: 'Mid-Capture Reinforcements',
        trigger: { kind: 'objective_progress', minPct: 40 },
        telegraphTicks: 0,
        spawns: [{ id: 'w_sapper', unit: 'breach_sapper', x: 18000, z: 2000, facing: { x: -10000, z: 0 } }],
      },
    ];
  });
  const eCap = createCombat(tuning, sCap);
  eCap.advance(40);
  assert.equal(eCap.getState().result, 'victory');
  assert.ok(eCap.getAllEvents().some((e) => e.type === 'wave_telegraph' && e.reason === 'wave_entry'));
  assert.ok(eCap.getAllEvents().some((e) => e.type === 'wave_spawn' && e.reason === 'wave_entry'));
  assert.ok(eCap.getAllEvents().some((e) => e.type === 'wave_spawn' && e.reason === 'wave_prog'));
  assert.equal(verifyReplay(eCap.exportReplay()).ok, true);

  // 2. defendTarget (VIP death -> immediate defeat!) + tick wave
  const sDefFail = makeLabScenario((s) => {
    s.timeLimitTicks = 300;
    s.objective = { kind: 'defendTarget', targetUnitId: 'ally_vip', surviveTicks: 200, minimumSurvivingAllies: 1 };
    s.allies = [
      { id: 'ally_vip', unit: 'relay_beacon', x: 8000, z: 7000, facing: { x: 10000, z: 0 }, startHp: 15 },
      { id: 'ally_guard', unit: 'vanguard_warden', x: 2000, z: 2000, facing: { x: 10000, z: 0 } },
    ];
    s.enemies = [{ id: 'enemy_killer', unit: 'flank_stalker', x: 9200, z: 7000, facing: { x: -10000, z: 0 } }];
  });
  const eDefFail = createCombat(tuning, sDefFail);
  eDefFail.advance(50);
  assert.equal(eDefFail.getState().result, 'defeat', 'VIP death must immediately fail defendTarget');

  // 3. survive objective
  const sSurv = makeLabScenario((s) => {
    s.timeLimitTicks = 200;
    s.objective = { kind: 'survive', surviveTicks: 30, minimumSurvivingAllies: 1 };
    s.allies = [{ id: 'ally_s', unit: 'vanguard_warden', x: 3000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_s', unit: 'breach_sapper', x: 18000, z: 7000, facing: { x: -10000, z: 0 } }];
  });
  const eSurv = createCombat(tuning, sSurv);
  eSurv.advance(40);
  assert.equal(eSurv.getState().result, 'victory');
  assert.equal(eSurv.getState().tick, 30);

  // 4. destroyObstacles + obstacle_destroyed wave trigger + compound objective
  const sObs = makeLabScenario((s) => {
    s.timeLimitTicks = 300;
    s.obstacles = [
      { id: 'core_wall', kind: 'low', minX: 7000, maxX: 8000, minZ: 6400, maxZ: 7600, height: 800, maxHp: 30 },
    ];
    s.objective = {
      kind: 'compound',
      mode: 'any',
      subObjectives: [
        { kind: 'destroyObstacles', obstacleIds: ['core_wall'], minimumSurvivingAllies: 1 },
        { kind: 'defeatTargets', targetIds: ['enemy_far'], minimumSurvivingAllies: 1 },
      ],
      minimumSurvivingAllies: 1,
    };
    s.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 4000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_far', unit: 'breach_sapper', x: 17000, z: 7000, facing: { x: -10000, z: 0 } }];
    s.waves = [
      {
        id: 'wave_breach',
        trigger: { kind: 'obstacle_destroyed', obstacleId: 'core_wall' },
        spawns: [{ id: 'w_e1', unit: 'flank_stalker', x: 15000, z: 7000, facing: { x: -10000, z: 0 } }],
      },
    ];
  });
  const tObs = makeLabTuning((t) => {
    t.skills.lab_piercing_rail.initialReadyTick = 0;
  });
  const eObs = createCombat(tObs, sObs);
  eObs.issue({ kind: 'cast', actorId: 'ally_sniper', slot: 'Q', target: { kind: 'point', pos: { x: 10000, z: 7000 } } });
  eObs.advance(60);
  assert.equal(eObs.getState().result, 'victory');
  assert.ok(eObs.getAllEvents().some((e) => e.type === 'obstacle_destroyed' && e.obstacleId === 'core_wall'));
  assert.ok(eObs.getAllEvents().some((e) => e.type === 'wave_spawn' && e.reason === 'wave_breach'));

  // 5. eliminateAll with pending wave MUST NOT win early!
  const sWaveHold = makeLabScenario((s) => {
    s.timeLimitTicks = 200;
    s.objective = { kind: 'eliminateAll', minimumSurvivingAllies: 1, requireClearWaves: true };
    s.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 4000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_1', unit: 'flank_stalker', x: 7000, z: 7000, facing: { x: -10000, z: 0 }, startHp: 10 }];
    s.waves = [
      {
        id: 'late_wave',
        trigger: { kind: 'enemies_remaining', count: 0 },
        telegraphTicks: 5,
        spawns: [{ id: 'enemy_2', unit: 'flank_stalker', x: 12000, z: 7000, facing: { x: -10000, z: 0 }, startHp: 450 }],
      },
    ];
  });
  const eHold = createCombat(tuning, sWaveHold);
  eHold.advance(10);
  assert.equal(eHold.getState().result, 'running', 'Should not win while late_wave is still pending/telegraphing');
  eHold.advance(15);
  assert.ok(eHold.getState().units.some((u) => u.id === 'enemy_2' && u.alive), 'late_wave enemy_2 should have spawned');
});

test('LAB-07 — Generalized enemy AI profiles & dynamic Team Auto on custom non-canonical v6 squad', () => {
  const tuning = makeLabTuning();
  const scenario = makeLabScenario((s) => {
    s.timeLimitTicks = 450;
    s.enemies = [
      { id: 'enemy_marksman', unit: 'arc_marksman', x: 13500, z: 7000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_drone', unit: 'warden_drone', x: 12000, z: 5000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_stalker', unit: 'flank_stalker', x: 10500, z: 7000, facing: { x: -10000, z: 0 } },
    ];
  });

  const engine = createCombat(tuning, scenario, { teamAutoMode: true });
  engine.advance(250);
  const evs = engine.getAllEvents();

  // Custom non-canonical allies actively cast their custom v6 skills via dynamic Team Auto
  const allySkillStarts = evs.filter(
    (e) => e.type === 'skill_start' && (e.actorId?.startsWith('ally_') ?? false)
  );
  assert.ok(allySkillStarts.length >= 2, `Expected custom allies to cast skills in Team Auto, got ${allySkillStarts.length}`);

  // Custom enemy archetypes actively cast their custom v6 skills via generalized enemy dispatcher
  const enemySkillStarts = evs.filter(
    (e) => e.type === 'skill_start' && (e.actorId?.startsWith('enemy_') ?? false)
  );
  assert.ok(enemySkillStarts.length >= 1, `Expected custom enemies to cast skills, got ${enemySkillStarts.length}`);

  // Deterministic replay parity
  assert.equal(verifyReplay(engine.exportReplay()).ok, true);
});

test('LAB-08 — Designer CLI (levels, inspect, validate --level --variant, branch, compare) & v6 DSL verbs/predicates/ASCII map', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotrpg-lab-cli-'));
  try {
    const pkgDir = path.join(tmpDir, 'sample_pkg');
    fs.mkdirSync(pkgDir, { recursive: true });

    const manifest: LevelPackageManifest = {
      packageVersion: 1,
      id: 'sample_pkg',
      version: '1.0.0',
      displayName: 'Sample Lab Level',
      subtitle: 'CLI Verification Arena',
      category: 'custom',
      tags: ['cli', 'test'],
      author: 'Test Harness',
      description: 'Tests inspect, validate, branch, compare, and DSL verbs.',
      sharedAssetsVersion: 1,
      tuningFile: 'tuning.json',
      scenarioFile: 'scenario.json',
      variants: {
        tough: {
          displayName: 'Tough',
          description: 'Higher enemy HP',
          tuningOverrides: { units: { breach_sapper: { maxHp: 800 } } },
        },
      },
    };
    const rawTuning = {
      schemaVersion: 6,
      ruleset: 'tactical-lab-v6',
      extendsShared: true,
    };
    const rawScenario = makeLabScenario((s) => {
      s.platforms = [{ id: 'p1', minX: 8000, maxX: 11000, minZ: 5000, maxZ: 9000, elevationMm: 1000 }];
      s.ramps = [
        { id: 'r1', minX: 6000, maxX: 8000, minZ: 6000, maxZ: 8000, fromElevationMm: 0, toElevationMm: 1000, axis: 'x', ascendingDir: 1 },
      ];
      s.terrainZones = [
        { id: 'cap1', kind: 'capture', shape: 'circle', x: 9500, z: 7000, radius: 1400 },
        { id: 'mud1', kind: 'slow', shape: 'rect', minX: 4000, maxX: 5500, minZ: 2000, maxZ: 4000, moveCostBps: 5500 },
      ];
      s.waves = [
        {
          id: 'w_tick',
          label: 'Tick Wave',
          trigger: { kind: 'tick', atTick: 20 },
          spawns: [{ id: 'enemy_reinforce', unit: 'flank_stalker', x: 17000, z: 7000, facing: { x: -10000, z: 0 } }],
        },
      ];
    });

    const manifestPath = path.join(pkgDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    fs.writeFileSync(path.join(pkgDir, 'tuning.json'), JSON.stringify(rawTuning, null, 2));
    fs.writeFileSync(path.join(pkgDir, 'scenario.json'), JSON.stringify(rawScenario, null, 2));

    const runCli = (args: string[]): string =>
      execFileSync(process.execPath, ['dist/combat-cli.mjs', ...args], {
        cwd: process.cwd(),
        encoding: 'utf8',
      });

    // 1. levels
    const levelsJson = JSON.parse(runCli(['levels', '--json']));
    assert.equal(levelsJson.ok, true);
    assert.ok(Array.isArray(levelsJson.levels));

    // 2. validate --level --variant
    const valJson = JSON.parse(runCli(['validate', '--level', manifestPath, '--variant', 'tough', '--json']));
    assert.equal(valJson.ok, true);
    assert.equal(valJson.schemaVersion, 6);
    assert.equal(valJson.variantId, 'tough');

    // 3. inspect
    const inspectText = runCli(['inspect', '--level', manifestPath]);
    assert.match(inspectText, /Sample Lab Level/);
    assert.match(inspectText, /TERRAIN/);
    assert.match(inspectText, /Platforms \(1\)/);
    assert.match(inspectText, /Ramps \(1\)/);
    assert.match(inspectText, /WAVES \(1\)/);
    assert.match(inspectText, /LEGEND:/);

    // 4. init + exec new DSL verbs + dynamic unit alias + v6 predicates + branch
    const stA = path.join(tmpDir, 'state-a.json');
    const stB = path.join(tmpDir, 'state-b.json');
    runCli(['init', '--level', manifestPath, '--state', stA]);

    const dslOut = runCli([
      'exec',
      '--state',
      stA,
      'objectives\nterrain\nwaves\nintent\nloadout warden\nforecasts\nwarden cast Q 4 7\nadvance 25\nassert wave w_tick\nassert shield warden > 0\nassert elevation warden = 0',
    ]);
    assert.match(dslOut, /OBJECTIVES:/);
    assert.match(dslOut, /TERRAIN/);
    assert.match(dslOut, /WAVES \(1\):/);
    assert.match(dslOut, /ENEMY INTENT:/);
    assert.match(dslOut, /LOADOUTS:/);
    assert.match(dslOut, /DELIVERY FORECASTS/);

    // branch checkpoint
    const brJson = JSON.parse(runCli(['branch', stA, stB, '--json']));
    assert.equal(brJson.ok, true);
    assert.equal(brJson.tick, 25);

    // 5. compare across variants + policies, and from-state branching
    const cmpJson = JSON.parse(
      runCli(['compare', '--level', manifestPath, '--variants', 'default,tough', '--policy', 'idle,team-auto', '--json'])
    );
    assert.equal(cmpJson.ok, true);
    assert.equal(cmpJson.runs.length, 4);
    assert.ok(cmpJson.runs.every((r: { stateHash: string }) => r.stateHash.length === 12));

    const scriptPath = path.join(tmpDir, 'branch-plan.txt');
    fs.writeFileSync(scriptPath, 'team_auto on\nadvance 40\n');
    const cmpBranch = JSON.parse(
      runCli(['compare', '--from-state', stB, '--policy', 'idle', '--script', `auto_branch:${scriptPath}`, '--json'])
    );
    assert.equal(cmpBranch.ok, true);
    assert.equal(cmpBranch.runs.length, 2);

    // Direct in-memory ASCII map check for v6 terrain symbols
    const resolved = resolveLevelPackage({
      manifest,
      rawTuning,
      rawScenario,
      sharedAssets,
    });
    const eng = createCombat(resolved.tuning as TuningConfig, resolved.scenario as ScenarioConfig);
    const ctrl = new DslController(eng);
    assert.equal(ctrl.selectedActorId, 'ally_warden');
    const ascii = formatAsciiMap(eng.observe(), 1000);
    assert.equal(ascii.ok, true);
    if (ascii.ok) {
      assert.match(ascii.text, /\^/); // platform
      assert.match(ascii.text, /\//); // ramp
      assert.match(ascii.text, /Z/); // capture zone
      assert.match(ascii.text, /~/); // slow zone
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
