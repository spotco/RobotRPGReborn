import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  BaselineReport,
  canonicalStringify,
  CombatReplay,
  parseStrictJson,
  ScenarioConfig,
  TuningConfig,
  verifyReplay,
} from '../src/combat/core';
import {
  BaselineRunResult,
  runBaselineIdle,
  runBaselineRush,
  runBaselineScript,
  runBaselineSpam,
  runBaselineTeamAuto,
} from '../src/combat/dsl';
import { listLevelPackages, loadLevelPackage } from '../src/combat/levels/node-loader';

const ROOT = process.cwd();
const LEGACY_TUNING_PATH = path.resolve(ROOT, 'content/combat/tuning.json');
const LEGACY_SCENARIO_PATH = path.resolve(ROOT, 'content/combat/scenario.json');
const PKG_DIR = path.resolve(ROOT, 'content/levels/first-breach');
const PKG_TUNING_PATH = path.resolve(PKG_DIR, 'tuning.json');
const PKG_SCENARIO_PATH = path.resolve(PKG_DIR, 'scenario.json');

function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function resolveBaselineDir(): string {
  const candidates = [
    path.resolve(ROOT, 'artifacts/baseline-ec36719'),
    'e:\\dev\\RobotRPGReborn\\artifacts\\baseline-ec36719',
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  assert.fail(
    `Pinned baseline directory artifacts/baseline-ec36719 not found (checked: ${candidates.join(', ')})`
  );
}

test('FB-PARITY-01 — Isolated first_breach package metadata, catalog registration & byte-identical tuning/scenario', () => {
  const catalog = listLevelPackages(ROOT);
  const entry = catalog.find((l) => l.id === 'first_breach');
  assert.ok(entry, 'first_breach must be registered in content/levels/index.json');
  assert.equal(entry.manifestPath, 'content/levels/first-breach/manifest.json');
  assert.equal(entry.category, 'reference');
  assert.equal(entry.version, '5.0.0');

  // Exact byte-for-byte disk equality with legacy content/combat/*
  const legacyTuningBuf = fs.readFileSync(LEGACY_TUNING_PATH);
  const pkgTuningBuf = fs.readFileSync(PKG_TUNING_PATH);
  assert.equal(Buffer.compare(legacyTuningBuf, pkgTuningBuf), 0, 'tuning.json must be byte-identical');
  assert.equal(sha256Buffer(legacyTuningBuf), sha256Buffer(pkgTuningBuf));

  const legacyScenarioBuf = fs.readFileSync(LEGACY_SCENARIO_PATH);
  const pkgScenarioBuf = fs.readFileSync(PKG_SCENARIO_PATH);
  assert.equal(Buffer.compare(legacyScenarioBuf, pkgScenarioBuf), 0, 'scenario.json must be byte-identical');
  assert.equal(sha256Buffer(legacyScenarioBuf), sha256Buffer(pkgScenarioBuf));

  // Bundled replay DSL scripts match artifacts/combat-v5/ byte-for-byte
  for (const dslName of ['tactical-d.dsl', 'tactical-e-auto-assist.dsl']) {
    const srcBuf = fs.readFileSync(path.resolve(ROOT, 'artifacts/combat-v5', dslName));
    const pkgBuf = fs.readFileSync(path.resolve(PKG_DIR, 'replays', dslName));
    assert.equal(Buffer.compare(srcBuf, pkgBuf), 0, `replays/${dslName} must match artifacts/combat-v5/${dslName}`);
  }

  // Resolved level package matches legacy parsed JSON canonically
  const pkg = loadLevelPackage('first_breach', { rootDir: ROOT });
  assert.equal(pkg.manifest.packageVersion, 1);
  assert.equal(pkg.manifest.id, 'first_breach');
  assert.equal(pkg.manifest.version, '5.0.0');
  assert.equal(pkg.manifest.displayName, 'First Breach');
  assert.equal(pkg.manifest.category, 'reference');
  assert.equal(pkg.variantId, null);
  assert.equal(pkg.tuning.schemaVersion, 5);
  assert.equal(pkg.tuning.ruleset, 'tactical-v5');
  assert.equal(pkg.scenario.schemaVersion, 5);
  assert.equal(pkg.scenario.ruleset, 'tactical-v5');
  assert.equal(pkg.scenario.id, 'first_breach_v5');
  assert.ok(pkg.manifest.replays && pkg.manifest.replays.length >= 2);
  assert.ok(pkg.manifest.replays.some((r) => r.path === 'replays/tactical-d.dsl'));
  assert.ok(pkg.manifest.replays.some((r) => r.path === 'replays/tactical-e-auto-assist.dsl'));

  const legacyTuningObj = parseStrictJson<TuningConfig>(legacyTuningBuf.toString('utf8')).value!;
  const legacyScenarioObj = parseStrictJson<ScenarioConfig>(legacyScenarioBuf.toString('utf8')).value!;
  assert.equal(canonicalStringify(pkg.tuning), canonicalStringify(legacyTuningObj));
  assert.equal(canonicalStringify(pkg.scenario), canonicalStringify(legacyScenarioObj));

  // Local non-mutating variant `high_tempo` resolves cleanly without mutating default or legacy files
  const beforeDefaultTuning = canonicalStringify(pkg.tuning);
  const pkgHighTempo = loadLevelPackage('first_breach', { rootDir: ROOT, variantId: 'high_tempo' });
  assert.equal(pkgHighTempo.variantId, 'high_tempo');
  assert.equal(pkgHighTempo.tuning.constants.energyRegenInterval, 10);
  assert.equal(pkgHighTempo.tuning.constants.energyRegenAmount, 3);
  assert.equal(pkg.tuning.constants.energyRegenInterval, 20);
  assert.equal(pkg.tuning.constants.energyRegenAmount, 2);
  assert.equal(canonicalStringify(pkg.tuning), beforeDefaultTuning);
  assert.equal(Buffer.compare(fs.readFileSync(LEGACY_TUNING_PATH), legacyTuningBuf), 0);
});

test('FB-PARITY-02 — Differential replay/state/events/metrics parity across ALL 7 pinned ec36719 baselines', () => {
  const baselineDir = resolveBaselineDir();
  const pkg = loadLevelPackage('first_breach', { rootDir: ROOT });
  const tuning = pkg.tuning as TuningConfig;
  const scenario = pkg.scenario as ScenarioConfig;

  const tacticalDSource = fs.readFileSync(path.resolve(PKG_DIR, 'replays/tactical-d.dsl'), 'utf8');
  const tacticalESource = fs.readFileSync(path.resolve(PKG_DIR, 'replays/tactical-e-auto-assist.dsl'), 'utf8');

  const workloads: Array<{
    name: string;
    expectedResult: 'victory' | 'defeat' | 'timeout';
    expectedTick: number;
    expectedAllyCount: number;
    expectedAllyHp: number;
    run: () => BaselineRunResult;
    extraAssert?: (res: BaselineRunResult) => void;
  }> = [
    {
      name: 'idle',
      expectedResult: 'defeat',
      expectedTick: 520,
      expectedAllyCount: 0,
      expectedAllyHp: 0,
      run: () => runBaselineIdle(tuning, scenario),
    },
    {
      name: 'no-skills',
      expectedResult: 'defeat',
      expectedTick: 520,
      expectedAllyCount: 0,
      expectedAllyHp: 0,
      run: () => runBaselineIdle(tuning, scenario, { disableSkills: true }),
    },
    {
      name: 'rush',
      expectedResult: 'defeat',
      expectedTick: 657,
      expectedAllyCount: 0,
      expectedAllyHp: 0,
      run: () => runBaselineRush(tuning, scenario),
    },
    {
      name: 'spam',
      expectedResult: 'defeat',
      expectedTick: 1566,
      expectedAllyCount: 0,
      expectedAllyHp: 0,
      run: () => runBaselineSpam(tuning, scenario),
    },
    {
      name: 'team-auto',
      expectedResult: 'defeat',
      expectedTick: 459,
      expectedAllyCount: 0,
      expectedAllyHp: 0,
      run: () => runBaselineTeamAuto(tuning, scenario),
    },
    {
      name: 'tactical-d',
      expectedResult: 'victory',
      expectedTick: 707,
      expectedAllyCount: 4,
      expectedAllyHp: 552,
      run: () => {
        const res = runBaselineScript(tuning, scenario, tacticalDSource);
        assert.equal(res.ok, true, `tactical-d.dsl failed: ${res.ok ? '' : JSON.stringify(res.error)}`);
        return res.data;
      },
      extraAssert: (res) => {
        const coverNorth = res.replay.expectedState.obstacles.find((o) => o.id === 'cover_north');
        assert.ok(coverNorth, 'cover_north must exist in state obstacles');
        assert.equal(coverNorth.hp, 0, 'cover_north must be destroyed (hp=0) in tactical-d');
      },
    },
    {
      name: 'tactical-e-auto-assist',
      expectedResult: 'victory',
      expectedTick: 880,
      expectedAllyCount: 4,
      expectedAllyHp: 1105,
      run: () => {
        const res = runBaselineScript(tuning, scenario, tacticalESource);
        assert.equal(res.ok, true, `tactical-e-auto-assist.dsl failed: ${res.ok ? '' : JSON.stringify(res.error)}`);
        return res.data;
      },
    },
  ];

  for (const w of workloads) {
    const pinnedReplayRaw = fs.readFileSync(path.join(baselineDir, `${w.name}.replay.json`), 'utf8');
    const pinnedReportRaw = fs.readFileSync(path.join(baselineDir, `${w.name}.json`), 'utf8');
    const parsedReplay = parseStrictJson<CombatReplay>(pinnedReplayRaw);
    const parsedReport = parseStrictJson<BaselineReport>(pinnedReportRaw);
    assert.equal(parsedReplay.issues.length, 0, `Pinned ${w.name}.replay.json strict parse failed`);
    assert.equal(parsedReport.issues.length, 0, `Pinned ${w.name}.json strict parse failed`);
    const pinnedReplay = parsedReplay.value!;
    const pinnedReport = parsedReport.value!;

    const actual = w.run();
    const ver = verifyReplay(actual.replay);
    assert.equal(
      ver.ok,
      true,
      `verifyReplay failed for ${w.name} at ${ver.mismatchPath ?? ''} (tick ${ver.tick})`
    );
    assert.equal(actual.report.replayVerified, true);

    // Hard assertions on expected outcome & HP
    assert.equal(actual.report.result, w.expectedResult, `${w.name}: result mismatch`);
    assert.equal(actual.report.endTick, w.expectedTick, `${w.name}: endTick mismatch`);
    assert.equal(actual.report.survivingAllies.length, w.expectedAllyCount, `${w.name}: survivingAllies count mismatch`);
    assert.equal(actual.report.remainingAllyHp, w.expectedAllyHp, `${w.name}: remainingAllyHp mismatch`);

    // 0-diff differential parity against pinned ec36719 replay & report!
    assert.equal(actual.replay.endTick, pinnedReplay.endTick, `${w.name}: replay endTick diff`);
    assert.equal(
      canonicalStringify(actual.replay.expectedState),
      canonicalStringify(pinnedReplay.expectedState),
      `${w.name}: final CombatState differs from pinned ec36719 baseline`
    );
    assert.equal(
      canonicalStringify(actual.replay.expectedEvents),
      canonicalStringify(pinnedReplay.expectedEvents),
      `${w.name}: CombatEvent log differs from pinned ec36719 baseline`
    );
    assert.equal(actual.report.endTick, pinnedReport.endTick, `${w.name}: report endTick diff`);
    assert.equal(actual.report.result, pinnedReport.result, `${w.name}: report result diff`);
    assert.deepEqual(actual.report.survivingAllies, pinnedReport.survivingAllies, `${w.name}: survivingAllies diff`);
    assert.deepEqual(actual.report.survivingEnemies, pinnedReport.survivingEnemies, `${w.name}: survivingEnemies diff`);
    assert.equal(actual.report.remainingAllyHp, pinnedReport.remainingAllyHp, `${w.name}: remainingAllyHp diff`);
    assert.equal(actual.report.remainingEnemyHp, pinnedReport.remainingEnemyHp, `${w.name}: remainingEnemyHp diff`);
    assert.deepEqual(actual.report.metrics, pinnedReport.metrics, `${w.name}: metrics diff`);

    if (w.extraAssert) w.extraAssert(actual);
  }
});

test('FB-PARITY-03 — CLI parity: levels, validate, inspect, high_tempo variant & multi-run compare on first_breach', () => {
  const runCli = (args: string[]): string =>
    execFileSync(process.execPath, ['dist/combat-cli.mjs', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
    });

  // 1. levels
  const levelsPayload = JSON.parse(runCli(['levels', '--json']));
  assert.equal(levelsPayload.ok, true);
  assert.ok(
    levelsPayload.levels.some(
      (l: { id: string; manifestPath: string }) =>
        l.id === 'first_breach' && l.manifestPath === 'content/levels/first-breach/manifest.json'
    ),
    'CLI levels must list first_breach'
  );

  // 2. validate --level first_breach
  const valDefault = JSON.parse(runCli(['validate', '--level', 'first_breach', '--json']));
  assert.equal(valDefault.ok, true);
  assert.equal(valDefault.schemaVersion, 5);
  assert.equal(valDefault.ruleset, 'tactical-v5');
  assert.equal(valDefault.scenarioId, 'first_breach_v5');

  // 3. inspect --level first_breach
  const inspectText = runCli(['inspect', '--level', 'first_breach']);
  assert.match(inspectText, /First Breach/);
  assert.match(inspectText, /first_breach/);
  assert.match(inspectText, /high_tempo/);

  // 4. validate --level first_breach --variant high_tempo
  const valVariant = JSON.parse(
    runCli(['validate', '--level', 'first_breach', '--variant', 'high_tempo', '--json'])
  );
  assert.equal(valVariant.ok, true);
  assert.equal(valVariant.schemaVersion, 5);
  assert.equal(valVariant.variantId, 'high_tempo');

  // 5. compare --level first_breach --policy idle,team-auto --script tactical_d:... --script tactical_e:...
  const comparePayload = JSON.parse(
    runCli([
      'compare',
      '--level',
      'first_breach',
      '--policy',
      'idle,team-auto',
      '--script',
      'tactical_d:content/levels/first-breach/replays/tactical-d.dsl',
      '--script',
      'tactical_e:content/levels/first-breach/replays/tactical-e-auto-assist.dsl',
      '--json',
    ])
  );
  assert.equal(comparePayload.ok, true);
  assert.equal(comparePayload.runs.length, 4);

  const byLabel = new Map<string, any>(comparePayload.runs.map((r: any) => [r.label, r]));
  assert.equal(byLabel.get('idle').result, 'defeat');
  assert.equal(byLabel.get('idle').endTick, 520);
  assert.equal(byLabel.get('team-auto').result, 'defeat');
  assert.equal(byLabel.get('team-auto').endTick, 459);
  assert.equal(byLabel.get('tactical_d').result, 'victory');
  assert.equal(byLabel.get('tactical_d').endTick, 707);
  assert.equal(byLabel.get('tactical_d').survivingAllies, 4);
  assert.equal(byLabel.get('tactical_d').allyHp, 552);
  assert.equal(byLabel.get('tactical_e').result, 'victory');
  assert.equal(byLabel.get('tactical_e').endTick, 880);
  assert.equal(byLabel.get('tactical_e').survivingAllies, 4);
  assert.equal(byLabel.get('tactical_e').allyHp, 1105);
});
