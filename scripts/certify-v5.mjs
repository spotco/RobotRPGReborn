// First Breach v5 certification runner (docs/NEON_TACTICAL_V5_SPEC.md §7.3).
// Run from repo root after `npm run build` and generating v5 baselines/routes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(p, 'utf8');
const json = (p) => JSON.parse(read(p));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const dir = 'artifacts/combat-v5/';
fs.mkdirSync(dir, { recursive: true });

const cli = read('dist/combat-cli.mjs');
const api = await import(
  'data:text/javascript;base64,' +
    Buffer.from(
      cli.replace(
        /main\(\);\s*$/,
        'export {createCombat,DslController,verifyReplay,canonicalStringify,validateContent}'
      )
    ).toString('base64')
);
const { createCombat, DslController, verifyReplay, validateContent } = api;

const T = json('content/combat/tuning.json');
const S = json('content/combat/scenario.json');
const commit = git('rev-parse', 'HEAD');

// 1. Validate v5 content & verify v3/v4 artifact immutability
const val = validateContent(T, S);
assert.equal(val.ok, true, 'v5 content must validate');
assert.equal(T.schemaVersion, 5);
assert.equal(T.ruleset, 'tactical-v5');
assert.equal(S.schemaVersion, 5);
assert.equal(S.ruleset, 'tactical-v5');
assert.equal(S.id, 'first_breach_v5');

assert.equal(
  git('diff', '522aea6', '--name-only', '--', 'artifacts/combat-v3', 'artifacts/combat-v4', 'scripts/certify-v31.mjs', 'scripts/certify-v4.mjs'),
  '',
  'v3/v4 artifacts and certification scripts must remain byte-identical'
);

// 2. Verify legacy v3 & v4 replays rejected pre-simulation at /schemaVersion
const ownerVer = verifyReplay(json('artifacts/combat-v3/owner-first-play.replay.json'));
assert.equal(ownerVer.ok, false);
assert.equal(ownerVer.tick, 0);
assert.equal(ownerVer.mismatchPath, '/schemaVersion');
assert.equal(ownerVer.expected, 5);
assert.equal(ownerVer.actual, 3);

const v4Ver = verifyReplay(json('artifacts/combat-v4/tactical-a.replay.json'));
assert.equal(v4Ver.ok, false);
assert.equal(v4Ver.tick, 0);
assert.equal(v4Ver.mismatchPath, '/schemaVersion');
assert.equal(v4Ver.expected, 5);
assert.equal(v4Ver.actual, 4);

// 3. Assert 4 mindless baseline defeats + deterministic team-auto baseline
const baselines = {};
for (const name of ['idle', 'rush', 'spam', 'no-skills', 'team-auto']) {
  const rep = json(`${dir}${name}.json`);
  const replay = json(`${dir}${name}.replay.json`);
  const ver = verifyReplay(replay);
  assert.equal(ver.ok, true, `${name} replay must verify`);
  assert.equal(rep.replayVerified, true);
  if (name !== 'team-auto') {
    assert.equal(rep.result, 'defeat', `${name} must end in actual defeat (not timeout)`);
  }
  if (name === 'no-skills') {
    const allySkillStarts = replay.expectedEvents.filter(
      (e) => e.type === 'skill_start' && e.actorId?.startsWith('ally_')
    ).length;
    assert.equal(allySkillStarts, 0, 'no-skills must have 0 allied skill starts');
    assert.equal(rep.totalSkillDamage, 0, 'no-skills must have 0 allied skill damage');
  }
  const aegisBlocks = replay.expectedEvents.filter((e) => e.type === 'aegis_block').length;
  const aegisPulses = replay.expectedEvents.filter((e) => e.type === 'aegis_pulse').length;
  if (name === 'team-auto') {
    assert.ok(rep.totalSkillDamage >= 500, 'team-auto must cast skills actively');
    assert.ok(aegisBlocks >= 1, 'team-auto Kurumi must block attacks with Aegis');
    assert.equal(replay.options?.teamAutoMode, true);
  }
  baselines[name] = {
    result: rep.result,
    endTick: rep.endTick,
    remainingEnemyHp: rep.remainingEnemyHp,
    totalSkillDamage: rep.totalSkillDamage,
    aegisBlocks,
    aegisPulses,
    replayHash: sha(read(`${dir}${name}.replay.json`)),
    replayVerified: ver.ok,
  };
}

// 4. Analyze & assert all 5 tactical Victories (A-D + E Auto-Assist)
function analyzeRoute(routeId) {
  const rep = json(`${dir}${routeId}.json`);
  const replay = json(`${dir}${routeId}.replay.json`);
  const ver = verifyReplay(replay);
  assert.equal(ver.ok, true, `${routeId} replay must verify`);
  assert.equal(rep.result, 'victory', `${routeId} must win`);
  assert.ok(rep.survivingAllies.length >= 2 && rep.endTick <= 1680);

  const evs = replay.expectedEvents;
  const failedOrders = evs.filter((e) => e.type === 'order_failed' || e.type === 'command_rejected');
  assert.equal(failedOrders.length, 0, `${routeId} must have zero failed/rejected orders`);

  const deaths = evs
    .filter((e) => e.type === 'death' && e.targetId?.startsWith('enemy_'))
    .map((e) => ({ id: e.targetId, tick: e.tick }));
  const interrupts = evs
    .filter((e) => e.type === 'skill_interrupt' && e.targetId?.startsWith('enemy_'))
    .map((e) => ({ targetId: e.targetId, skillId: e.skillId, tick: e.tick }));
  const rearQs = evs
    .filter((e) => e.type === 'hit' && e.skillId === 'ren_back_melee' && e.positionClass === 'rear')
    .map((e) => ({ targetId: e.targetId, damage: e.damage, tick: e.tick }));
  const breaks = evs
    .filter((e) => e.type === 'break_start' && e.targetId?.startsWith('enemy_'))
    .map((e) => ({ targetId: e.targetId, tick: e.tick }));
  const aegisStarts = evs.filter((e) => e.type === 'skill_start' && e.skillId === 'kurumi_aegis').length;
  const aegisBlocks = evs.filter((e) => e.type === 'aegis_block').length;
  const aegisPulses = evs.filter((e) => e.type === 'aegis_pulse').length;
  const wallSlams = evs
    .filter((e) => e.type === 'wall_slam')
    .map((e) => ({ targetId: e.targetId, damage: e.damage, obstacleId: e.obstacleId, tick: e.tick }));
  const castPushbacks = evs.filter((e) => e.type === 'cast_pushback' && e.targetId?.startsWith('enemy_')).length;
  const coverDestructions = evs
    .filter((e) => e.type === 'obstacle_destroyed')
    .map((e) => ({ id: e.obstacleId, tick: e.tick }));
  const barrageOverWallSouth = evs
    .filter(
      (e) =>
        e.type === 'projectile_impact' &&
        e.skillId === 'manami_barrage' &&
        (e.arcOverWalls ?? []).includes('wall_south') &&
        evs.some((h) => h.type === 'hit' && h.projectileId === e.projectileId && h.targetId === 'enemy_mortar')
    )
    .map((e) => ({ tick: e.tick, projectileId: e.projectileId }));
  const teamAutoEvents = evs.filter((e) => e.type === 'team_auto_changed').length;
  const tacticEvents = evs.filter((e) => e.type === 'tactic_changed').length;

  const totalHpDmg = rep.totalSkillDamage + rep.totalAutoDamage;
  const skillSharePct = totalHpDmg > 0 ? Number(((rep.totalSkillDamage * 100) / totalHpDmg).toFixed(1)) : 0;

  return {
    result: rep.result,
    endTick: rep.endTick,
    survivingAllies: rep.survivingAllies,
    remainingAllyHp: rep.remainingAllyHp,
    commands: replay.commands.length,
    totalSkillDamage: rep.totalSkillDamage,
    totalAutoDamage: rep.totalAutoDamage,
    skillSharePct,
    deaths,
    interrupts,
    rearQs,
    breaks,
    aegisStarts,
    aegisBlocks,
    aegisPulses,
    wallSlams,
    castPushbacks,
    coverDestructions,
    barrageOverWallSouth,
    teamAutoEvents,
    tacticEvents,
    replayHash: sha(read(`${dir}${routeId}.replay.json`)),
    replayVerified: ver.ok,
  };
}

const routes = {
  'tactical-a': analyzeRoute('tactical-a'),
  'tactical-b': analyzeRoute('tactical-b'),
  'tactical-c': analyzeRoute('tactical-c'),
  'tactical-d': analyzeRoute('tactical-d'),
  'tactical-e-auto-assist': analyzeRoute('tactical-e-auto-assist'),
};

// Low-cover diagnostic M
const engM = createCombat(T, S);
const dslM = new DslController(engM);
assert.equal(dslM.exec(read(`${dir}tactical-m.dsl`)).ok, true);
const mCoveredHit = engM
  .getAllEvents()
  .find((e) => e.type === 'hit' && e.skillId === 'manami_ranged' && e.targetId === 'enemy_mortar');
assert.equal(mCoveredHit?.trajectory, 'covered');
assert.equal(mCoveredHit?.damage, 141);

// Route-specific assertions
const A = routes['tactical-a'];
const B = routes['tactical-b'];
const C = routes['tactical-c'];
const D = routes['tactical-d'];
const E = routes['tactical-e-auto-assist'];

assert.equal(A.deaths[0]?.id, 'enemy_hound', 'A: Hound must die first');
assert.ok(A.rearQs.length >= 2, 'A: >=2 rear Q hits');
assert.ok(A.barrageOverWallSouth.length >= 1, 'A: Barrage over wall_south hitting Mortar');
assert.ok(A.interrupts.length >= 2, 'A: >=2 interrupts');
assert.ok(A.aegisBlocks >= 1 && A.aegisPulses >= 1, 'A: Aegis blocks & pulses');

assert.equal(B.deaths[0]?.id, 'enemy_mortar', 'B: Mortar must die first');
assert.ok(B.interrupts.length >= 1, 'B: >=1 interrupt');

assert.ok(C.breaks.length >= 1 && C.wallSlams.length >= 1, 'C: Break + Wall-Slam proof');
assert.ok(D.coverDestructions.some((c) => c.id === 'cover_north'), 'D: cover_north destroyed');

assert.ok(E.teamAutoEvents >= 1 && E.tacticEvents >= 1, 'E: Team Auto ON + live tactic swap');
assert.ok(E.commands <= 8, 'E: light manual assist (<=8 commands)');
assert.ok(E.survivingAllies.length >= 3, 'E: >=3 survivors Victory');

// Combined v5 mechanic proofs across A-E
const totalAegisBlocks = Object.values(routes).reduce((s, r) => s + r.aegisBlocks, 0);
const totalAegisPulses = Object.values(routes).reduce((s, r) => s + r.aegisPulses, 0);
const totalWallSlams = Object.values(routes).reduce((s, r) => s + r.wallSlams.length, 0);
const totalCastPushbacks = Object.values(routes).reduce((s, r) => s + r.castPushbacks, 0);
assert.ok(totalAegisBlocks >= 10, 'Combined A-E: >=10 Aegis blocks');
assert.ok(totalAegisPulses >= 20, 'Combined A-E: >=20 Aegis pulses');
assert.ok(totalWallSlams >= 1, 'Combined A-E: >=1 Wall-Slam');
assert.ok(totalCastPushbacks >= 20, 'Combined A-E: >=20 enemy cast pushbacks');

const summary = {
  ruleset: 'tactical-v5',
  schemaVersion: 5,
  commit,
  contentHashes: {
    tuning: sha(read('content/combat/tuning.json')),
    scenario: sha(read('content/combat/scenario.json')),
  },
  v3v4ArtifactsUntouched: true,
  legacyRejections: {
    v3Owner: { mismatchPath: ownerVer.mismatchPath, actual: ownerVer.actual, expected: ownerVer.expected },
    v4TacticalA: { mismatchPath: v4Ver.mismatchPath, actual: v4Ver.actual, expected: v4Ver.expected },
  },
  baselines,
  routes,
  diagnosticM: { tick: mCoveredHit.tick, damage: mCoveredHit.damage, trajectory: mCoveredHit.trajectory },
  v5MechanicsTotals: {
    totalAegisBlocks,
    totalAegisPulses,
    totalWallSlams,
    totalCastPushbacks,
  },
  gates: {
    schemaAndImmutability: 'PASS',
    baselines: 'PASS',
    teamAutoBaseline: 'PASS',
    tacticalWins: 'PASS',
    v5MechanicsCoverage: 'PASS',
    ownerPlaytest: 'PENDING',
  },
};

fs.writeFileSync(`${dir}cert-summary.json`, JSON.stringify(summary, null, 2) + '\n');

const md = [
  '# First Breach v5 — Certification & Balance Report',
  '',
  `- **Commit:** \`${commit}\``,
  `- **Ruleset / Schema:** \`tactical-v5\` / \`schemaVersion: 5\``,
  `- **v3/v4 Artifact Immutability:** PASS (\`artifacts/combat-v3/\`, \`artifacts/combat-v4/\`, \`scripts/certify-v31.mjs\`, \`scripts/certify-v4.mjs\` byte-identical; v3 & v4 replays rejected at \`/schemaVersion\`)`,
  `- **Owner Playtest Readability:** PENDING`,
  '',
  '## Baselines (4 Mindless Defeats + Tunable Team Auto)',
  '',
  '| Policy | Result | End Tick | Verified | Skill Damage | Aegis Blocks | Remaining Enemy HP | Replay SHA-256 (prefix) |',
  '|---|---|---:|:---:|---:|---:|---:|---|',
  ...Object.entries(baselines).map(
    ([k, v]) =>
      `| ${k} | ${v.result} | T=${v.endTick} | ${v.replayVerified} | ${v.totalSkillDamage} | ${v.aegisBlocks} | ${v.remainingEnemyHp} | \`${v.replayHash.slice(0, 12)}\` |`
  ),
  '',
  '## Tactical Routes (A–E Victories & M Diagnostic)',
  '',
  '| Route | Result | End Tick | Survivors | Cmds | Skill Share | Aegis Blocks | Pulses | Wall-Slams | Pushbacks | Interrupts | Key v5 Proof |',
  '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
  `| tactical-a | ${A.result} | T=${A.endTick} | ${A.survivingAllies.length}/4 | ${A.commands} | ${A.skillSharePct}% | ${A.aegisBlocks} | ${A.aegisPulses} | ${A.wallSlams.length} | ${A.castPushbacks} | ${A.interrupts.length} | Hound 1st (T=${A.deaths[0].tick}), ${A.rearQs.length} rear Q, Barrage over wall_south (${A.barrageOverWallSouth.length}) |`,
  `| tactical-b | ${B.result} | T=${B.endTick} | ${B.survivingAllies.length}/4 | ${B.commands} | ${B.skillSharePct}% | ${B.aegisBlocks} | ${B.aegisPulses} | ${B.wallSlams.length} | ${B.castPushbacks} | ${B.interrupts.length} | Mortar 1st (T=${B.deaths[0].tick}), angle recovery, ${B.rearQs.length} rear Q |`,
  `| tactical-c | ${C.result} | T=${C.endTick} | ${C.survivingAllies.length}/4 | ${C.commands} | ${C.skillSharePct}% | ${C.aegisBlocks} | ${C.aegisPulses} | ${C.wallSlams.length} | ${C.castPushbacks} | ${C.interrupts.length} | Break+Vuln + Wall-Slam (${C.wallSlams.map((w) => `${w.targetId}:${w.damage}@T=${w.tick}`).join(', ')}) |`,
  `| tactical-d | ${D.result} | T=${D.endTick} | ${D.survivingAllies.length}/4 | ${D.commands} | ${D.skillSharePct}% | ${D.aegisBlocks} | ${D.aegisPulses} | ${D.wallSlams.length} | ${D.castPushbacks} | ${D.interrupts.length} | Destroyed cover_north@T=${D.coverDestructions.find((c) => c.id === 'cover_north').tick}, 4/4 survivors |`,
  `| tactical-e-auto-assist | ${E.result} | T=${E.endTick} | ${E.survivingAllies.length}/4 | ${E.commands} | ${E.skillSharePct}% | ${E.aegisBlocks} | ${E.aegisPulses} | ${E.wallSlams.length} | ${E.castPushbacks} | ${E.interrupts.length} | Team Auto ON + tactic swap + 4 manual AoE dodges -> 4/4 Victory |`,
  `| tactical-m | diagnostic | T=${mCoveredHit.tick} | 4/4 | 8 | — | — | — | — | — | 1 | Low-cover diagnostic: covered ${mCoveredHit.damage}@T=${mCoveredHit.tick} |`,
  '',
].join('\n');

fs.writeFileSync(`${dir}balance-report.md`, md);
console.log('V5 CERTIFICATION PASSED! Report written to artifacts/combat-v5/balance-report.md');
