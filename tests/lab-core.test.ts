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
  deepMergeOverlay,
  LevelPackageError,
  LevelPackageManifest,
  resolveLevelPackage,
  SharedAssetLibrary,
} from '../src/combat/levels';
import { listLevelPackages, loadLevelPackage, loadSharedAssetLibrary } from '../src/combat/levels/node-loader';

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

  const localBaselineDir = path.resolve(process.cwd(), 'artifacts/baseline-ec36719');
  const mainRepoBaselineDir = 'e:\\dev\\RobotRPGReborn\\artifacts\\baseline-ec36719';
  const baselineDir = fs.existsSync(localBaselineDir) ? localBaselineDir : mainRepoBaselineDir;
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

test('LAB-09 — Compound captureZone requireUncontested: false & strict softlock/reference validation', () => {
  const tuning = makeLabTuning((t) => {
    for (const sk of Object.values(t.skills)) sk.initialReadyTick = 900;
  });

  const runContestedCase = (objective: ObjectiveConfig): number => {
    const s = makeLabScenario((sc) => {
      sc.timeLimitTicks = 120;
      sc.terrainZones = [
        { id: 'cap_mid', kind: 'capture', shape: 'circle', x: 10000, z: 7000, radius: 2200 },
      ];
      sc.allies = [
        { id: 'ally_warden', unit: 'vanguard_warden', x: 9300, z: 7000, facing: { x: 10000, z: 0 } },
      ];
      sc.enemies = [
        { id: 'enemy_sapper', unit: 'breach_sapper', x: 10700, z: 7000, facing: { x: -10000, z: 0 } },
      ];
      sc.objective = objective;
    });
    const eng = createCombat(tuning, s);
    eng.advance(15);
    const z = eng.getState().terrainZones?.find((x) => x.id === 'cap_mid');
    return z?.captureProgressTicks ?? 0;
  };

  const standaloneProg = runContestedCase({
    kind: 'captureZone',
    zoneIds: ['cap_mid'],
    holdTicks: 40,
    requireUncontested: false,
    minimumSurvivingAllies: 1,
  });
  const compAllProg = runContestedCase({
    kind: 'compound',
    mode: 'all',
    minimumSurvivingAllies: 1,
    subObjectives: [
      { kind: 'captureZone', zoneIds: ['cap_mid'], holdTicks: 40, requireUncontested: false, minimumSurvivingAllies: 1 },
      { kind: 'survive', surviveTicks: 50, minimumSurvivingAllies: 1 },
    ],
  });
  const compAnyProg = runContestedCase({
    kind: 'compound',
    mode: 'any',
    minimumSurvivingAllies: 1,
    subObjectives: [
      { kind: 'captureZone', zoneIds: ['cap_mid'], holdTicks: 40, requireUncontested: false, minimumSurvivingAllies: 1 },
      { kind: 'defeatTargets', targetIds: ['enemy_sapper'], minimumSurvivingAllies: 1 },
    ],
  });
  const nestedProg = runContestedCase({
    kind: 'compound',
    mode: 'all',
    minimumSurvivingAllies: 1,
    subObjectives: [
      {
        kind: 'compound',
        mode: 'any',
        minimumSurvivingAllies: 1,
        subObjectives: [
          { kind: 'captureZone', zoneIds: ['cap_mid'], holdTicks: 40, requireUncontested: false, minimumSurvivingAllies: 1 },
          { kind: 'survive', surviveTicks: 90, minimumSurvivingAllies: 1 },
        ],
      },
      { kind: 'survive', surviveTicks: 10, minimumSurvivingAllies: 1 },
    ],
  });

  assert.ok(standaloneProg >= 10, `Expected contested progress >= 10, got ${standaloneProg}`);
  assert.equal(compAllProg, standaloneProg);
  assert.equal(compAnyProg, standaloneProg);
  assert.equal(nestedProg, standaloneProg);

  // Conflicting requireUncontested across compound sub-objectives on same zoneId rejected
  const sConflict = makeLabScenario((sc) => {
    sc.terrainZones = [{ id: 'cap_mid', kind: 'capture', shape: 'circle', x: 10000, z: 7000, radius: 1500 }];
    sc.objective = {
      kind: 'compound',
      mode: 'any',
      minimumSurvivingAllies: 1,
      subObjectives: [
        { kind: 'captureZone', zoneIds: ['cap_mid'], holdTicks: 30, requireUncontested: true, minimumSurvivingAllies: 1 },
        { kind: 'captureZone', zoneIds: ['cap_mid'], holdTicks: 50, requireUncontested: false, minimumSurvivingAllies: 1 },
      ],
    };
  });
  assert.ok(validateScenario(sConflict, tuning).some((i) => i.code === 'CONFLICTING_CAPTURE_RULE'));

  // Indestructible obstacle in destroyObstacles rejected
  const sIndest = makeLabScenario((sc) => {
    sc.obstacles = [{ id: 'solid_wall', kind: 'high', minX: 9000, maxX: 10000, minZ: 6000, maxZ: 8000, height: 2200, maxHp: 0 }];
    sc.objective = { kind: 'destroyObstacles', obstacleIds: ['solid_wall'], minimumSurvivingAllies: 1 };
  });
  assert.ok(validateScenario(sIndest, tuning).some((i) => i.code === 'INVALID_OBJECTIVE_OBSTACLE'));

  // Non-capture zone in captureZone & defendTarget rejected
  const sBadCapZone = makeLabScenario((sc) => {
    sc.terrainZones = [{ id: 'mud_1', kind: 'slow', shape: 'rect', minX: 8000, maxX: 10000, minZ: 6000, maxZ: 8000, moveCostBps: 5000 }];
    sc.objective = { kind: 'captureZone', zoneIds: ['mud_1'], holdTicks: 30, minimumSurvivingAllies: 1 };
  });
  assert.ok(validateScenario(sBadCapZone, tuning).some((i) => i.code === 'INVALID_OBJECTIVE_ZONE'));

  const sBadDefZone = makeLabScenario((sc) => {
    sc.terrainZones = [{ id: 'boost_1', kind: 'boost', shape: 'rect', minX: 8000, maxX: 10000, minZ: 6000, maxZ: 8000, moveCostBps: 13000 }];
    sc.objective = { kind: 'defendTarget', zoneId: 'boost_1', surviveTicks: 100, minimumSurvivingAllies: 1 };
  });
  assert.ok(validateScenario(sBadDefZone, tuning).some((i) => i.code === 'INVALID_OBJECTIVE_ZONE'));

  // aiProfile.targetZoneId & targetUnitId validation on BOTH UnitConfig and SpawnConfig
  const tBadProf = makeLabTuning((t) => {
    t.units.breach_sapper.aiProfile = {
      behavior: 'objective_hunter',
      aggroMode: 'vip_target',
      targetZoneId: 'nonexistent_zone',
      targetUnitId: 'nonexistent_unit',
    };
  });
  const profIssues = validateScenario(makeLabScenario(), tBadProf);
  assert.ok(profIssues.some((i) => i.code === 'UNKNOWN_ZONE_REF'));
  assert.ok(profIssues.some((i) => i.code === 'UNKNOWN_UNIT_REF'));

  const sBadSpawnProf = makeLabScenario((sc) => {
    sc.enemies[0].aiProfile = { targetZoneId: 'missing_z', targetUnitId: 'missing_u' };
  });
  const spawnProfIssues = validateScenario(sBadSpawnProf, tuning);
  assert.ok(spawnProfIssues.some((i) => i.code === 'UNKNOWN_ZONE_REF'));
  assert.ok(spawnProfIssues.some((i) => i.code === 'UNKNOWN_UNIT_REF'));
});

test('LAB-10 — Checkpoint compare --from-state policies, rush on wave-0, dynamic spam, non-truncated table & CLI --help', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'robotrpg-lab-cmp-'));
  try {
    const runCli = (args: string[]): string =>
      execFileSync(process.execPath, ['dist/combat-cli.mjs', ...args], {
        cwd: process.cwd(),
        encoding: 'utf8',
      });

    // 1. --help, -h, help exit 0 and print usage
    for (const flag of ['--help', '-h', 'help']) {
      const helpOut = runCli([flag]);
      assert.match(helpOut, /Usage:/);
      assert.match(helpOut, /compare/);
    }

    // Build a small package with a long variant name `fast_capture`
    const pkgDir = path.join(tmpDir, 'cmp_pkg');
    fs.mkdirSync(pkgDir, { recursive: true });
    const manifest: LevelPackageManifest = {
      packageVersion: 1,
      id: 'cmp_pkg',
      version: '1.0.0',
      displayName: 'Compare Test Arena',
      subtitle: 'Policy Differentiation',
      category: 'custom',
      tags: ['test'],
      author: 'Test',
      description: 'Checkpoint compare & wave-0 rush test.',
      sharedAssetsVersion: 1,
      tuningFile: 'tuning.json',
      scenarioFile: 'scenario.json',
      variants: {
        fast_capture: {
          displayName: 'Fast Capture',
          description: 'Shorter time limit',
          scenarioOverrides: { timeLimitTicks: 300 },
        },
      },
    };
    const rawTuning = { schemaVersion: 6, ruleset: 'tactical-lab-v6', extendsShared: true };
    const rawScenario = makeLabScenario((s) => {
      s.timeLimitTicks = 350;
      s.allies = [
        { id: 'ally_warden', unit: 'vanguard_warden', x: 3500, z: 7000, facing: { x: 10000, z: 0 } },
        { id: 'ally_sniper', unit: 'arc_sniper', x: 2000, z: 8500, facing: { x: 10000, z: 0 } },
        { id: 'ally_eng', unit: 'field_engineer', x: 2000, z: 5500, facing: { x: 10000, z: 0 } },
      ];
      s.enemies = [
        { id: 'enemy_sapper', unit: 'breach_sapper', x: 13500, z: 7000, facing: { x: -10000, z: 0 } },
        { id: 'enemy_stalker', unit: 'flank_stalker', x: 13000, z: 5000, facing: { x: -10000, z: 0 } },
      ];
    });
    const manifestPath = path.join(pkgDir, 'manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    fs.writeFileSync(path.join(pkgDir, 'tuning.json'), JSON.stringify(rawTuning, null, 2));
    fs.writeFileSync(path.join(pkgDir, 'scenario.json'), JSON.stringify(rawScenario, null, 2));

    // 2. Non-truncated variant name (`fast_capture`) in table output
    const tblOut = runCli([
      'compare',
      '--level',
      manifestPath,
      '--variants',
      'fast_capture',
      '--policy',
      'idle,rush',
    ]);
    assert.match(tblOut, /fast_capture/, 'Variant name fast_capture must NOT be truncated');

    // 3. Checkpoint compare --from-state with all 4 policies produces genuine distinct behavior
    const ckpt = path.join(tmpDir, 'mid.json');
    runCli(['init', '--level', manifestPath, '--state', ckpt]);
    runCli(['advance', '10', '--state', ckpt]);

    const cmpFromState = JSON.parse(
      runCli(['compare', '--from-state', ckpt, '--policy', 'idle,rush,spam,team-auto', '--json'])
    );
    assert.equal(cmpFromState.ok, true);
    assert.equal(cmpFromState.runs.length, 4);
    const byLabel = Object.fromEntries(cmpFromState.runs.map((r: { label: string }) => [r.label, r]));
    assert.equal(byLabel['idle'].commands, 0);
    assert.ok(byLabel['rush'].commands > 0, 'rush from checkpoint must issue focus commands');
    assert.ok(byLabel['spam'].commands > byLabel['rush'].commands, 'spam from checkpoint must issue skills');
    assert.ok(byLabel['spam'].skillDamage > 0, 'v6 spam must cast custom v6 offensive skills');
    assert.notEqual(byLabel['idle'].stateHash, byLabel['rush'].stateHash);
    assert.notEqual(byLabel['rush'].stateHash, byLabel['spam'].stateHash);

    // 4. Unknown --policy rejected with exit code 1 (both fresh and --from-state)
    let badFreshCode = 0;
    try {
      runCli(['compare', '--level', manifestPath, '--policy', 'invalid_pol']);
    } catch (e: unknown) {
      badFreshCode = (e as { status?: number }).status ?? 0;
    }
    assert.equal(badFreshCode, 1, 'Unknown fresh --policy must exit 1');

    let badStateCode = 0;
    try {
      runCli(['compare', '--from-state', ckpt, '--policy', 'bogus_policy']);
    } catch (e: unknown) {
      badStateCode = (e as { status?: number }).status ?? 0;
    }
    assert.equal(badStateCode, 1, 'Unknown --from-state --policy must exit 1');

    // 5. rush policy on wave-0 scenario (0 initial enemies, wave spawns at T15) does NOT stop at T0!
    const wave0Scenario = makeLabScenario((s) => {
      s.timeLimitTicks = 250;
      s.enemies = [];
      s.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 5000, z: 7000, facing: { x: 10000, z: 0 } }];
      s.waves = [
        {
          id: 'w1',
          trigger: { kind: 'tick', atTick: 15 },
          spawns: [{ id: 'enemy_w1', unit: 'flank_stalker', x: 11000, z: 7000, facing: { x: -10000, z: 0 }, startHp: 40 }],
        },
      ];
    });
    const w0Path = path.join(tmpDir, 'wave0_scenario.json');
    const w0TuningPath = path.join(tmpDir, 'wave0_tuning.json');
    fs.writeFileSync(w0Path, JSON.stringify(wave0Scenario, null, 2));
    fs.writeFileSync(w0TuningPath, JSON.stringify(makeLabTuning(), null, 2));
    const w0Res = JSON.parse(
      runCli(['baseline', 'rush', '--tuning', w0TuningPath, '--scenario', w0Path, '--json'])
    );
    assert.ok(w0Res.endTick >= 15, `rush on wave-0 must not stop at T0 (ended at T${w0Res.endTick})`);
    assert.equal(w0Res.result, 'victory');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('LAB-11 — Team Auto v6 generalization: 36m wide arena, East-to-West frontline, multi-zone capture hold & destroyObstacles', () => {
  const tuning = makeLabTuning();

  // 1. 36m wide arena: ranged_line ally advances past x=8500 (no hardcoded 8500mm cap!)
  const sWide = makeLabScenario((s) => {
    s.arena = { width: 36000, depth: 14000 };
    s.timeLimitTicks = 300;
    s.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 3000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_far', unit: 'breach_sapper', x: 28000, z: 7000, facing: { x: -10000, z: 0 } }];
  });
  const eWide = createCombat(tuning, sWide, { teamAutoMode: true });
  eWide.advance(160);
  const sniperAfter = eWide.getState().units.find((u) => u.id === 'ally_sniper')!;
  assert.ok(sniperAfter.body.x > 10000, `Expected ranged_line to advance past 10m in 36m arena, got x=${sniperAfter.body.x}`);

  // 2. East-to-West orientation: follow_frontline positions behind frontline (east of tank when enemy is west!)
  const sEW = makeLabScenario((s) => {
    s.arena = { width: 24000, depth: 14000 };
    s.timeLimitTicks = 200;
    s.allies = [
      { id: 'ally_warden', unit: 'vanguard_warden', x: 17000, z: 7000, facing: { x: -10000, z: 0 } },
      { id: 'ally_eng', unit: 'field_engineer', x: 15000, z: 7000, facing: { x: -10000, z: 0 } },
    ];
    s.enemies = [{ id: 'enemy_west', unit: 'breach_sapper', x: 5000, z: 7000, facing: { x: 10000, z: 0 } }];
  });
  const eEW = createCombat(tuning, sEW, { teamAutoMode: true });
  eEW.advance(80);
  const tankEW = eEW.getState().units.find((u) => u.id === 'ally_warden')!;
  const engEW = eEW.getState().units.find((u) => u.id === 'ally_eng')!;
  assert.ok(engEW.body.x > tankEW.body.x, `Support should position behind (east of) tank in E->W arena: eng=${engEW.body.x}, tank=${tankEW.body.x}`);

  // 3. Multi-zone capture hold: ally with objective tactic stays in zone_a until holdTicks met, then captures zone_b!
  const sMultiCap = makeLabScenario((s) => {
    s.timeLimitTicks = 400;
    s.terrainZones = [
      { id: 'zone_a', kind: 'capture', shape: 'circle', x: 7000, z: 7000, radius: 1500 },
      { id: 'zone_b', kind: 'capture', shape: 'circle', x: 12000, z: 7000, radius: 1500 },
    ];
    s.objective = { kind: 'captureZone', zoneIds: ['zone_a', 'zone_b'], holdTicks: 20, requireUncontested: true, minimumSurvivingAllies: 1 };
    s.allies = [{ id: 'ally_runner', unit: 'assault_striker', x: 4000, z: 7000, facing: { x: 10000, z: 0 }, tactic: 'objective_push' }];
    s.enemies = [{ id: 'enemy_corner', unit: 'breach_sapper', x: 19000, z: 13000, facing: { x: -10000, z: 0 } }];
  });
  const eCap = createCombat(tuning, sMultiCap, { teamAutoMode: true });
  eCap.advance(300);
  assert.equal(eCap.getState().result, 'victory', 'Team Auto objective_push must hold zone_a to completion and then capture zone_b');

  // 4. destroyObstacles: Team Auto advances to and destroys intact objective obstacle!
  const sDestObs = makeLabScenario((s) => {
    s.timeLimitTicks = 300;
    s.obstacles = [
      { id: 'obj_pylon', kind: 'low', minX: 11000, maxX: 12000, minZ: 6500, maxZ: 7500, height: 800, maxHp: 50 },
    ];
    s.objective = {
      kind: 'compound',
      mode: 'any',
      minimumSurvivingAllies: 1,
      subObjectives: [
        { kind: 'destroyObstacles', obstacleIds: ['obj_pylon'], minimumSurvivingAllies: 1 },
        { kind: 'defeatTargets', targetIds: ['enemy_far'], minimumSurvivingAllies: 1 },
      ],
    };
    s.allies = [
      { id: 'ally_sniper', unit: 'arc_sniper', x: 4000, z: 7000, facing: { x: 10000, z: 0 }, tactic: 'objective_push' },
    ];
    s.enemies = [{ id: 'enemy_far', unit: 'breach_sapper', x: 19000, z: 13000, facing: { x: -10000, z: 0 } }];
  });
  const eDest = createCombat(tuning, sDestObs, { teamAutoMode: true });
  eDest.advance(200);
  assert.equal(eDest.getState().result, 'victory', 'Team Auto must attack and destroy objective obstacle');
  assert.equal(eDest.getState().obstacles.find((o) => o.id === 'obj_pylon')?.destroyed, true);
});

test('LAB-12 — 3D elevation combat: high-ground point direct shot, 3m cliff melee block, elevated obstacle collision, 3D los predicate & sniper high-ground hold', () => {
  const tuning = makeLabTuning((t) => {
    for (const sk of Object.values(t.skills)) sk.initialReadyTick = 900;
    // Add a point-aimed direct shot skill to test ground-point aimY slope from high ground
    t.skills.high_point_shot = {
      displayName: 'High Point Bolt',
      kind: 'damage',
      target: 'point',
      trajectory: 'direct',
      range: 12000,
      energy: 10,
      cooldownTicks: 40,
      initialReadyTick: 0,
      castTicks: 4,
      channelTicks: 4,
      recoverTicks: 4,
      pulseTicks: [1],
      damage: 80,
      break: 10,
      knockbackMm: 0,
      castPushbackTicks: 0,
      delivery: {
        type: 'direct',
        speedMmPerTick: 2500,
        radius: 125,
        filter: 'enemy_only',
        splashRadius: 300,
        obstacleDamage: 20,
      },
    };
    t.units.arc_sniper.skills.Q = 'high_point_shot';
  });

  // 1. High-ground point-aimed direct shot hits ground target + 3m cliff blocks melee + sniper holds high ground
  const sElev = makeLabScenario((s) => {
    s.timeLimitTicks = 200;
    s.platforms = [
      { id: 'cliff_west', minX: 2000, maxX: 6000, minZ: 5000, maxZ: 9000, elevationMm: 3000 },
      { id: 'ledge_east', minX: 11000, maxX: 16000, minZ: 5000, maxZ: 9000, elevationMm: 1500 },
    ];
    s.allies = [
      { id: 'ally_sniper', unit: 'arc_sniper', x: 4000, z: 7000, facing: { x: 10000, z: 0 } },
      // Ground melee directly adjacent to 3m cliff edge (surfaceGap < 700mm horizontally, but 3000mm below!)
      { id: 'ally_striker', unit: 'assault_striker', x: 6600, z: 8200, facing: { x: -10000, z: 0 } },
    ];
    s.enemies = [
      // Ground target for sniper's point-aimed direct shot (clear line at z=7000)
      { id: 'enemy_low', unit: 'breach_sapper', x: 10000, z: 7000, facing: { x: -10000, z: 0 } },
      // Elevated enemy right at cliff edge (3000mm above ally_striker at z=8200)
      { id: 'enemy_cliff', unit: 'flank_stalker', x: 5400, z: 8200, facing: { x: 10000, z: 0 } },
      // Elevated sniper on east ledge
      { id: 'enemy_sniper', unit: 'arc_marksman', x: 13500, z: 7000, facing: { x: -10000, z: 0 } },
    ];
  });

  const eElev = createCombat(tuning, sElev);
  // High-ground point-aimed direct shot at ground target (10000, 7000) MUST slope down and hit!
  assert.equal(
    eElev.issue({ kind: 'cast', actorId: 'ally_sniper', slot: 'Q', target: { kind: 'point', pos: { x: 10000, z: 7000 } } }).ok,
    true
  );
  // Ground striker CANNOT melee-hit enemy_cliff 3m above!
  eElev.issue({ kind: 'focus', actorId: 'ally_striker', targetId: 'enemy_cliff' });
  eElev.advance(45);

  const elevEvs = eElev.getAllEvents();
  assert.ok(
    elevEvs.some((e) => e.type === 'hit' && e.actorId === 'ally_sniper' && e.skillId === 'high_point_shot' && e.targetId === 'enemy_low'),
    'High-ground point-aimed direct shot must slope down and hit ground-level enemy'
  );
  assert.equal(
    elevEvs.some((e) => e.type === 'hit' && e.actorId === 'ally_striker' && e.targetId === 'enemy_cliff'),
    false,
    'Ground melee unit must NOT stab an enemy standing 3m up a sheer cliff'
  );
  // Elevated enemy_sniper must hold high ground (stay at 1500mm) while engaging
  const eSniper = eElev.getState().units.find((u) => u.id === 'enemy_sniper')!;
  assert.equal(eSniper.elevationMm, 1500, 'Elevated ranged_sniper must hold high ground while shooting');

  // 2. Obstacle placed atop an elevated platform blocks elevated shots & 3D los predicate
  const sPlatObs = makeLabScenario((s) => {
    s.platforms = [
      { id: 'high_deck', minX: 3000, maxX: 16000, minZ: 4000, maxZ: 10000, elevationMm: 1500 },
    ];
    // 1.8m tall wall sitting ON the 1.5m deck -> spans y=[1500, 3300], blocking elevated shots at y=2500!
    s.obstacles = [
      { id: 'deck_wall', kind: 'high', minX: 8800, maxX: 9600, minZ: 5500, maxZ: 8500, height: 1800, maxHp: 0 },
    ];
    s.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 5000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_sapper', unit: 'breach_sapper', x: 13500, z: 7000, facing: { x: -10000, z: 0 } }];
  });
  const ePlatObs = createCombat(tuning, sPlatObs);
  const ctrlPlat = new DslController(ePlatObs);
  assert.equal(ctrlPlat.exec('assert los sniper sapper = blocked').ok, true, 'Obstacle on elevated platform must block elevated 3D LOS');

  // Conversely, a 1.8m wall on GROUND (y=0..1800) does NOT block elevated LOS between two units on 1.5m decks (y=2500)!
  const sClearOver = makeLabScenario((s) => {
    s.platforms = [
      { id: 'west_deck', minX: 2000, maxX: 7000, minZ: 4000, maxZ: 10000, elevationMm: 1500 },
      { id: 'east_deck', minX: 12000, maxX: 17000, minZ: 4000, maxZ: 10000, elevationMm: 1500 },
    ];
    s.obstacles = [
      { id: 'valley_wall', kind: 'high', minX: 8800, maxX: 9600, minZ: 5500, maxZ: 8500, height: 1800, maxHp: 0 },
    ];
    s.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 5000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_sapper', unit: 'breach_sapper', x: 14000, z: 7000, facing: { x: -10000, z: 0 } }];
  });
  const ctrlClear = new DslController(createCombat(tuning, sClearOver));
  assert.equal(ctrlClear.exec('assert los sniper sapper = clear').ok, true, 'Elevated 3D LOS must pass cleanly over a shorter ground-level wall');
});

test('LAB-13 — Line pierceUnits/pierceCover (wave & direct), arc low-cover preview, on-body vs off-body pull & static hazard knockback', () => {
  const makeLineTest = (deliveryType: 'wave' | 'direct', pierceUnits: boolean, pierceCover: boolean) => {
    const t = makeLabTuning((tc) => {
      for (const sk of Object.values(tc.skills)) sk.initialReadyTick = 900;
      tc.skills.test_beam = {
        displayName: 'Test Beam',
        kind: 'line',
        target: 'direction',
        trajectory: deliveryType === 'direct' ? 'direct' : 'ground',
        range: 12000,
        energy: 10,
        cooldownTicks: 60,
        initialReadyTick: 0,
        castTicks: 4,
        channelTicks: 4,
        recoverTicks: 4,
        pulseTicks: [1],
        damage: 90,
        break: 20,
        lineWidthMm: 900,
        obstacleDamage: 50,
        pierceCover,
        pierceUnits,
        knockbackMm: 0,
        castPushbackTicks: 0,
        delivery:
          deliveryType === 'direct'
            ? { type: 'direct', speedMmPerTick: 4000, radius: 150, filter: 'all_bodies', splashRadius: 150, obstacleDamage: 50 }
            : { type: 'wave', travelTicks: 1, activeTicks: 2, obstacleDamage: 50 },
      };
      tc.units.arc_sniper.skills.Q = 'test_beam';
    });
    const s = makeLabScenario((sc) => {
      sc.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 3000, z: 7000, facing: { x: 10000, z: 0 } }];
      sc.enemies = [
        { id: 'enemy_front', unit: 'breach_sapper', x: 9000, z: 7000, facing: { x: -10000, z: 0 } },
        { id: 'enemy_back', unit: 'flank_stalker', x: 11500, z: 7000, facing: { x: -10000, z: 0 } },
      ];
      sc.obstacles = [
        { id: 'mid_wall', kind: 'high', minX: 6000, maxX: 6800, minZ: 6000, maxZ: 8000, height: 2200, maxHp: 200 },
      ];
    });
    const eng = createCombat(t, s);
    const prev = eng.preview({ kind: 'cast', actorId: 'ally_sniper', slot: 'Q', target: { kind: 'point', pos: { x: 11500, z: 7000 } } });
    eng.issue({ kind: 'cast', actorId: 'ally_sniper', slot: 'Q', target: { kind: 'point', pos: { x: 11500, z: 7000 } } });
    eng.advance(20);
    const hits = eng.getAllEvents().filter((e) => e.type === 'hit' && e.skillId === 'test_beam').map((e) => e.targetId);
    const obsHits = eng.getAllEvents().filter((e) => e.type === 'obstacle_damage' && e.skillId === 'test_beam');
    return { prev, hits, obsHits };
  };

  for (const del of ['wave', 'direct'] as const) {
    // pierceCover: true, pierceUnits: true -> hits BOTH enemies and preview NOT blockedBy
    const both = makeLineTest(del, true, true);
    assert.deepEqual(both.hits.sort(), ['enemy_back', 'enemy_front'], `${del} pierceUnits=true must hit both enemies`);
    assert.equal(both.prev.terrain?.blockedBy ?? null, null, `${del} pierceCover=true preview must not report blockedBy`);

    // pierceCover: true, pierceUnits: false -> hits ONLY enemy_front
    const firstOnly = makeLineTest(del, false, true);
    assert.deepEqual(firstOnly.hits, ['enemy_front'], `${del} pierceUnits=false must hit only nearest enemy`);

    // pierceCover: false -> truncates at mid_wall, hits 0 enemies, damages mid_wall
    const blocked = makeLineTest(del, true, false);
    assert.deepEqual(blocked.hits, [], `${del} pierceCover=false must truncate beam at obstacle`);
    assert.ok(blocked.obsHits.length > 0, `${del} pierceCover=false must damage blocking obstacle`);
  }

  // Arc pull: on-body pulls toward caster; off-body pulls toward vortex center; arc over low cover preview not blocked!
  const tPull = makeLabTuning((t) => {
    for (const sk of Object.values(t.skills)) sk.initialReadyTick = 900;
    t.skills.lab_vortex_pull.initialReadyTick = 0;
  });
  const sPullOnBody = makeLabScenario((s) => {
    s.allies = [{ id: 'ally_sniper', unit: 'arc_sniper', x: 3000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_sapper', unit: 'breach_sapper', x: 9500, z: 7000, facing: { x: -10000, z: 0 } }];
    s.obstacles = [{ id: 'low_c', kind: 'low', minX: 6000, maxX: 6800, minZ: 6400, maxZ: 7600, height: 800, maxHp: 100 }];
  });
  const ePullOn = createCombat(tPull, sPullOnBody);
  const prevPull = ePullOn.preview({ kind: 'cast', actorId: 'ally_sniper', slot: 'E', target: { kind: 'point', pos: { x: 9500, z: 7000 } } });
  assert.notEqual(prevPull.trajectory, 'blocked', 'Arc skill over low cover must not report trajectory=blocked');
  assert.ok(Object.keys(prevPull.predictedPull ?? {}).length > 0, 'v6 preview must report predictedPull');
  ePullOn.issue({ kind: 'cast', actorId: 'ally_sniper', slot: 'E', target: { kind: 'point', pos: { x: 9500, z: 7000 } } });
  ePullOn.advance(35);
  const sapperOnAfter = ePullOn.getState().units.find((u) => u.id === 'enemy_sapper')!;
  assert.ok(sapperOnAfter.body.x < 8500, `On-body pull must pull enemy toward caster (x<8500), got x=${sapperOnAfter.body.x}`);

  // Off-body pull (aimed south of sapper at z=8500 -> pulls sapper south toward vortex center!)
  const ePullOff = createCombat(tPull, sPullOnBody);
  ePullOff.issue({ kind: 'cast', actorId: 'ally_sniper', slot: 'E', target: { kind: 'point', pos: { x: 9500, z: 8500 } } });
  ePullOff.advance(35);
  const sapperOffAfter = ePullOff.getState().units.find((u) => u.id === 'enemy_sapper')!;
  assert.ok(sapperOffAfter.body.z > 7800, `Off-body pull must pull enemy toward vortex center (z>7800), got z=${sapperOffAfter.body.z}`);

  // Static terrain hazard knockbackMm pushes victims radially outward!
  const sHazKb = makeLabScenario((s) => {
    s.terrainZones = [
      {
        id: 'blast_vent',
        kind: 'hazard',
        shape: 'circle',
        x: 7000,
        z: 7000,
        radius: 2000,
        damagePerPulse: 20,
        breakPerPulse: 5,
        pulseIntervalTicks: 10,
        initialDelayTicks: 0,
        activeDurationTicks: 30,
        inactiveDurationTicks: 20,
        telegraphTicks: 2,
        affectsTeams: 'all',
        knockbackMm: 900,
      },
    ];
    s.allies = [{ id: 'ally_striker', unit: 'assault_striker', x: 7600, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_far', unit: 'breach_sapper', x: 18000, z: 7000, facing: { x: -10000, z: 0 } }];
  });
  const eHazKb = createCombat(tPull, sHazKb);
  eHazKb.advance(10);
  const strikerKb = eHazKb.getState().units.find((u) => u.id === 'ally_striker')!;
  assert.ok(strikerKb.body.x > 8000, `Static hazard knockbackMm must push victim radially outward (x>8000), got x=${strikerKb.body.x}`);
  assert.ok(eHazKb.getAllEvents().some((e) => e.type === 'knockback' && e.targetId === 'ally_striker'));
});

test('LAB-14 — Bounded primitives: captureZone/zone_entered unitIds, per-spawn aiProfile & static hazard activationTrigger', () => {
  const tuning = makeLabTuning((t) => {
    for (const sk of Object.values(t.skills)) sk.initialReadyTick = 900;
  });

  // 1. captureZone.unitIds & zone_entered.unitIds
  const sUnitFilter = makeLabScenario((s) => {
    s.timeLimitTicks = 200;
    s.terrainZones = [{ id: 'vip_pad', kind: 'capture', shape: 'circle', x: 6000, z: 7000, radius: 1800 }];
    s.objective = {
      kind: 'captureZone',
      zoneIds: ['vip_pad'],
      holdTicks: 15,
      requireUncontested: true,
      unitIds: ['ally_sniper'],
      minimumSurvivingAllies: 1,
    };
    s.allies = [
      // Standing in zone, but NOT in unitIds!
      { id: 'ally_warden', unit: 'vanguard_warden', x: 6000, z: 7000, facing: { x: 10000, z: 0 } },
      // Listed in unitIds, starts outside zone
      { id: 'ally_sniper', unit: 'arc_sniper', x: 2500, z: 7000, facing: { x: 10000, z: 0 } },
    ];
    s.enemies = [{ id: 'enemy_far', unit: 'breach_sapper', x: 18000, z: 12000, facing: { x: -10000, z: 0 } }];
    s.waves = [
      {
        id: 'vip_wave',
        trigger: { kind: 'zone_entered', zoneId: 'vip_pad', team: 'ally', unitIds: ['ally_sniper'] },
        telegraphTicks: 0,
        spawns: [{ id: 'w_e1', unit: 'flank_stalker', x: 17000, z: 2000, facing: { x: -10000, z: 0 } }],
      },
    ];
  });
  const eFilt = createCombat(tuning, sUnitFilter);
  eFilt.advance(20);
  assert.equal(eFilt.getState().terrainZones?.[0].captureProgressTicks, 0, 'Non-listed unit must NOT advance captureZone with unitIds');
  assert.equal(eFilt.getState().waves?.[0].status, 'pending', 'Non-listed unit must NOT fire zone_entered with unitIds');
  // Move listed unit into zone
  eFilt.issue({ kind: 'move', actorId: 'ally_sniper', pos: { x: 6000, z: 7000 } });
  eFilt.advance(80);
  assert.equal(eFilt.getState().result, 'victory', 'Listed unit entering zone must complete captureZone');
  assert.equal(eFilt.getState().waves?.[0].status, 'spawned', 'Listed unit entering zone must fire zone_entered wave');

  // 2. Per-spawn aiProfile override on same UnitConfig
  const sSpawnProf = makeLabScenario((s) => {
    s.timeLimitTicks = 200;
    s.terrainZones = [
      { id: 'zone_north', kind: 'capture', shape: 'circle', x: 8000, z: 2500, radius: 1200 },
      { id: 'zone_south', kind: 'capture', shape: 'circle', x: 8000, z: 11500, radius: 1200 },
    ];
    s.allies = [{ id: 'ally_far', unit: 'vanguard_warden', x: 2000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [
      {
        id: 'hunter_n',
        unit: 'flank_stalker',
        x: 13000,
        z: 6000,
        facing: { x: -10000, z: 0 },
        aiProfile: { behavior: 'objective_hunter', targetZoneId: 'zone_north' },
      },
      {
        id: 'hunter_s',
        unit: 'flank_stalker',
        x: 13000,
        z: 8000,
        facing: { x: -10000, z: 0 },
        aiProfile: { behavior: 'objective_hunter', targetZoneId: 'zone_south' },
      },
    ];
  });
  const eProf = createCombat(tuning, sSpawnProf);
  eProf.advance(60);
  const hn = eProf.getState().units.find((u) => u.id === 'hunter_n')!;
  const hs = eProf.getState().units.find((u) => u.id === 'hunter_s')!;
  assert.ok(hn.body.z < 4500, `hunter_n should march north toward zone_north (z<4500), got z=${hn.body.z}`);
  assert.ok(hs.body.z > 9500, `hunter_s should march south toward zone_south (z>9500), got z=${hs.body.z}`);

  // 3. Static hazard activationTrigger (dormant until trigger fires)
  const sDormant = makeLabScenario((s) => {
    s.timeLimitTicks = 150;
    s.terrainZones = [
      {
        id: 'triggered_vent',
        kind: 'hazard',
        shape: 'circle',
        x: 5000,
        z: 7000,
        radius: 1500,
        damagePerPulse: 50,
        breakPerPulse: 10,
        pulseIntervalTicks: 5,
        initialDelayTicks: 0,
        activeDurationTicks: 40,
        inactiveDurationTicks: 10,
        telegraphTicks: 3,
        affectsTeams: 'all',
        activationTrigger: { kind: 'tick', atTick: 25 },
      },
    ];
    s.allies = [{ id: 'ally_warden', unit: 'vanguard_warden', x: 5000, z: 7000, facing: { x: 10000, z: 0 } }];
    s.enemies = [{ id: 'enemy_far', unit: 'breach_sapper', x: 18000, z: 7000, facing: { x: -10000, z: 0 } }];
  });
  const eDorm = createCombat(tuning, sDormant);
  assert.equal(eDorm.getState().terrainZones?.[0].phase, 'dormant');
  eDorm.advance(20);
  assert.equal(eDorm.getState().terrainZones?.[0].phase, 'dormant');
  assert.equal(eDorm.getAllEvents().some((e) => e.type === 'hazard_hit'), false, 'Dormant hazard must deal 0 hits before trigger');
  eDorm.advance(20);
  assert.notEqual(eDorm.getState().terrainZones?.[0].phase, 'dormant');
  assert.ok(eDorm.getAllEvents().some((e) => e.type === 'hazard_hit'), 'Triggered hazard must activate and deal hits after trigger');
});

test('LAB-15 — Observability & ergonomics: compact columns, waves/objectives/terrain/loadout, point unit alias, unreachable pathReason, v6 map glyphs & shared readyTick=0', () => {
  // 1. Shared library ally skills lab_piercing_rail & lab_proximity_mine ready at T0
  assert.equal(sharedAssets.skills.lab_piercing_rail.initialReadyTick, 0);
  assert.equal(sharedAssets.skills.lab_proximity_mine.initialReadyTick, 0);

  const tuning = makeLabTuning();
  const scenario = makeLabScenario((s) => {
    s.platforms = [{ id: 'p_high', minX: 2000, maxX: 5500, minZ: 4500, maxZ: 9500, elevationMm: 1000 }];
    s.obstacles = [{ id: 'box_1', kind: 'high', minX: 14500, maxX: 16500, minZ: 6000, maxZ: 8000, height: 2200, maxHp: 120 }];
    s.terrainZones = [
      { id: 'cap_a', kind: 'capture', shape: 'circle', x: 9000, z: 7000, radius: 1400 },
      {
        id: 'vent_a',
        kind: 'hazard',
        shape: 'circle',
        x: 9000,
        z: 3000,
        radius: 1200,
        damagePerPulse: 30,
        breakPerPulse: 10,
        pulseIntervalTicks: 10,
        initialDelayTicks: 15,
        activeDurationTicks: 25,
        inactiveDurationTicks: 20,
        telegraphTicks: 8,
        affectsTeams: 'all',
        knockbackMm: 300,
      },
    ];
    s.objective = {
      kind: 'compound',
      mode: 'all',
      minimumSurvivingAllies: 1,
      subObjectives: [
        { kind: 'captureZone', zoneIds: ['cap_a'], holdTicks: 40, requireUncontested: false, minimumSurvivingAllies: 1 },
        { kind: 'destroyObstacles', obstacleIds: ['box_1'], minimumSurvivingAllies: 1 },
      ],
    };
    // Multiple enemies starting with 'S' (Sapper, Stalker, Sentinel) to test collision-free v6 map glyphs!
    s.enemies = [
      { id: 'enemy_sapper', unit: 'breach_sapper', x: 11000, z: 7000, facing: { x: -10000, z: 0 } },
      { id: 'enemy_stalker', unit: 'flank_stalker', x: 11500, z: 4500, facing: { x: -10000, z: 0 } },
      { id: 'enemy_sentinel', unit: 'sentinel', x: 12500, z: 9500, facing: { x: -10000, z: 0 } },
    ];
    s.waves = [
      {
        id: 'w_reinforce',
        label: 'Late Marksman',
        trigger: { kind: 'tick', atTick: 120 },
        telegraphTicks: 20,
        spawns: [{ id: 'enemy_future_sniper', unit: 'arc_marksman', x: 17500, z: 7000, facing: { x: -10000, z: 0 } }],
      },
    ];
  });

  const eng = createCombat(tuning, scenario);
  const ctrl = new DslController(eng);

  // Rich v6 preview fields (shield & hazard) checked before casting puts Q on cooldown
  const shPrev = eng.preview({ kind: 'cast', actorId: 'ally_warden', slot: 'Q', target: { kind: 'point', pos: { x: 4000, z: 7000 } } });
  assert.ok(Object.keys(shPrev.predictedShield ?? {}).length > 0, 'Shield skill preview must report predictedShield');
  const hazPrev = eng.preview({ kind: 'cast', actorId: 'ally_eng', slot: 'E', target: { kind: 'point', pos: { x: 9000, z: 7000 } } });
  assert.ok(hazPrev.predictedHazard !== undefined, 'placeHazard preview must report predictedHazard');

  // Give warden a shield so compact table shows SHD + ELEV cleanly without collision!
  ctrl.exec('warden cast Q 4 7\nadvance 15');
  const compactOut = ctrl.exec('observe compact').output;
  assert.match(compactOut, /\bSHD\b/, 'v6 compact observe must have dedicated SHD column');
  assert.match(compactOut, /\bELEV\b/, 'v6 compact observe must have dedicated ELEV column');
  assert.doesNotMatch(compactOut, /\+160\d/, 'Shield value must never fuse with EN');
  assert.doesNotMatch(compactOut, /@1\.00m[A-Za-z]/, 'Elevation must never fuse with TARGET');

  // waves trigger/warn/expectedSpawn
  const wavesOut = ctrl.exec('waves').output;
  assert.match(wavesOut, /trigger=tick@120/);
  assert.match(wavesOut, /warn=20t/);
  assert.match(wavesOut, /expectedSpawn=T140/);

  // compound objectives tree
  const objOut = ctrl.exec('objectives').output;
  assert.match(objOut, /compound \[ACTIVE\] \(mode=all/);
  assert.match(objOut, /captureZone .*requireUncontested=false/);
  assert.match(objOut, /destroyObstacles .*obstacles=\[box_1\]/);

  // terrain hazard cycle timings
  const terOut = ctrl.exec('terrain').output;
  assert.match(terOut, /delay=15t warn=8t active=25t rest=20t pulse=10t/);
  assert.match(terOut, /kb=300mm/);

  // loadout core stats & unspawned wave unit lookup
  const loadOut = ctrl.exec('loadout enemy_future_sniper').output;
  assert.match(loadOut, /enemy_future_sniper/);
  assert.match(loadOut, /\[WAVE:w_reinforce\]/);
  assert.match(loadOut, /dmg=125/);
  assert.match(loadOut, /width=0\.90m/);

  // Point-target skill unit alias aiming & clear INVALID_POINT on bogus token
  const prevAlias = ctrl.exec('preview sniper cast E sapper');
  assert.equal(prevAlias.ok, true, 'Point-target skill must accept living unit alias');
  const parsedPrev = JSON.parse(prevAlias.output);
  assert.equal(parsedPrev.ok, true);

  const badPoint = ctrl.exec('sniper cast E totally_unknown_token');
  assert.equal(badPoint.ok, false);
  assert.equal(badPoint.error?.code, 'INVALID_POINT');
  assert.match(badPoint.error?.message ?? '', /living unit alias/);

  // Unreachable move preview (off un-ramped elevated platform) reports pathReachable: false & pathReason
  const unreachPrev = eng.preview({ kind: 'move', actorId: 'ally_warden', pos: { x: 9000, z: 7000 } });
  assert.equal(unreachPrev.ok, true);
  assert.equal(unreachPrev.pathReachable, false);
  assert.equal(unreachPrev.pathReason, 'BLOCKED_BY_TERRAIN');

  // Distinct enemy glyphs & meter ruler on v6 ASCII map
  const mapRes = formatAsciiMap(eng.observe(), 1000);
  assert.equal(mapRes.ok, true);
  if (mapRes.ok) {
    assert.match(mapRes.text, /^0m\s+5m\s+10m/m, 'v6 ASCII map must include meter ruler header');
    const coordLines = mapRes.text.split('\n').filter((l) => l.includes('enemy_'));
    const glyphs = coordLines.map((l) => l.match(/\[([^\]]+)\]/)?.[1]);
    assert.equal(new Set(glyphs).size, 3, `Expected 3 distinct enemy glyphs, got ${JSON.stringify(glyphs)}`);
  }
});

test('LAB-16 — Conflicting compound capture unitIds rejected (R2-B1) & failed child renders [FAILED] + minAllies (R2-I2)', () => {
  const tuning = makeLabTuning();
  const scenario = makeLabScenario((s) => {
    s.terrainZones = [
      { id: 'zone_cap', kind: 'capture', shape: 'circle', x: 10000, z: 7000, radius: 1800 },
    ];
    s.objective = {
      kind: 'compound',
      mode: 'all',
      minimumSurvivingAllies: 1,
      subObjectives: [
        { kind: 'captureZone', zoneIds: ['zone_cap'], holdTicks: 10, requireUncontested: false, unitIds: ['ally_warden'], minimumSurvivingAllies: 1 },
        { kind: 'captureZone', zoneIds: ['zone_cap'], holdTicks: 10, requireUncontested: false, unitIds: ['ally_sniper'], minimumSurvivingAllies: 1 },
      ],
    };
  });
  const badCheck = validateContent(tuning, scenario);
  assert.equal(badCheck.ok, false, 'Conflicting unitIds whitelists on same capture zone must fail validation');
  assert.ok(
    badCheck.scenarioIssues.some((i) => i.code === 'CONFLICTING_CAPTURE_RULE' && /unitIds/i.test(i.message)),
    `Expected CONFLICTING_CAPTURE_RULE for unitIds, got ${JSON.stringify(badCheck.scenarioIssues)}`
  );

  // R2-I2: Failed child due to minimumSurvivingAllies renders [FAILED] and minAllies=4
  const t2 = makeLabTuning();
  const s2 = makeLabScenario((s) => {
    s.terrainZones = [
      { id: 'zone_cap', kind: 'capture', shape: 'circle', x: 10000, z: 7000, radius: 1800 },
    ];
    s.allies[0].x = 10000;
    s.allies[0].z = 7000;
    s.allies[0].startHp = 1;
    s.enemies = [{ id: 'enemy_killer', unit: 'sentinel', x: 11800, z: 7000, facing: { x: -10000, z: 0 } }];
    s.objective = {
      kind: 'compound',
      mode: 'all',
      minimumSurvivingAllies: 1,
      subObjectives: [
        { kind: 'captureZone', zoneIds: ['zone_cap'], holdTicks: 100, requireUncontested: false, minimumSurvivingAllies: 1 },
        { kind: 'survive', surviveTicks: 100, minimumSurvivingAllies: 4 },
      ],
    };
  });
  const eng = createCombat(t2, s2);
  const ctrl = new DslController(eng);
  ctrl.exec('advance 60');
  assert.equal(eng.getState().result, 'defeat');
  const objOut = ctrl.exec('objectives').output;
  assert.match(objOut, /survive \[FAILED\].*minAllies=4/, `Expected failed child to render [FAILED] and minAllies=4, got:\n${objOut}`);
});

test('LAB-17 — Code Review Round 1 Regressions (H1 accentColor XSS, H4 v6 autoHeal elevation, H5 prototype pollution, M4 hazard break parity, M5 Empower heal preview parity)', () => {
  // 1. H1 — validation.ts rejects malicious visual.accentColor and accepts valid hex
  const tBadColor = makeLabTuning((t) => {
    t.units.vanguard_warden.visual = {
      ...t.units.vanguard_warden.visual,
      accentColor: '#fff"><img src=x onerror=alert(1)>',
    };
  });
  const badColorIssues = validateTuning(tBadColor);
  assert.ok(
    badColorIssues.some((i) => i.code === 'INVALID_COLOR' && i.path.endsWith('/accentColor')),
    `Expected INVALID_COLOR for malicious accentColor, got ${JSON.stringify(badColorIssues)}`
  );

  const tGoodColor = makeLabTuning((t) => {
    t.units.vanguard_warden.visual = {
      ...t.units.vanguard_warden.visual,
      accentColor: '#58d9ff',
    };
  });
  assert.equal(validateTuning(tGoodColor).length, 0, 'Valid hex #58d9ff accentColor must pass validation');

  // 2. H5 — deepMergeOverlay rejects __proto__, constructor, and prototype keys
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(
    () => deepMergeOverlay({ a: 1 }, protoPayload),
    (err: unknown) => err instanceof LevelPackageError && err.code === 'INVALID_OVERRIDE_KEY'
  );
  assert.throws(
    () => deepMergeOverlay({ a: 1 }, { constructor: { prototype: { polluted: true } } }),
    (err: unknown) => err instanceof LevelPackageError && err.code === 'INVALID_OVERRIDE_KEY'
  );
  assert.throws(
    () => deepMergeOverlay({ a: 1 }, { nested: { prototype: { polluted: true } } }),
    (err: unknown) => err instanceof LevelPackageError && err.code === 'INVALID_OVERRIDE_KEY'
  );
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  // 3. H4 — v6 autoHeal from ground healer (0mm) to elevated (+1500mm) ally lands & heals with aimY
  const tAutoHeal = makeLabTuning((t) => {
    t.units.simone.autoHeal = {
      displayName: 'Basic Triage Pulse',
      range: 6000,
      heal: 20,
      thresholdBps: 8000,
      delivery: {
        type: 'direct',
        speedMmPerTick: 1800,
        radius: 125,
        filter: 'ally_only',
        splashRadius: 1000,
        obstacleDamage: 0,
      },
    };
    for (const sk of Object.values(t.skills)) sk.initialReadyTick = 900;
  });
  const sAutoHeal = makeLabScenario((s) => {
    s.platforms = [
      { id: 'high_perch', minX: 7000, maxX: 11000, minZ: 5000, maxZ: 9000, elevationMm: 1500 },
    ];
    s.allies = [
      { id: 'ally_healer', unit: 'simone', x: 4000, z: 7000, facing: { x: 10000, z: 0 }, tactic: 'hold_fire' },
      { id: 'ally_high', unit: 'vanguard_warden', x: 8500, z: 7000, facing: { x: 10000, z: 0 }, startHp: 300, tactic: 'hold_fire' },
    ];
    s.enemies = [
      { id: 'enemy_far', unit: 'breach_sapper', x: 18500, z: 12500, facing: { x: -10000, z: 0 } },
    ];
  });
  const engHeal = createCombat(tAutoHeal, sAutoHeal);
  assert.equal(engHeal.getState().units.find((u) => u.id === 'ally_healer')!.elevationMm, 0);
  assert.equal(engHeal.getState().units.find((u) => u.id === 'ally_high')!.elevationMm, 1500);
  // Advance 1 tick at a time to observe the launched autoHeal projectile aimY AND final heal landing
  let sawElevatedAimY = false;
  for (let i = 0; i < 60; i++) {
    engHeal.step();
    for (const p of engHeal.getState().projectiles) {
      if (p.source === 'autoHeal' && p.aimY === 1500 + tAutoHeal.constants.directGroundHeight) {
        sawElevatedAimY = true;
      }
    }
  }
  assert.equal(sawElevatedAimY, true, 'v6 autoHeal projectile to +1.5m ally must set elevated aimY');
  const healEvs = engHeal.getAllEvents().filter((e) => e.type === 'heal' && e.actorId === 'ally_healer' && e.targetId === 'ally_high');
  assert.ok(healEvs.length > 0 && (healEvs[0].healing ?? 0) > 0, 'v6 autoHeal from ground to +1.5m ally must land and heal');
  assert.ok(engHeal.getState().units.find((u) => u.id === 'ally_high')!.resources.hp > 300);
  assert.equal(verifyReplay(engHeal.exportReplay()).ok, true);

  // 4. M4 — environmental hazard Break emits skill_cancel (reason: 'broken') and resets chaseTicks/relentlessActive
  const tHazBrk = makeLabTuning((t) => {
    t.skills.lab_piercing_rail.initialReadyTick = 0;
    t.skills.lab_piercing_rail.castTicks = 30;
  });
  const sHazBrk = makeLabScenario((s) => {
    s.terrainZones = [
      {
        id: 'break_vent',
        kind: 'hazard',
        shape: 'circle',
        x: 5000,
        z: 7000,
        radius: 2500,
        damagePerPulse: 10,
        breakPerPulse: 200,
        pulseIntervalTicks: 10,
        initialDelayTicks: 4,
        activeDurationTicks: 20,
        inactiveDurationTicks: 20,
        telegraphTicks: 2,
        affectsTeams: 'all',
      },
    ];
    s.allies = [
      { id: 'ally_caster', unit: 'arc_sniper', x: 4500, z: 7000, facing: { x: 10000, z: 0 }, tactic: 'hold_fire' },
    ];
    s.enemies = [
      { id: 'enemy_chaser', unit: 'flank_stalker', x: 6000, z: 7000, facing: { x: -10000, z: 0 } },
    ];
  });
  const engHaz = createCombat(tHazBrk, sHazBrk);
  // Start a long cast on ally_caster and give enemy_chaser active chase state via ticking before hazard fires
  assert.equal(
    engHaz.issue({ kind: 'cast', actorId: 'ally_caster', slot: 'Q', target: { kind: 'point', pos: { x: 12000, z: 7000 } } }).ok,
    true
  );
  engHaz.advance(12);
  const hazEvs = engHaz.getAllEvents();
  const cancelEv = hazEvs.find(
    (e) => e.type === 'skill_cancel' && e.actorId === 'ally_caster' && e.reason === 'broken'
  );
  assert.ok(cancelEv, 'Environmental hazard Break must emit skill_cancel with reason="broken"');
  const chaserAfter = engHaz.getState().units.find((u) => u.id === 'enemy_chaser')!;
  assert.equal(chaserAfter.chaseTicks, 0, 'Hazard Break must reset enemy chaseTicks');
  assert.equal(chaserAfter.relentlessActive, false, 'Hazard Break must reset enemy relentlessActive');
  assert.equal(chaserAfter.movement.kind, 'guard', 'Hazard Break must reset enemy movement to guard');
  assert.equal(verifyReplay(engHaz.exportReplay()).ok, true);

  // 5. M5 — v6 heal preview matches live Empower-boosted heal amount
  const tEmpHeal = makeLabTuning((t) => {
    t.skills.lab_empower_self = {
      displayName: 'Empower Surge',
      kind: 'buff',
      target: 'self',
      trajectory: 'none',
      range: 0,
      energy: 10,
      cooldownTicks: 100,
      initialReadyTick: 0,
      castTicks: 1,
      channelTicks: 2,
      recoverTicks: 1,
      pulseTicks: [1],
      knockbackMm: 0,
      castPushbackTicks: 0,
      statusId: 'empower',
      magnitudeBps: 12500,
      durationTicks: 120,
      delivery: { type: 'instant' },
    };
    t.units.field_engineer.skills = { Q: 'lab_repair_field', E: 'lab_empower_self' };
    t.skills.lab_repair_field.initialReadyTick = 0;
    t.skills.lab_repair_field.heal = 100;
    for (const skId of Object.keys(t.skills)) {
      if (skId !== 'lab_empower_self' && skId !== 'lab_repair_field') {
        t.skills[skId].initialReadyTick = 900;
      }
    }
  });
  const sEmpHeal = makeLabScenario((s) => {
    s.allies = [
      { id: 'ally_eng', unit: 'field_engineer', x: 4000, z: 7000, facing: { x: 10000, z: 0 }, tactic: 'hold_fire' },
      { id: 'ally_hurt', unit: 'vanguard_warden', x: 5200, z: 7000, facing: { x: 10000, z: 0 }, startHp: 400, tactic: 'hold_fire' },
    ];
    s.enemies = [
      { id: 'enemy_far', unit: 'breach_sapper', x: 18500, z: 12500, facing: { x: -10000, z: 0 } },
    ];
  });
  const engEmp = createCombat(tEmpHeal, sEmpHeal);
  assert.equal(engEmp.issue({ kind: 'cast', actorId: 'ally_eng', slot: 'E', target: { kind: 'self' } }).ok, true);
  engEmp.advance(6);
  // ally_eng now has Empower (+25%, 12500 bps) -> each 100-base pulse must preview & execute as 125!
  const expectedTotalHeal = tEmpHeal.skills.lab_repair_field.pulseTicks.length * 125;
  const prevEmpHeal = engEmp.preview({
    kind: 'cast',
    actorId: 'ally_eng',
    slot: 'Q',
    target: { kind: 'point', pos: { x: 5200, z: 7000 } },
  });
  assert.equal(prevEmpHeal.ok, true);
  assert.equal(
    prevEmpHeal.predictedHealing['ally_hurt'],
    expectedTotalHeal,
    `Empower (+25%) heal preview should predict ${expectedTotalHeal}, got ${prevEmpHeal.predictedHealing['ally_hurt']}`
  );
  assert.equal(
    engEmp.issue({ kind: 'cast', actorId: 'ally_eng', slot: 'Q', target: { kind: 'point', pos: { x: 5200, z: 7000 } } }).ok,
    true
  );
  engEmp.advance(40);
  const liveEmpHealEvs = engEmp
    .getAllEvents()
    .filter((e) => e.type === 'heal' && e.actorId === 'ally_eng' && e.targetId === 'ally_hurt');
  assert.equal(liveEmpHealEvs.length, tEmpHeal.skills.lab_repair_field.pulseTicks.length);
  const liveTotalHeal = liveEmpHealEvs.reduce((sum, e) => sum + (e.healing ?? 0), 0);
  assert.equal(liveTotalHeal, prevEmpHeal.predictedHealing['ally_hurt'], 'Preview heal must equal live Empower heal');
  assert.equal(verifyReplay(engEmp.exportReplay()).ok, true);
});

test('LAB-18 — Registered 3-level catalog (First Breach, Assault, Defense) validates all variants, verifies all bundled replays & guards edge-touching platforms', () => {
  // 1. Regression check for edge-touching platforms with elevation step > maxStepHeightMm
  const touchingPlats = [
    { id: 'plat_a', minX: 2000, maxX: 6000, minZ: 2000, maxZ: 6000, elevationMm: 0 },
    { id: 'plat_b', minX: 6000, maxX: 10000, minZ: 2000, maxZ: 6000, elevationMm: 1000 },
  ];
  assert.equal(
    isSegmentElevationLegal({ x: 6000, z: 4000 }, { x: 8000, z: 4000 }, touchingPlats, [], 450),
    false,
    'Crossing from shared edge of 0mm platform into 1000mm platform must fail elevation step check'
  );

  // 2. Verify all 3 encounters are registered in content/levels/index.json
  const catalog = listLevelPackages(process.cwd());
  const ids = catalog.map((e) => e.id);
  assert.ok(ids.includes('first_breach'), 'Catalog must include first_breach');
  assert.ok(ids.includes('assault_iron_causeway'), 'Catalog must include assault_iron_causeway');
  assert.ok(ids.includes('defense_bastion_causeway'), 'Catalog must include defense_bastion_causeway');

  let verifiedReplayCount = 0;
  for (const entry of catalog) {
    const basePkg = loadLevelPackage(entry.id, { rootDir: process.cwd(), variantId: null });
    const baseVal = validateContent(basePkg.tuning, basePkg.scenario);
    assert.equal(baseVal.ok, true, `${entry.id} default validation failed: ${JSON.stringify(baseVal.issues)}`);

    // Validate every declared variant
    for (const variantId of Object.keys(basePkg.manifest.variants ?? {})) {
      const varPkg = loadLevelPackage(entry.id, { rootDir: process.cwd(), variantId });
      const varVal = validateContent(varPkg.tuning, varPkg.scenario);
      assert.equal(
        varVal.ok,
        true,
        `${entry.id} variant "${variantId}" validation failed: ${JSON.stringify(varVal.issues)}`
      );
    }

    // Verify every bundled .replay.json in manifest.replays
    const pkgDir = path.dirname(path.resolve(process.cwd(), entry.manifestPath));
    for (const rep of basePkg.manifest.replays ?? []) {
      const fullPath = path.resolve(pkgDir, rep.path);
      assert.equal(fs.existsSync(fullPath), true, `Missing replay resource ${rep.path} for ${entry.id}`);
      if (rep.kind === 'replay') {
        const raw = fs.readFileSync(fullPath, 'utf8');
        const parsed = parseStrictJson(raw);
        assert.equal(parsed.issues.length, 0, `${entry.id}/${rep.path} strict JSON issues`);
        const ver = verifyReplay(parsed.value);
        assert.equal(
          ver.ok,
          true,
          `${entry.id}/${rep.path} verify failed at ${ver.mismatchPath} (tick ${ver.tick})`
        );
        assert.equal(
          (parsed.value as { expectedState: { result: string } }).expectedState.result,
          'victory',
          `${entry.id}/${rep.path} expected victory`
        );
        verifiedReplayCount++;
      }
    }
  }
  assert.ok(verifiedReplayCount >= 4, `Expected >= 4 verified bundled replays, got ${verifiedReplayCount}`);
});
